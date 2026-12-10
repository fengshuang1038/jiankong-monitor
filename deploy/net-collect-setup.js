#!/usr/bin/env node
/**
 * 网络设备 CPU / 内存采集通道 —— 为「设备侧不提供 CPU/内存 MIB」的设备建立监控项。
 *
 * 背景：平台 lib/host-metrics.js 只认 `system.cpu.util` / `vm.memory.util` 两个契约 key，
 * 而 Zabbix 的 SSH / Telnet / External check 采集项的 key 都不可改名。
 * 因此用一层 calculated item（type=15）做契约桥接，平台侧零改动。
 *
 *   ┌ 采集主项（type=13 SSH agent / type=14 Telnet agent / type=10 External check）
 *   │    │ last(//<完整 key>)
 *   └────┴──────────────────────────────────────►
 *   system.cpu.util / vm.memory.util   type=15 → 平台认这两个 key
 *
 * ── 三种通道的适用场景 ───────────────────────────────────────────────
 *   ssh     Zabbix 内置 libssh。绝大多数设备走这条（11 台 H3C Comware）。
 *            坑：部分老 Comware 5.20 设备的 exec 通道与 libssh 不兼容
 *                （报 "Socket error: disconnected"），这类改用 external。
 *   telnet  设备没开 SSH（22 端口 refused）但开了 Telnet（锐捷 ROS 常见）。
 *            telnet.run 的 key 最多 4 段：[描述, IP, 端口, 编码]，
 *            凭据走 item 的 username/password 字段（不能塞进 key）。
 *   ext     走容器内的 OpenSSH 走 external check（type=10），
 *            适合 libssh 不兼容但 OpenSSH 可用的设备（如 FutureMatrix VRP 5.170）。
 *            脚本：deploy/ssh-tools/scripts/net-collect.sh
 *
 * 运行：把本文件放进平台容器（依赖 /app/lib/zabbix.js），执行
 *   docker cp deploy/net-collect-setup.js jiankong-platform:/app/ &&
 *   docker exec jiankong-platform node /app/net-collect-setup.js <子命令>
 *
 * 子命令：
 *   --list                     列出所有已配置采集的设备与状态
 *   --add <hostid> [选项]      新增/重建某台设备的采集项
 *   --remove <hostid>          删除某台设备的采集项与桥接项
 *   --check                    全量体检（各设备最近值、状态、错误）
 *
 * --add 选项：
 *   --proto <ssh|telnet|ext>  采集通道，默认 ssh
 *   --user <u>     登录用户名（默认 gsgs）
 *   --pass <p>     登录口令（默认读环境变量 SSH_PASS）
 *   --phase <n>    相位 0..10，决定该设备在 5 分钟周期里的采集分钟（默认按 hostid 取模）
 *   --tight        间隔加密到 2 分钟（CPU 偶数分 / MEM 奇数分），
 *                  用于「设备最多只允许 2 个并发会话」的型号（如 10827 瓜州输油站）
 *   --port <p>     端口，默认 ssh=22 / telnet=23
 *
 *   --vendor <h3c520|h3c7x|ros|vrp>  设备 CLI 方言，默认 h3c520
 *     h3c520  H3C Comware 5.20：display cpu / display memory | include Used
 *     h3c7x   H3C Comware 7.x ：display cpu / display memory | include Mem:（内存是 FreeRatio，需 100-x）
 *     ros     锐捷 ROS/Raisecom：show cpu-utilization / show memory（先 terminal page-break disable）
 *     vrp     华为/未来 VRP：display cpu-usage / display memory | include Percentage
 */

const z = require('/app/lib/zabbix.js');

// 老 Comware 只支持老算法，libssh 默认算法集直接协商失败
const SSH_OPTS =
  'KexAlgorithms=diffie-hellman-group14-sha1,diffie-hellman-group-exchange-sha1;' +
  'HostkeyAlgorithms=ssh-rsa;Ciphers=aes128-cbc,3des-cbc;MACs=hmac-sha1';

// ── 各厂商的采集命令与正则（REGSUB 预处理用，行内匹配） ──────────────────
const VENDORS = {
  h3c520: {
    cpuCmd: 'display cpu',
    memCmd: 'display memory | include Used',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Used Rate:[^\\r\\n]*?(\\d+)%',
    memInvert: false
  },
  h3c520raw: {
    // h3c520 的变体：部分老 Comware（如 10836 酒泉分公司机关，Copyright 2004-2010）
    // 的 `| include` 过滤不生效，命令会把版权 banner 一起吐回一大坨文本。
    // 直接用不带管道的 `display memory`，输出只有 4 行，同样含 `Used Rate: 45%`。
    cpuCmd: 'display cpu',
    memCmd: 'display memory',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Used Rate:[^\\r\\n]*?(\\d+)%',
    memInvert: false
  },
  h3c7x: {
    cpuCmd: 'display cpu',
    memCmd: 'display memory | include Mem:',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Mem:[^\\r\\n]*?([\\d.]+)%',
    memInvert: true          // 7.x 只给 FreeRatio（空闲率），已用 = 100 - x
  },
  ros: {
    // 锐捷 ROS：show cpu 前缀有歧义，完整命令是 show cpu-utilization
    // 先 terminal page-break disable 关掉分页，否则非交互会话会被 --More-- 顶掉
    cpuCmd: 'terminal page-break disable\nshow cpu-utilization',
    memCmd: 'terminal page-break disable\nshow memory',
    cpuRe: 'Last 5 seconds CPU utilization:[^\\r\\n]*?(\\d+)%',
    memRe: 'memory utilization[ ]*:[^\\r\\n]*?([\\d.]+)%',
    memInvert: false
  },
  vrp: {
    // 华为/未来 VRP：display cpu 的输出很长，改用更短的 display cpu-usage
    cpuCmd: 'display cpu-usage',
    memCmd: 'display memory | include Percentage',
    cpuRe: 'CPU Usage[ ]+:[ ]+(\\d+)%',
    memRe: 'Memory Using Percentage Is:[ ]+(\\d+)%',
    memInvert: false
  }
};

// external check 的正则格式：<行匹配ERE>|<数字提取ERE>
const EXT_RE = {
  h3c520: {
    cpu: '[0-9]+% in last 5 seconds|% in last 5 seconds',
    mem: 'Used Rate:[ ]*[0-9]+%|:[ ]*[0-9]+'
  },
  h3c520raw: {
    cpu: '[0-9]+% in last 5 seconds|% in last 5 seconds',
    mem: 'Used Rate:[ ]*[0-9]+%|:[ ]*[0-9]+'
  },
  h3c7x: {
    cpu: '[0-9]+% in last 5 seconds|% in last 5 seconds',
    mem: 'Mem:[^%]*[0-9]+\\.[0-9]+%|:[ ]*[0-9]+\\.[0-9]+'
  },
  ros: {
    cpu: 'Last 5 seconds CPU utilization:[ ]*[0-9]+%|:[ ]*[0-9]+',
    mem: 'memory utilization[ ]*:[ ]*[0-9]+\\.[0-9]+%|:[ ]*[0-9]+\\.[0-9]+'
  },
  vrp: {
    cpu: 'CPU Usage[ ]+:[ ]+[0-9]+%|:[ ]*[0-9]+',
    mem: 'Memory Using Percentage Is:[ ]*[0-9]+%|Is:[ ]*[0-9]+'
  }
};

const keyOf = (kind, ip, proto) => {
  if (proto === 'telnet') return `telnet.run[${kind},${ip},23]`;
  return `ssh.run[${kind},${ip},22,,"${SSH_OPTS}"]`;
};

// 相位：5 分钟周期（步长 5）里，同一台设备的两个项必须落在 **不同的 mod 5 余数**上。
//   Zabbix 的 `0;mX-59/5` 展开成分钟集合 {X, X+5, X+10, …}，余数恒为 X mod 5。
//   旧写法 phaseDelay(p)=m{5p}、MEM 用 m{5(p+1)} → 余数相同 → 两个项**每次都同分钟并发**，
//   设备侧会话数受限（10836/10827 只允许 1~2 个 SSH 会话）时后发起者直接拿到空输出
//   （"value of type none"）→ 内存项永远采不到值。
//   现在 CPU 用余数 0（起点 5p），MEM 用余数 1（起点 5p+1）→ 两个集合恒不相交，永不并发。
// 合法起点上限 54（m55-59/5 跨度 < 步长会被 Zabbix 拒绝：incorrect syntax near "/5"）。
const PHASE_STEP = 5;
const PHASE_MAX = 54;
const phaseStart = (p) => (PHASE_STEP * (((p % 11) + 11) % 11));   // 0,5,10,…,50
const phaseDelay = (p, off = 0) => {
  const s = Math.min(PHASE_MAX, phaseStart(p) + off);
  return `0;m${s}-59/${PHASE_STEP}`;
};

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
      else out[k] = true;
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
    hostids: [hid],
    output: ['itemid', 'key_', 'name', 'type', 'delay', 'timeout', 'lastvalue', 'lastclock', 'state', 'error'],
    search: { key_: keyword }
  }, { timeout: 60000 });
  return Array.isArray(r) ? r : Object.values(r);
}

async function removeFor(hid) {
  const removed = [];
  for (const kw of ['ssh.run', 'telnet.run', 'net-collect.sh', 'system.cpu.util', 'vm.memory.util']) {
    for (const it of await itemsOf(hid, kw)) {
      const isMaster = /^(ssh\.run|telnet\.run|net-collect\.sh)\[/.test(it.key_);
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
  if (!pass) throw new Error('缺少登录口令：请用 --pass 指定或设置环境变量 SSH_PASS');
  const proto = opt.proto || 'ssh';
  const vendor = VENDORS[opt.vendor] ? opt.vendor : 'h3c520';
  const v = VENDORS[vendor];
  const phase = opt.phase !== undefined ? Number(opt.phase) : (Number(hid) % 11);
  const port = opt.port || (proto === 'telnet' ? 23 : 22);

  await removeFor(hid);

  // 同一台设备的两个项必须落在不同的 mod 5 余数上，否则设备侧会话数受限会互相顶掉。
  // 部分老设备（如 10836 酒泉分公司机关、10827 瓜州输油站）最多只允许 1~2 个并发 SSH 会话。
  //   常规：CPU 余数 0 / MEM 余数 1（起点相差 1 分钟，集合恒不相交）
  //   tight：间隔加密到 2 分钟，CPU 偶数分 / MEM 奇数分（同样恒不相交，且采集更密）
  const tight = !!opt.tight;
  const cpuDelay = tight ? '0;m0-59/2' : phaseDelay(phase, 0);
  const memDelay = tight ? '0;m1-59/2' : phaseDelay(phase, 1);

  const masterKey = {};

  if (proto === 'ext') {
    // external check：key 里用字面量参数（不能用宏——item 的 key_ 存的是未展开的宏，
    // calculated item 的 last(//<key>) 就匹配不上），因此桥接也用同样的字面量 key。
    const extRe = EXT_RE[vendor];
    const mkExt = async (kind, cmd, re, delay) => {
      const key = `net-collect.sh[${ip},${port},ssh,${user},${pass},"${cmd}","${re}"]`;
      const r = await z.call('item.create', {
        hostid: Number(hid), name: `Ext ${kind}`, key_: key, type: 10,
        params: '', delay, timeout: '60s', value_type: 0, units: '%', status: 0
      }, { timeout: 60000 });
      masterKey[kind] = key;
      return r.itemids[0];
    };
    const cpuId = await mkExt('cpu', v.cpuCmd, extRe.cpu, cpuDelay);
    const memId = await mkExt('mem', v.memCmd, extRe.mem, memDelay);
    masterKey.cpuId = cpuId; masterKey.memId = memId;
  } else {
    const type = proto === 'telnet' ? 14 : 13;
    const ensureMaster = async (kind, cmd, re, delay) => {
      const key = keyOf(kind, ip, proto);
      const r = await z.call('item.create', {
        hostid: Number(hid), name: `${proto === 'telnet' ? 'Telnet' : 'SSH'} ${kind}`,
        key_: key, type, authtype: 0,
        username: user, password: pass, params: cmd,
        interfaceid, value_type: 0, units: '%', delay, timeout: '60s', status: 0
      }, { timeout: 60000 });
      const itemid = r.itemids[0];
      await z.call('item.update', {
        itemid: Number(itemid),
        preprocessing: [{ type: 5, params: re + '\n' + '\\1', error_handler: 0 }]
      }, { timeout: 60000 });
      masterKey[kind] = key;
      return itemid;
    };
    const cpuId = await ensureMaster('cpu', v.cpuCmd, v.cpuRe, cpuDelay);
    const memId = await ensureMaster('mem', v.memCmd, v.memRe, memDelay);
    masterKey.cpuId = cpuId; masterKey.memId = memId;
  }

  const mkBridge = async (key, name, expr) => {
    const r = await z.call('item.create', {
      hostid: Number(hid), name, key_: key, type: 15, params: expr,
      value_type: 0, units: '%', delay: '1m', status: 0
    }, { timeout: 60000 });
    return r.itemids[0];
  };
  const cCpu = await mkBridge('system.cpu.util', 'CPU 使用率', `last(//${masterKey.cpu})`);
  const cMem = await mkBridge('vm.memory.util', '内存使用率',
    v.memInvert ? `100 - last(//${masterKey.mem})` : `last(//${masterKey.mem})`);

  console.log(`✅ ${hid} ${host.name} (${ip})  通道=${proto} 方言=${vendor}`);
  console.log(`   master cpu=${masterKey.cpuId} mem=${masterKey.memId}   bridge system.cpu.util=${cCpu} vm.memory.util=${cMem}`);
  console.log(`   相位: cpu=${cpuDelay}  mem=${memDelay}   bridge=1m`);
  return { hid, host, ip, proto, vendor };
}

async function list() {
  const hosts = await z.call('host.get', { output: ['hostid', 'host', 'name'] }, { timeout: 60000 });
  const arr = Array.isArray(hosts) ? hosts : Object.values(hosts);
  let n = 0;
  for (const h of arr) {
    const bridges = await itemsOf(h.hostid, 'util');
    const mine = bridges.filter(i => /^(system\.cpu\.util|vm\.memory\.util)$/.test(i.key_) && String(i.type) === '15');
    if (!mine.length) continue;
    n++;
    const masters = [
      ...await itemsOf(h.hostid, 'ssh.run'),
      ...await itemsOf(h.hostid, 'telnet.run'),
      ...await itemsOf(h.hostid, 'net-collect.sh')
    ];
    console.log(`\n${h.hostid} ${h.name}`);
    for (const it of masters.sort((a, b) => Number(a.itemid) - Number(b.itemid))) {
      const st = String(it.state) === '0' ? 'ok ' : 'ERR';
      console.log(`  [m] ${it.itemid} ${st} val=${JSON.stringify(it.lastvalue)} delay=${it.delay} timeout=${it.timeout}`);
      if (it.error) console.log(`        ${String(it.error).slice(0, 160)}`);
    }
    for (const it of mine) {
      const st = String(it.state) === '0' ? 'ok ' : 'ERR';
      console.log(`  [b] ${it.key_} ${it.itemid} ${st} val=${JSON.stringify(it.lastvalue)}`);
      if (it.error) console.log(`        ${String(it.error).slice(0, 160)}`);
    }
  }
  console.log(`\n共 ${n} 台已配置采集`);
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
      const cpu = mine.find(i => i.key_ === 'system.cpu.util');
      const mem = mine.find(i => i.key_ === 'vm.memory.util');
      console.log(`✅ ${h.hostid} ${h.name}  cpu=${cpu ? cpu.lastvalue : '?'}%  mem=${mem ? mem.lastvalue : '?'}%`);
    }
  }
  console.log(`\n正常 ${okc} 台，异常 ${bad} 台`);
}

(async () => {
  const opt = parseArgs(process.argv.slice(2));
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
