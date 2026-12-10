#!/usr/bin/env node
'use strict';

/**
 * 通用「命令行参数采集」模板 —— 部署与迁移工具。
 *
 * 【它做什么】
 *
 * 把「原先无法通过 SNMP 获取、现改为通过 SSH/Telnet 获取」的参数采集逻辑，
 * 抽象成 **Zabbix 通用模板**，放进平台的「模板」列表，供相关设备统一引用。
 *
 *   模板 A：CLI 参数采集（SSH）        → 11 台 H3C
 *   模板 B：CLI 参数采集（Telnet）     →  3 台锐捷 ROS
 *   模板 C：CLI 参数采集（外部脚本）   →  1 台 FutureMatrix
 *
 * 每个模板含 4 个监控项：CPU/内存两条 master + 两条契约桥接项
 * （契约 key = system.cpu.util / vm.memory.util，平台 lib/host-metrics.js 只认这两个）。
 *
 * 差异（连接信息 / 命令 / 解析 / 数值语义 / 调度）全部下沉为**用户宏**，
 * 模板描述「怎么做」，主机只表达「我是什么」→ 加设备不���改代码，
 * 换厂商只加一行方言。
 *
 * 【实现边界】
 *
 * 本文件只做「编排 + 设备画像」，**所有模板与宏的定义都在 lib/cli-template.js**
 * （平台侧唯一事实源）。改模板行为请改 lib/cli-template.js。
 *
 * 【用法】
 *
 *   node deploy/cli-template.js --plan                 查看 15 台设备的迁移计划
 *   node deploy/cli-template.js --apply                落地模板 + 迁移全部设备
 *   node deploy/cli-template.js --apply --host 10836   只迁移指定设备
 *   node deploy/cli-template.js --verify                校验模板与设备引用情况
 *   node deploy/cli-template.js --rollback             解除模板关联（回退）
 *
 * 【依赖】
 *
 * 放进平台容器执行（需要容器内的 /app/lib/zabbix.js）：
 *   docker cp deploy/cli-template.js jiankong-platform:/app/ &&
 *   docker cp lib/cli-template.js jiankong-platform:/app/lib/ &&
 *   docker exec jiankong-platform node /app/cli-template.js --apply
 */

// 兼容两种运行位置：
//   容器内   /app/lib/cli-template.js
//   源码目录 ../lib/cli-template.js（直接 node deploy/cli-template.js）
const cli = require(process.env.CLI_TEMPLATE_LIB
  || (require('fs').existsSync('/app/lib/cli-template.js')
    ? '/app/lib/cli-template.js'
    : require('path').join(__dirname, '..', 'lib', 'cli-template.js')));
const zabbix = require(process.env.CLI_TEMPLATE_LIB
  ? require('path').join(require('path').dirname(process.env.CLI_TEMPLATE_LIB), 'zabbix.js')
  : require('path').join(__dirname, '..', 'lib', 'zabbix.js'));

/* ────────────────────────────────────────────────────────────────────────────
 * 一、设备画像
 *
 * 每条 = 「用哪个模板 + 覆盖哪些宏」。
 * 主机级宏只需写与模板默认值不同的部分（连接信息除外，必填）。
 *
 * delay 的 cpu / mem 必须落在**不同 mod 5 余数**上：
 * 设备通常只允许 1~2 个并发会话，同分钟并发会让后发起者拿到空输出。
 * ──────────────────────────────────────────────────────────────────────────── */

const DEVICE_PROFILES = [
  // ── H3C Comware 5.20（默认方言，命令/正则与模板一致 → 只需给连接信息）──
  { hostid: '10827', name: '瓜州输油站', channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m0-59/2', mem: '0;m1-59/2' } },
  { hostid: '10828', name: '瓜州压气站', channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m21-59/5', mem: '0;m22-59/5' } },
  { hostid: '10831', name: '红柳压气一站', channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m35-59/5', mem: '0;m36-59/5' } },
  { hostid: '10836', name: '酒泉分公司机关', channel: 'ssh', vendor: 'h3c520raw', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' } },
  { hostid: '10838', name: '酒泉压气站', channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m15-59/5', mem: '0;m16-59/5' } },
  { hostid: '10840', name: '嘉峪关压气站', channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m25-59/5', mem: '0;m26-59/5' } },
  { hostid: '10850', name: '柳园压气站', channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m20-59/5', mem: '0;m21-59/5' } },
  { hostid: '10864', name: '山丹输油站', channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m35-59/5', mem: '0;m36-59/5' } },
  { hostid: '10868', name: '乌兰压气站', channel: 'telnet', vendor: 'ros', user: 'raisecom', pass: 'raisecom', port: '23', delay: { cpu: '0;m0-59/5', mem: '0;m1-59/5' } },
  { hostid: '10872', name: '小川输油站', channel: 'telnet', vendor: 'ros', user: 'raisecom', pass: 'raisecom', port: '23', delay: { cpu: '0;m20-59/5', mem: '0;m21-59/5' } },
  { hostid: '10880', name: '玉门输油站', channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' } },
  { hostid: '10886', name: '张掖输油站', channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m35-59/5', mem: '0;m36-59/5' } },
  { hostid: '10887', name: '张掖压气分输站', channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m40-59/5', mem: '0;m41-59/5' } },
  { hostid: '10820', name: '成县输油站', channel: 'telnet', vendor: 'ros', user: 'raisecom', pass: 'raisecom', port: '23', delay: { cpu: '0;m35-59/5', mem: '0;m36-59/5' } },
  { hostid: '10832', name: '红湾泵站', channel: 'external', vendor: 'vrp', user: 'gsgs', pass: 'gsgs@2026', delay: { cpu: '0;m40-59/5', mem: '0;m41-59/5' } }
];

/* ────────────────────────────────────────────────────────────────────────────
 * 二、工具
 * ──────────────────────────────────────────────────────────────────────────── */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[k] = next; i++; }
    else out[k] = true;
  }
  return out;
}

function pickProfiles(filterHost) {
  if (!filterHost) return DEVICE_PROFILES;
  const f = String(filterHost);
  return DEVICE_PROFILES.filter((p) => p.hostid === f || p.name === f);
}

/**
 * 解析设备在**当前目标实例**上的 hostid。
 *
 * 清单里的 hostid 来自最初部署的那个实例，换实例后 hostid 会变
 * （同一 IP 的 hostid 在不同 Zabbix 里不同）→ 回退到**按名称**查找。
 * 名称在两个实例里一致，可安全作为跨实例的稳定标识。
 *
 * @returns {Promise<{hostid:string, by:string, note:string}>}
 */
async function resolveHostId(profile) {
  let idNote = '';
  // 1) 先按清单里的 hostid 试（同一实例时最直接）
  try {
    const byId = await zabbix.call('host.get', {
      hostids: [profile.hostid],
      output: ['hostid', 'name']
    }, { timeout: 60000 });
    const hit = (Array.isArray(byId) ? byId : Object.values(byId || {}))[0];
    if (hit && String(hit.name) === profile.name) {
      return { hostid: String(hit.hostid), by: 'hostid', note: '' };
    }
    // hostid 存在但指向**别的设备** —— 跨实例时这是常态（同一 IP 的 hostid 不同），
    // 不能拿它当清单里的设备去改，也不能就此中止 → 继续按名称找。
    if (hit) {
      idNote = `清单 hostid ${profile.hostid} 在目标实例上指向别的设备「${hit.name}」，`;
    }
  } catch (err) {
    // 查询失败 → 走名称回退
  }
  // 2) 回退：按名称找（名称是跨实例的稳定标识）
  const byName = await zabbix.call('host.get', {
    filter: { name: profile.name },
    output: ['hostid', 'name']
  }, { timeout: 60000 });
  const list = Array.isArray(byName) ? byName : Object.values(byName || {});
  if (!list.length) {
    throw new Error(`设备不存在：${profile.name}（清单 hostid ${profile.hostid}）—— 未做任何改动`);
  }
  if (list.length > 1) {
    throw new Error(`设备名重复：${profile.name} 匹配到 ${list.length} 台（` +
      list.map((h) => h.hostid).join(',') + `）—— 需人工确认，未做任何改动`);
  }
  return {
    hostid: String(list[0].hostid),
    by: 'name',
    note: `${idNote}按名称匹配到 ${list[0].hostid}`
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * 三、子命令
 * ──────────────────────────────────────────────────────────────────────────── */

async function cmdPlan(filterHost) {
  console.log('═══ 迁移计划 ═══\n');
  const profiles = pickProfiles(filterHost);
  const byChannel = {};
  for (const p of profiles) (byChannel[p.channel] = byChannel[p.channel] || []).push(p);

  for (const [ch, list] of Object.entries(byChannel)) {
    console.log(`【${cli.TEMPLATE_NAMES[ch]}】${list.length} 台`);
    for (const p of list) {
      const v = cli.VENDORS[p.vendor];
      const macros = cli.buildHostMacros(p, '<设备IP>');
      console.log(`  ${p.hostid} ${p.name}`);
      console.log(`     方言=${v.label}  主机级宏 ${macros.length} 个`);
      for (const m of macros) console.log(`       ${m.macro} = ${m.value}`);
    }
    console.log('');
  }
  console.log(`合计 ${profiles.length} 台，涉及模板 ${Object.keys(byChannel).length} 个`);
}

async function cmdApply(filterHost) {
  console.log('═══ 开始落地 ═══\n');
  const profiles = pickProfiles(filterHost);
  if (!profiles.length) throw new Error(`未找到设备 ${filterHost}`);

  // 1) 建 / 更新模板（每个通道一个）
  const tpls = {};
  for (const ch of Object.keys(cli.CHANNELS)) {
    if (!profiles.some((p) => p.channel === ch)) continue;
    console.log(`▶ 模板：${cli.TEMPLATE_NAMES[ch]}`);
    tpls[ch] = await cli.ensureTemplate(ch);
    console.log(`   ${tpls[ch].techName} → templateid = ${tpls[ch].templateid}\n`);
  }

  // 2) 逐台迁移
  console.log('▶ 迁移设备\n');
  const mapping = [];
  const failures = [];
  for (const p of profiles) {
    // 单台失败**不中断整批** —— 一台有问题不该挡住其余设备；
    // 出错的这台不���任何改动，最后统一报告。
    try {
      // 解析目标实例上的 hostid（清单里的 id 来自另一个实例时按名称回退）
      const rid = await resolveHostId(p);
      mapping.push({ name: p.name, from: p.hostid, to: rid.hostid, by: rid.by });
      if (rid.note) console.log(`   ↪ ${rid.note}`);
      const r = await cli.migrateHost(rid.hostid, p, tpls);
      console.log(`  ${r.hostid} ${r.name} (${r.ip})`);
      console.log(`     通道=${r.channel}  删除旧硬编码项 ${r.removed.length} 个  主机级宏 ${r.macros} 个`);
      console.log(`     关联模板 ${cli.TEMPLATE_KEYS[p.channel]}`);
      console.log('');
    } catch (err) {
      failures.push({ name: p.name, from: p.hostid, error: err.message });
      console.log(`  ✗ ${p.name}（清单 hostid ${p.hostid}）失败：${err.message}`);
      console.log('');
    }
  }
  console.log('─── hostid 映射 ───');
  for (const m of mapping) {
    console.log(`  ${m.name}: ${m.from} → ${m.to}（${m.by === 'name' ? '按名称匹配' : '原样'}）`);
  }
  console.log('');

  if (failures.length) {
    console.log('─── 失败清单（这些设备未做任何改动）───');
    for (const f of failures) console.log(`  ✗ ${f.name}（${f.from}）：${f.error}`);
    console.log('');
  }
  console.log(`═══ 落地完成：成功 ${mapping.length} 台，失败 ${failures.length} 台 ═══`);
  console.log('   等待一个采集周期后用 --verify 校验');
}

async function cmdVerify() {
  console.log('═══ 校验 ═══\n');

  // 模板
  console.log('─── 模板 ───');
  for (const ch of Object.keys(cli.CHANNELS)) {
    const tpl = await cli.findTemplate(ch);
    if (!tpl) {
      console.log(`  ${cli.TEMPLATE_NAMES[ch]}：❌ 未创建`);
      continue;
    }
    const items = await cli.zabbix.call('item.get', {
      hostids: [tpl.templateid],
      output: ['itemid', 'key_', 'name', 'type', 'params', 'delay', 'timeout'],
      selectPreprocessing: ['type', 'params', 'error_handler']
    }, { timeout: 60000 });
    console.log(`  ${tpl.host} (${tpl.templateid}) 「${tpl.name}」`);
    for (const i of items || []) {
      console.log(`    t${i.type} ${String(i.key_).slice(0, 96)}`);
      console.log(`        delay=${JSON.stringify(i.delay)} timeout=${JSON.stringify(i.timeout)}`);
      if (i.params) console.log(`        params=${String(i.params).slice(0, 110)}`);
      if (i.preprocessing && i.preprocessing.length) console.log(`        pp=${JSON.stringify(i.preprocessing)}`);
    }
    console.log('');
  }

  // 设备
  console.log('─── 设备引用情况 ───');
  for (const p of DEVICE_PROFILES) {
    const rid = await resolveHostId(p);
    const cfg = await cli.fetchHostCliConfig(rid.hostid);
    if (!cfg) { console.log(`  ${p.name}（${rid.hostid}）主机不存在`); continue; }
    const items = await cli.zabbix.call('item.get', {
      hostids: [rid.hostid],
      output: ['itemid', 'key_', 'type', 'templateid', 'lastvalue', 'state', 'error', 'name']
    }, { timeout: 60000 });
    const contract = items.filter((i) =>
      (i.key_ === cli.CONTRACT_KEYS.cpu || i.key_ === cli.CONTRACT_KEYS.mem) && String(i.type) === '15');
    const legacy = items.filter((i) =>
      String(i.templateid) === '0' && /^(ssh\.run\[|telnet\.run\[|net-collect\.sh\[)/.test(String(i.key_)));

    console.log(`  ${rid.hostid} ${cfg.name}`);
    console.log(`     模板=${cfg.templateName || '❌ 未关联'}  通道=${cfg.channelLabel || '—'}  主机宏 ${Object.keys(cfg.macros).length} 个`);
    console.log(`     契约项 ${contract.length}/2  残留硬编码 ${legacy.length}`);
    for (const c of contract) {
      const ok = String(c.state) === '0' && String(c.lastvalue || '') !== '';
      console.log(`       ${ok ? '✅' : '⚠ '} ${c.key_} = ${JSON.stringify(c.lastvalue)} ${String(c.error || '').slice(0, 90)}`);
    }
  }
}

async function cmdRollback(filterHost) {
  console.log('═══ 回退（解除模板关联）═══\n');
  const profiles = pickProfiles(filterHost);
  for (const p of profiles) {
    const rid = await resolveHostId(p);
    const cfg = await cli.fetchHostCliConfig(rid.hostid);
    if (!cfg || !cfg.templateid) {
      console.log(`  ${p.name}（${rid.hostid}）未关联 CLI 模板，跳过`);
      continue;
    }
    await cli.zabbix.call('host.update', {
      hostid: Number(rid.hostid),
      templates: [{ templateid: Number(cfg.templateid) }]
    }, { timeout: 60000 });
    console.log(`  ${rid.hostid} ${cfg.name} 已解除模板关联 ${cli.TEMPLATE_KEYS[cfg.channel]}`);
  }
  console.log('\n注意：硬编码项已被删除，回退后需重新采集；');
  console.log('     可用 deploy/net-collect-setup.js 或 git 历史恢复逐台硬编码项。');
}

/* ────────────────────────────────────────────────────────────────────────────
 * 四、入口
 * ──────────────────────────────────────────────────────────────────────────── */

(async () => {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.plan) await cmdPlan(opt.host);
  else if (opt.apply) await cmdApply(opt.host);
  else if (opt.verify) await cmdVerify();
  else if (opt.rollback) await cmdRollback(opt.host);
  else {
    console.log('用法：');
    console.log('  node cli-template.js --plan [--host <hostid>]   查看迁移计划');
    console.log('  node cli-template.js --apply [--host <hostid>]  落地模板 + 迁移设备');
    console.log('  node cli-template.js --verify                   校验结果');
    console.log('  node cli-template.js --rollback [--host <id>]    解除模板关联');
  }
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
