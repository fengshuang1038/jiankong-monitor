'use strict';
/**
 * 「以实际为准」的归一化测试。
 *
 * 覆盖三个真实踩过的坑：
 *   1. IPMI(3) / JMX(4) 接口被当成 agent → 前端回填后凭空造出一个假接口；
 *   2. 一台主机有多个接口时，按数组顺序取第一个 main 未必是实际在采集的那个
 *      （切换过采集方式的设备会同时留着新旧接口）；
 *   3. 编辑弹窗打开时把设备实际的端口覆盖成默认值。
 *
 * 运行：node test/host-normalize.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename === zabbixPath && request === 'fs') {
    return {
      readFileSync() {
        return JSON.stringify({ zabbixUrl: 'http://x/api_jsonrpc.php', token: 'tok', cacheTtl: 0 });
      },
      existsSync() { return true; }
    };
  }
  return originalLoad.apply(this, arguments);
};

const zabbix = require('../lib/zabbix');
Module._load = originalLoad;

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
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || '值不相等'}\n      期望: ${b}\n      实际: ${a}`);
}

const SNMP = { interfaceid: '145', type: 2, main: 1, useip: 1, ip: '10.0.0.1', dns: '', port: '161', available: '1', details: { version: '2', community: 'public' } };
const AGENT = { interfaceid: '146', type: 1, main: 1, useip: 1, ip: '10.0.0.2', dns: '', port: '10050', available: '1', details: {} };
const IPMI = { interfaceid: '160', type: 3, main: 1, useip: 1, ip: '171.12.200.82', dns: '', port: '623', available: '1', details: {} };

console.log('=== 采集方式按真实接口类型推导 ===');

check('SNMP 接口 → mode=snmp', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [SNMP] });
  return h.mode === 'snmp' && h.protocol === 'SNMP';
});
check('Agent 接口 → mode=agent', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [AGENT] });
  return h.mode === 'agent' && h.protocol === 'Zabbix Agent';
});
check('IPMI 接口 → mode=ipmi（不再被当成 agent）', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [IPMI] });
  return h.mode === 'ipmi' && h.protocol === 'IPMI';
});
check('JMX 接口 → mode=jmx', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [{ ...AGENT, type: 4 }] });
  return h.mode === 'jmx' && h.protocol === 'JMX';
});
check('IPMI 设备带出真实端口 623', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [IPMI] });
  return h.ip === '171.12.200.82' && h.port === '623';
});
check('IPMI 设备类型判定为虚拟主机', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [IPMI] });
  return h.type === 'host';
});

console.log('\n=== 多接口时按「实际在用」选取 ===');

const host2 = { hostid: '7', name: 'x', interfaces: [SNMP, AGENT] };

check('引用数多的接口胜出（Agent 3 : SNMP 1）', () => {
  const used = new Map([['7:145', 1], ['7:146', 3]]);
  const picked = zabbix.pickActiveInterface(host2, used);
  return picked.interfaceid === '146';
});
check('引用数少的不胜出（SNMP 2 : Agent 0）', () => {
  const used = new Map([['7:145', 2]]);
  const picked = zabbix.pickActiveInterface(host2, used);
  return picked.interfaceid === '145';
});
check('平局时取 main 接口', () => {
  const used = new Map([['7:145', 1], ['7:146', 1]]);
  const picked = zabbix.pickActiveInterface(host2, used);
  return picked.main === 1;
});
check('无人引用时退回 main 接口', () => {
  const picked = zabbix.pickActiveInterface(host2, new Map());
  return picked.main === 1;
});
check('无引用表时退回 main 接口', () => {
  const picked = zabbix.pickActiveInterface(host2, undefined);
  return picked.main === 1;
});
check('归一化结果用实际在用的接口（Agent）', () => {
  const used = new Map([['7:145', 1], ['7:146', 3]]);
  const h = zabbix.normalizeHost(host2, used);
  return h.mode === 'agent' && h.ip === '10.0.0.2';
});

console.log('\n=== SNMP 版本回填真实值 ===');

check('v2c 接口 → snmpVersion=2', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [SNMP] });
  return h.snmpVersion === 2;
});
check('v1 接口 → snmpVersion=1', () => {
  const iface = { ...SNMP, details: { version: '1', community: 'public' } };
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [iface] });
  return h.snmpVersion === 1;
});
check('v3 接口 → snmpVersion=3', () => {
  const iface = { ...SNMP, details: { version: '3', securityname: 'u' } };
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [iface] });
  return h.snmpVersion === 3;
});
check('details 缺失 → 兜底 v2c', () => {
  const h = zabbix.normalizeHost({ hostid: '1', name: 'x', interfaces: [{ ...SNMP, details: [] }] });
  return h.snmpVersion === 2;
});

console.log('\n=== 采集方式归一化（兼容 CSV 里的各种写法） ===');

check('snmp / SNMP / SNMPv3 都归到 snmp', () => {
  return zabbix.normalizeMode('snmp') === 'snmp'
    && zabbix.normalizeMode('SNMP') === 'snmp'
    && zabbix.normalizeMode('SNMPv3') === 'snmp'
    && zabbix.normalizeMode('2') === 'snmp';
});
check('agent / Zabbix Agent 都归到 agent', () => {
  return zabbix.normalizeMode('agent') === 'agent'
    && zabbix.normalizeMode('Zabbix Agent') === 'agent'
    && zabbix.normalizeMode('1') === 'agent';
});
check('IPMI / 3 / 带外 都归到 ipmi', () => {
  return zabbix.normalizeMode('IPMI') === 'ipmi'
    && zabbix.normalizeMode('3') === 'ipmi'
    && zabbix.normalizeMode('带外') === 'ipmi';
});
check('JMX / 4 归到 jmx', () => {
  return zabbix.normalizeMode('JMX') === 'jmx' && zabbix.normalizeMode('4') === 'jmx';
});
check('无法识别时兜底 snmp', () => {
  return zabbix.normalizeMode('不存在的写法') === 'snmp';
});

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) process.exit(1);
