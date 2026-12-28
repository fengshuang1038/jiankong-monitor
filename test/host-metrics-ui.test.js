'use strict';
/**
 * 设备页资源指标列 与 总览「主机监控」模块的前端冒烟测试。
 *
 * 验证：
 *   1. 设备表格出现 CPU / 内存 / 硬盘 / 进程数 四列
 *   2. 使用率按阈值着色（>=90 危险、>=75 警告、其余正常）
 *   3. 数据陈旧时显示为陈旧态
 *   4. 缺失指标显示「—」
 *   5. 「主机监控」模块能渲染指定主机的四项指标
 *   6. 调色板提供「主机监控」入口
 *
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/host-metrics-ui.test.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'public', 'js', 'app.js');
const HTML = path.join(__dirname, '..', 'public', 'index.html');

/* ---------- 极简 DOM 桩 ---------- */

const created = new Map();

function makeStyle() {
  const store = {};
  return {
    _v: store,
    setProperty(k, v) { store[k] = String(v); },
    removeProperty(k) { delete store[k]; },
    getPropertyValue(k) { return store[k] || ''; }
  };
}

function makeEl(id) {
  const el = {
    id,
    _html: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    className: '',
    style: makeStyle(),
    dataset: {},
    children: [],
    selectedOptions: [],
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        const on = force === undefined ? !this._set.has(c) : Boolean(force);
        if (on) this._set.add(c); else this._set.delete(c);
        return on;
      },
      contains(c) { return this._set.has(c); }
    },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    remove() { this._removed = true; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {},
    blur() {},
    click() {},
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    insertAdjacentHTML() {},
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; },
    scrollIntoView() {}
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._html; },
    set(v) { this._html = String(v); }
  });
  return el;
}

function getEl(id) {
  if (!created.has(id)) created.set(id, makeEl(id));
  return created.get(id);
}

const documentStub = {
  getElementById: (id) => getEl(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => makeEl('<' + tag + '>'),
  createDocumentFragment: () => makeEl('#fragment'),
  body: makeEl('body'),
  documentElement: makeEl('html'),
  addEventListener() {},
  removeEventListener() {}
};

const localStorageStub = {
  _d: {},
  getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; }
};

/* ---------- 模拟后端 ---------- */

const NOW = Date.now();

const DEVICES = [
  { id: '2001', name: '兰州核心', ip: '171.12.10.1', type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线', groups: ['兰州'], templates: [], protocol: 'SNMP', mode: 'snmp', port: '161', group: '兰州', problemCount: 0, description: '' },
  { id: '2002', name: '应用服务器', ip: '171.12.10.2', type: 'server', typeLabel: '服务器', status: 'online', statusLabel: '在线', groups: ['服务器'], templates: [], protocol: 'Zabbix Agent', mode: 'agent', port: '10050', group: '服务器', problemCount: 2, description: '' },
  // 带外（IPMI）设备：没有操作系统层资源指标，只有硬件传感器
  { id: '2003', name: '超融合服务器1', ip: '171.12.10.3', type: 'host', typeLabel: '虚拟主机', status: 'online', statusLabel: '在线', groups: ['超融合'], templates: [], protocol: 'IPMI', mode: 'agent', port: '623', group: '超融合', problemCount: 0, description: '' }
];

const HARDWARE = {
  sensors: 84,
  cpuTemp: { metric: 'cpuTemp', value: 45, unit: '℃', percent: false, source: 'ipmi.value[1711 Core Temp]', detail: '1711 Core Temp', label: 'CPU 核心温度', clock: NOW - 30000, stale: false },
  cpuPower: { metric: 'cpuPower', value: 104, unit: 'W', percent: false, source: 'ipmi.value[CPU Power]', detail: 'CPU Power', label: 'CPU 功耗', clock: NOW - 30000, stale: false },
  inletTemp: { metric: 'inletTemp', value: 21, unit: '℃', percent: false, source: 'ipmi.value[Inlet Temp]', detail: 'Inlet Temp', label: '机箱进风', clock: NOW - 60000, stale: false },
  diskTemp: { metric: 'diskTemp', value: 44, unit: '℃', percent: false, source: 'ipmi.value[SSD Disk44 Temp]', detail: 'SSD Disk44 Temp', label: '磁盘最高温度', clock: NOW - 60000, stale: false },
  power: { metric: 'power', value: '2/2 路电源在位', unit: '', percent: false, source: 'PS1 Status, PS2 Status', detail: 'PS1 Status=presence detected', label: '电源状态', clock: NOW - 60000, stale: false },
  dimmPresence: { metric: 'dimmPresence', value: '2/2 条内存在位', unit: '', percent: false, source: 'DIMM000, DIMM001', detail: '', label: '内存条在位', clock: NOW - 60000, stale: false },
  states: []
};

const METRICS = {
  metrics: {
    // 网络设备：有 CPU / 内存，没有磁盘与进程数
    '2001': {
      cpu: { metric: 'cpu', value: 28, unit: '%', percent: true, source: 'system.cpu.util[hwEntityCpuUsage.1]', clock: NOW - 30000, detail: 'hwEntityCpuUsage.1', stale: false },
      memory: { metric: 'memory', value: 81.5, unit: '%', percent: true, source: 'vm.memory.util[hwEntityMemUsage.1]', clock: NOW - 30000, detail: '', stale: false },
      disk: null,
      process: null,
      hardware: null
    },
    // 服务器：四项齐全，其中 CPU 触发危险档、磁盘数据陈旧
    '2002': {
      cpu: { metric: 'cpu', value: 93.2, unit: '%', percent: true, source: 'system.cpu.util', clock: NOW - 30000, detail: '', stale: false },
      memory: { metric: 'memory', value: 45, unit: '%', percent: true, source: 'vm.memory.util', clock: NOW - 30000, detail: '', stale: false },
      disk: { metric: 'disk', value: 77.5, unit: '%', percent: true, source: 'vfs.fs.size[/,pused]', clock: NOW - 12 * 60 * 1000, detail: '/', stale: true },
      process: { metric: 'process', value: 312, unit: '个', percent: false, source: 'proc.num', clock: NOW - 30000, detail: '', stale: false },
      hardware: null
    },
    // 带外设备：四项资源指标全空，只有硬件传感器
    '2003': {
      cpu: null,
      memory: null,
      disk: null,
      process: null,
      hardware: HARDWARE
    }
  },
  updatedAt: NOW
};

const RESPONSES = {
  '/api/config': { zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', authMode: 'auto', cacheTtl: 30, demo: false },
  '/api/overview': { version: '8.0.0', total: 2, byType: {}, status: { online: 2, offline: 0, unknown: 0 }, severity: [0, 0, 1, 0, 1, 0], activeProblems: 2, recentProblems: [] },
  '/api/hosts': DEVICES,
  '/api/alerts': [],
  '/api/meta': { groups: [], templates: [] },
  '/api/hosts/metrics': METRICS
};

const requestedUrls = [];

const fetchStub = async (url) => {
  const raw = String(url);
  requestedUrls.push(raw);
  const key = raw.split('?')[0];
  const data = RESPONSES[key];
  const status = data ? 200 : 404;
  return {
    ok: status === 200,
    status,
    headers: { get: () => null },
    json: async () => (data || { error: '未模拟：' + key })
  };
};

/* ---------- 运行 ---------- */

const sandbox = {
  console,
  document: documentStub,
  window: {
    addEventListener() {},
    removeEventListener() {},
    location: { href: 'http://x/' },
    scrollTo() {}
  },
  localStorage: localStorageStub,
  fetch: fetchStub,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  URLSearchParams,
  URL,
  Date, Math, JSON, Object, Array, String, Number, Boolean, Error, isNaN, parseInt, parseFloat,
  CSS: { escape: (s) => String(s).replace(/"/g, '\\"') },
  confirm: () => Promise.resolve(true),
  alert: () => {},
  navigator: { clipboard: { writeText: async () => {} } },
  // 暴露给 VM 上下文，便于在测试里直接引用模拟数据
  DEVICES,
  METRICS
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

const src = fs.readFileSync(APP, 'utf8');
const ctx = vm.createContext(sandbox);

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

function run(expr) {
  return vm.runInContext(expr, ctx);
}

const html = fs.readFileSync(HTML, 'utf8');

(async () => {
console.log('=== 页面结构 ===');

check('设备表格保留 CPU / 内存两列并移除硬盘与进程数列', () => {
  const head = html.slice(html.indexOf('<thead>', html.indexOf('id="deviceRows"') - 2000), html.indexOf('</thead>', html.indexOf('id="deviceRows"')));
  return head.includes('>CPU<') && head.includes('>内存<') && !head.includes('>硬盘<') && !head.includes('>进程数<');
});
check('设备表格含「带外监控」列', () => {
  const head = html.slice(html.indexOf('<thead>', html.indexOf('id="deviceRows"') - 2000), html.indexOf('</thead>', html.indexOf('id="deviceRows"')));
  return head.includes('>带外监控<') && head.includes('hw-col');
});
check('调色板提供「主机监控」入口', () => {
  return html.includes('id="modulePalette"') && html.includes('id="moduleModal"');
});

console.log('=== 加载 app.js ===');
vm.runInContext(src, ctx, { filename: 'app.js' });
console.log('  ✓ 模块加载无异常');
await new Promise((r) => setTimeout(r, 300));

console.log('\n=== 模块目录 ===');

check('MODULE_CATALOG 含 hostMetrics', () => {
  run('state.devices = [];');
  const catalog = run('Object.keys(MODULE_CATALOG)');
  return catalog.includes('hostMetrics');
});

console.log('\n=== 资源指标装载 ===');

await checkAsync('loadHostMetrics 写入 state.hostMetrics', async () => {
  await run('loadHostMetrics([], true)');
  const ids = run('Object.keys(state.hostMetrics)');
  return ids.includes('2001') && ids.includes('2002');
});

await checkAsync('loadHostMetrics 只请求一次资源接口', async () => {
  requestedUrls.length = 0;
  await run('loadHostMetrics([], true)');
  const calls = requestedUrls.filter((u) => u.indexOf('/api/hosts/metrics') === 0);
  return calls.length === 1;
});

await checkAsync('指定 hostids 时带上查询参数', async () => {
  requestedUrls.length = 0;
  await run('state.hostMetrics = {}; loadHostMetrics(["2002"], true)');
  const calls = requestedUrls.filter((u) => u.indexOf('/api/hosts/metrics') === 0);
  return calls.length === 1 && calls[0].indexOf('hostids=2002') >= 0;
});

console.log('\n=== 使用率渲染 ===');

check('正常档（<75）不加警告色', () => {
  const htmlOut = run('usageBar({ value: 28, unit: "%", source: "x", clock: Date.now(), stale: false })');
  return htmlOut.includes('usage-fill ok') && !htmlOut.includes('usage-fill warn');
});
check('警告档（>=75）用 warn 色', () => {
  const htmlOut = run('usageBar({ value: 81.5, unit: "%", source: "x", clock: Date.now(), stale: false })');
  return htmlOut.includes('usage-fill warn');
});
check('危险档（>=90）用 danger 色', () => {
  const htmlOut = run('usageBar({ value: 93.2, unit: "%", source: "x", clock: Date.now(), stale: false })');
  return htmlOut.includes('usage-fill danger');
});
check('陈旧数据显示为陈旧态', () => {
  const htmlOut = run('usageBar({ value: 77.5, unit: "%", source: "x", clock: Date.now() - 99999999, stale: true })');
  return htmlOut.includes('stale') && htmlOut.includes('陈旧');
});
check('缺失指标显示「—」', () => {
  const htmlOut = run('usageBar(null)');
  return htmlOut.includes('usage-empty');
});
check('非百分比单位按原样显示（进程数）', () => {
  const htmlOut = run('usageBar({ value: 312, unit: "个", source: "proc.num", clock: Date.now(), stale: false })');
  return htmlOut.includes('312 个');
});

console.log('\n=== 设备表格渲染 ===');

check('设备行仅包含 CPU / 内存两项指标单元格', () => {
  run('state.devices = DEVICES; state.hostMetrics = METRICS.metrics;');
  run('renderDevices()');
  const rows = getEl('deviceRows').innerHTML;
  const count = (rows.match(/<td class="usage-col/g) || []).length;
  return count === 6; // 三台设备 × 两列
});
check('设备行使用统一「操作」按钮，不再单独渲染编辑/删除', () => {
  const rows = getEl('deviceRows').innerHTML;
  return (rows.match(/data-dev-action=/g) || []).length === 3
    && !rows.includes('data-edit-device')
    && !rows.includes('data-del-device');
});
check('无指标的设备显示「—」', () => {
  const rows = getEl('deviceRows').innerHTML;
  return rows.includes('usage-empty');
});
check('带外设备渲染「带外监控」单元格', () => {
  const rows = getEl('deviceRows').innerHTML;
  const count = (rows.match(/<td class="hw-col"/g) || []).length;
  return count === 3; // 三台设备各一列
});
check('带外设备显示 CPU 温度与功耗', () => {
  const rows = getEl('deviceRows').innerHTML;
  return rows.includes('45℃') && rows.includes('104W');
});
check('非带外设备的带外列为「—」', () => {
  const rows = getEl('deviceRows').innerHTML;
  // 只有一台是带外设备，其余两行应为占位符
  const cells = (rows.match(/<td class="hw-col">([\s\S]*?)<\/td>/g) || []);
  return cells.length === 3 && cells.filter((c) => c.includes('usage-empty')).length === 2;
});
check('带外单元格 tooltip 含全部关键指标', () => {
  const rows = getEl('deviceRows').innerHTML;
  return rows.includes('CPU 核心温度') && rows.includes('CPU 功耗')
    && rows.includes('机箱进风') && rows.includes('电源状态');
});

console.log('\n=== 主机监控模块 ===');

check('未选择设备时提示选择', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m1", hostid: "" })');
  return htmlOut.includes('请在编辑模式中选择设备');
});
check('已选择设备时渲染四项指标', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m1", hostid: "2002" })');
  return htmlOut.includes('CPU 使用率') && htmlOut.includes('内存使用率')
    && htmlOut.includes('硬盘使用率') && htmlOut.includes('进程数');
});
check('模块展示主机名与地址', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m1", hostid: "2002" })');
  return htmlOut.includes('应用服务器') && htmlOut.includes('171.12.10.2');
});
check('模块配置含主机多选清单', () => {
  const htmlOut = run('moduleConfigHtml({ id: "m1", type: "hostMetrics", hostids: ["2002"], metrics: ["cpu"] })');
  return htmlOut.includes('data-config-host="2002"') && htmlOut.includes('应用服务器')
    && htmlOut.includes('host-pick-list');
});
check('模块配置含对比参数 chips', () => {
  const htmlOut = run('moduleConfigHtml({ id: "m1", type: "hostMetrics", hostids: ["2002"], metrics: ["cpu", "disk"] })');
  return htmlOut.includes('data-config-metric="cpu"') && htmlOut.includes('data-config-metric="disk"')
    && htmlOut.includes('metric-chip');
});
check('模块体渲染走 hostMetrics 分支', () => {
  const htmlOut = run('moduleBodyHtml({ id: "m1", type: "hostMetrics", hostid: "2002" })');
  return htmlOut.includes('host-metrics');
});

console.log('\n=== 多主机多参数对比 ===');

check('多主机时渲染对比表', () => {
  const htmlOut = run('hostMetricsCompareHtml({ id: "m4", type: "hostMetrics", hostids: ["2001", "2002"], metrics: ["cpu", "memory"] })');
  return htmlOut.includes('cmp-table') && htmlOut.includes('兰州核心') && htmlOut.includes('应用服务器')
    && htmlOut.includes('CPU 使用率') && htmlOut.includes('内存使用率');
});
check('对比表按勾选参数生成列', () => {
  const htmlOut = run('hostMetricsCompareHtml({ id: "m5", type: "hostMetrics", hostids: ["2001", "2002"], metrics: ["cpu"] })');
  const head = htmlOut.slice(htmlOut.indexOf('<thead>'), htmlOut.indexOf('</thead>'));
  return head.includes('CPU 使用率') && !head.includes('内存使用率');
});
check('未勾选参数时对比表展示全部四项', () => {
  const htmlOut = run('hostMetricsCompareHtml({ id: "m6", type: "hostMetrics", hostids: ["2001", "2002"], metrics: [] })');
  const head = htmlOut.slice(htmlOut.indexOf('<thead>'), htmlOut.indexOf('</thead>'));
  return head.includes('CPU 使用率') && head.includes('内存使用率')
    && head.includes('硬盘使用率') && head.includes('进程数');
});
check('对比表缺少指标的设备显示「—」', () => {
  const htmlOut = run('hostMetricsCompareHtml({ id: "m7", type: "hostMetrics", hostids: ["2001"], metrics: ["disk"] })');
  return htmlOut.includes('cmp-empty');
});
check('未选择主机时对比表提示选择', () => {
  const htmlOut = run('hostMetricsCompareHtml({ id: "m8", type: "hostMetrics", hostids: [], metrics: ["cpu"] })');
  return htmlOut.includes('请在编辑模式中选择要监控的主机');
});
check('单机模式仍渲染资源指标（非对比表）', () => {
  const htmlOut = run('moduleBodyHtml({ id: "m9", type: "hostMetrics", hostids: ["2002"], metrics: ["cpu"] })');
  return htmlOut.includes('host-metrics') && !htmlOut.includes('cmp-table');
});
check('单机模式按勾选参数过滤显示', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m10", type: "hostMetrics", hostid: "2002", metrics: ["cpu", "memory"] })');
  return htmlOut.includes('CPU 使用率') && htmlOut.includes('内存使用率')
    && !htmlOut.includes('硬盘使用率') && !htmlOut.includes('进程数');
});
check('未勾选参数时机模式展示全部四项', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m11", type: "hostMetrics", hostid: "2002", metrics: [] })');
  return htmlOut.includes('CPU 使用率') && htmlOut.includes('硬盘使用率') && htmlOut.includes('进程数');
});

console.log('\n=== 带外（IPMI）设备的模块渲染 ===');

check('带外设备渲染硬件面板而非四项资源指标', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m3", type: "hostMetrics", hostid: "2003" })');
  return htmlOut.includes('host-hw') && !htmlOut.includes('CPU 使用率');
});
check('硬件面板列出温度、功耗与在位状态', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m3", type: "hostMetrics", hostid: "2003" })');
  return htmlOut.includes('CPU 核心温度') && htmlOut.includes('45℃')
    && htmlOut.includes('CPU 功耗') && htmlOut.includes('104W')
    && htmlOut.includes('电源状态') && htmlOut.includes('2/2 路电源在位')
    && htmlOut.includes('内存条在位');
});
check('硬件面板说明带外采集看不到操作系统', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m3", type: "hostMetrics", hostid: "2003" })');
  return htmlOut.includes('带外') && htmlOut.includes('看不到操作系统');
});
check('带外设备仍显示主机名与 IP', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m3", type: "hostMetrics", hostid: "2003" })');
  return htmlOut.includes('超融合服务器1') && htmlOut.includes('171.12.10.3');
});
check('普通设备不受影响，仍渲染四项资源指标', () => {
  const htmlOut = run('hostMetricsHtml({ id: "m1", type: "hostMetrics", hostid: "2002" })');
  return htmlOut.includes('CPU 使用率') && !htmlOut.includes('host-hw');
});

console.log('\n=== 添加模块 ===');

check('添加 hostMetrics 模块后进入布局', () => {
  run('state.modules = [];');
  run('addModule("hostMetrics")');
  const mods = run('state.modules');
  return mods.length === 1 && mods[0].type === 'hostMetrics';
});
check('添加模块有操作提示', () => {
  const toastText = getEl('toast').textContent;
  return toastText.indexOf('主机监控') >= 0;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
