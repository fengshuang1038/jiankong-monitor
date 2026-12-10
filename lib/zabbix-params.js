'use strict';

/**
 * Zabbix 参数管理（立即生效类）。
 *
 * 覆盖三类运维最常用的参数：
 *   1. 采集间隔   —— item.delay，按监控项类别 + 作用域（模板 / 主机组 / 主机）批量调整
 *   2. 采集超时   —— item.timeout（Zabbix 8.0 已把超时收敛到监控项级）
 *   3. 告警阈值   —— 用户宏 usermacro（Zabbix 8.0 的宏统一挂在模板 / 主机上）
 *
 * 这些改动写完即生效，不需要重启 Zabbix Server。
 * 服务端启动参数（进程数、缓存等）见 lib/server-conf.js。
 */

const zabbix = require('./zabbix');

/**
 * 监控项分类。
 * Zabbix 8.0 的 item type：0=Agent 3=简单检查 5=Agent(active) 7=Trapper
 * 11=数据库 12=IPMI 13=SSH 15=计算 16=JMX 17=SNMP Trap 18=依赖项
 * 19=HTTP Agent 20=SNMP Agent 21=脚本 22=浏览器 24=浏览器监控
 *
 * 注意：type=3（简单检查）除了 ICMP 探测，还包括 system.uptime / agent.ping /
 * net.tcp.service 等内置检查项，所以 ICMP 必须**按 key 前缀**识别，不能只看 type，
 * 否则会把上百个内置检查项误算成 ICMP 并被批量改掉采集间隔。
 */
const CATEGORIES = [
  { id: 'icmp', title: 'ICMP 探测', desc: 'icmpping / icmppingsec / icmppingloss 三类探测项', types: [], keyPrefix: ['icmpping'] },
  { id: 'snmp', title: 'SNMP 采集', desc: '通过 SNMP 协议采集的监控项', types: [20, 1, 4, 6], keyPrefix: [] },
  { id: 'agent', title: 'Agent 采集', desc: '通过 Zabbix Agent 采集的监控项', types: [0, 5, 7], keyPrefix: [] },
  { id: 'simple', title: '其它简单检查', desc: 'system.uptime、agent.ping、net.tcp.service 等内置检查项', types: [3], keyPrefix: [] },
  { id: 'dependent', title: '依赖项', desc: '由其它监控项计算派生，通常不需要单独调整', types: [18], keyPrefix: [] },
  { id: 'other', title: '其它类型', desc: 'JMX、IPMI、脚本、HTTP Agent 等', types: [15, 16, 19, 21, 11, 12, 13, 17, 22, 24, 10, 8, 9], keyPrefix: [] }
];

const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

/** 常见的固定采集间隔选项 */
const DELAY_PRESETS = ['30s', '1m', '2m', '3m', '5m', '10m', '15m', '30m', '1h', '6h', '12h', '1d'];

/** 形如 30s / 5m / 1h 的固定间隔；调度型（0;m0-59s3）与宏型（{$X}）不算 */
const FIXED_DELAY = /^\d+[smhd]$/;

/**
 * 判断监控项属于哪个分类。
 */
function classifyItem(item) {
  const type = Number(item.type);
  for (const cat of CATEGORIES) {
    if (cat.keyPrefix.some((p) => String(item.key_ || '').toLowerCase().startsWith(p))) return cat.id;
  }
  for (const cat of CATEGORIES) {
    if (cat.types.includes(type)) return cat.id;
  }
  return 'other';
}

/**
 * 校验采集间隔写法。支持 30s/5m/1h/1d 这类固定间隔。
 */
function normalizeDelay(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) throw new Error('采集间隔不能为空');
  if (!FIXED_DELAY.test(text)) {
    throw new Error('采集间隔格式应为 30s / 5m / 1h / 1d 这样的固定间隔');
  }
  return text;
}

/**
 * 拉取全部启用中的监控项（模板主项 + 主机派生项）。
 */
async function fetchAllItems() {
  const raw = await zabbix.call('item.get', {
    output: ['itemid', 'key_', 'type', 'delay', 'timeout', 'interfaceid', 'templateid', 'hostid', 'status', 'name'],
    filter: { status: 0 },
    limit: 30000
  });
  return raw || [];
}

/**
 * 统计各类监控项的采集间隔分布。
 */
async function fetchCollection() {
  const items = await fetchAllItems();
  const masters = items.filter((i) => !i.interfaceid || i.interfaceid === '0');
  const derived = items.filter((i) => i.interfaceid && i.interfaceid !== '0');

  const stat = (list) => {
    const byCategory = {};
    for (const cat of CATEGORIES) byCategory[cat.id] = { total: 0, fixed: 0, scheduled: 0, macro: 0, dist: {} };
    for (const item of list) {
      const cat = classifyItem(item);
      const bucket = byCategory[cat];
      if (!bucket) continue;
      bucket.total += 1;
      const delay = String(item.delay || '');
      if (FIXED_DELAY.test(delay)) {
        bucket.fixed += 1;
        bucket.dist[delay] = (bucket.dist[delay] || 0) + 1;
      } else if (/^\{.*\}$/.test(delay)) {
        bucket.macro += 1;
      } else {
        bucket.scheduled += 1;
      }
    }
    for (const cat of CATEGORIES) {
      const b = byCategory[cat.id];
      b.dist = Object.entries(b.dist).sort((x, y) => y[1] - x[1]).slice(0, 8)
        .map(([delay, count]) => ({ delay, count }));
      b.suggested = suggestDelay(b.dist);
    }
    return byCategory;
  };

  return {
    categories: CATEGORIES.map((c) => ({
      id: c.id,
      title: c.title,
      desc: c.desc,
      template: stat(masters)[c.id],
      host: stat(derived)[c.id]
    })),
    presets: DELAY_PRESETS,
    totals: { templates: masters.length, hosts: derived.length }
  };
}

/** 从分布里挑一个最常见的固定间隔作为建议值 */
function suggestDelay(dist) {
  if (!dist || !dist.length) return null;
  const top = dist[0];
  return top.count > 1 ? top.delay : null;
}

/**
 * 解析作用域对应的目标监控项。
 * scope:
 *   template —— 改模板主项，影响所有继承该模板的主机（真正的「全局」）
 *   group   —— 改某主机组下主机的主机派生项
 *   host    —— 改指定主机的派生项
 */
async function resolveTargets({ scope, category, groupids, hostids }) {
  const items = await fetchAllItems();
  const cat = CATEGORY_MAP.get(category);
  if (!cat) throw new Error('未知的监控项分类');

  let pool = items;
  if (scope === 'template') {
    pool = items.filter((i) => !i.interfaceid || i.interfaceid === '0');
  } else {
    pool = items.filter((i) => i.interfaceid && i.interfaceid !== '0');
  }

  let hostIds = null;
  if (scope === 'group') {
    const groups = Array.isArray(groupids) ? groupids.filter(Boolean) : [];
    if (!groups.length) throw new Error('请至少选择一个主机组');
    const hosts = await zabbix.call('host.get', {
      groupids: groups.map(String),
      output: ['hostid'],
      limit: 5000
    });
    hostIds = new Set((hosts || []).map((h) => String(h.hostid)));
  } else if (scope === 'host') {
    const list = Array.isArray(hostids) ? hostids.filter(Boolean).map(String) : [];
    if (!list.length) throw new Error('请至少选择一台设备');
    hostIds = new Set(list);
  }

  const targets = pool.filter((item) => {
    if (classifyItem(item) !== category) return false;
    if (hostIds && !hostIds.has(String(item.hostid))) return false;
    return true;
  });

  return { targets, cat };
}

/**
 * 预览：返回将被修改的监控项数量与当前值分布（不写入）。
 */
async function previewCollection(payload) {
  const { targets, cat } = await resolveTargets(payload);
  const dist = {};
  for (const t of targets) {
    const d = String(t.delay || '');
    dist[d] = (dist[d] || 0) + 1;
  }
  return {
    category: cat.id,
    categoryTitle: cat.title,
    scope: payload.scope,
    count: targets.length,
    distribution: Object.entries(dist).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([delay, count]) => ({ delay, count }))
  };
}

/**
 * 应用采集间隔。只改 key_ 匹配的固定间隔项，调度型与宏型保持不动。
 */
async function updateCollection(payload) {
  const delay = normalizeDelay(payload.delay);
  const { targets } = await resolveTargets(payload);

  let ok = 0;
  let fail = 0;
  let skipped = 0;
  const errors = [];
  const CHUNK = 50;

  for (let i = 0; i < targets.length; i += CHUNK) {
    const chunk = targets.slice(i, i + CHUNK);
    for (const item of chunk) {
      if (!FIXED_DELAY.test(String(item.delay || ''))) {
        skipped += 1;
        continue;
      }
      if (String(item.delay) === delay) continue;
      try {
        await zabbix.call('item.update', { itemid: item.itemid, delay });
        ok += 1;
      } catch (err) {
        fail += 1;
        if (errors.length < 5) errors.push(`${item.name || item.key_}: ${err.message}`);
      }
    }
  }
  zabbix.clearCache();
  return { ok, fail, skipped, total: targets.length, delay, errors };
}

/**
 * 统计超时现状（item.timeout 为空表示用服务端默认值）。
 */
async function fetchTimeouts() {
  const items = await fetchAllItems();
  const byCategory = {};
  for (const cat of CATEGORIES) byCategory[cat.id] = { total: 0, empty: 0, dist: {} };
  for (const item of items) {
    const cat = classifyItem(item);
    const bucket = byCategory[cat];
    if (!bucket) continue;
    bucket.total += 1;
    const t = String(item.timeout || '').trim();
    if (!t) bucket.empty += 1;
    else bucket.dist[t] = (bucket.dist[t] || 0) + 1;
  }
  for (const cat of CATEGORIES) {
    const b = byCategory[cat.id];
    b.dist = Object.entries(b.dist).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([timeout, count]) => ({ timeout, count }));
  }
  return { categories: CATEGORIES.map((c) => ({ id: c.id, title: c.title, ...byCategory[c.id] })) };
}

/**
 * 批量设置监控项超时。timeout 形如 3s、10s。
 */
async function updateTimeouts(payload) {
  const text = String(payload.timeout == null ? '' : payload.timeout).trim();
  if (!/^\d+[smhd]$/.test(text)) throw new Error('超时格式应为 3s / 10s 这类写法');
  const seconds = Number(text.slice(0, -1)) * ({ s: 1, m: 60, h: 3600, d: 86400 }[text.slice(-1)] || 1);
  if (seconds < 1 || seconds > 3600) throw new Error('超时需在 1s 到 1h 之间');

  const { targets } = await resolveTargets(payload);
  let ok = 0;
  let fail = 0;
  const errors = [];
  for (const item of targets) {
    if (String(item.timeout || '') === text) continue;
    try {
      await zabbix.call('item.update', { itemid: item.itemid, timeout: text });
      ok += 1;
    } catch (err) {
      fail += 1;
      if (errors.length < 5) errors.push(`${item.name || item.key_}: ${err.message}`);
    }
  }
  zabbix.clearCache();
  return { ok, fail, total: targets.length, timeout: text, errors };
}

/**
 * 列出告警阈值宏。
 * Zabbix 8.0 的用户宏挂在模板 / 主机上，这里按宏名聚合，方便一次改全部同名宏。
 */
async function fetchMacros(keyword) {
  const raw = await zabbix.call('usermacro.get', {
    output: ['hostmacroid', 'hostid', 'macro', 'value', 'description', 'type'],
    limit: 30000
  });
  const hosts = await zabbix.call('host.get', {
    output: ['hostid', 'host'],
    selectParentTemplates: ['templateid', 'host'],
    limit: 5000
  });
  const hostName = new Map();
  (hosts || []).forEach((h) => hostName.set(String(h.hostid), h.host));
  const templateNames = await zabbix.call('template.get', { output: ['templateid', 'host'], limit: 5000 });
  (templateNames || []).forEach((t) => hostName.set(String(t.templateid), t.host));

  const word = String(keyword || '').trim().toLowerCase();
  const grouped = new Map();
  for (const m of raw || []) {
    const macro = m.macro || '';
    if (word && !macro.toLowerCase().includes(word) && !String(m.value || '').toLowerCase().includes(word)) continue;
    const g = grouped.get(macro) || { macro, values: {}, count: 0, description: m.description || '', scope: new Set() };
    g.values[m.value] = (g.values[m.value] || 0) + 1;
    g.count += 1;
    g.scope.add(hostName.get(String(m.hostid)) || `hostid:${m.hostid}`);
    if (!g.description && m.description) g.description = m.description;
    grouped.set(macro, g);
  }

  const list = Array.from(grouped.values()).map((g) => ({
    macro: g.macro,
    count: g.count,
    description: g.description,
    values: Object.entries(g.values).sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count })),
    scope: Array.from(g.scope).slice(0, 6),
    scopeTotal: g.scope.size
  }));
  list.sort((a, b) => b.count - a.count);
  return { total: list.length, macros: list };
}

/**
 * 修改宏值。scope=all 时更新所有同名宏，否则只改指定对象上的同名宏。
 */
async function updateMacro(payload) {
  const macro = String(payload.macro || '').trim();
  if (!macro) throw new Error('宏名不能为空');
  const value = String(payload.value == null ? '' : payload.value).trim();
  if (!value) throw new Error('宏值不能为空');
  if (!/^\{\$.*\}$/.test(macro)) throw new Error('宏名格式应为 {$MACRO_NAME}');

  const scope = payload.scope === 'all' ? 'all' : 'object';
  let targets = [];
  if (scope === 'all') {
    const raw = await zabbix.call('usermacro.get', {
      output: ['hostmacroid', 'macro'],
      filter: { macro },
      limit: 30000
    });
    targets = raw || [];
  } else {
    const hostid = String(payload.hostid || '').trim();
    if (!hostid) throw new Error('请选择要修改的模板或主机');
    const raw = await zabbix.call('usermacro.get', {
      output: ['hostmacroid', 'macro'],
      filter: { macro, hostid },
      limit: 100
    });
    targets = raw || [];
  }
  if (!targets.length) throw new Error('没有找到可修改的同名宏');

  let ok = 0;
  let fail = 0;
  const errors = [];
  for (const t of targets) {
    try {
      await zabbix.call('usermacro.update', { hostmacroid: t.hostmacroid, value });
      ok += 1;
    } catch (err) {
      fail += 1;
      if (errors.length < 5) errors.push(`${t.hostmacroid}: ${err.message}`);
    }
  }
  zabbix.clearCache();
  return { ok, fail, total: targets.length, macro, value, errors };
}

module.exports = {
  CATEGORIES,
  DELAY_PRESETS,
  classifyItem,
  normalizeDelay,
  fetchCollection,
  previewCollection,
  updateCollection,
  fetchTimeouts,
  updateTimeouts,
  fetchMacros,
  updateMacro
};
