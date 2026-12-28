'use strict';
/**
 * 通用「命令行参数采集」模板 —— 单元测试。
 *
 * 背景：15 台网络设备（H3C 11 / 锐捷 ROS 3 / FutureMatrix 1）的 SNMP 接口是通的，
 * 但设备侧不提供 CPU/内存 MIB → CPU/内存改用 SSH / Telnet / 外部脚本采集。
 * 这些差异（连接信息 / 命令 / 解析 / 数值语义 / 调度）全部下沉为**用户宏**，
 * 落进 3 个 Zabbix 模板，设备只关联模板 + 覆盖自己的宏。
 *
 * 覆盖重点（都是生产实测踩过的坑）：
 *   1. **两条通道的解析语义不同** —— SSH/Telnet 是单段 REGSUB（RE），
 *      外部脚本是双段 ERE（ERE）。共用一个宏 → 脚本 grep 不到 → ZBX_NOTSUPPORTED。
 *   2. **桥接公式必须写「宏形式」的 master key**，且不能以宏开头。
 *   3. **数值换算用「系数 × 值 + 偏移」**（直取 1/0，取反 -1/100）。
 *   4. **external 的命令要 %0A 转义**（key 里不能有换行）。
 *   5. delay/timeout 一律主机级（主机级宏覆盖模板级宏）。
 *
 * 运行：node test/cli-template.test.js
 */

const cli = require('../lib/cli-template');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言为 false');
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
function eq(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label || ''} 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function includes(haystack, needle, label) {
  if (!String(haystack).includes(needle)) {
    throw new Error(`${label || ''} 期望包含 ${JSON.stringify(needle)}，实际 ${JSON.stringify(haystack)}`);
  }
}
function macroOf(list, name) {
  const hit = list.find((m) => m.macro === name);
  return hit ? hit.value : undefined;
}

console.log('\n[cli-template] 通用参数采集模板');

/* ---------------- 宏契约 ---------------- */
check('宏表齐全（连接/命令/解析/语义/异常/调度）', () => {
  const names = Object.keys(cli.TEMPLATE_MACROS);
  const required = [
    '{$CLI.HOST}', '{$CLI.PORT}', '{$CLI.USER}', '{$CLI.PASS}', '{$CLI.PROTO}', '{$CLI.SSH.OPTS}',
    '{$CLI.CPU.CMD}', '{$CLI.MEM.CMD}',
    '{$CLI.CPU.RE}', '{$CLI.MEM.RE}', '{$CLI.CPU.OUT}', '{$CLI.MEM.OUT}',
    '{$CLI.CPU.ERE}', '{$CLI.MEM.ERE}',
    '{$CLI.CPU.COEF}', '{$CLI.CPU.OFFSET}', '{$CLI.MEM.COEF}', '{$CLI.MEM.OFFSET}',
    '{$CLI.CPU.DEFAULT}', '{$CLI.MEM.DEFAULT}',
    '{$CLI.CPU.DELAY}', '{$CLI.MEM.DELAY}', '{$CLI.BRIDGE.DELAY}', '{$CLI.TIMEOUT}'
  ];
  for (const n of required) {
    if (!names.includes(n)) throw new Error(`缺宏 ${n}`);
  }
});
check('RE（REGSUB 单段）与 ERE（外部脚本双段）是**两个不同的宏**', () => {
  eq(cli.TEMPLATE_MACROS['{$CLI.CPU.RE}'].value, '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*');
  eq(cli.TEMPLATE_MACROS['{$CLI.CPU.OUT}'].value, '\\1');
  // ERE 必须是双段：行匹配 | 数字提取
  includes(cli.TEMPLATE_MACROS['{$CLI.CPU.ERE}'].value, '|');
  includes(cli.TEMPLATE_MACROS['{$CLI.MEM.ERE}'].value, '|');
  if (cli.TEMPLATE_MACROS['{$CLI.CPU.RE}'].value === cli.TEMPLATE_MACROS['{$CLI.CPU.ERE}'].value) {
    throw new Error('RE 与 ERE 的默认值不应相同');
  }
});
check('MACRO_GROUPS 把两类解析宏分成两组', () => {
  const parse = cli.MACRO_GROUPS.find((g) => g.key === 'parse');
  const parseExt = cli.MACRO_GROUPS.find((g) => g.key === 'parse-ext');
  eq(parse.macros.includes('{$CLI.CPU.RE}'), true);
  eq(parseExt.macros.includes('{$CLI.CPU.ERE}'), true);
});

/* ---------------- 通道 key ---------------- */
check('SSH master key 用宏形式（生产实测必须逐字一致）', () => {
  eq(cli.masterKeyOf('ssh', 'cpu'),
    'ssh.run[cpu,{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"]');
});
check('Telnet master key 用宏形式', () => {
  eq(cli.masterKeyOf('telnet', 'mem'), 'telnet.run[mem,{$CLI.HOST},{$CLI.PORT}]');
});
check('External master key 引用 **ERE** 宏（不是 RE）', () => {
  const k = cli.masterKeyOf('external', 'cpu');
  includes(k, '"{$CLI.CPU.ERE}"');
  if (k.includes('{$CLI.CPU.RE}')) throw new Error('external 不该用 RE 宏');
  includes(k, 'net-collect.sh[');
  eq(k.indexOf('net-collect.sh['), 0, '脚本名首段必须字面量');
});
check('External key 里没有换行', () => {
  for (const kind of ['cpu', 'mem']) {
    if (/[\r\n]/.test(cli.masterKeyOf('external', kind))) throw new Error('key 含换行');
  }
});

/* ---------------- 桥接公式 ---------------- */
check('直取场景公式也是仿射式（模板多机共享，不能按主机改公式形态）', () => {
  const k = cli.masterKeyOf('ssh', 'cpu');
  eq(cli.buildBridgeFormula('ssh', 'cpu', k),
    `{$CLI.CPU.COEF} * last(//${k}) + {$CLI.CPU.OFFSET}`);
});
check('公式里不能出现「宏 + 表达式」的拼接（Zabbix 报 incorrect expression）', () => {
  const k = cli.masterKeyOf('ssh', 'mem');
  const f = cli.buildBridgeFormula('ssh', 'mem', k, { coef: '-1', offset: '100' });
  if (/^\{\$[^}]+\}\s*last\(/.test(f)) throw new Error('非法形态：宏 + last(...)');
  // 仿射式里宏后面必须跟运算符，不是函数调用
  includes(f, '{$CLI.MEM.COEF} * last(//');
});
check('取反语义由主机级 coef/offset 表达（公式本身不变）', () => {
  const k = cli.masterKeyOf('ssh', 'mem');
  const f1 = cli.buildBridgeFormula('ssh', 'mem', k, { coef: '1', offset: '0' });
  const f2 = cli.buildBridgeFormula('ssh', 'mem', k, { coef: '-1', offset: '100' });
  eq(f1, f2, '公式不随主机变化（换算语义在主机级宏里）');
  eq(f2, `{$CLI.MEM.COEF} * last(//${k}) + {$CLI.MEM.OFFSET}`);
});
check('取反场景用「系数 × 值 + 偏移」，且不是「单个宏 + 表达式」的非法形态', () => {
  const k = cli.masterKeyOf('ssh', 'mem');
  const f = cli.buildBridgeFormula('ssh', 'mem', k, { coef: '-1', offset: '100' });
  eq(f, `{$CLI.MEM.COEF} * last(//${k}) + {$CLI.MEM.OFFSET}`);
  // Zabbix 的限制：公式不能是「宏 + 表达式」这种拼接（"incorrect expression starting from"）
  //   非法：{$CLI.MEM.PREFIX}last(//x)
  //   合法：{$CLI.MEM.COEF} * last(//x) + {$CLI.MEM.OFFSET}
  if (/^\{\$[^}]+\}\s*last\(/.test(f)) throw new Error('公式不能是「宏 + last(...)」的拼接形态');
});
check('桥接公式里的 key 与 master key 逐字一致（含宏形式）', () => {
  const k = cli.masterKeyOf('external', 'mem');
  const f = cli.buildBridgeFormula('external', 'mem', k);
  includes(f, `last(//${k})`);
});

/* ---------------- 主机级宏生成 ---------------- */
check('SSH / Comware 5.20：只写连接信息 + 调度，命令与正则用模板默认', () => {
  const m = cli.buildHostMacros({
    channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'gsgs@2026',
    delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' }
  }, '171.12.112.254');
  eq(macroOf(m, '{$CLI.HOST}'), '171.12.112.254');
  eq(macroOf(m, '{$CLI.USER}'), 'gsgs');
  eq(macroOf(m, '{$CLI.PASS}'), 'gsgs@2026');
  eq(macroOf(m, '{$CLI.CPU.DELAY}'), '0;m5-59/5');
  eq(macroOf(m, '{$CLI.MEM.DELAY}'), '0;m6-59/5');
  eq(macroOf(m, '{$CLI.TIMEOUT}'), '60s');
  // 与模板默认一致的不写（模板承担通用默认）
  eq(macroOf(m, '{$CLI.CPU.CMD}'), undefined);
  eq(macroOf(m, '{$CLI.CPU.RE}'), undefined);
  eq(macroOf(m, '{$CLI.CPU.ERE}'), undefined, 'SSH 通道不该写 ERE');
});
check('Comware 7.x：内存语义用系数/偏移表达取反（100 - x）', () => {
  const m = cli.buildHostMacros({
    channel: 'ssh', vendor: 'h3c7x', user: 'gsgs', pass: 'x',
    delay: { cpu: '0;m35-59/5', mem: '0;m36-59/5' }
  }, '171.12.92.254');
  eq(macroOf(m, '{$CLI.MEM.COEF}'), '-1');
  eq(macroOf(m, '{$CLI.MEM.OFFSET}'), '100');
  eq(macroOf(m, '{$CLI.MEM.CMD}'), 'display memory | include Mem:');
  eq(macroOf(m, '{$CLI.MEM.RE}'), 'Mem:[^\\r\\n]*?([\\d.]+)%');
});
check('Telnet：端口覆盖为 23', () => {
  const m = cli.buildHostMacros({
    channel: 'telnet', vendor: 'ros', user: 'raisecom', pass: 'raisecom', port: '23',
    delay: { cpu: '0;m0-59/5', mem: '0;m1-59/5' }
  }, '171.12.3.254');
  eq(macroOf(m, '{$CLI.PORT}'), '23');
});
check('External：写 ERE 宏 + 协议宏，且命令做了 %0A 转义', () => {
  const m = cli.buildHostMacros({
    channel: 'external', vendor: 'vrp', user: 'gsgs', pass: 'gsgs@2026',
    delay: { cpu: '0;m40-59/5', mem: '0;m41-59/5' }
  }, '171.12.31.254');
  includes(macroOf(m, '{$CLI.CPU.ERE}'), '|');
  eq(macroOf(m, '{$CLI.MEM.ERE}'), 'Memory Using Percentage Is:[ ]*[0-9]+%|Is:[ ]*[0-9]+');
  eq(macroOf(m, '{$CLI.CPU.RE}'), undefined, 'external 不该写 RE 宏');
  // 命令不得含真换行（key 里不能有换行）
  for (const mm of m) {
    if (/[\r\n]/.test(String(mm.value))) throw new Error(`${mm.macro} 的值含换行`);
  }
});
check('External：PROTO 宏必须主机级写（平台标注靠它解析协议）', () => {
  // 即使值与模板默认相同（ssh），也必须出现在主机级宏里
  const m = cli.buildHostMacros({
    channel: 'external', vendor: 'vrp', user: 'gsgs', pass: 'gsgs@2026',
    delay: { cpu: '0;m40-59/5', mem: '0;m41-59/5' }
  }, '171.12.31.254');
  eq(macroOf(m, '{$CLI.PROTO}'), 'ssh');
  // 显式指定 telnet 时也写
  const m2 = cli.buildHostMacros({
    channel: 'external', vendor: 'vrp', user: 'gsgs', pass: 'gsgs@2026', proto: 'telnet',
    delay: { cpu: '0;m40-59/5', mem: '0;m41-59/5' }
  }, '171.12.31.254');
  eq(macroOf(m2, '{$CLI.PROTO}'), 'telnet');
  // 非 external 通道不写
  const m3 = cli.buildHostMacros({
    channel: 'ssh', vendor: 'h3c520', user: 'gsgs', pass: 'x',
    delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' }
  }, '1.1.1.1');
  eq(macroOf(m3, '{$CLI.PROTO}'), undefined);
});
check('多行命令（锐捷 ROS）在 external 通道被转成 %0A', () => {
  const v = cli.VENDORS.ros;
  includes(v.cpuCmd, '\n');
  // buildHostMacros 对 external 通道会转义
  const m = cli.buildHostMacros({
    channel: 'external', vendor: 'ros', user: 'u', pass: 'p',
    delay: { cpu: '0;m0-59/5', mem: '0;m1-59/5' }
  }, '1.1.1.1');
  const cmd = macroOf(m, '{$CLI.CPU.CMD}') || '';
  if (cmd.includes('\n')) throw new Error('external 命令未转义');
});
check('delay/timeout/bridge.delay 一律主机级（Zabbix 只认主机级宏生效）', () => {
  const m = cli.buildHostMacros({
    channel: 'ssh', vendor: 'h3c520', user: 'u', pass: 'p',
    delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' }
  }, '1.1.1.1');
  for (const n of ['{$CLI.CPU.DELAY}', '{$CLI.MEM.DELAY}', '{$CLI.TIMEOUT}', '{$CLI.BRIDGE.DELAY}']) {
    eq(macroOf(m, n) !== undefined, true, `${n} 必须是主机级宏`);
  }
});
check('相位：CPU 与 MEM 必须落在不同 mod 5 余数', () => {
  for (const v of Object.keys(cli.VENDORS)) {
    const m = cli.buildHostMacros({
      channel: 'ssh', vendor: v, user: 'u', pass: 'p',
      delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' }
    }, '1.1.1.1');
    const cpu = String(macroOf(m, '{$CLI.CPU.DELAY}') || '');
    const mem = String(macroOf(m, '{$CLI.MEM.DELAY}') || '');
    const c = /m(\d+)-/.exec(cpu);
    const mm = /m(\d+)-/.exec(mem);
    if (!c || !mm) throw new Error(`${v} delay 格式异常`);
    if (Number(c[1]) % 5 === Number(mm[1]) % 5) {
      throw new Error(`${v} CPU/MEM 同余数（会并发顶掉）`);
    }
  }
});
check('相位起点必须 ≤ 54（m55-59/5 是非法语法）', () => {
  for (const v of Object.keys(cli.VENDORS)) {
    const m = cli.buildHostMacros({
      channel: 'ssh', vendor: v, user: 'u', pass: 'p',
      delay: { cpu: '0;m5-59/5', mem: '0;m6-59/5' }
    }, '1.1.1.1');
    for (const n of ['{$CLI.CPU.DELAY}', '{$CLI.MEM.DELAY}']) {
      const s = String(macroOf(m, n) || '');
      const mm = /m(\d+)-/.exec(s);
      if (mm && Number(mm[1]) > 54) throw new Error(`${n} 起点非法：${s}`);
    }
  }
});
check('未知厂商 / 未知通道会明确报错', () => {
  let threw = false;
  try { cli.buildHostMacros({ channel: 'ssh', vendor: 'nope', user: 'u', pass: 'p' }, '1.1.1.1'); }
  catch (e) { threw = /未知厂商/.test(e.message); }
  eq(threw, true, '未知厂商应报错');

  threw = false;
  try { cli.buildHostMacros({ channel: 'smtp', vendor: 'h3c520', user: 'u', pass: 'p' }, '1.1.1.1'); }
  catch (e) { threw = /未知采集通道/.test(e.message); }
  eq(threw, true, '未知通道应报错');
});

/* ---------------- 模板元数据 ---------------- */
check('三个模板的技术名与展示名', () => {
  eq(cli.TEMPLATE_KEYS.ssh, 'CLI_PARAM_TPL_SSH');
  eq(cli.TEMPLATE_KEYS.telnet, 'CLI_PARAM_TPL_TELNET');
  eq(cli.TEMPLATE_KEYS.external, 'CLI_PARAM_TPL_EXTERNAL');
  eq(cli.TEMPLATE_NAMES.ssh, 'CLI 参数采集（SSH）');
  eq(cli.TEMPLATE_NAMES.telnet, 'CLI 参数采集（Telnet）');
  eq(cli.TEMPLATE_NAMES.external, 'CLI 参数采集（外部脚本）');
});
check('契约 key 与平台 lib/host-metrics.js 一致', () => {
  eq(cli.CONTRACT_KEYS.cpu, 'system.cpu.util');
  eq(cli.CONTRACT_KEYS.mem, 'vm.memory.util');
});
check('SSH_OPTS 带老 Comware 需要的算法协商选项', () => {
  includes(cli.SSH_OPTS, 'diffie-hellman-group14-sha1');
  includes(cli.SSH_OPTS, 'HostkeyAlgorithms=ssh-rsa');
});

/* ---------------- CLI 接口采集（Telnet 主项 + 依赖型 LLD + JS 预处理） ---------------- */
// 真实设备（Raisecom Gazelle S3028i，成县输油站 10808）`show interface` 的节选
const RAISECOM_SHOW_IF = [
  'GYDS-CXSYZ-SW1#show interface',
  '    gigaethernet1/1/5 is UP, administrative status is UP',
  '    Description is "to_OSN7500-37/1-GSGS&XC" ',
  '    Hardware is gigaethernet, MAC address is 4CB9.1100.AFA0',
  '    Switch Port, JUMBOFRAME 10240 bytes ',
  '    MAU Type is 1000BASE-T, duplex auto(full), speed auto(100M) ',
  '    Block Vlan: none ',
  '    Flow-control Rcv/Snd:off/off',
  '    MDI Admin auto, Oper normal',
  '    EEE is disabled',
  '    TPID is 8100',
  '    Up-start: 1970-01-01,08:00:39.472',
  '    Up-sustained : 00y09m07d13h41m18s186ms',
  '    last 300 sec input rate 25846271 bits/sec,2849 packets/sec',
  '    last 300 sec output rate 6022146 bits/sec,2004 packets/sec',
  '    input(swc):17957855081 bytes,4398623 unicast,93805162 multicast,49535776 broadcast,0 drop,0 errors',
  '    input(hwc):25801694488495 bytes,2287250107 unicast,179449598 multicast,174171993 broadcast,0 pause',
  '               0 drop,0 crcerr,0 undersize,0 oversize,0 fragments,0 jabbers,0 collisions',
  '    output(swc):0 bytes,0 unicast,0 multicast,0 broadcast,0 drop,0 errors',
  '    output(hwc):10411930788488 bytes,1558238262 unicast,74493450 multicast,88000771 broadcast,5158 pause',
  '                0 error,2989564 discard,0 abort,0 deferred,0 collisions,0 nocarrier,0 macerr',
  '',
  '    gigaethernet1/1/6 is DOWN, administrative status is UP',
  '    Hardware is gigaethernet, MAC address is 4CB9.1100.AFA0',
  '    MAU Type is 1000BASE-T, duplex auto(---), speed auto(---) ',
  '    last 300 sec input rate 0 bits/sec,0 packets/sec',
  '    last 300 sec output rate 0 bits/sec,0 packets/sec',
  '    input(hwc):0 bytes,0 unicast,0 multicast,0 broadcast,0 pause',
  '               0 drop,0 crcerr,0 undersize,0 oversize,0 fragments,0 jabbers,0 collisions',
  '    output(hwc):0 bytes,0 unicast,0 multicast,0 broadcast,0 pause',
  '                0 error,0 discard,0 abort,0 deferred,0 collisions,0 nocarrier,0 macerr',
  '',
  '    tengigabitethernet1/1/25 is DOWN, administrative status is UP',
  '    Hardware is tengigabitethernet, MAC address is 4CB9.1100.AFA0',
  '    MAU Type is unknown, duplex full(---), speed 10000(---) ',
  '    last 300 sec input rate 0 bits/sec,0 packets/sec',
  '    last 300 sec output rate 0 bits/sec,0 packets/sec',
  '    input(hwc):0 bytes,0 unicast,0 multicast,0 broadcast,0 pause',
  '               0 drop,0 crcerr,0 undersize,0 oversize,0 fragments,0 jabbers,0 collisions',
  '    output(hwc):0 bytes,0 unicast,0 multicast,0 broadcast,0 pause',
  '                0 error,0 discard,0 abort,0 deferred,0 collisions,0 nocarrier,0 macerr',
  '',
  '    vlan1 is UP, administrative status is UP',
  '    Hardware is vlan-interface, MAC address is 4CB9.1100.AFA0',
  '    MTU 1500 bytes',
  ''
].join('\n');

function runJs(js, value) {
  // eslint-disable-next-line no-new-func
  return new Function('value', js)(value);
}

check('接口采集宏齐全（{$CLI.IF.CMD} / {$CLI.IF.DELAY}）', () => {
  includes(cli.TEMPLATE_MACROS['{$CLI.IF.CMD}'].value, 'show interface');
  includes(cli.TEMPLATE_MACROS['{$CLI.IF.CMD}'].value, 'terminal page-break disable');
  eq(cli.TEMPLATE_MACROS['{$CLI.IF.DELAY}'].value, '3m');
  eq(cli.CLI_IF_MASTER_KEY, 'telnet.run[ifaces,{$CLI.HOST},{$CLI.PORT}]');
  eq(cli.CLI_IF_LLD_KEY, 'net.if.cli.discovery');
});
check('接口原型 9 个，key/name 与 SNMP 模板同构（平台 host-detail 零改动识别）', () => {
  const keys = cli.CLI_IF_PROTOS.map((p) => p.key);
  eq(keys.length, 9);
  const required = [
    'net.if.in[ifHCInOctets.{#SNMPINDEX}]',
    'net.if.out[ifHCOutOctets.{#SNMPINDEX}]',
    'net.if.status[ifOperStatus.{#SNMPINDEX}]',
    'net.if.speed[ifHighSpeed.{#SNMPINDEX}]',
    'net.if.duplex[dot3StatsDuplexStatus.{#SNMPINDEX}]',
    'net.if.in.errors[ifInErrors.{#SNMPINDEX}]',
    'net.if.out.errors[ifOutErrors.{#SNMPINDEX}]',
    'net.if.in.discards[ifInDiscards.{#SNMPINDEX}]',
    'net.if.out.discards[ifOutDiscards.{#SNMPINDEX}]'
  ];
  for (const k of required) {
    if (!keys.includes(k)) throw new Error(`缺原型 ${k}`);
  }
  for (const p of cli.CLI_IF_PROTOS) {
    includes(p.name, 'Interface {#IFNAME}({#IFALIAS}):');
  }
});
check('LLD JavaScript：解析 show interface → 只保留物理口，字段完整', () => {
  const list = JSON.parse(runJs(cli.cliInterfaceLldJs(), RAISECOM_SHOW_IF));
  eq(list.length, 3, 'VLAN 接口不应进表');
  eq(list.map((x) => x['{#IFNAME}']).join(','),
    'gigaethernet1/1/5,gigaethernet1/1/6,tengigabitethernet1/1/25');
  eq(list.map((x) => x['{#SNMPINDEX}']).join(','), '1,2,3', '顺序号连续');
  const up = list[0];
  eq(up['{#IFALIAS}'], 'to_OSN7500-37/1-GSGS&XC');
  eq(up['{#IFSTATUS}'], '1');
  eq(up['{#IFSPEED}'], '100000000');
  eq(up['{#IFDUPLEX}'], '2');
  eq(up['{#IFIN}'], '25846271');
  eq(up['{#IFOUT}'], '6022146');
  eq(up['{#IFOUTDISC}'], '2989564');
  const down = list[1];
  eq(down['{#IFSTATUS}'], '2');
  eq(down['{#IFSPEED}'], '0', 'down 且协商 --- → 0');
  eq(down['{#IFDUPLEX}'], '3', 'down 且 --- → 未知，不臆测');
  eq(down['{#IFALIAS}'], '');
  const tge = list[2];
  eq(tge['{#IFSPEED}'], '10000000000', '10000(---) 回落到配置速率 10G');
  eq(tge['{#IFDUPLEX}'], '3');
});
check('接口原型 JavaScript：按 {#IFNAME} 取单字段（值/语义与 SNMP 一致）', () => {
  const pick = (kind, ifname) => runJs(cli.cliInterfaceProtoJs(kind).replace('{#IFNAME}', ifname), RAISECOM_SHOW_IF);
  eq(pick('inbps', 'gigaethernet1/1/5'), 25846271);
  eq(pick('outbps', 'gigaethernet1/1/5'), 6022146);
  eq(pick('speed', 'gigaethernet1/1/5'), 100000000);
  eq(pick('duplex', 'gigaethernet1/1/5'), 2);
  eq(pick('status', 'gigaethernet1/1/5'), 1);
  eq(pick('outdisc', 'gigaethernet1/1/5'), 2989564);
  eq(pick('status', 'gigaethernet1/1/6'), 2);
  eq(pick('duplex', 'gigaethernet1/1/6'), 3);
  eq(pick('speed', 'tengigabitethernet1/1/25'), 10000000000);
  eq(pick('status', 'not-exist-if'), 0, '接口不存在返回 0（状态解码为未知）');
});
check('接口采集主项定义：Telnet type=14、文本、history 仅 1h', () => {
  const m = cli.interfaceMasterSpec();
  eq(m.type, 14);
  eq(m.value_type, 4);
  eq(m.key_, 'telnet.run[ifaces,{$CLI.HOST},{$CLI.PORT}]');
  eq(m.params, '{$CLI.IF.CMD}');
  eq(m.delay, '{$CLI.IF.DELAY}');
  eq(m.history, '1h');
  eq(m.trends, '0');
});

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) process.exit(1);
