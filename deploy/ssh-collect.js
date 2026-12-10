#!/usr/bin/env node
/**
 * SSH 采集通道 —— 为「设备侧不提供 CPU/内存 MIB」的网络设备建立 CPU/内存监控项。
 *
 * 背景：平台 lib/host-metrics.js 只认 `system.cpu.util` / `vm.memory.util` 两个契约 key，
 * 而 Zabbix SSH agent（type=13）的 key 必须以 `ssh.run[` 开头、不可改名。
 * 因此用一层 calculated item（type=15）做契约桥接，平台侧零改动。
 *
 *   ssh.run[cpu,<ip>,22,,"<opts>"]   type=13  value_type=0 + REGSUB 预处理 → 数值
 *   ssh.run[mem,<ip>,22,,"<opts>"]   type=13  value_type=0 + REGSUB 预处理 → 数值
 *        │ last(//<完整 key>)
 *        ▼
 *   system.cpu.util / vm.memory.util  type=15 → 平台认这两个 key
 *
 * 运行：把本文件放进平台容器（依赖 /app/lib/zabbix.js），执行
 *   docker cp deploy/ssh-collect.js jiankong-platform:/app/ && docker exec jiankong-platform node /app/ssh-collect.js <子命令>
 *
 * 子命令：
 *   --list                     列出所有已配置 SSH 采集的设备与状态
 *   --add <hostid> [选项]      新增/重建某台设备的采集项
 *   --remove <hostid>          删除某台设备的 SSH 采集项与桥接项
 *   --check                    全量体检（各设备最近值、状态、错误）
 *
 * --add 选项：
 *   --user <u>     SSH 用户名（默认 gsgs）
 *   --pass <p>     SSH 口令（默认读环境变量 SSH_PASS）
 *   --phase <n>    相位 0..10，决定该设备在 5 分钟周期里的采集分钟（默认按 hostid 哈希）
 *   --tight        间隔加密到 2 分钟（CPU 偶数分 / MEM 奇数分），
 *                  用于「设备最多只允许 2 个并发 SSH 会话」的型号（如 10827 瓜州输油站）
 *   --v7           设备是 Comware 7.x（内存输出只有 FreeRatio，需 100-x 换算）
 *   --520          设备是 Comware 5.20（内存输出 Used Rate，直接是已用率）默认
 */

const z = require('/app/lib/zabbix.js');

// 老 Comware 只支持老算法，libssh 默认算法集直接协商失败
const SSH_OPTS =
  'KexAlgorithms=diffie-hellman-group14-sha1,diffie-hellman-group-exchange-sha1;' +
  'HostkeyAlgorithms=ssh-rsa;Ciphers=aes128-cbc,3des-cbc;MACs=hmac-sha1';

const CPU_RE = '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*';   // "  11% in last 5 seconds"
const MEM_RE_520 = 'Used Rate:[^\\r\\n]*?(\\d+)%';              // "Used Rate: 54%"
const MEM_RE_7X = 'Mem:[^\\r\\n]*?([\\d.]+)%';                    // "Mem: 506408 ... 27.9%"（FreeRatio）

// 内存命令一律加管道过滤：Comware 的 display memory 输出很长（含版权横幅、Swap 等），
// 非交互会话下容易把设备顶掉（10827 表现为 "Socket error: disconnected"）。
// | include 只回需要的行，连接明显更稳。
const MEM_CMD_520 = 'display memory | include Used';
const MEM_CMD_7X = 'display memory | include Mem:';

const keyOf = (kind, ip) => `ssh.run[${kind},${ip},22,,"${SSH_OPTS}"]`;
// 5 分钟周期 m0-59/5 有 12 个相位点，但 m55-59/5 非法（跨度=步长），实际可用 11 个（m0..m50）
// 注意：必须先 %11 再 ×5，否则 phase=0 会算出 m55（非法）
const phaseDelay = (p) => `0;m${(5 * (((p % 11) + 11) % 11)) % 60}-59/5`;

const DEFAULT_USER = 'gsgs';
const DEFAULT_PASS = process.env.SSH_PASS || '';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { out[k] = next; i++; }
      else out[k] = true;              // 无值标志
    } else out._.push(a);
  }
  return out;
}

async function getHost(hid) {
  const r = await z.call('host.get', {
    hostids: [hid],
    output: ['hostid', 'host', 'name'],
    selectInterfaces: ['interfaceid', 'type', 'ip']
  }, { timeout: 60000 });
  const host = (Array.isArray(r) ? r : Object.values(r))[0];
  if (!host) throw new Error(`主机 ${hid} 不存在`);
  const ipIf = (host.interfaces || []).find(i => Number(i.type) === 2) || (host.interfaces || [])[0];
  if (!ipIf) throw new Error(`主机 ${hid} ${host.name} 没有可用接口`);
  return { host, ip: ipIf.ip, interfaceid: Number(ipIf.interfaceid) };
}

async function itemsOf(hid, keyword) {
  const r = await z.call('item.get', {
    hostids: [hid], output: ['itemid', 'key_', 'name', 'type', 'delay', 'timeout', 'lastvalue', 'lastclock', 'state', 'error'],
    search: { key_: keyword }
  }, { timeout: 60000 });
  return Array.isArray(r) ? r : Object.values(r);
}

async function removeFor(hid) {
  const removed = [];
  for (const kw of ['ssh.run', 'system.cpu.util', 'vm.memory.util']) {
    for (const it of await itemsOf(hid, kw)) {
      // 只删本脚本建的：SSH master(type=13) 与 calculated 桥接(type=15)
      const isMaster = /^ssh\.run\[/.test(it.key_);
      const isBridge = /^(system\.cpu\.util|vm\.memory\.util)$/.test(it.key_) && String(it.type) === '15';
      if (!isMaster && !isBridge) continue;
      try {
        await z.call('item.delete', { itemids: Number(it.itemid) }, { timeout: 60000 });
        removed.push(`${it.itemid} ${it.key_.slice(0, 60)}`);
      } catch (e) { /* 已不存在 */ }
    }
  }
  return removed;
}

async function add(hid, opt) {
  const { host, ip, interfaceid } = await getHost(hid);
  const user = opt.user || DEFAULT_USER;
  const pass = opt.pass || DEFAULT_PASS;
  if (!pass) throw new Error('缺少 SSH 口令：请用 --pass 指定或设置环境变量 SSH_PASS');
  const v7 = !!opt.v7;
  const phase = opt.phase !== undefined ? Number(opt.phase) : (Number(hid) % 11);

  await removeFor(hid);

  const ensureMaster = async (kind, cmd, re, delay) => {
    const key = keyOf(kind, ip);
    const r = await z.call('item.create', {
      hostid: Number(hid), name: `SSH ${kind}`, key_: key, type: 13, authtype: 0,
      username: user, password: pass, params: cmd,
      interfaceid, value_type: 0, units: '%', delay, timeout: '60s', status: 0
    }, { timeout: 60000 });
    const itemid = r.itemids[0];
    await z.call('item.update', {
      itemid: Number(itemid),
      preprocessing: [{ type: 5, params: re + '\n' + '\\1', error_handler: 0 }]
    }, { timeout: 60000 });
    return itemid;
  };

  // 同一台设备的两个项必须落在不同相位，否则设备侧 SSH 会话数受限会互相顶掉。
  // 部分老设备（如 10827 瓜州输油站）最多只允许 2 个并发会话，间隔加密到 2 分钟并用奇偶分彻底错开。
  const tight = !!opt.tight;
  const cpuDelay = tight ? '0;m0-59/2' : phaseDelay(phase);
  const memDelay = tight ? '0;m1-59/2' : phaseDelay(phase + 1);

  const cpuId = await ensureMaster('cpu', 'display cpu', CPU_RE, cpuDelay);
  const memId = await ensureMaster('mem', v7 ? MEM_CMD_7X : MEM_CMD_520,
    v7 ? MEM_RE_7X : MEM_RE_520, memDelay);

  const mkBridge = async (key, name, expr) => {
    const r = await z.call('item.create', {
      hostid: Number(hid), name, key_: key, type: 15, params: expr,
      value_type: 0, units: '%', delay: '1m', status: 0
    }, { timeout: 60000 });
    return r.itemids[0];
  };
  const cpuKey = keyOf('cpu', ip);
  const memKey = keyOf('mem', ip);
  const cCpu = await mkBridge('system.cpu.util', 'CPU 使用率', `last(//${cpuKey})`);
  const cMem = await mkBridge('vm.memory.util', '内存使用率',
    v7 ? `100 - last(//${memKey})` : `last(//${memKey})`);

  console.log(`✅ ${hid} ${host.name} (${ip})  ${v7 ? 'Comware7.x FreeRatio→100-x' : 'Comware5.20 UsedRate'}`);
  console.log(`   master cpu=${cpuId} mem=${memId}   bridge system.cpu.util=${cCpu} vm.memory.util=${cMem}`);
  console.log(`   相位: cpu=${cpuDelay}  mem=${memDelay}   bridge=1m`);
  return { hid, host, ip, v7 };
}

async function list() {
  const hosts = await z.call('host.get', { output: ['hostid', 'host', 'name'], selectInterfaces: ['type', 'ip'] }, { timeout: 60000 });
  const arr = Array.isArray(hosts) ? hosts : Object.values(hosts);
  let n = 0;
  for (const h of arr) {
    const masters = await itemsOf(h.hostid, 'ssh.run');
    if (!masters.length) continue;
    n++;
    const bridges = await itemsOf(h.hostid, 'util');
    console.log(`\n${h.hostid} ${h.name}`);
    for (const it of masters.sort((a, b) => a.itemid - b.itemid)) {
      const m = /^ssh\.run\[(cpu|mem),/.exec(it.key_);
      const st = String(it.state) === '0' ? 'ok ' : 'ERR';
      console.log(`  [${m ? m[1] : '?'}] ${it.itemid} ${st} val=${JSON.stringify(it.lastvalue)} delay=${it.delay} timeout=${it.timeout}`);
      if (it.error) console.log(`        ${String(it.error).slice(0, 160)}`);
    }
    for (const it of bridges) {
      const st = String(it.state) === '0' ? 'ok ' : 'ERR';
      console.log(`  [${it.key_}] ${it.itemid} ${st} val=${JSON.stringify(it.lastvalue)} delay=${it.delay}`);
      if (it.error) console.log(`        ${String(it.error).slice(0, 160)}`);
    }
  }
  console.log(`\n共 ${n} 台已配置 SSH 采集`);
}

async function check() {
  const hosts = await z.call('host.get', { output: ['hostid', 'host', 'name'] }, { timeout: 60000 });
  const arr = Array.isArray(hosts) ? hosts : Object.values(hosts);
  let okc = 0, bad = 0;
  for (const h of arr) {
    const bridges = await itemsOf(h.hostid, 'util');
    const mine = bridges.filter(i => /^(system\.cpu\.util|vm\.memory\.util)$/.test(i.key_) && String(i.type) === '15');
    if (!mine.length) continue;
    const bads = mine.filter(i => String(i.state) !== '0');
    if (bads.length) {
      bad++;
      console.log(`❌ ${h.hostid} ${h.name}`);
      for (const b of bads) console.log(`     ${b.key_}: ${String(b.error || '').slice(0, 140)}`);
    } else {
      okc++;
      console.log(`✅ ${h.hostid} ${h.name}  cpu=${mine.find(i => i.key_ === 'system.cpu.util').lastvalue}%  mem=${mine.find(i => i.key_ === 'vm.memory.util').lastvalue}%`);
    }
  }
  console.log(`\n正常 ${okc} 台，异常 ${bad} 台`);
}

(async () => {
  const opt = parseArgs(process.argv.slice(2));
  // 子命令既支持 "--add 10827"（值型）也支持 "--check"（无值标志）
  let cmd = null, target = null;
  if (opt.add) { cmd = 'add'; target = String(opt.add); }
  else if (opt.remove) { cmd = 'remove'; target = String(opt.remove); }
  else if (opt.check) cmd = 'check';
  else cmd = 'list';

  if (cmd === 'add') {
    await add(target, opt);
  } else if (cmd === 'remove') {
    const rm = await removeFor(target);
    console.log(rm.length ? `已删除：\n  ${rm.join('\n  ')}` : '没有可删除的项');
  } else if (cmd === 'check') {
    await check();
  } else {
    await list();
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
