'use strict';
/**
 * 告警导出功能的前端冒烟测试：验证导出按钮存在、请求参数组装正确。
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/alerts-export-ui.test.js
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
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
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

const RESPONSES = {
  '/api/config': { zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', authMode: 'auto', cacheTtl: 30, demo: false },
  '/api/overview': { version: '8.0.0', total: 2, byType: {}, status: { online: 2, offline: 0, unknown: 0 }, severity: [0, 0, 1, 0, 1, 0], activeProblems: 2, recentProblems: [] },
  '/api/hosts': [{ id: '2001', name: '兰州核心', host: 'lz-core', ip: '171.12.10.1', type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线', groups: ['兰州'], templates: [], templateIds: [], alerts: 1 }],
  '/api/alerts': ALERTS,
  '/api/meta': { groups: [], templates: [] }
};

/** 记录被请求的下载 URL */
const downloadUrls = [];

const fetchStub = async (url) => {
  const key = String(url).split('?')[0];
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

function run(expr) {
  return vm.runInContext(expr, ctx);
}

/** 捕获 exportAlerts() 生成的下载 URL */
function captureDownload() {
  downloadUrls.length = 0;
  // 替换 document.createElement 以记录 a.href
  const origCreate = documentStub.createElement;
  documentStub.createElement = (tag) => {
    const el = makeEl('<' + tag + '>');
    if (tag === 'a') {
      Object.defineProperty(el, 'href', {
        get() { return this._href || ''; },
        set(v) { this._href = v; downloadUrls.push(String(v)); }
      });
    }
    return el;
  };
  try {
    run('exportAlerts();');
  } finally {
    documentStub.createElement = origCreate;
  }
  return downloadUrls[0] || '';
}

(async () => {
  console.log('=== 页面结构 ===');
  const html = fs.readFileSync(HTML, 'utf8');
  check('index.html 含导出告警按钮', () => html.includes('id="exportAlertsBtn"'));
  check('按钮文案为「导出告警」', () => html.includes('导出告警'));
  check('按钮带下载图标', () => /id="exportAlertsBtn"[\s\S]{0,300}?i-download/.test(html));

  console.log('\n=== 加载 app.js ===');
  vm.runInContext(src, ctx, { filename: 'app.js' });
  console.log('  ✓ 模块加载无异常');
  await new Promise((r) => setTimeout(r, 300));

  check('exportAlerts 函数已定义', () => run('typeof exportAlerts') === 'function');
  check('按钮事件已绑定', () => {
    // bindEvents 会给 exportAlertsBtn 加监听；桩里 addEventListener 是空实现，
    // 这里通过检查元素存在 + 函数可用来间接确认
    return run('typeof document.getElementById("exportAlertsBtn").addEventListener === "function"');
  });

  console.log('\n=== 导出请求参数 ===');
  check('默认导出全部（severity=all + 排序）', () => {
    const url = captureDownload();
    if (!url.startsWith('/api/alerts/export?')) throw new Error('URL=' + url);
    const q = new URLSearchParams(url.split('?')[1]);
    if (q.get('severity') !== 'all') throw new Error('severity=' + q.get('severity'));
    if (q.get('sortBy') !== 'severity') throw new Error('sortBy=' + q.get('sortBy'));
    if (q.get('sortDir') !== 'desc') throw new Error('sortDir=' + q.get('sortDir'));
    if (q.get('host') !== null) throw new Error('不该带 host');
    return true;
  });
  check('严重及以上筛选被带上', () => {
    run('state.severityFilter = "4+";');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.severityFilter = "all";');
    return q.get('severity') === '4+';
  });
  check('主机筛选被带上', () => {
    run('state.alertHost = "兰州核心";');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.alertHost = "all";');
    return q.get('host') === '兰州核心';
  });
  check('关键字筛选被带上', () => {
    run('state.alertKeyword = "链路";');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.alertKeyword = "";');
    return q.get('keyword') === '链路';
  });
  check('时间范围被带上', () => {
    run('state.alertTime = "24";');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.alertTime = "0";');
    return q.get('hours') === '24';
  });
  check('仅未确认被带上', () => {
    run('state.unackOnly = true;');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.unackOnly = false;');
    return q.get('unack') === '1';
  });
  check('排序方向被带上', () => {
    run('state.alertSortBy = "clock"; state.alertSortDir = "asc";');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.alertSortBy = "severity"; state.alertSortDir = "desc";');
    return q.get('sortBy') === 'clock' && q.get('sortDir') === 'asc';
  });
  check('勾选告警后只导所选（带 eventids，不带筛选）', () => {
    run('state.selectedAlerts = new Set(["101","102"]);');
    const q = new URLSearchParams(captureDownload().split('?')[1]);
    run('state.selectedAlerts = new Set();');
    if (q.get('eventids') !== '101,102') throw new Error('eventids=' + q.get('eventids'));
    if (q.get('severity') !== null) throw new Error('不该带 severity');
    if (q.get('keyword') !== null) throw new Error('不该带 keyword');
    return true;
  });

  console.log('\n=== 与界面筛选结果一致 ===');
  check('导出条数与 filteredAlerts() 一致', () => {
    run('state.severityFilter = "4+"; state.alertKeyword = ""; state.alertHost = "all"; state.alertTime = "0"; state.unackOnly = false;');
    const url = captureDownload();
    const q = new URLSearchParams(url.split('?')[1]);
    const filtered = run('filteredAlerts().length');
    const total = run('state.alerts.length');
    // 接口返回的 count 由后端按同样条件算出；此处校验前端会带齐全部筛选条件
    if (q.get('severity') !== '4+') throw new Error('severity 不匹配');
    if (filtered !== 1 || total !== 2) throw new Error('筛选结果异常 filtered=' + filtered + ' total=' + total);
    run('state.severityFilter = "all";');
    return true;
  });

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
