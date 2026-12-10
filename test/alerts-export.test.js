'use strict';
/**
 * 告警导出单元测试：验证筛选、排序与 CSV 生成。
 * 不连 Zabbix —— 通过注入假数据测试纯函数部分。
 *
 * 运行：node test/alerts-export.test.js
 */

const path = require('path');
const Module = require('module');

// ---- 用假数据替换 lib/zabbix，避免真实 API 调用 ----
const ALERTS = [
  {
    id: '101', name: 'Huawei VRP: Interface GE1/0/1: Link down',
    nameZh: '华为VRP：接口 GE1/0/1 链路断开',
    host: '兰州核心', hostId: '2001', severity: 4, severityLabel: '严重',
    clock: Date.now() - 1800000, acknowledged: false, ackClock: 0, ackUser: '',
    recoveryClock: 0, recovered: false
  },
  {
    id: '102', name: 'Free space in / is too low',
    nameZh: '根分区剩余空间不足',
    host: '应用服务器', hostId: '2002', severity: 2, severityLabel: '警告',
    clock: Date.now() - 7200000, acknowledged: true, ackClock: Date.now() - 3600000, ackUser: 'admin',
    recoveryClock: 0, recovered: false
  },
  {
    id: '103', name: 'Zabbix agent is not available',
    nameZh: 'Zabbix agent 不可用',
    host: '兰州核心', hostId: '2001', severity: 5, severityLabel: '灾难',
    clock: Date.now() - 90000000, acknowledged: false, ackClock: 0, ackUser: '',
    recoveryClock: Date.now() - 3600000, recovered: true
  },
  {
    id: '104', name: 'ICMP ping loss',
    nameZh: 'ICMP 丢包率过高',
    host: '输油站', hostId: '2003', severity: 3, severityLabel: '一般严重',
    clock: Date.now() - 300000, acknowledged: false, ackClock: 0, ackUser: '',
    recoveryClock: 0, recovered: false
  }
];

const HOSTS = [
  { id: '2001', name: '兰州核心', host: 'lz-core', ip: '171.12.10.1', port: '161', protocol: 'SNMP', mode: 'snmp', type: 'network', typeLabel: '网络设备', group: '兰州', status: 'online', statusLabel: '在线' },
  { id: '2002', name: '应用服务器', host: 'app-srv', ip: '171.12.10.2', port: '10050', protocol: 'Zabbix Agent', mode: 'agent', type: 'server', typeLabel: '服务器', group: '服务器', status: 'online', statusLabel: '在线' },
  { id: '2003', name: '输油站', host: 'syz', ip: '171.12.10.3', port: '161', protocol: 'SNMP', mode: 'snmp', type: 'network', typeLabel: '网络设备', group: '兰州', status: 'offline', statusLabel: '离线' }
];

// 拦截 require('./zabbix')，返回假实现
const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');
const originalLoad = Module._load;
// 记录传给 API 的下推参数，供测试断言
let lastApiOptions = null;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename && parent.filename.endsWith(path.join('lib', 'alerts-export.js')) && request === './zabbix') {
    return {
      fetchProblems: async () => ALERTS,
      // 历史告警：返回全部（含已恢复），并记录下推参数
      fetchAlertEvents: async (options = {}) => {
        lastApiOptions = options;
        if (options.eventIds && options.eventIds.length) {
          return ALERTS.filter((a) => options.eventIds.map(String).includes(String(a.id)));
        }
        return ALERTS;
      },
      fetchHosts: async () => HOSTS,
      SEVERITY: ['未分类', '信息', '警告', '一般严重', '严重', '灾难'],
      translateAlertName: (name) => name
    };
  }
  return originalLoad.apply(this, arguments);
};

const exporter = require('../lib/alerts-export');

Module._load = originalLoad;

/** 读取上一次传给 fetchAlertEvents 的参数 */
function apiOptions() {
  return lastApiOptions;
}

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
async function checkAsync(name, fn) {
  try {
    const r = await fn();
    if (r === false) { console.log('  ✗ ' + name); fail++; }
    else { console.log('  ✓ ' + name); pass++; }
  } catch (err) {
    console.log('  ✗ ' + name + ' → ' + err.message);
    fail++;
  }
}

/** 解析 CSV（够用即可：支持引号包裹与转义） */
function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

(async () => {
  console.log('=== 导出列定义 ===');
  check('表头包含用户要求的 5 个字段', () => {
    const header = exporter.ALERT_HEADER;
    return header.includes('告警主机') && header.includes('地址') &&
      header.includes('连接方式') && header.includes('告警内容') && header.includes('告警等级');
  });
  check('前 5 列顺序为 主机/地址/连接方式/内容/等级', () => {
    const cols = exporter.ALERT_COLUMNS.map((c) => c.header);
    return cols[0] === '告警主机' && cols[1] === '地址' && cols[2] === '连接方式' &&
      cols[3] === '告警内容' && cols[4] === '告警等级';
  });
  check('附带时间、确认状态、原文等辅助列', () => {
    const header = exporter.ALERT_HEADER;
    return header.includes('发生时间') && header.includes('确认状态') && header.includes('确认人') &&
      header.includes('告警原文') && header.includes('恢复时间') && header.includes('事件ID');
  });

  console.log('\n=== 筛选 ===');
  check('severity=4+ 只留严重及以上', () => {
    const r = exporter.filterAlerts(ALERTS, { severity: '4+' });
    return r.length === 2 && r.every((a) => a.severity >= 4);
  });
  check('severity=5 只留灾难', () => {
    const r = exporter.filterAlerts(ALERTS, { severity: '5' });
    return r.length === 1 && r[0].id === '103';
  });
  check('host 筛选生效', () => {
    const r = exporter.filterAlerts(ALERTS, { host: '兰州核心' });
    return r.length === 2;
  });
  check('keyword 同时匹配中文内容与原文', () => {
    const zh = exporter.filterAlerts(ALERTS, { keyword: '链路断开' });
    const en = exporter.filterAlerts(ALERTS, { keyword: 'not available' });
    return zh.length === 1 && zh[0].id === '101' && en.length === 1 && en[0].id === '103';
  });
  check('keyword 匹配主机名', () => {
    return exporter.filterAlerts(ALERTS, { keyword: '输油站' }).length === 1;
  });
  check('unackOnly 只留未确认', () => {
    const r = exporter.filterAlerts(ALERTS, { unackOnly: true });
    return r.length === 3 && r.every((a) => !a.acknowledged);
  });
  check('hours 时间窗口生效', () => {
    // 5 分钟前 / 30 分钟前 / 2 小时前 / 25 小时前 → 1 小时窗口内 2 条，24 小时窗口内 3 条
    const r1 = exporter.filterAlerts(ALERTS, { hours: 1 });
    const r24 = exporter.filterAlerts(ALERTS, { hours: 24 });
    return r1.length === 2 && !r1.some((a) => a.id === '103') &&
      r24.length === 3 && !r24.some((a) => a.id === '103');
  });
  check('组合筛选：严重 + 指定主机', () => {
    const r = exporter.filterAlerts(ALERTS, { severity: '4+', host: '兰州核心' });
    return r.length === 2;
  });
  check('severity=all 返回全部', () => {
    return exporter.filterAlerts(ALERTS, { severity: 'all' }).length === ALERTS.length;
  });

  console.log('\n=== 导出专用筛选（等级多选 / 主机多选 / 绝对时间 / 确认状态 / 问题状态）===');
  check('severities 等级多选', () => {
    const r = exporter.filterAlerts(ALERTS, { severities: '4,5' });
    return r.length === 2 && r.every((a) => a.severity >= 4);
  });
  check('severities 支持数组写法', () => {
    const r = exporter.filterAlerts(ALERTS, { severities: [2, 3] });
    return r.length === 2 && r.every((a) => [2, 3].includes(a.severity));
  });
  check('severities 优先于 severity 单选', () => {
    // 同时给两者时以多选为准
    const r = exporter.filterAlerts(ALERTS, { severity: 'all', severities: '5' });
    return r.length === 1 && r[0].id === '103';
  });
  check('hostIds 主机 ID 多选', () => {
    const r = exporter.filterAlerts(ALERTS, { hostIds: '2001,2003' });
    return r.length === 3 && r.every((a) => ['2001', '2003'].includes(String(a.hostId)));
  });
  check('hostIds 逗号两侧空格不影响', () => {
    const r = exporter.filterAlerts(ALERTS, { hostIds: '2001, 2002' });
    return r.length === 3;
  });
  check('from/to 绝对时间范围（下界）', () => {
    const from = Date.now() - 3600000;
    const r = exporter.filterAlerts(ALERTS, { from });
    // 5 分钟前 / 30 分钟前 在界内；2 小时前 / 25 小时前 排除
    return r.length === 2 && !r.some((a) => a.id === '102');
  });
  check('from/to 绝对时间范围（上界）', () => {
    const to = Date.now() - 1800000;
    const r = exporter.filterAlerts(ALERTS, { to });
    // 30 分钟前那条恰好在边界上（含），更早的排除
    return r.length === 3 && !r.some((a) => a.id === '104');
  });
  check('from + to 闭区间', () => {
    // 数据点：5 分钟前 / 30 分钟前 / 2 小时前 / 25 小时前
    // 区间 [2小时前, 20分钟前] → 命中 30 分钟前那条（5 分钟前那条超出上界）
    const from = Date.now() - 7200000;
    const to = Date.now() - 1200000;
    const r = exporter.filterAlerts(ALERTS, { from, to });
    if (r.length !== 1) throw new Error('条数=' + r.length);
    if (r[0].id !== '101') throw new Error('命中了 ' + r[0].id);
    return r.every((a) => a.clock >= from && a.clock <= to);
  });
  check('ack=unack 只留未确认', () => {
    const r = exporter.filterAlerts(ALERTS, { ack: 'unack' });
    return r.length === 3 && r.every((a) => !a.acknowledged);
  });
  check('ack=acked 只留已确认', () => {
    const r = exporter.filterAlerts(ALERTS, { ack: 'acked' });
    return r.length === 1 && r[0].id === '102';
  });
  check('problemState=active 只留持续中', () => {
    const r = exporter.filterAlerts(ALERTS, { problemState: 'active' });
    return r.length === 3 && r.every((a) => !a.recovered);
  });
  check('problemState=recovered 只留已恢复', () => {
    const r = exporter.filterAlerts(ALERTS, { problemState: 'recovered' });
    return r.length === 1 && r[0].id === '103';
  });
  check('多维组合：等级多选 + 主机多选 + 问题状态', () => {
    const r = exporter.filterAlerts(ALERTS, { severities: '3,4,5', hostIds: '2001', problemState: 'all' });
    return r.length === 2 && r.every((a) => String(a.hostId) === '2001');
  });

  console.log('\n=== 数据源选择 ===');
  await checkAsync('scope=current 用 problem.get（与界面一致）', async () => {
    await exporter.collectAlerts({ scope: 'current' });
    return apiOptions() === null;
  });
  await checkAsync('scope=history 用 event.get（含已恢复）', async () => {
    const r = await exporter.collectAlerts({ scope: 'history' });
    return apiOptions() !== null && r.length === ALERTS.length;
  });
  await checkAsync('历史模式下已恢复告警可被筛出', async () => {
    const r = await exporter.collectAlerts({ scope: 'history', problemState: 'recovered' });
    return r.length === 1 && r[0].id === '103';
  });
  await checkAsync('主机与时间下推到 API', async () => {
    const from = Date.now() - 3600000;
    await exporter.collectAlerts({ scope: 'history', hostIds: '2001,2002', from });
    const o = apiOptions();
    return o.hostIds.length === 2 && o.timeFrom === from && o.timeTill === 0;
  });
  await checkAsync('hours 换算成 timeFrom 下推', async () => {
    await exporter.collectAlerts({ scope: 'history', hours: 24 });
    const o = apiOptions();
    return o.timeFrom > 0 && Math.abs(Date.now() - o.timeFrom - 24 * 3600000) < 5000;
  });
  await checkAsync('指定 eventids 时走 event.get 并忽略其它筛选', async () => {
    const r = await exporter.collectAlerts({ scope: 'current', eventids: ['101'], severity: '5' });
    const o = apiOptions();
    return o && o.eventIds.length === 1 && r.length === 1 && r[0].id === '101';
  });

  console.log('\n=== 排序 ===');
  check('按等级降序', () => {
    const r = exporter.sortAlerts(ALERTS, 'severity', 'desc');
    return r[0].severity === 5 && r[r.length - 1].severity === 2;
  });
  check('按等级升序', () => {
    const r = exporter.sortAlerts(ALERTS, 'severity', 'asc');
    return r[0].severity === 2 && r[r.length - 1].severity === 5;
  });
  check('按发生时间降序', () => {
    const r = exporter.sortAlerts(ALERTS, 'clock', 'desc');
    return r[0].id === '104';
  });
  check('按主机名排序', () => {
    const r = exporter.sortAlerts(ALERTS, 'host', 'asc');
    return r[0].host === '兰州核心';
  });
  check('按确认状态排序', () => {
    const r = exporter.sortAlerts(ALERTS, 'acknowledged', 'asc');
    return r[0].acknowledged === false;
  });
  check('排序不修改原数组', () => {
    const before = ALERTS.map((a) => a.id).join(',');
    exporter.sortAlerts(ALERTS, 'clock', 'asc');
    return ALERTS.map((a) => a.id).join(',') === before;
  });

  console.log('\n=== CSV 生成 ===');
  await checkAsync('导出全部告警', async () => {
    const r = await exporter.exportAlertsCsv({ severity: 'all' });
    if (r.count !== 4) throw new Error('count=' + r.count);
    const rows = parseCsv(r.content);
    if (rows.length !== 5) throw new Error('行数=' + rows.length);
    if (!r.content.startsWith('﻿')) throw new Error('缺少 BOM');
    if (!/^alerts-\d{4}-\d{2}-\d{2}\.csv$/.test(r.filename)) throw new Error('文件名=' + r.filename);
    return true;
  });
  await checkAsync('告警主机与地址正确关联', async () => {
    const r = await exporter.exportAlertsCsv({ severity: 'all', sortBy: 'clock', sortDir: 'desc' });
    const rows = parseCsv(r.content);
    const header = rows[0];
    const idx = (name) => header.indexOf(name);
    // 找「输油站」这一行
    const row = rows.slice(1).find((cells) => cells[idx('告警主机')] === '输油站');
    if (!row) throw new Error('未找到输油站行');
    if (row[idx('地址')] !== '171.12.10.3') throw new Error('地址=' + row[idx('地址')]);
    if (row[idx('连接方式')] !== 'SNMP') throw new Error('连接方式=' + row[idx('连接方式')]);
    if (row[idx('告警等级')] !== '一般严重') throw new Error('等级=' + row[idx('告警等级')]);
    if (row[idx('告警内容')] !== 'ICMP 丢包率过高') throw new Error('内容=' + row[idx('告警内容')]);
    return true;
  });
  await checkAsync('Agent 设备连接方式正确', async () => {
    const r = await exporter.exportAlertsCsv({ severity: 'all' });
    const rows = parseCsv(r.content);
    const header = rows[0];
    const idx = (name) => header.indexOf(name);
    const row = rows.slice(1).find((cells) => cells[idx('告警主机')] === '应用服务器');
    if (!row) throw new Error('未找到应用服务器行');
    if (row[idx('连接方式')] !== 'Zabbix Agent') throw new Error('连接方式=' + row[idx('连接方式')]);
    if (row[idx('确认状态')] !== '已确认') throw new Error('确认状态=' + row[idx('确认状态')]);
    if (row[idx('确认人')] !== 'admin') throw new Error('确认人=' + row[idx('确认人')]);
    if (row[idx('端口')] !== '10050') throw new Error('端口=' + row[idx('端口')]);
    return true;
  });
  await checkAsync('恢复状态正确', async () => {
    const r = await exporter.exportAlertsCsv({ severity: '5' });
    const rows = parseCsv(r.content);
    const header = rows[0];
    const idx = (name) => header.indexOf(name);
    const row = rows[1];
    if (row[idx('问题状态')] !== '已恢复') throw new Error('问题状态=' + row[idx('问题状态')]);
    if (!row[idx('恢复时间')]) throw new Error('恢复时间为空');
    return true;
  });
  await checkAsync('eventids 只导出所选', async () => {
    const r = await exporter.exportAlertsCsv({ eventids: ['102', '104'] });
    if (r.count !== 2) throw new Error('count=' + r.count);
    const rows = parseCsv(r.content);
    if (rows.length !== 3) throw new Error('行数=' + rows.length);
    return true;
  });
  await checkAsync('eventids 忽略其它筛选条件', async () => {
    const r = await exporter.exportAlertsCsv({ eventids: ['102'], severity: '5' });
    if (r.count !== 1) throw new Error('count=' + r.count);
    const rows = parseCsv(r.content);
    const header = rows[0];
    if (rows[1][header.indexOf('告警主机')] !== '应用服务器') throw new Error('导错了行');
    return true;
  });
  await checkAsync('含逗号的字段被正确转义', async () => {
    // 追加一条原文含逗号的告警，验证 CSV 转义
    const withComma = ALERTS.concat([{
      id: '105', name: 'Value, with comma: disk usage', nameZh: '磁盘使用率, 含逗号',
      host: '输油站', hostId: '2003', severity: 1, severityLabel: '信息',
      clock: Date.now() - 60000, acknowledged: false, ackClock: 0, ackUser: '',
      recoveryClock: 0, recovered: false
    }]);
    const original = ALERTS.length;
    ALERTS.push(withComma[withComma.length - 1]);
    try {
      const r = await exporter.exportAlertsCsv({ severity: 'all' });
      const rows = parseCsv(r.content);
      const header = rows[0];
      const idx = (name) => header.indexOf(name);
      const row = rows.slice(1).find((cells) => cells[idx('告警原文')].indexOf('Value, with comma') === 0);
      if (!row) throw new Error('未找到含逗号的行');
      if (row[idx('告警原文')] !== 'Value, with comma: disk usage') throw new Error('原文解析异常：' + row[idx('告警原文')]);
      if (row[idx('告警内容')] !== '磁盘使用率, 含逗号') throw new Error('内容解析异常：' + row[idx('告警内容')]);
      return true;
    } finally {
      ALERTS.length = original;
    }
  });
  await checkAsync('时间格式为 YYYY/MM/DD HH:mm:ss', async () => {
    const r = await exporter.exportAlertsCsv({ severity: 'all' });
    const rows = parseCsv(r.content);
    const header = rows[0];
    const idx = (name) => header.indexOf(name);
    const t = rows[1][idx('发生时间')];
    if (!/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(t)) throw new Error('时间格式=' + t);
    return true;
  });

  console.log('\n=== 导出预览 ===');
  await checkAsync('预览返回总条数', async () => {
    const p = await exporter.previewAlerts({ severity: 'all' });
    if (p.count !== ALERTS.length) throw new Error('count=' + p.count);
    return true;
  });
  await checkAsync('预览返回等级分布', async () => {
    const p = await exporter.previewAlerts({ severity: 'all' });
    if (!p.bySeverity || !p.bySeverity['严重']) throw new Error('缺少等级分布');
    if (p.bySeverity['严重'] !== 1) throw new Error('严重条数=' + p.bySeverity['严重']);
    return true;
  });
  await checkAsync('预览返回主机分布与主机数', async () => {
    const p = await exporter.previewAlerts({ severity: 'all' });
    if (p.hosts !== 3) throw new Error('主机数=' + p.hosts);
    if (!p.byHost['兰州核心']) throw new Error('缺少主机分布');
    return true;
  });
  await checkAsync('预览返回确认状态与问题状态分布', async () => {
    const p = await exporter.previewAlerts({ severity: 'all' });
    if (p.acknowledged !== 1) throw new Error('已确认数=' + p.acknowledged);
    if (p.unacknowledged !== p.count - 1) throw new Error('未确认数不符');
    if (p.byProblemState['已恢复'] !== 1) throw new Error('已恢复数=' + p.byProblemState['已恢复']);
    return true;
  });
  await checkAsync('预览条数与实际导出行数一致', async () => {
    const filter = { severity: '4+' };
    const p = await exporter.previewAlerts(filter);
    const csv = await exporter.exportAlertsCsv(filter);
    if (p.count !== csv.count) throw new Error(`预览 ${p.count} ≠ 导出 ${csv.count}`);
    return true;
  });

  console.log('\n=== 查询参数解析 ===');
  check('buildFilter 解析多维参数', () => {
    const q = new Map([
      ['scope', 'history'], ['severity', 'all'], ['severities', '3,4,5'],
      ['hostIds', '2001,2002'], ['hours', '24'], ['ack', 'unack'],
      ['problemState', 'recovered'], ['sortBy', 'clock'], ['sortDir', 'asc']
    ]);
    const f = exporter.buildFilter({
      get: (k) => (q.has(k) ? q.get(k) : null)
    }, ['101']);
    if (f.scope !== 'history') throw new Error('scope=' + f.scope);
    if (f.severities !== '3,4,5') throw new Error('severities=' + f.severities);
    if (f.hostIds !== '2001,2002') throw new Error('hostIds=' + f.hostIds);
    if (f.hours !== 24) throw new Error('hours=' + f.hours);
    if (f.ack !== 'unack') throw new Error('ack=' + f.ack);
    if (f.problemState !== 'recovered') throw new Error('problemState=' + f.problemState);
    if (f.eventids.length !== 1) throw new Error('eventids=' + f.eventids);
    return true;
  });
  check('buildFilter 缺省值合理', () => {
    const f = exporter.buildFilter({ get: () => null }, []);
    if (f.scope !== 'current') throw new Error('scope=' + f.scope);
    if (f.severity !== 'all') throw new Error('severity=' + f.severity);
    if (f.hours !== 0 || f.from !== 0 || f.to !== 0) throw new Error('时间参数缺省异常');
    if (f.sortBy !== 'severity' || f.sortDir !== 'desc') throw new Error('排序缺省异常');
    return true;
  });
  check('buildFilter 非法数字归零', () => {
    const f = exporter.buildFilter({ get: (k) => (k === 'hours' ? 'abc' : null) }, []);
    if (f.hours !== 0) throw new Error('hours=' + f.hours);
    return true;
  });
  check('空字符串参数不会被解析成 [0]（曾导致导出 0 行）', () => {
    // Number('') 是 0，若不特判 severities='' 会变成 [0]，把所有告警都过滤掉
    const f = exporter.buildFilter({ get: (k) => (k === 'severities' || k === 'hostIds' ? '' : null) }, []);
    const r = exporter.filterAlerts(ALERTS, f);
    if (r.length !== ALERTS.length) throw new Error('过滤掉了 ' + (ALERTS.length - r.length) + ' 条');
    return true;
  });
  check('逗号结尾的列表不会产生多余的 0', () => {
    const r = exporter.filterAlerts(ALERTS, { severities: '4,5,' });
    if (r.length !== 2) throw new Error('条数=' + r.length);
    return true;
  });

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
