'use strict';

/**
 * 设备与模板管理：删除设备、设备导入导出、模板列表与导入导出、模板关联。
 *
 * 与 zabbix.js 分开的原因：这里偏"写操作 + 文件格式转换"，
 * 而 zabbix.js 是通用 API 客户端与只读数据归一化。
 */

const zabbix = require('./zabbix');

const TYPE_LABEL = { network: '网络设备', server: '服务器', host: '虚拟主机', other: '其他设备' };
const TYPE_FROM_LABEL = {
  网络设备: 'network', 网络: 'network', 交换机: 'network', 路由器: 'network', network: 'network',
  服务器: 'server', server: 'server', linux: 'server', windows: 'server',
  虚拟主机: 'host', 虚拟化: 'host', host: 'host', hypervisor: 'host',
  其他设备: 'other', 其他: 'other', other: 'other'
};
const MODE_FROM_LABEL = {
  snmp: 'snmp', snmpv2: 'snmp', snmpv1: 'snmp', snmpv3: 'snmp', 'snmp协议': 'snmp',
  agent: 'agent', 'zabbix agent': 'agent', zabbixagent: 'agent', agent2: 'agent', agent协议: 'agent',
  ipmi: 'ipmi', 'ipmi agent': 'ipmi', ipmibmc: 'ipmi', 'ipmi协议': 'ipmi', 'ipmi（带外）': 'ipmi', '带外': 'ipmi',
  jmx: 'jmx', 'jmx agent': 'jmx', 'jmx协议': 'jmx'
};

/** 设备 CSV 列定义：header 用于导出，aliases 用于导入时的表头匹配 */
const DEVICE_COLUMNS = [
  { key: 'host', header: '主机名', aliases: ['host', '主机名', '主机', 'technical host name'], required: true },
  { key: 'name', header: '显示名称', aliases: ['name', '显示名称', '名称'] },
  { key: 'ip', header: 'IP地址', aliases: ['ip', 'IP地址', 'ip地址', '地址'] },
  { key: 'type', header: '设备类型', aliases: ['type', '设备类型', '类型'] },
  { key: 'mode', header: '采集方式', aliases: ['mode', '采集方式', '方式', '协议'] },
  { key: 'port', header: '端口', aliases: ['port', '端口'] },
  { key: 'group', header: '主机组', aliases: ['group', '主机组', '分组', '所属分组'] },
  { key: 'template', header: '关联模板', aliases: ['template', '关联模板', '模板'] },
  { key: 'description', header: '描述', aliases: ['description', '描述', '备注'] },
  { key: 'snmpVersion', header: 'SNMP版本', aliases: ['snmpversion', 'snmp版本', '版本'] },
  { key: 'community', header: '团体名', aliases: ['community', '团体名', '只读团体名', '团体字串'] }
];

const CSV_HEADER = DEVICE_COLUMNS.map((col) => col.header).join(',');

/* ---------------- CSV 基础工具 ---------------- */

function csvEscape(value) {
  const text = String(value == null ? '' : value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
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
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((item) => item.some((cell) => String(cell).trim() !== ''));
}

function normalizeHeader(text) {
  return String(text || '').trim().toLowerCase().replace(/[\s_\-（）()]/g, '');
}

function splitList(text) {
  return String(text || '')
    .split(/[;；,，|\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/* ---------------- 设备读取 ---------------- */

async function fetchHostsDetailed() {
  // 直接复用 zabbix.fetchHosts 的归一化结果，
  // 保证设备页与导出的 CSV 在分组、模板、类型判定上完全一致
  const hosts = await zabbix.fetchHosts();
  return hosts.map((host) => ({
    id: host.id,
    host: host.host,
    name: host.name,
    // ip 是 Zabbix 里的真实值：CSV 导出/再导入必须用它。
    // displayIp / rawIp 只用于界面展示（回环地址换对外地址），导出时不用。
    ip: host.ip,
    displayIp: host.displayIp,
    rawIp: host.rawIp,
    port: host.port,
    protocol: host.protocol,
    mode: host.mode,
    type: host.type,
    groups: host.groups,
    group: host.group,
    templates: host.templates,
    description: host.description
  }));
}

/* ---------------- 设备分组管理 ---------------- */

/** Zabbix 内置组（不允许删除） */
const INTERNAL_GROUPS = new Set(['Zabbix servers', 'Discovered hosts', 'Templates']);
function isInternalGroupName(name) {
  return INTERNAL_GROUPS.has(String(name || ''));
}

/** 读取全部主机组，并统计每个组内的主机数（含只读/不可编辑标记） */
async function fetchGroups() {
  const groups = await zabbix.call('hostgroup.get', {
    // Zabbix 8.0 的 hostgroup.get output 仅接受 groupid/name/flags/uuid，
    // 传 internal 会报 Invalid parameter "/output/4"
    output: ['groupid', 'name', 'flags'],
    selectHosts: ['hostid', 'name'],
    sortfield: 'name'
  });
  return (groups || []).map((item) => ({
    id: item.groupid,
    name: item.name,
    hostCount: (item.hosts || []).length,
    hosts: (item.hosts || []).map((h) => h.name),
    // flags=1 表示 Zabbix 自动发现创建的组，只读
    readonly: Number(item.flags || 0) === 1 || isInternalGroupName(item.name)
  }));
}

async function createGroup(name) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('分组名称不能为空');
  if (clean.length > 64) throw new Error('分组名称不能超过 64 个字符');
  const created = await zabbix.call('hostgroup.create', { name: clean });
  zabbix.clearCache();
  return { groupid: created.groupids[0], name: clean };
}

async function renameGroup(id, name) {
  const groupId = String(id || '').trim();
  if (!/^\d+$/.test(groupId)) throw new Error('请选择有效的分组');
  const clean = String(name || '').trim();
  if (!clean) throw new Error('分组名称不能为空');
  if (clean.length > 64) throw new Error('分组名称不能超过 64 个字符');
  await zabbix.call('hostgroup.update', { groupid: groupId, name: clean });
  zabbix.clearCache();
  return { groupid: groupId, name: clean };
}

async function deleteGroups(ids) {
  const list = (Array.isArray(ids) ? ids : [ids])
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d+$/.test(id));
  if (!list.length) throw new Error('请选择要删除的分组');
  // 先取名称与主机数，避免误删有设备的分组
  const groups = await zabbix.call('hostgroup.get', {
    groupids: list,
    output: ['groupid', 'name', 'flags'],
    selectHosts: ['hostid']
  });
  if (!groups || !groups.length) throw new Error('分组不存在');
  const nonEmpty = groups.filter((g) => (g.hosts || []).length);
  if (nonEmpty.length) {
    throw new Error(`分组 ${nonEmpty.map((g) => g.name).join('、')} 下仍有设备，请先移出设备再删除`);
  }
  const readonly = groups.filter((g) => Number(g.flags || 0) === 1 || isInternalGroupName(g.name));
  if (readonly.length) {
    throw new Error(`分组 ${readonly.map((g) => g.name).join('、')} 为系统分组，不能删除`);
  }
  await zabbix.call('hostgroup.delete', list);
  zabbix.clearCache();
  return { groupids: list, removed: groups.map((g) => ({ id: g.groupid, name: g.name })) };
}

/** 把设备加入或移出分组 */
async function assignGroupMembers(hostids, groupid, action = 'add') {
  const ids = (Array.isArray(hostids) ? hostids : String(hostids || '').split(','))
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d+$/.test(id));
  const gid = String(groupid || '').trim();
  if (!ids.length) throw new Error('请选择要操作的设备');
  if (!/^\d+$/.test(gid)) throw new Error('请选择有效的分组');
  const hosts = await zabbix.call('host.get', {
    hostids: ids,
    output: ['hostid', 'name'],
    selectHostGroups: ['groupid', 'name']
  });
  if (!hosts || !hosts.length) throw new Error('设备不存在');
  let changed = 0;
  for (const host of hosts) {
    const current = (host.hostgroups || []).map((g) => String(g.groupid));
    const has = current.includes(gid);
    const next = action === 'remove' ? current.filter((id) => id !== gid) : [...new Set([...current, gid])];
    if (has === (action !== 'remove')) continue;
    await zabbix.call('host.update', {
      hostid: host.hostid,
      groups: next.map((groupid) => ({ groupid }))
    });
    changed += 1;
  }
  zabbix.clearCache();
  return { groupid: gid, total: hosts.length, changed, action };
}

/** 生成设备导入用 CSV 模板（表头 + 两行示例） */
function deviceImportTemplate() {
  const lines = [CSV_HEADER];
  const examples = [
    {
      host: 'SW-CORE-01', name: '核心交换机-01', ip: '10.20.0.1', type: '网络设备',
      mode: 'SNMP', port: '161', group: '网络设备', template: 'HW_SW VRP by SNMP',
      description: '示例：华为交换机', snmpVersion: '2', community: ''
    },
    {
      host: 'SRV-WEB-01', name: 'Web服务器-01', ip: '10.20.0.10', type: '服务器',
      mode: 'Agent', port: '10050', group: '服务器', template: 'Linux by Zabbix agent',
      description: '示例：Linux 服务器', snmpVersion: '', community: ''
    }
  ];
  for (const item of examples) {
    lines.push(DEVICE_COLUMNS.map((col) => csvEscape(item[col.key] || '')).join(','));
  }
  return {
    filename: '设备导入模板.csv',
    content: '﻿' + lines.join('\r\n') + '\r\n'
  };
}

/* ---------------- 删除设备 ---------------- */

async function deleteHosts(ids) {
  const list = (Array.isArray(ids) ? ids : [ids])
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d+$/.test(id));
  if (!list.length) throw new Error('请选择要删除的设备');
  if (list.length > 200) throw new Error('单次最多删除 200 台设备');

  // 删除前先取出设备名，便于前端提示与日志留痕
  const hosts = await zabbix.call('host.get', {
    hostids: list,
    output: ['hostid', 'host', 'name']
  });
  const result = await zabbix.call('host.delete', list);
  zabbix.clearCache();
  return {
    hostids: (result && result.hostids) || list,
    removed: (hosts || []).map((h) => ({ id: h.hostid, host: h.host, name: h.name }))
  };
}

/* ---------------- 设备导出 ---------------- */

async function exportDevicesCsv(filter = {}) {
  const hosts = await fetchHostsDetailed();
  const type = String(filter.type || '').trim();
  const group = String(filter.group || '').trim();
  const keyword = String(filter.keyword || '').trim().toLowerCase();

  const filtered = hosts.filter((host) => {
    if (type && type !== 'all' && host.type !== type) return false;
    if (group && group !== 'all' && !host.groups.includes(group)) return false;
    if (keyword && !`${host.name} ${host.host} ${host.ip}`.toLowerCase().includes(keyword)) return false;
    return true;
  });

  const lines = [CSV_HEADER];
  for (const host of filtered) {
    lines.push([
      host.host,
      host.name,
      host.ip,
      TYPE_LABEL[host.type] || host.type,
      host.mode === 'snmp' ? 'SNMP' : host.mode === 'agent' ? 'Agent' : host.mode === 'ipmi' ? 'IPMI' : 'JMX',
      host.port,
      host.groups.join(';'),
      host.templates.join(';'),
      host.description,
      host.mode === 'snmp' ? '2' : '',
      '' // 团体名属于凭据，导出时留空，避免明文落盘
    ].map(csvEscape).join(','));
  }
  return {
    filename: `devices-${new Date().toISOString().slice(0, 10)}.csv`,
    content: '﻿' + lines.join('\r\n') + '\r\n',
    count: filtered.length
  };
}

/* ---------------- 设备导入 ---------------- */

async function resolveGroupIds(names) {
  const ids = [];
  for (const name of names) {
    if (!name) continue;
    ids.push(await zabbix.ensureHostGroup(name));
  }
  return ids;
}

async function resolveTemplateIds(names) {
  const ids = [];
  if (!names.length) return ids;
  const found = await zabbix.call('template.get', {
    output: ['templateid', 'name', 'template'],
    selectHosts: ['hostid']
  });
  const index = new Map();
  for (const item of found || []) {
    const label = item.name || item.template;
    index.set(String(label).toLowerCase(), item.templateid);
    index.set(String(item.template || '').toLowerCase(), item.templateid);
  }
  const missing = [];
  for (const name of names) {
    const id = index.get(String(name).toLowerCase());
    if (id) ids.push(String(id));
    else missing.push(name);
  }
  return { ids, missing };
}

function normalizeDeviceRow(row) {
  const typeKey = TYPE_FROM_LABEL[String(row.type || '').trim().toLowerCase()];
  const modeKey = MODE_FROM_LABEL[String(row.mode || '').trim().toLowerCase()];
  const snmpVersionRaw = String(row.snmpVersion || '').trim();
  return {
    host: String(row.host || '').trim(),
    name: String(row.name || '').trim(),
    ip: String(row.ip || '').trim(),
    type: typeKey || 'other',
    mode: modeKey || 'snmp',
    port: String(row.port || '').trim(),
    group: String(row.group || '').trim(),
    templates: splitList(row.template),
    description: String(row.description || '').trim(),
    snmpVersion: /^[123]$/.test(snmpVersionRaw) ? Number(snmpVersionRaw) : 2,
    community: String(row.community || '').trim()
  };
}

/** 把 CSV 文本解析为设备行；表头按列定义匹配，未知表头按顺序回退 */
function parseDeviceCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { rows: [], errors: ['CSV 内容为空'] };

  const header = rows[0].map(normalizeHeader);
  const isHeader = DEVICE_COLUMNS.some((col) => col.aliases.some((alias) => header.includes(normalizeHeader(alias))));
  let mapping;
  let dataRows;

  if (isHeader) {
    mapping = header.map((cell) => {
      const found = DEVICE_COLUMNS.find((col) => col.aliases.some((alias) => normalizeHeader(alias) === cell));
      return found ? found.key : null;
    });
    dataRows = rows.slice(1);
  } else {
    mapping = DEVICE_COLUMNS.map((col) => col.key);
    dataRows = rows;
  }

  const parsed = [];
  dataRows.forEach((cells, index) => {
    const obj = {};
    mapping.forEach((key, col) => {
      if (!key) return;
      obj[key] = cells[col] == null ? '' : String(cells[col]).trim();
    });
    if (!obj.host && !obj.ip) return;
    parsed.push({ line: index + (isHeader ? 2 : 1), device: normalizeDeviceRow(obj) });
  });
  return { rows: parsed, errors: [] };
}

async function importDevices(input) {
  let rows;
  if (Array.isArray(input.devices)) {
    rows = input.devices.map((item, index) => ({ line: index + 1, device: normalizeDeviceRow(item) }));
  } else if (typeof input.csv === 'string') {
    const parsed = parseDeviceCsv(input.csv);
    if (parsed.errors.length) throw new Error(parsed.errors.join('；'));
    rows = parsed.rows;
  } else {
    throw new Error('请提供 csv 文本或 devices 数组');
  }
  if (!rows.length) throw new Error('没有解析到有效的设备数据');
  if (rows.length > 500) throw new Error('单次最多导入 500 台设备');

  const results = [];
  for (const row of rows) {
    const device = row.device;
    try {
      if (!device.host) throw new Error('主机名不能为空');
      if (!device.ip) throw new Error('IP地址不能为空');
      const groupIds = device.group ? await resolveGroupIds(splitList(device.group)) : [];
      const resolved = await resolveTemplateIds(device.templates);
      const payload = {
        host: device.host,
        name: device.name || device.host,
        ip: device.ip,
        type: device.type,
        mode: device.mode,
        // 端口留空时由 zabbix.createHost 按采集方式取默认值（161/10050/623/12345），
        // 避免这里再维护一份会与后端分叉的端口表
        port: device.port || '',
        description: device.description,
        groupIds,
        templateIds: resolved.ids
      };
      if (device.mode === 'snmp') {
        payload.snmpVersion = device.snmpVersion;
        if (device.community) payload.community = device.community;
      }
      const created = await zabbix.createHost(payload);
      results.push({
        line: row.line,
        ok: true,
        host: device.host,
        hostids: created.hostids,
        warning: resolved.missing.length ? `模板不存在：${resolved.missing.join('、')}` : ''
      });
    } catch (err) {
      results.push({ line: row.line, ok: false, host: device.host || '', error: err.message });
    }
  }
  zabbix.clearCache();
  const created = results.filter((item) => item.ok).length;
  return { total: results.length, created, failed: results.length - created, results };
}

/* ---------------- 模板管理 ---------------- */

// 模板名称中文化：把 Zabbix 官方模板名里的通用词翻译为中文，
// 专有名词（厂商/产品/协议）保留原文，避免误译。
const TEMPLATE_TRANSLATIONS = [
  [/^Linux by Zabbix agent active$/i, 'Linux 服务器（Zabbix Agent 主动模式）'],
  [/^Linux by Zabbix agent$/i, 'Linux 服务器（Zabbix Agent）'],
  [/^Windows by Zabbix agent active$/i, 'Windows 服务器（Zabbix Agent 主动模式）'],
  [/^Windows by Zabbix agent$/i, 'Windows 服务器（Zabbix Agent）'],
  [/^Zabbix server$/i, 'Zabbix Server 自监控'],
  [/^Zabbix proxy$/i, 'Zabbix Proxy 自监控'],
  [/^ICMP Ping$/i, 'ICMP Ping 探测'],
  [/^SNMP device$/i, 'SNMP 设备通用模板'],
  [/^Network device$/i, '网络设备通用模板'],
  [/^HW_SW VRP by SNMP$/i, '华为 VRP 交换机（SNMP）'],
  [/^Huawei VRP by SNMP$/i, '华为 VRP（SNMP）'],
  [/^H3C Comware by SNMP$/i, '新华三 Comware（SNMP）'],
  [/^Ruijie by SNMP$/i, '锐捷 RGOS（SNMP）'],
  [/^ZTE by SNMP$/i, '中兴设备（SNMP）'],
  [/^Cisco IOS by SNMP$/i, '思科 IOS（SNMP）'],
  [/^APC UPS by SNMP$/i, 'APC UPS 不间断电源（SNMP）']
];

function translateTemplateName(name) {
  const raw = String(name || '');
  for (const [pattern, template] of TEMPLATE_TRANSLATIONS) {
    if (pattern.test(raw)) return template;
  }
  // 通用后缀翻译：把 "xxx by Zabbix agent" 变成 "xxx（Zabbix Agent）"
  let result = raw;
  result = result.replace(/\s+by\s+Zabbix\s+agent\s+active$/i, '（Zabbix Agent 主动模式）');
  result = result.replace(/\s+by\s+Zabbix\s+agent$/i, '（Zabbix Agent）');
  result = result.replace(/\s+by\s+SNMP$/i, '（SNMP）');
  result = result.replace(/\s+by\s+HTTP$/i, '（HTTP）');
  result = result.replace(/\s+by\s+JMX$/i, '（JMX）');
  result = result.replace(/\s+by\s+IPMI$/i, '（IPMI）');
  result = result.replace(/\s+by\s+Docker$/i, '（Docker）');
  result = result.replace(/\s+by\s+Zabbix\s+trap$/i, '（Zabbix Trap）');
  result = result.replace(/\s+by\s+script$/i, '（脚本）');
  return result;
}

async function fetchTemplates() {
  // 计数走 select* 子查询本地统计：
  // item.get / trigger.get / graph.get 全局取回的是「展开后的有效项」，
  // 其 templateid 多为 0，无法据此反推模板自身的对象数量。
  const templates = await zabbix.call('template.get', {
    output: ['templateid', 'name', 'template', 'description'],
    selectHosts: ['hostid', 'name'],
    selectTemplateGroups: ['groupid', 'name'],
    selectItems: ['itemid'],
    selectTriggers: ['triggerid'],
    selectGraphs: ['graphid'],
    limitSelects: 100000,
    sortfield: 'name'
  });

  return (templates || []).map((item) => {
    const name = item.name || item.template;
    return {
    id: item.templateid,
    name,
    nameZh: translateTemplateName(name),
    description: item.description || '',
    groups: (item.templategroups || []).map((g) => g.name),
    hosts: (item.hosts || []).map((h) => h.name),
    hostCount: (item.hosts || []).length,
    items: (item.items || []).length,
    triggers: (item.triggers || []).length,
    graphs: (item.graphs || []).length
    };
  });
}

const TEMPLATE_IMPORT_RULES = {
  templates: { createMissing: true, updateExisting: true },
  items: { createMissing: true, updateExisting: true },
  discoveryRules: { createMissing: true, updateExisting: true },
  triggers: { createMissing: true, updateExisting: true },
  graphs: { createMissing: true, updateExisting: true },
  httptests: { createMissing: true, updateExisting: true },
  valueMaps: { createMissing: true, updateExisting: true },
  templateLinkage: { createMissing: true }
};

async function exportTemplatesXml(ids) {
  const list = (Array.isArray(ids) ? ids : String(ids || '').split(','))
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d+$/.test(id));
  if (!list.length) throw new Error('请选择要导出的模板');
  if (list.length > 40) throw new Error('单次最多导出 40 个模板，请分批导出');
  // Zabbix 8.0 的 configuration.export 用 options.templates（不是 options.templateids）
  const source = await zabbix.call('configuration.export', {
    options: { templates: list },
    format: 'xml'
  }, { timeout: 120000 });
  return {
    filename: `templates-${new Date().toISOString().slice(0, 10)}.xml`,
    content: source
  };
}

async function importTemplateXml(source) {
  const xml = String(source || '').trim();
  if (!xml) throw new Error('模板 XML 内容不能为空');
  if (!/<zabbix_export/i.test(xml)) throw new Error('不是有效的 Zabbix 导出文件');
  const result = await zabbix.call('configuration.import', {
    format: 'xml',
    source: xml,
    rules: TEMPLATE_IMPORT_RULES,
    returnMissingObjects: true
  }, { timeout: 300000 });
  zabbix.clearCache();
  return result;
}

/** 为已有主机关联 / 解除关联模板 */
async function linkHostTemplates(hostid, templateids, action = 'link') {
  const hostId = String(hostid || '').trim();
  if (!/^\d+$/.test(hostId)) throw new Error('请选择有效的主机');
  const ids = (Array.isArray(templateids) ? templateids : String(templateids || '').split(','))
    .map((id) => String(id || '').trim())
    .filter((id) => /^\d+$/.test(id));
  if (!ids.length) throw new Error('请选择要操作的模板');

  const host = await zabbix.call('host.get', {
    hostids: [hostId],
    output: ['hostid', 'host', 'name'],
    selectParentTemplates: ['templateid', 'name']
  });
  if (!host || !host.length) throw new Error('主机不存在');
  const current = (host[0].parentTemplates || []).map((t) => String(t.templateid));
  const next = action === 'unlink'
    ? current.filter((id) => !ids.includes(id))
    : [...new Set([...current, ...ids])];

  await zabbix.call('host.update', {
    hostid: hostId,
    templates: next.map((templateid) => ({ templateid }))
  });
  zabbix.clearCache();
  return {
    hostid: hostId,
    name: host[0].name,
    templates: next,
    linked: action !== 'unlink'
  };
}

module.exports = {
  DEVICE_COLUMNS,
  CSV_HEADER,
  parseCsv,
  parseDeviceCsv,
  fetchHostsDetailed,
  fetchGroups,
  createGroup,
  renameGroup,
  deleteGroups,
  assignGroupMembers,
  deviceImportTemplate,
  deleteHosts,
  exportDevicesCsv,
  importDevices,
  fetchTemplates,
  exportTemplatesXml,
  importTemplateXml,
  linkHostTemplates,
  TYPE_LABEL
};
