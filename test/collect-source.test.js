'use strict';
/**
 * 「参数采集来源」判定测试。
 *
 * 背景：15 台网络设备的 SNMP 接口是通的，但设备侧不提供 CPU/内存 MIB，
 * 它们的 CPU/内存是用 SSH / Telnet 命令行采集的。
 * 界面上「采集方式」显示的仍是 SNMP，所以必须单独标注真实来源。
 *
 * 覆盖的真实数据（2026-12-09 生产实测）：
 *   - 11 台 H3C → type=13 Zabbix SSH agent，key `ssh.run[cpu,<ip>,22,,<opts>]`
 *   - 3 台 锐捷 ROS → type=14 Zabbix Telnet agent，key `telnet.run[cpu,<ip>,23]`
 *   - 1 台 FutureMatrix → type=10 External check，key `net-collect.sh[<ip>,22,ssh,...]`
 *
 * 最容易错的两点（测试重点）：
 *   1. **模板上的 ssh.run 项不能算到设备头上**（Juniper Mx / Hyper-V 模板也有）
 *   2. **External check 的协议在 key 第 3 段**，不能一律当 SSH
 *
 * 运行：node test/collect-source.test.js
 */

const {
  buildIndex, channelOfKey, externalProtocol, resolveExternalProtocol, bridgeKey,
  CLI_ITEM_TYPES, CONTRACT_KEYS, CLI_TEMPLATE_KEYS
} = require('../lib/collect-source');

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

console.log('\n[collect-source] 参数采集来源判定');

/* ---------------- 通道识别 ---------------- */
check('ssh.run 识别为 SSH（Zabbix SSH agent）', () => {
  const s = channelOfKey('ssh.run[cpu,171.12.112.254,22,,"KexAlgorithms=diffie-hellman-group14-sha1"]');
  eq(s.channel, 'ssh');
  eq(s.channelLabel, 'SSH');
  eq(s.via, 'ssh-agent');
});
check('telnet.run 识别为 Telnet（Zabbix Telnet agent）', () => {
  const s = channelOfKey('telnet.run[cpu,171.12.76.254,23]');
  eq(s.channel, 'telnet');
  eq(s.channelLabel, 'Telnet');
  eq(s.via, 'telnet-agent');
});
check('net-collect.sh 按 key 第 3 段取协议 → ssh', () => {
  const s = channelOfKey('net-collect.sh[171.12.31.254,22,ssh,gsgs,gsgs@2026,"display cpu-usage","CPU Usage[ ]+:[ ]+[0-9]+%"]');
  eq(s.channel, 'ssh');
  eq(s.via, 'external-check');
  eq(s.viaLabel, '外部检查脚本（SSH）');
});
check('net-collect.sh 协议为 telnet 时不误判成 SSH', () => {
  const s = channelOfKey('net-collect.sh[171.12.31.254,23,telnet,gsgs,pwd,"show cpu","x"]');
  eq(s.channel, 'telnet');
  eq(s.channelLabel, 'Telnet');
});
check('SNMP / 普通 key 不识别为命令行通道', () => {
  eq(channelOfKey('net.if.in[ifHCInOctets.19]'), null);
  eq(channelOfKey('system.cpu.util'), null);
  eq(channelOfKey(''), null);
});
check('externalProtocol 能从含逗号的完整 key 里取到协议', () => {
  eq(externalProtocol('net-collect.sh[171.12.31.254,22,ssh,gsgs,gsgs@2026,"display memory | include Percentage","M Is:[ ]*[0-9]+%"]'), 'ssh');
  eq(externalProtocol('net-collect.sh[1.2.3.4,23,telnet,u,p,"cmd","re"]'), 'telnet');
  eq(externalProtocol('ssh.run[cpu,1.2.3.4,22]'), '');
});

/* ---------------- 桥接公式解析 ---------------- */
check('bridgeKey 取出 last(//<key>) 里的原始 key', () => {
  eq(bridgeKey('last(//ssh.run[cpu,171.12.112.254,22,,"opts"])'), 'ssh.run[cpu,171.12.112.254,22,,"opts"]');
  eq(bridgeKey('last(//telnet.run[cpu,171.12.76.254,23])'), 'telnet.run[cpu,171.12.76.254,23]');
});
check('bridgeKey 能处理带运算前缀的公式（Comware 7.x 内存取反）', () => {
  // 生产实测：10828/10831/10840/10880/10887 的 vm.memory.util 公式是 100 - last(//...)
  eq(
    bridgeKey('100 - last(//ssh.run[mem,171.12.92.254,22,,"KexAlgorithms=diffie-hellman-group14-sha1"])'),
    'ssh.run[mem,171.12.92.254,22,,"KexAlgorithms=diffie-hellman-group14-sha1"]'
  );
});
check('bridgeKey 对非 last(//..) 形态返回空串', () => {
  eq(bridgeKey(''), '');
  eq(bridgeKey('last(/host/key)'), '');
  eq(bridgeKey('someOther(1)'), '');
});

/* ---------------- 索引构建（核心） ---------------- */
const HOST_IDS = ['10836', '10820', '10832', '10084'];

// 真实数据形态：15 台设备各自 2 个 CLI 项（type 13/14/10），以及 2 个 calculated 契约项
const CLI_ITEMS = [
  // 10836 H3C → SSH
  { hostid: '10836', type: 13, key_: 'ssh.run[cpu,171.12.112.254,22,,"opts"]', name: 'SSH cpu', templateid: '0' },
  { hostid: '10836', type: 13, key_: 'ssh.run[mem,171.12.112.254,22,,"opts"]', name: 'SSH mem', templateid: '0' },
  // 10820 锐捷 ROS → Telnet
  { hostid: '10820', type: 14, key_: 'telnet.run[cpu,171.12.76.254,23]', name: 'Telnet cpu', templateid: '0' },
  { hostid: '10820', type: 14, key_: 'telnet.run[mem,171.12.76.254,23]', name: 'Telnet mem', templateid: '0' },
  // 10832 FutureMatrix → External check（协议 ssh）
  { hostid: '10832', type: 10, key_: 'net-collect.sh[171.12.31.254,22,ssh,gsgs,pwd,"display cpu-usage","re"]', name: 'Ext cpu', templateid: '0' },
  { hostid: '10832', type: 10, key_: 'net-collect.sh[171.12.31.254,22,ssh,gsgs,pwd,"display memory","re"]', name: 'Ext mem', templateid: '0' },
  // 10831 H3C Comware 7.x → SSH（内存契约项带 100 - 取反前缀）
  { hostid: '10831', type: 13, key_: 'ssh.run[cpu,171.12.92.254,22,,"opts"]', name: 'SSH cpu', templateid: '0' },
  { hostid: '10831', type: 13, key_: 'ssh.run[mem,171.12.92.254,22,,"opts"]', name: 'SSH mem', templateid: '0' },
  // 模板上的 ssh.run（Juniper Mx 模板 10667）—— 绝不能算到设备头上
  { hostid: '10667', type: 13, key_: 'ssh.run[JuniperMxBgpOspf,{$IP},{$PORT},,,netconf]', name: 'Juniper Mx BGP', templateid: '0' },
  { hostid: '10786', type: 13, key_: 'ssh.run[hyper-v.get_data,{$ADDR},{$PORT}]', name: 'Hyper-V', templateid: '0' }
];

const CONTRACT_ITEMS = [
  { hostid: '10836', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率', params: 'last(//ssh.run[cpu,171.12.112.254,22,,"opts"])', templateid: '0' },
  { hostid: '10836', type: 15, key_: 'vm.memory.util', name: '内存使用率', params: 'last(//ssh.run[mem,171.12.112.254,22,,"opts"])', templateid: '0' },
  { hostid: '10820', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率', params: 'last(//telnet.run[cpu,171.12.76.254,23])', templateid: '0' },
  { hostid: '10820', type: 15, key_: 'vm.memory.util', name: '内存使用率', params: 'last(//telnet.run[mem,171.12.76.254,23])', templateid: '0' },
  { hostid: '10832', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率', params: 'last(//net-collect.sh[171.12.31.254,22,ssh,gsgs,pwd,"display cpu-usage","re"])', templateid: '0' },
  { hostid: '10832', type: 15, key_: 'vm.memory.util', name: '内存使用率', params: 'last(//net-collect.sh[171.12.31.254,22,ssh,gsgs,pwd,"display memory","re"])', templateid: '0' }
];

const INDEX = buildIndex(CLI_ITEMS, CONTRACT_ITEMS, HOST_IDS);

check('索引只含 3 台有命令行采集的主机（模板与普通设备被排除）', () => {
  eq(INDEX.size, 3);
  eq(INDEX.has('10667'), false, '模板不应出现在索引里');
  eq(INDEX.has('10786'), false, '模板不应出现在索引里');
  eq(INDEX.has('10084'), false, '普通 SNMP 主机不应出现在索引里');
});
check('H3C 设备标为 SSH，指标为 CPU/内存', () => {
  const s = INDEX.get('10836');
  eq(s.channel, 'ssh');
  eq(s.channelLabel, 'SSH');
  eq(s.via, 'ssh-agent');
  eq(s.metricLabel, 'CPU 使用率、内存使用率');
  eq(s.metrics.length, 2);
});
check('锐捷 ROS 设备标为 Telnet', () => {
  const s = INDEX.get('10820');
  eq(s.channel, 'telnet');
  eq(s.channelLabel, 'Telnet');
  eq(s.via, 'telnet-agent');
  eq(s.metricLabel, 'CPU 使用率、内存使用率');
});
check('FutureMatrix 设备标为 SSH（External check 走 ssh 协议）', () => {
  const s = INDEX.get('10832');
  eq(s.channel, 'ssh');
  eq(s.via, 'external-check');
  eq(s.viaLabel, '外部检查脚本（SSH）');
});
check('detail 文本点明哪些参数来自命令行', () => {
  eq(INDEX.get('10836').detail, 'CPU 使用率、内存使用率 由 SSH 命令行采集');
  eq(INDEX.get('10820').detail, 'CPU 使用率、内存使用率 由 Telnet 命令行采集');
});
check('带运算前缀的契约项（Comware 7.x 内存取反）也能归类', () => {
  const contracts = [
    { hostid: '10831', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率', params: 'last(//ssh.run[cpu,171.12.92.254,22,,"opts"])', templateid: '0' },
    { hostid: '10831', type: 15, key_: 'vm.memory.util', name: '内存使用率', params: '100 - last(//ssh.run[mem,171.12.92.254,22,,"opts"])', templateid: '0' }
  ];
  const idx = buildIndex(CLI_ITEMS.filter((i) => i.hostid === '10831'), contracts, ['10831']);
  eq(idx.size, 1);
  eq(idx.get('10831').channel, 'ssh');
  eq(idx.get('10831').metricLabel, 'CPU 使用率、内存使用率', '取反公式也要能识别出内存来自 SSH');
});

/* ---------------- 边界情况 ---------------- */
check('模板继承项（templateid != 0）不计入主机来源', () => {
  const inherited = [{ hostid: '10836', type: 13, key_: 'ssh.run[foo,1.2.3.4,22]', name: '继承', templateid: '95234' }];
  const idx = buildIndex(inherited, [], ['10836']);
  eq(idx.size, 0, '继承项不应让主机被标为命令行采集');
});
check('没有契约项时仍能按 CLI 项推断通道（只标通道不标指标）', () => {
  const idx = buildIndex(CLI_ITEMS.filter((i) => i.hostid === '10836'), [], ['10836']);
  eq(idx.size, 1);
  eq(idx.get('10836').channel, 'ssh');
  eq(idx.get('10836').metricLabel, '');
});
check('契约项指向非 CLI key 时不算命令行采集', () => {
  const contracts = [{
    hostid: '10836', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率',
    params: 'last(//net.if.in[ifHCInOctets.19])', templateid: '0'
  }];
  const idx = buildIndex([], contracts, ['10836']);
  eq(idx.size, 0, '契约项不指向 CLI 时不应标注');
});
check('非契约 key 的 calculated 项被忽略', () => {
  const contracts = [{
    hostid: '10836', type: 15, key_: 'vm.memory.size', name: '内存大小',
    params: 'last(//ssh.run[mem,1.2.3.4,22])', templateid: '0'
  }];
  const idx = buildIndex([], contracts, ['10836']);
  eq(idx.size, 0);
});
check('常量表与生产实际一致', () => {
  eq(CLI_ITEM_TYPES.join(','), '10,13,14');
  eq(CONTRACT_KEYS.join(','), 'system.cpu.util,vm.memory.util');
});

/* =============================================================================
 * 模板化之后（2026-12-09 生产实测）
 *
 * 采集项与契约项都变成**模板继承项**（templateid ≠ 0），
 * key / params 全是宏形式 → 判据必须从「是否本机自有」改成「是否来自 CLI 采集模板」。
 * ========================================================================== */

// 模板 10919（SSH）内的 itemid：95455/95457（master）+ 95456/95458（契约）
const CLI_TPL_ITEM_IDS = ['95455', '95457', '95456', '95458'];

const TPL_CLI_ITEMS = [
  { hostid: '10836', type: 13, key_: 'ssh.run[cpu,{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"]', name: 'CPU 采集主项', templateid: '95455' },
  { hostid: '10836', type: 13, key_: 'ssh.run[mem,{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"]', name: '内存 采集主项', templateid: '95457' }
];
const TPL_CONTRACT_ITEMS = [
  { hostid: '10836', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率', params: 'last(//ssh.run[cpu,{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"])', templateid: '95456' },
  { hostid: '10836', type: 15, key_: 'vm.memory.util', name: '内存使用率', params: 'last(//ssh.run[mem,{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"])', templateid: '95458' }
];

check('模板继承项（来自 CLI 采集模板）**要**计入主机来源', () => {
  const idx = buildIndex(TPL_CLI_ITEMS, TPL_CONTRACT_ITEMS, ['10836'], CLI_TPL_ITEM_IDS);
  eq(idx.size, 1, '模板化的设备仍应被标为命令行采集');
  eq(idx.get('10836').channel, 'ssh');
  eq(idx.get('10836').metricLabel, 'CPU 使用率、内存使用率');
});
check('来自**其它**模板的继承项仍然排除', () => {
  // templateid=95234 不在 CLI 模板 itemid 集合里 → 不是 CLI 采集
  const other = [{ hostid: '10836', type: 13, key_: 'ssh.run[foo,1.2.3.4,22]', name: '别的模板', templateid: '95234' }];
  const idx = buildIndex(other, [], ['10836'], CLI_TPL_ITEM_IDS);
  eq(idx.size, 0, '非 CLI 模板的继承项不应标注');
});
check('没传 CLI 模板 itemid 集合时，继承项仍保守排除', () => {
  const idx = buildIndex(TPL_CLI_ITEMS, TPL_CONTRACT_ITEMS, ['10836']);
  eq(idx.size, 0);
});
check('模板化后 external 的协议段是宏 → 靠主机级宏解析', () => {
  const extKey = 'net-collect.sh[{$CLI.HOST},{$CLI.PORT},{$CLI.PROTO},{$CLI.USER},{$CLI.PASS},"{$CLI.CPU.CMD}","{$CLI.CPU.ERE}"]';
  const macros = { '{$CLI.PROTO}': 'ssh' };
  const s = channelOfKey(extKey, macros);
  eq(s.channel, 'ssh');
  eq(s.via, 'external-check');
  eq(s.viaLabel, '外部检查脚本（SSH）');
  // 主机没覆盖该宏 → 回退模板默认值 'ssh'（不能因缺宏就丢掉整台设备的标注）
  eq(channelOfKey(extKey, {}).channel, 'ssh');
  eq(channelOfKey(extKey).channel, 'ssh');
  // 主机覆盖成 telnet 时必须跟随
  eq(channelOfKey(extKey, { '{$CLI.PROTO}': 'telnet' }).channel, 'telnet');
});
check('resolveExternalProtocol 同时支持字面量与宏两种形态', () => {
  eq(resolveExternalProtocol('net-collect.sh[1.2.3.4,22,ssh,u,p,"c","r"]'), 'ssh');
  eq(resolveExternalProtocol('net-collect.sh[1.2.3.4,22,telnet,u,p,"c","r"]'), 'telnet');
  eq(resolveExternalProtocol('net-collect.sh[{$CLI.HOST},{$CLI.PORT},{$CLI.PROTO},u,p,"c","r"]', { '{$CLI.PROTO}': 'telnet' }), 'telnet');
  eq(resolveExternalProtocol('net-collect.sh[x,y,z]', { '{$CLI.PROTO}': 'ssh' }), 'z');
});
check('模板化的 external 设备能正确归类（生产 10832 形态）', () => {
  const cliItems = [{
    hostid: '10832', type: 10,
    key_: 'net-collect.sh[{$CLI.HOST},{$CLI.PORT},{$CLI.PROTO},{$CLI.USER},{$CLI.PASS},"{$CLI.CPU.CMD}","{$CLI.CPU.ERE}"]',
    name: 'CPU 采集主项', templateid: '95470'
  }];
  const contracts = [{
    hostid: '10832', type: 15, key_: 'system.cpu.util', name: 'CPU 使用率',
    params: 'last(//net-collect.sh[{$CLI.HOST},{$CLI.PORT},{$CLI.PROTO},{$CLI.USER},{$CLI.PASS},"{$CLI.CPU.CMD}","{$CLI.CPU.ERE}"])',
    templateid: '95471'
  }];
  const macros = { '10832': { '{$CLI.PROTO}': 'ssh' } };
  const idx = buildIndex(cliItems, contracts, ['10832'], ['95470', '95471'], macros);
  eq(idx.size, 1);
  eq(idx.get('10832').channel, 'ssh');
  eq(idx.get('10832').viaLabel, '外部检查脚本（SSH）');
});
check('CLI 采集模板的技术名常量与 lib/cli-template.js 一致', () => {
  eq(CLI_TEMPLATE_KEYS.join(','), 'CLI_PARAM_TPL_SSH,CLI_PARAM_TPL_TELNET,CLI_PARAM_TPL_EXTERNAL');
});

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) process.exit(1);
