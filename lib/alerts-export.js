'use strict';

/**
 * 告警导出：把告警导出成 CSV。
 *
 * 与设备导出（manage.exportDevicesCsv）分开的原因：
 *   设备导出关心的是"设备台账"，字段来自主机本身；
 *   告警导出关心的是"某条告警的现场信息" —— 除了告警自身字段，
 *   还要带上主机的地址与连接方式，这些必须靠 hostId 关联主机列表才能拿到。
 *
 * 【数据源的选择，这是本模块最关键的一点】
 *
 *   problem.get —— 默认只返回**尚未恢复**的问题（Zabbix 8.0 实测 24 条）。
 *                  适合"导出当前告警列表"，与界面所见完全一致。
 *   event.get   —— 返回触发器进入问题状态的**全部事件**（实测 140 条，
 *                  含 116 条已恢复），配合 r_eventid 反查恢复时间。
 *                  适合"按时间范围导出历史告警"。
 *
 *   早期版本只用 problem.get，导致导出的「问题状态」列永远是「持续中」，
 *   历史告警一条也导不出来。现在按 scope 参数选择数据源。
 */

const zabbix = require('./zabbix');
const publicUrl = require('./public-url');

/** CSV 字段转义：含逗号 / 引号 / 换行时用双引号包裹 */
function csvEscape(value) {
  const text = String(value == null ? '' : value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

/** 时间格式化：与前端 timeStamp() 保持一致（本地时区，精确到秒） */
function formatTime(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 连接方式：把 Zabbix 接口协议翻译成中文 */
const PROTOCOL_LABEL = {
  SNMP: 'SNMP',
  'Zabbix Agent': 'Zabbix Agent',
  IPMI: 'IPMI',
  JMX: 'JMX',
  未知: '未知'
};

/** 告警等级文案（与 zabbix.SEVERITY 顺序一致：0 未分类 / 1 信息 / 2 警告 / 3 一般严重 / 4 严重 / 5 灾难） */
function severityLabel(severity) {
  return zabbix.SEVERITY[Number(severity)] || '未分类';
}

/**
 * 告警导出的列定义。
 * 前 5 列是用户最关心的：告警主机、地址、连接方式、告警内容、告警等级。
 */
const ALERT_COLUMNS = [
  { key: 'host', header: '告警主机' },
  { key: 'ip', header: '地址' },
  { key: 'protocol', header: '连接方式' },
  { key: 'nameZh', header: '告警内容' },
  { key: 'severityLabel', header: '告警等级' },
  { key: 'name', header: '告警原文' },
  { key: 'clockText', header: '发生时间' },
  { key: 'ackState', header: '确认状态' },
  { key: 'ackUser', header: '确认人' },
  { key: 'ackClockText', header: '确认时间' },
  { key: 'recoveryClockText', header: '恢复时间' },
  { key: 'problemState', header: '问题状态' },
  { key: 'hostState', header: '设备状态' },
  { key: 'typeLabel', header: '设备类型' },
  { key: 'group', header: '所属分组' },
  { key: 'port', header: '端口' },
  { key: 'eventId', header: '事件ID' }
];

const ALERT_HEADER = ALERT_COLUMNS.map((col) => col.header).join(',');

/**
 * 把 "3,4,5" / ["3","4"] 统一成数字数组。
 *
 * 注意：空串必须返回空数组 —— Number('') 是 0，若不特判，
 * "severities=" 会被解析成 [0]，把所有非「未分类」的告警都过滤掉。
 */
function toNumberList(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list
    .map((item) => String(item).trim())
    .filter((item) => item !== '')
    .map((item) => Number(item))
    .filter((n) => Number.isFinite(n));
}

/**
 * 按告警页的筛选条件过滤。
 *
 * 支持两类筛选（可同时生效）：
 *   1) 与前端告警页严格一致的筛选：severity / host / keyword / hours / unackOnly
 *   2) 导出现在独有的筛选：severities（等级多选）/ hostIds（主机多选）/
 *      from / to（绝对时间范围）/ ack（确认状态）/ problemState（问题状态）
 *
 * severity 支持 'all' / '4+'（严重及以上）/ 单个数字；
 * severities 支持多选，如 "3,4,5"。
 */
function filterAlerts(alerts, filter = {}) {
  const severity = String(filter.severity || 'all');
  const severities = toNumberList(filter.severities);
  const host = String(filter.host || '');
  const hostIds = toNumberList(filter.hostIds);
  const keyword = String(filter.keyword || '').trim().toLowerCase();
  const hours = Number(filter.hours || 0);
  const from = Number(filter.from || 0);
  const to = Number(filter.to || 0);
  const ack = String(filter.ack || 'all');
  const problemState = String(filter.problemState || 'all');
  const unackOnly = filter.unackOnly === true || filter.unackOnly === '1' || filter.unackOnly === 'true';
  const now = Date.now();

  return alerts.filter((item) => {
    // 等级：单选（severity）与多选（severities）任一命中即通过
    if (severities.length) {
      if (!severities.includes(Number(item.severity))) return false;
    } else if (severity === '4+') {
      if (Number(item.severity) < 4) return false;
    } else if (severity !== 'all' && String(item.severity) !== severity) return false;

    // 确认状态：unackOnly 是旧参数，ack 是新参数，两者语义一致
    if ((unackOnly || ack === 'unack') && item.acknowledged) return false;
    if (ack === 'acked' && !item.acknowledged) return false;

    // 问题状态：active 持续中 / recovered 已恢复
    if (problemState === 'active' && item.recovered) return false;
    if (problemState === 'recovered' && !item.recovered) return false;

    // 主机：名称（单选，兼容前端）与 ID（多选）
    if (host && host !== 'all' && item.host !== host) return false;
    if (hostIds.length && !hostIds.includes(Number(item.hostId))) return false;

    // 关键字
    if (keyword && !(`${item.nameZh || ''} ${item.name} ${item.host}`).toLowerCase().includes(keyword)) return false;

    // 时间：hours 是相对窗口（最近 N 小时），from/to 是绝对区间（毫秒时间戳）
    if (hours && now - item.clock > hours * 3600000) return false;
    if (from > 0 && item.clock < from) return false;
    if (to > 0 && item.clock > to) return false;

    return true;
  });
}

/**
 * 排序：与前端 filteredAlerts() 的规则一致，
 * 保证「导出当前结果」的顺序与界面一致。
 */
function sortAlerts(alerts, sortBy, sortDir) {
  const field = String(sortBy || 'severity');
  const sign = sortDir === 'asc' ? 1 : -1;
  const value = (item) => {
    if (field === 'clock') return Number(item.clock || 0);
    if (field === 'host') return String(item.host || '').toLowerCase();
    if (field === 'name') return String(item.nameZh || item.name || '').toLowerCase();
    if (field === 'acknowledged') return item.acknowledged ? 1 : 0;
    return Number(item.severity || 0);
  };
  return alerts.slice().sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    // 相同值时按级别 + 时间兜底，保证顺序稳定
    return (Number(b.severity) - Number(a.severity)) || (Number(b.clock) - Number(a.clock));
  });
}

/** 把筛选条件整理成「可直接下推到 API」的参数 */
function toApiOptions(filter = {}) {
  const timeFrom = Number(filter.from || 0) > 0
    ? Number(filter.from)
    : (Number(filter.hours || 0) > 0 ? Date.now() - Number(filter.hours) * 3600000 : 0);
  return {
    timeFrom,
    timeTill: Number(filter.to || 0) > 0 ? Number(filter.to) : 0,
    hostIds: toNumberList(filter.hostIds),
    eventIds: Array.isArray(filter.eventids) ? filter.eventids : []
  };
}

/**
 * 按筛选条件取出告警数据（不生成 CSV）。
 * scope='current' 用 problem.get（与界面一致，只有未恢复告警）；
 * scope='history' 用 event.get（含已恢复的历史告警）。
 */
async function collectAlerts(filter = {}) {
  const scope = String(filter.scope || 'current');
  const apiOptions = toApiOptions(filter);

  let alerts;
  if (scope === 'history') {
    alerts = await zabbix.fetchAlertEvents(apiOptions);
  } else {
    // current 模式：指定 eventids 时也走 event.get，否则与界面完全一致
    if (apiOptions.eventIds.length) {
      alerts = await zabbix.fetchAlertEvents({ eventIds: apiOptions.eventIds });
    } else {
      alerts = await zabbix.fetchProblems();
    }
  }

  // 指定 eventids 时只导这些（导出"所选"），忽略其它筛选
  const eventIds = apiOptions.eventIds.map(String).filter(Boolean);
  let picked = eventIds.length
    ? alerts.filter((item) => eventIds.includes(String(item.id)))
    : filterAlerts(alerts, filter);

  picked = sortAlerts(picked, filter.sortBy, filter.sortDir);
  return picked;
}

/**
 * 导出告警 CSV。
 *
 * filter:
 *   scope     数据源：current（当前未恢复告警，与界面一致）/ history（含已恢复的历史告警）
 *   severity  等级筛选：all / 4+ / 0~5（单选）
 *   severities 等级多选：如 "3,4,5"
 *   host      主机名筛选（单选）
 *   hostIds   主机 ID 多选：如 "10084,10085"
 *   keyword   关键字筛选（告警内容 / 原文 / 主机）
 *   hours     相对时间窗口（小时），0 表示全部
 *   from / to 绝对时间范围（毫秒时间戳）
 *   ack       确认状态：all / unack / acked
 *   problemState 问题状态：all / active（持续中）/ recovered（已恢复）
 *   unackOnly 是否只导未确认（旧参数，等价于 ack='unack'）
 *   eventids  指定导出的事件 ID 列表（导出"所选"时用；给了就忽略其它筛选）
 *   sortBy / sortDir  排序字段与方向
 */
async function exportAlertsCsv(filter = {}) {
  const [picked, hosts] = await Promise.all([
    collectAlerts(filter),
    zabbix.fetchHosts()
  ]);

  // 主机信息索引：按 hostid 关联，用于补齐地址、连接方式、分组等
  // 补上对外显示地址（回环地址换成平台实际地址），真实 ip 仍保留在 host.ip
  const hostMap = new Map();
  for (const host of publicUrl.withDisplayAddresses(hosts || [])) {
    hostMap.set(String(host.id), host);
  }

  const lines = [ALERT_HEADER];
  for (const item of picked) {
    const host = hostMap.get(String(item.hostId)) || {};
    const severity = Number(item.severity || 0);
    lines.push([
      item.host || '',
      // 告警 CSV 是给人看的报表 → 用对外地址（回环地址换成平台实际地址）。
      // 设备 CSV 相反：它要能再导入回 Zabbix，必须写真实值。
      host.displayIp || host.ip || '',
      PROTOCOL_LABEL[host.protocol] || host.protocol || '未知',
      item.nameZh || item.name || '',
      severityLabel(severity),
      item.name || '',
      formatTime(item.clock),
      item.acknowledged ? '已确认' : '未确认',
      item.ackUser || '',
      formatTime(item.ackClock),
      formatTime(item.recoveryClock),
      item.recovered ? '已恢复' : '持续中',
      host.statusLabel || '',
      host.typeLabel || '',
      host.group || '',
      host.port || '',
      item.id || ''
    ].map(csvEscape).join(','));
  }

  return {
    filename: `alerts-${new Date().toISOString().slice(0, 10)}.csv`,
    // 带 BOM，Excel 打开中文不乱码
    content: '﻿' + lines.join('\r\n') + '\r\n',
    count: picked.length,
    columns: ALERT_COLUMNS.map((col) => col.header)
  };
}

/**
 * 导出预览：只算条数与分布，不生成 CSV。
 * 用于前端在真正下载前告诉用户「会导出多少条、按什么分布」。
 */
async function previewAlerts(filter = {}) {
  const picked = await collectAlerts(filter);
  const bySeverity = {};
  const byHost = {};
  const byProblemState = { 持续中: 0, 已恢复: 0 };
  let acknowledged = 0;
  for (const item of picked) {
    const sev = severityLabel(item.severity);
    bySeverity[sev] = (bySeverity[sev] || 0) + 1;
    const host = item.host || '未知主机';
    byHost[host] = (byHost[host] || 0) + 1;
    byProblemState[item.recovered ? '已恢复' : '持续中'] += 1;
    if (item.acknowledged) acknowledged += 1;
  }
  return {
    count: picked.length,
    bySeverity,
    byHost,
    byProblemState,
    acknowledged,
    unacknowledged: picked.length - acknowledged,
    hosts: Object.keys(byHost).length
  };
}

/**
 * 把 HTTP 查询参数整理成筛选条件对象。
 * 集中在一处解析，避免导出与预览两个接口的参数口径出现偏差。
 */
function buildFilter(query, eventids = []) {
  const num = (key) => {
    const raw = query.get(key);
    if (raw == null || raw === '') return 0;
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  };
  return {
    scope: query.get('scope') || 'current',
    severity: query.get('severity') || 'all',
    severities: query.get('severities') || '',
    host: query.get('host') || '',
    hostIds: query.get('hostIds') || '',
    keyword: query.get('keyword') || '',
    hours: num('hours'),
    from: num('from'),
    to: num('to'),
    ack: query.get('ack') || 'all',
    problemState: query.get('problemState') || 'all',
    unackOnly: query.get('unack') === '1',
    eventids,
    sortBy: query.get('sortBy') || 'severity',
    sortDir: query.get('sortDir') || 'desc'
  };
}

module.exports = {
  ALERT_COLUMNS,
  ALERT_HEADER,
  exportAlertsCsv,
  previewAlerts,
  collectAlerts,
  buildFilter,
  filterAlerts,
  sortAlerts,
  formatTime
};
