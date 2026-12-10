'use strict';
/**
 * Zabbix 8.0 归一化层的回归测试。
 *
 * 重点覆盖一个真实踩过的坑：
 *   Zabbix 8.0 的 problem.get 把 acknowledged 返回为**字符串** "0" / "1"，
 *   而 Boolean("0") === true —— 曾导致所有告警都被误判成「已确认」，
 *   「仅看未确认」筛选永远为空、导出的确认状态列全错。
 *
 * 这里直接调用 lib/zabbix.js 真实导出的 normalizeProblem，
 * 保证测试与实现不会脱节。
 *
 * 运行：node test/zabbix-normalize.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

// lib/zabbix.js 顶层会读配置文件，替换 fs 让它拿到一个最小可用配置
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename === zabbixPath && request === 'fs') {
    return {
      readFileSync() {
        return JSON.stringify({ zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', password: 'p', cacheTtl: 0 });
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
    if (r === false) { console.log('  ✗ ' + name); fail++; }
    else { console.log('  ✓ ' + name); pass++; }
  } catch (err) {
    console.log('  ✗ ' + name + ' → ' + err.message);
    fail++;
  }
}

console.log('=== acknowledged 的类型陷阱（Zabbix 8.0 返回字符串） ===');

const HOST_MAP = { '99999': { hostid: '2001', name: '兰州核心' } };

check('字符串 "0" 判定为未确认', () => {
  const item = zabbix.normalizeProblem({
    eventid: '5', objectid: '99999', name: 'x', severity: '4',
    clock: '1796608744', acknowledged: '0', r_eventid: '0', r_clock: '0'
  }, HOST_MAP);
  if (item.acknowledged !== false) throw new Error('实际=' + item.acknowledged);
  return true;
});
check('字符串 "1" 判定为已确认', () => {
  const item = zabbix.normalizeProblem({
    eventid: '5', objectid: '99999', name: 'x', severity: '4',
    clock: '1796608744', acknowledged: '1', r_eventid: '0', r_clock: '0'
  }, HOST_MAP);
  if (item.acknowledged !== true) throw new Error('实际=' + item.acknowledged);
  return true;
});
check('数字 0 / 1 同样正确', () => {
  const a = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', acknowledged: 0, r_eventid: 0 }, HOST_MAP);
  const b = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', acknowledged: 1, r_eventid: 0 }, HOST_MAP);
  return a.acknowledged === false && b.acknowledged === true;
});
check('字段缺失判定为未确认', () => {
  const item = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1' }, HOST_MAP);
  return item.acknowledged === false;
});
check('布尔 true / false 正常透传', () => {
  const a = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', acknowledged: true, r_eventid: 0 }, HOST_MAP);
  const b = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', acknowledged: false, r_eventid: 0 }, HOST_MAP);
  return a.acknowledged === true && b.acknowledged === false;
});

console.log('\n=== 其它归一化字段 ===');

check('severity 转成数字', () => {
  const item = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '3', clock: '1' }, HOST_MAP);
  if (item.severity !== 3) throw new Error('severity=' + item.severity);
  if (item.severityLabel !== '一般严重') throw new Error('label=' + item.severityLabel);
  return true;
});
check('clock 转成毫秒', () => {
  const item = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1796608744' }, HOST_MAP);
  if (item.clock !== 1796608744000) throw new Error('clock=' + item.clock);
  return true;
});
check('recovered 依据 r_eventid 判定', () => {
  const a = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', r_eventid: '0' }, HOST_MAP);
  const b = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1', r_eventid: '200' }, HOST_MAP);
  return a.recovered === false && b.recovered === true;
});
check('主机名从 trigger 反查', () => {
  const item = zabbix.normalizeProblem({ eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1' }, HOST_MAP);
  return item.host === '兰州核心' && item.hostId === '2001';
});
check('确认记录取最后一条作为确认时间', () => {
  const item = zabbix.normalizeProblem({
    eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1',
    acknowledges: [
      { clock: '200', userid: '1', message: '第一次' },
      { clock: '300', userid: '1', message: '第二次' }
    ]
  }, HOST_MAP, { '1': 'admin' });
  if (item.ackClock !== 300000) throw new Error('ackClock=' + item.ackClock);
  if (item.ackUser !== 'admin') throw new Error('ackUser=' + item.ackUser);
  return true;
});
check('确认用户缺失时回退为「用户ID」', () => {
  const item = zabbix.normalizeProblem({
    eventid: '1', objectid: '99999', name: 'x', severity: '1', clock: '1',
    acknowledges: [{ clock: '300', userid: '7' }]
  }, HOST_MAP, {});
  if (item.ackUser !== '用户7') throw new Error('ackUser=' + item.ackUser);
  return true;
});

console.log('\n=== 告警等级文案 ===');
check('SEVERITY 顺序为 未分类/信息/警告/一般严重/严重/灾难', () => {
  const s = zabbix.SEVERITY;
  return s[0] === '未分类' && s[1] === '信息' && s[2] === '警告' &&
    s[3] === '一般严重' && s[4] === '严重' && s[5] === '灾难';
});
check('告警名中文化函数可用', () => {
  const zh = zabbix.translateAlertName('Huawei VRP: Interface GE1/0/2(): Link down');
  if (!zh || zh === 'Huawei VRP: Interface GE1/0/2(): Link down') throw new Error('未翻译：' + zh);
  return true;
});
check('英文告警名原样返回', () => {
  const raw = 'Something totally unknown happened';
  return zabbix.translateAlertName(raw) === raw;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
