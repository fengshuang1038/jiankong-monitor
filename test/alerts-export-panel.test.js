'use strict';
/**
 * 告警筛选导出面板的前端冒烟测试：
 * 验证面板结构、参数组装、等级多选、主机多选、时间范围、预览。
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/alerts-export-panel.test.js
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

const ALERTS = [
  { id: '101', name: 'Link down', nameZh: '链路断开', host: '兰州核心', hostId: '2001', severity: 4, severityLabel: '严重', clock: Date.now() - 60000, acknowledged: false, ackClock: 0, ackUser: '', recoveryClock: 0, recovered: false },
  { id: '102', name: 'Disk full', nameZh: '磁盘已满', host: '应用服务器', hostId: '2002', severity: 2, severityLabel: '警告', clock: Date.now() - 120000, acknowledged: true, ackClock: Date.now() - 60000, ackUser: 'admin', recoveryClock: 0, recovered: false }
];

const DEVICES = [
  { id: '2001', name: '兰州核心', ip: '171.12.10.1', type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线', groups: ['兰州'], templates: [] },
  { id: '2002', name: '应用服务器', ip: '171.12.10.2', type: 'server', typeLabel: '服务器', status: 'online', statusLabel: '在线', groups: ['服务器'], templates: [] },
  { id: '2003', name: '输油站', ip: '171.12.10.3', type: 'network', typeLabel: '网络设备', status: 'offline', statusLabel: '离线', groups: ['兰州'], templates: [] }
];

const RESPONSES = {
  '/api/config': { zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', authMode: 'auto', cacheTtl: 30, demo: false },
  '/api/overview': { version: '8.0.0', total: 3, byType: {}, status: { online: 2, offline: 1, unknown: 0 }, severity: [0, 0, 1, 0, 1, 0], activeProblems: 2, recentProblems: [] },
  '/api/hosts': DEVICES,
  '/api/alerts': ALERTS,
  '/api/meta': { groups: [], templates: [] },
  '/api/alerts/export/preview': {
    count: 12,
    bySeverity: { 严重: 5, 警告: 4, 灾难: 3 },
    byHost: { 兰州核心: 7, 应用服务器: 5 },
    byProblemState: { 持续中: 8, 已恢复: 4 },
    acknowledged: 3,
    unacknowledged: 9,
    hosts: 2
  }
};

/** 记录被请求的 URL */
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
  navigator: { clipboard: { writeText: async () => {} } }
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

/** 捕获下载 URL */
function captureDownload(fn) {
  const urls = [];
  const origCreate = documentStub.createElement;
  documentStub.createElement = (tag) => {
    const el = makeEl('<' + tag + '>');
    if (tag === 'a') {
      Object.defineProperty(el, 'href', {
        get() { return this._href || ''; },
        set(v) { this._href = v; urls.push(String(v)); }
      });
    }
    return el;
  };
  try {
    run(fn || 'submitExportAlerts();');
  } finally {
    documentStub.createElement = origCreate;
  }
  return urls[0] || '';
}

/** 构造等级芯片元素（带 active 状态） */
function makeSeverityChip(sev, active) {
  const chip = makeEl('chip-' + sev);
  chip.dataset.severity = String(sev);
  if (active) chip.classList.add('active');
  return chip;
}

/** 覆盖等级芯片容器（按选择器过滤，模拟真实 DOM） */
function setSeverityChips(activeSevs) {
  const container = getEl('expSeverityChips');
  const chips = [5, 4, 3, 2, 1, 0].map((s) => makeSeverityChip(s, activeSevs.includes(s)));
  container.querySelectorAll = (selector) => {
    if (selector === '.chip.active') return chips.filter((c) => c.classList.contains('active'));
    if (selector === '.chip') return chips;
    return [];
  };
  return container;
}

/** 覆盖主机选择器（返回选中的 value 列表） */
function setHostSelection(values) {
  const select = getEl('expHostSelect');
  select.selectedOptions = values.map((v) => ({ value: v }));
  return select;
}

(async () => {
  console.log('=== 面板结构 ===');
  const html = fs.readFileSync(HTML, 'utf8');
  check('index.html 含导出筛选弹窗', () => html.includes('id="exportAlertModal"'));
  check('含数据范围选择（当前/历史）', () => html.includes('id="expScope"') && html.includes('value="history"'));
  check('含时间范围预设与自定义起止', () => {
    return html.includes('id="expTimePreset"') && html.includes('id="expFrom"') && html.includes('id="expTo"');
  });
  check('含等级多选区域', () => html.includes('id="expSeverityChips"'));
  check('含主机多选区域', () => html.includes('id="expHostSelect"'));
  check('含确认状态与问题状态筛选', () => {
    return html.includes('id="expAck"') && html.includes('id="expProblemState"');
  });
  check('含预览按钮与导出按钮', () => {
    return html.includes('id="expPreviewBtn"') && html.includes('id="submitExportAlert"');
  });
  check('含筛选导出入口按钮', () => html.includes('id="exportAlertsFilterBtn"'));
  check('漏斗图标已定义', () => html.includes('id="i-filter"'));

  console.log('\n=== 加载 app.js ===');
  vm.runInContext(src, ctx, { filename: 'app.js' });
  console.log('  ✓ 模块加载无异常');
  await new Promise((r) => setTimeout(r, 300));

  check('面板函数已定义', () => {
    return run('typeof openExportAlertModal') === 'function' &&
      run('typeof submitExportAlerts') === 'function' &&
      run('typeof previewExportAlerts') === 'function' &&
      run('typeof buildExportQuery') === 'function';
  });

  console.log('\n=== 参数组装 ===');
  check('默认参数：scope=current + 排序', () => {
    const q = new URLSearchParams(run('buildExportQuery().toString()'));
    if (q.get('scope') !== 'current') throw new Error('scope=' + q.get('scope'));
    if (q.get('sortBy') !== 'severity') throw new Error('sortBy=' + q.get('sortBy'));
    if (q.get('sortDir') !== 'desc') throw new Error('sortDir=' + q.get('sortDir'));
    return true;
  });
  check('等级多选写入 severities', () => {
    setSeverityChips([4, 5]);
    setHostSelection([]);
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    if (q.get('severities') !== '5,4') throw new Error('severities=' + q.get('severities'));
    return true;
  });
  check('主机多选写入 hostIds', () => {
    setSeverityChips([]);
    setHostSelection(['2001', '2003']);
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    if (q.get('hostIds') !== '2001,2003') throw new Error('hostIds=' + q.get('hostIds'));
    return true;
  });
  check('时间预设写入 hours', () => {
    run('$("expTimePreset").value = "24";');
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    if (q.get('hours') !== '24') throw new Error('hours=' + q.get('hours'));
    return true;
  });
  check('自定义起止时间写入 from/to（毫秒时间戳）', () => {
    run('$("expTimePreset").value = "0"; $("expFrom").value = "2026-12-01T00:00"; $("expTo").value = "2026-12-02T12:30";');
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    const from = Number(q.get('from'));
    const to = Number(q.get('to'));
    if (!from || !to) throw new Error(`from=${q.get('from')} to=${q.get('to')}`);
    if (to <= from) throw new Error('时间区间倒置');
    // 校验解析出来确实是 2026-12-01 00:00 与 2026-12-02 12:30
    const d1 = new Date(from);
    if (d1.getFullYear() !== 2026 || d1.getMonth() !== 11 || d1.getDate() !== 1 || d1.getHours() !== 0) {
      throw new Error('from 解析错误：' + d1.toString());
    }
    return true;
  });
  check('确认状态与问题状态写入参数', () => {
    run('$("expAck").value = "unack"; $("expProblemState").value = "recovered";');
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    if (q.get('ack') !== 'unack') throw new Error('ack=' + q.get('ack'));
    if (q.get('problemState') !== 'recovered') throw new Error('problemState=' + q.get('problemState'));
    return true;
  });
  check('历史范围写入 scope=history', () => {
    run('$("expScope").value = "history";');
    const q = new URLSearchParams(run('(syncExportConfig(), buildExportQuery().toString())'));
    run('$("expScope").value = "current";');
    return q.get('scope') === 'history';
  });

  console.log('\n=== 导出动作 ===');
  check('导出生成 /api/alerts/export 请求', () => {
    const url = captureDownload('submitExportAlerts();');
    if (!url.startsWith('/api/alerts/export?')) throw new Error('URL=' + url);
    return true;
  });
  check('导出后关闭面板', () => {
    run('$("exportAlertModal").hidden = false;');
    captureDownload('submitExportAlerts();');
    return run('$("exportAlertModal").hidden') === true;
  });

  console.log('\n=== 预览 ===');
  await checkAsync('预览请求带全部筛选条件', async () => {
    requestedUrls.length = 0;
    // 控件才是真实数据源，syncExportConfig 会从控件回读
    run('$("expAck").value = "unack"; $("expProblemState").value = "recovered";');
    await run('previewExportAlerts()');
    const hit = requestedUrls.find((u) => u.includes('/api/alerts/export/preview'));
    if (!hit) throw new Error('未发出预览请求');
    const q = new URLSearchParams(hit.split('?')[1]);
    if (q.get('ack') !== 'unack') throw new Error('ack=' + q.get('ack'));
    if (q.get('problemState') !== 'recovered') throw new Error('problemState=' + q.get('problemState'));
    return true;
  });
  await checkAsync('预览结果渲染条数与分布', async () => {
    await run('previewExportAlerts()');
    const box = getEl('expPreview');
    if (box.hidden) throw new Error('预览框未显示');
    if (!box.innerHTML.includes('12')) throw new Error('未渲染条数：' + box.innerHTML.slice(0, 120));
    if (!box.innerHTML.includes('严重')) throw new Error('未渲染等级分布');
    return true;
  });
  await checkAsync('预览失败时显示错误而不是崩溃', async () => {
    const orig = RESPONSES['/api/alerts/export/preview'];
    RESPONSES['/api/alerts/export/preview'] = undefined;
    try {
      await run('previewExportAlerts()');
      const box = getEl('expPreview');
      if (!box.innerHTML.includes('预览失败')) throw new Error('未显示失败提示：' + box.innerHTML);
      return true;
    } finally {
      RESPONSES['/api/alerts/export/preview'] = orig;
    }
  });

  console.log('\n=== 主机列表渲染 ===');
  check('主机列表来自设备列表', () => {
    run('renderExportHostOptions();');
    const html = getEl('expHostSelect').innerHTML;
    if (!html.includes('兰州核心')) throw new Error('缺兰州核心');
    if (!html.includes('输油站')) throw new Error('缺输油站');
    if (!html.includes('171.12.10.1')) throw new Error('缺 IP');
    return true;
  });
  check('主机列表支持关键字过滤', () => {
    run('$("expHostSearch").value = "输油"; renderExportHostOptions();');
    const html = getEl('expHostSelect').innerHTML;
    run('$("expHostSearch").value = "";');
    if (html.includes('兰州核心')) throw new Error('未过滤');
    if (!html.includes('输油站')) throw new Error('过滤结果为空');
    return true;
  });

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
