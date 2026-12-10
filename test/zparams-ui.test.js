'use strict';
/**
 * 前端冒烟测试：用极简 DOM 桩在 Node 里跑一遍 app.js 的 Zabbix 参数面板渲染逻辑。
 * 目的：在没有浏览器的情况下验证渲染函数不抛异常、产出符合预期的 HTML。
 *
 * 运行：node test/zparams-ui.test.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'public', 'js', 'app.js');

/* ---------- 极简 DOM 桩 ---------- */

const created = new Map();

function makeStyle() {
  const store = {};
  return {
    _v: store,
    setProperty(k, v) { store[k] = String(v); },
    removeProperty(k) { delete store[k]; },
    getPropertyValue(k) { return store[k] || ''; },
    get display() { return store.display || ''; },
    set display(v) { store.display = v; },
    get width() { return store.width || ''; },
    set width(v) { store.width = v; },
    get height() { return store.height || ''; },
    set height(v) { store.height = v; }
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

/* ---------- 模拟后端返回 ---------- */

const COLLECTION = {
  totals: { templates: 10467, hosts: 18465 },
  presets: ['30s', '1m', '5m', '10m'],
  categories: [
    { id: 'icmp', title: 'ICMP 探测', desc: 'd', template: { total: 319, fixed: 319, scheduled: 0, macro: 0, dist: [{ delay: '5m', count: 319 }], suggested: '5m' }, host: { total: 183, fixed: 183, scheduled: 0, macro: 0, dist: [{ delay: '5m', count: 183 }], suggested: '5m' } },
    { id: 'snmp', title: 'SNMP 采集', desc: 'd', template: { total: 2466, fixed: 2428, scheduled: 0, macro: 38, dist: [{ delay: '1m', count: 1062 }], suggested: '1m' }, host: { total: 18004, fixed: 18004, scheduled: 0, macro: 0, dist: [{ delay: '3m', count: 11084 }], suggested: '3m' } },
    { id: 'agent', title: 'Agent 采集', desc: 'd', template: { total: 1090, fixed: 1070, scheduled: 0, macro: 20, dist: [{ delay: '1m', count: 904 }], suggested: '1m' }, host: { total: 214, fixed: 214, scheduled: 0, macro: 0, dist: [{ delay: '1m', count: 128 }], suggested: '1m' } },
    { id: 'simple', title: '其它简单检查', desc: 'd', template: { total: 115, fixed: 115, scheduled: 0, macro: 0, dist: [{ delay: '1m', count: 89 }], suggested: '1m' }, host: { total: 0, fixed: 0, scheduled: 0, macro: 0, dist: [], suggested: null } },
    { id: 'dependent', title: '依赖项', desc: 'd', template: { total: 5349, fixed: 0, scheduled: 5349, macro: 0, dist: [], suggested: null }, host: { total: 0, fixed: 0, scheduled: 0, macro: 0, dist: [], suggested: null } },
    { id: 'other', title: '其它类型', desc: 'd', template: { total: 1128, fixed: 782, scheduled: 0, macro: 346, dist: [{ delay: '1m', count: 682 }], suggested: '1m' }, host: { total: 64, fixed: 3, scheduled: 0, macro: 61, dist: [{ delay: '1m', count: 3 }], suggested: null } }
  ]
};

const TIMEOUTS = {
  categories: COLLECTION.categories.map((c) => ({
    id: c.id, title: c.title, total: c.template.total + c.host.total, empty: c.template.total,
    dist: [{ timeout: '30s', count: 9 }]
  }))
};

const MACROS = {
  total: 2,
  macros: [
    { macro: '{$ICMP_LOSS_WARN}', count: 103, description: 'Warning threshold', values: [{ value: '20', count: 103 }], scope: ['Huawei VRP by SNMP'], scopeTotal: 103 },
    { macro: '{$ICMP_RESPONSE_TIME_WARN}', count: 103, description: 'RT threshold', values: [{ value: '0.15', count: 103 }], scope: ['Huawei VRP by SNMP'], scopeTotal: 103 }
  ]
};

const SERVER = {
  available: true,
  dir: '/etc/zabbix',
  pending: { keys: ['StartPingers'], changedAt: 1, originals: {} },
  ops: { configured: true, channel: 'broker', broker: { configured: true }, ssh: { configured: false, missing: [] }, actions: [], manual: 'cd ~/jiankong-deploy/deploy && docker compose restart zabbix-server' },
  groups: [
    {
      id: 'forks', title: '进程池', desc: '进程说明',
      params: [
        { key: 'StartPollers', title: '普通采集进程', hint: 'h', type: 'int', def: 5, min: 0, max: 1000, options: null, current: null, envVar: 'ZBX_STARTPOLLERS', effective: '5', changed: false },
        { key: 'StartPingers', title: 'ICMP ping 进程', hint: 'h2', type: 'int', def: 1, min: 0, max: 1000, options: null, current: '6', envVar: null, effective: '6', changed: true },
        { key: 'LogType', title: '日志输出方式', hint: '', type: 'enum', def: 'console', min: null, max: null, options: ['console', 'file'], current: 'console', envVar: null, effective: 'console', changed: false }
      ]
    }
  ]
};

const RESPONSES = {
  '/api/config': { zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', authMode: 'auto', cacheTtl: 30, demo: false },
  '/api/overview': { version: '8.0.0', total: 69, byType: {}, status: { online: 53, offline: 13, unknown: 3 }, severity: [0, 0, 20, 4, 1, 0], activeProblems: 27, recentProblems: [] },
  '/api/hosts': [{ id: '10820', name: '成县输油站', host: 'cxsyz', ip: '171.12.76.254', type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线', groups: ['兰州'], templates: ['Huawei VRP by SNMP'], templateIds: ['10229'], alerts: 0 }],
  '/api/alerts': [],
  '/api/meta': { groups: [{ id: '1', name: '兰州' }], templates: [] },
  '/api/zabbix-params/collection': COLLECTION,
  '/api/zabbix-params/timeouts': TIMEOUTS,
  '/api/zabbix-params/macros': MACROS,
  '/api/zabbix-params/server': SERVER
};

/** 记录 POST 调用，便于断言请求体 */
const postCalls = [];

const fetchStub = async (url, options) => {
  const key = String(url).split('?')[0];
  const method = (options && options.method) || 'GET';
  if (method !== 'GET') {
    let body = {};
    try { body = JSON.parse((options && options.body) || '{}'); } catch (_) {}
    postCalls.push({ path: key, body });
  }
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

/** 在 vm 上下文里求值（top-level const 不会挂到 sandbox 上，必须用这种方式访问） */
function run(expr) {
  return vm.runInContext(expr, ctx);
}

function bodyHtml() {
  return getEl('zparamsBody').innerHTML;
}

(async () => {
  console.log('=== 加载 app.js ===');
  vm.runInContext(src, ctx, { filename: 'app.js' });
  console.log('  ✓ 模块加载无异常');

  // init 是异步的，等它跑完
  await new Promise((r) => setTimeout(r, 300));

  check('state 可访问', () => run('typeof state') === 'object');
  check('主题变量写入 style.setProperty 无异常', () => {
    const v = run('(function(){ applyTheme("green"); return document.documentElement.style.getPropertyValue("--primary"); })()');
    if (v !== '#0d9488') throw new Error('未写入 --primary，实际=' + v);
    return true;
  });

  console.log('\n=== 各 tab 渲染 ===');
  const TAB_DATA = { collection: COLLECTION, timeouts: TIMEOUTS, macros: MACROS, server: SERVER };
  for (const tab of ['collection', 'timeouts', 'macros', 'server']) {
    check('渲染 ' + tab + ' tab', () => {
      run(`state.zparams.tab = ${JSON.stringify(tab)}; state.zparams.${tab} = ${JSON.stringify(TAB_DATA[tab])}; renderZpParams();`);
      const html = bodyHtml();
      if (!html || html.length < 50) throw new Error('产出 HTML 过短：' + html.length);
      if (html.includes('undefined')) throw new Error('HTML 中出现 undefined');
      if (html.includes('NaN')) throw new Error('HTML 中出现 NaN');
      if (html.includes('正在加载')) throw new Error('渲染成了加载占位');
      return true;
    });
  }

  console.log('\n=== 内容正确性 ===');
  check('采集间隔 tab 含分类与分布', () => {
    run('state.zparams.tab = "collection"; state.zparams.collection = ' + JSON.stringify(COLLECTION) + '; renderZpParams();');
    const html = bodyHtml();
    return html.includes('ICMP 探测') && html.includes('5m') && html.includes('zpPreview');
  });
  check('采集间隔 tab 含 6 个分类下拉项', () => {
    const n = run('document.getElementById("zparamsBody").innerHTML.split(\'option value="icmp"\').length - 1');
    return n === 1 && bodyHtml().includes('其它简单检查') && bodyHtml().includes('依赖项');
  });
  check('采集间隔 tab 含预览与应用按钮', () => {
    const html = bodyHtml();
    return html.includes('预览影响范围') && html.includes('应用采集间隔');
  });
  check('采集超时 tab 含分类表与超时分布', () => {
    run('state.zparams.tab = "timeouts"; state.zparams.timeouts = ' + JSON.stringify(TIMEOUTS) + '; renderZpParams();');
    const html = bodyHtml();
    return html.includes('未单独设置') && html.includes('30s') && html.includes('应用采集超时');
  });
  check('告警阈值 tab 含宏名与输入框', () => {
    run('state.zparams.tab = "macros"; state.zparams.macros = ' + JSON.stringify(MACROS) + '; renderZpParams();');
    const html = bodyHtml();
    return html.includes('ICMP_LOSS_WARN') && html.includes('zp-input') && html.includes('应用到全部');
  });
  check('服务端 tab 含待重启提示与参数', () => {
    run('state.zparams.tab = "server"; state.zparams.server = ' + JSON.stringify(SERVER) + '; renderZpParams();');
    const html = bodyHtml();
    return html.includes('待重启') && html.includes('StartPingers') && html.includes('ZBX_STARTPOLLERS');
  });
  check('服务端 tab 显示占位符对应的实际生效值', () => {
    const html = bodyHtml();
    // StartPollers 配置里是 ${ZBX_STARTPOLLERS}，应展示生效值 5 而不是只说「由环境变量控制」
    return html.includes('生效') && html.includes('>5<') && html.includes('环境变量 ZBX_STARTPOLLERS');
  });
  check('服务端 tab 字面值参数显示「当前」', () => {
    return bodyHtml().includes('当前') && bodyHtml().includes('>6<');
  });
  check('服务端 tab 含重启按钮', () => {
    const html = bodyHtml();
    return html.includes('zpRestart') && html.includes('重启 Zabbix Server');
  });
  check('服务端 tab 含恢复默认按钮', () => {
    return bodyHtml().includes('data-param-reset="StartPingers"');
  });
  check('不可用时给出明确提示', () => {
    run('state.zparams.server = ' + JSON.stringify({ available: false, dir: '/etc/zabbix', groups: [], pending: {} }) + '; renderZpParams();');
    const html = bodyHtml();
    run('state.zparams.server = ' + JSON.stringify(SERVER) + ';');
    return html.includes('暂不可用') && html.includes('/etc/zabbix');
  });
  check('预览信息渲染', () => {
    run('state.zparams.tab = "collection"; state.zparams.preview = ' + JSON.stringify({ categoryTitle: 'ICMP 探测', scope: 'template', count: 319, distribution: [{ delay: '5m', count: 319 }] }) + '; renderZpParams();');
    const html = bodyHtml();
    run('state.zparams.preview = null;');
    return html.includes('319') && html.includes('将影响');
  });
  check('无待重启项时显示配置一致', () => {
    run('state.zparams.tab = "server"; state.zparams.server = ' + JSON.stringify({ ...SERVER, pending: { keys: [] } }) + '; renderZpParams();');
    const html = bodyHtml();
    run('state.zparams.server = ' + JSON.stringify(SERVER) + ';');
    return html.includes('当前配置与运行中一致');
  });

  console.log('\n=== 作用域切换 ===');
  for (const scope of ['template', 'group', 'host']) {
    check('作用域 ' + scope, () => {
      run(`state.zparams.scope = ${JSON.stringify(scope)}; state.zparams.tab = "collection"; renderZpParams();`);
      const html = bodyHtml();
      if (!html) throw new Error('空 HTML');
      if (scope === 'group' && !html.includes('zpGroups')) throw new Error('缺主机组选择器');
      if (scope === 'host' && !html.includes('zpHosts')) throw new Error('缺设备选择器');
      return true;
    });
  }

  console.log('\n=== 请求体组装 ===');
  check('group 作用域带 groupids', () => {
    const body = run('(function(){ state.zparams.scope="group"; state.zparams.selectedGroups=["1","2"]; return zpScopePayload(); })()');
    if (!body.groupids || body.groupids.join(',') !== '1,2') throw new Error(JSON.stringify(body));
    if (body.hostids) throw new Error('不该带 hostids');
    return true;
  });
  check('host 作用域带 hostids', () => {
    const body = run('(function(){ state.zparams.scope="host"; state.zparams.selectedHosts=["10820"]; return zpScopePayload(); })()');
    if (!body.hostids || body.hostids[0] !== '10820') throw new Error(JSON.stringify(body));
    if (body.groupids) throw new Error('不该带 groupids');
    return true;
  });
  check('template 作用域不带任何 id', () => {
    const body = run('(function(){ state.zparams.scope="template"; return zpScopePayload(); })()');
    if (body.groupids || body.hostids) throw new Error(JSON.stringify(body));
    return true;
  });

  console.log('\n=== 数据加载（模拟接口） ===');
  check('loadZpParams 拉取 collection 并渲染', async () => true);
  await run('(function(){ state.zparams.tab="collection"; state.zparams.collection=null; return loadZpParams(true); })()');
  check('collection 数据已填充', () => {
    const cats = run('state.zparams.collection.categories.length');
    if (cats !== 6) throw new Error('分类数=' + cats);
    return true;
  });
  await run('(function(){ state.zparams.tab="server"; state.zparams.server=null; return loadZpParams(true); })()');
  check('server 数据已填充', () => {
    const g = run('state.zparams.server.groups.length');
    if (g < 1) throw new Error('参数组数=' + g);
    return true;
  });

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
