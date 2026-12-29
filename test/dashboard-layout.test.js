'use strict';
/**
 * 总览页「自定义布局」功能的前端冒烟测试。
 *
 * 验证：
 *   1. 布局辅助函数：列宽换算、高度换算、旧布局迁移、主机/参数解析
 *   2. 拖拽排序与宽高调整的 DOM 结构（指针事件手柄、宽高输入框）
 *   3. 模块目录改为卡片式，含新增模块（资源占用榜 / 分组健康度）
 *   4. 模块配置弹窗：标题、宽高、主机多选、参数 chips
 *   5. 左侧页签栏收起 / 展开
 *
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/dashboard-layout.test.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'public', 'js', 'app.js');
const HTML = path.join(__dirname, '..', 'public', 'index.html');
const CSS = path.join(__dirname, '..', 'public', 'css', 'style.css');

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
  { id: '2002', name: '应用服务器', ip: '171.12.10.2', type: 'server', typeLabel: '服务器', status: 'online', statusLabel: '在线', groups: ['服务器'], templates: [], protocol: 'Zabbix Agent', mode: 'agent', port: '10050', group: '服务器', problemCount: 2, description: '' }
];

const METRICS = {
  metrics: {
    '2001': {
      cpu: { metric: 'cpu', value: 28, unit: '%', percent: true, source: 'system.cpu.util', clock: NOW - 30000, detail: '', stale: false },
      memory: { metric: 'memory', value: 81.5, unit: '%', percent: true, source: 'vm.memory.util', clock: NOW - 30000, detail: '', stale: false },
      disk: null,
      process: null,
      hardware: null
    },
    '2002': {
      cpu: { metric: 'cpu', value: 93.2, unit: '%', percent: true, source: 'system.cpu.util', clock: NOW - 30000, detail: '', stale: false },
      memory: { metric: 'memory', value: 45, unit: '%', percent: true, source: 'vm.memory.util', clock: NOW - 30000, detail: '', stale: false },
      disk: { metric: 'disk', value: 77.5, unit: '%', percent: true, source: 'vfs.fs.size', clock: NOW - 30000, detail: '/', stale: false },
      process: { metric: 'process', value: 312, unit: '个', percent: false, source: 'proc.num', clock: NOW - 30000, detail: '', stale: false },
      hardware: null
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
  navigator: { clipboard: { writeText: async () => {} } },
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
function run(expr) {
  return vm.runInContext(expr, ctx);
}

const html = fs.readFileSync(HTML, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');

(async () => {
console.log('=== 页面结构 ===');

check('侧栏含收起按钮', () => {
  return html.includes('id="sidebarToggle"') && html.includes('sidebar-toggle');
});
check('模块配置弹窗结构完整', () => {
  return html.includes('id="moduleModal"') && html.includes('id="moduleModalBody"')
    && html.includes('id="closeModuleModal"') && html.includes('id="cancelModuleModal"')
    && html.includes('id="submitModuleModal"');
});
check('模块目录容器存在且由 JS 渲染', () => {
  return html.includes('id="modulePalette"') && !html.includes('class="palette-btn"');
});
check('样式包含侧栏收起、模块目录与对比表样式', () => {
  return css.includes('.app.sidebar-collapsed') && css.includes('.palette-card')
    && css.includes('.cmp-table') && css.includes('.top-list') && css.includes('.group-grid')
    && css.includes('.metric-chip');
});

console.log('\n=== 侧栏收起动画 ===');

check('侧栏收起不用 display:none（否则无法过渡）', () => {
  // 收起态里凡是用 display:none 隐藏的文本都会"啪"地消失，动画不连贯
  // 只检查 .app.sidebar-collapsed 开头的规则块（窄屏媒体查询是另一回事）
  const collapsedRules = css.match(/\.app\.sidebar-collapsed[^{]*\{[^}]*\}/g) || [];
  return collapsedRules.length > 0 && !collapsedRules.some((r) => r.includes('display: none'));
});
check('收起态文本走 opacity + transform + max-width 过渡', () => {
  return /\.nav-text \{[^}]*transition:[^}]*opacity[^}]*transform[^}]*max-width/s.test(css)
    && /\.nav-text \{[^}]*max-width/s.test(css);
});
check('图标有固定宽度的槽位，收起时不会被文字挤走', () => {
  return html.includes('class="nav-icon"') && css.includes('.nav-icon {')
    && /\.nav-icon \{[^}]*width: 18px/s.test(css);
});
check('图标位置用 padding / gap 过渡，不靠 justify-content（不可过渡）', () => {
  return /\.nav-item \{[^}]*transition:[^}]*gap[^}]*padding/s.test(css)
    && !/\.app\.sidebar-collapsed \.sidebar \.nav-item \{[^}]*justify-content/s.test(css);
});
check('告警数保持原有显示效果：展开贴行末、收起到图标右上角', () => {
  return /\.nav-badge \{[^}]*position: absolute/s.test(css)
    && /\.nav-badge \{[^}]*right: 12px/s.test(css)
    && css.includes('.app.sidebar-collapsed .sidebar .nav-badge')
    && css.includes('right: 6px; top: 4px;');
});
check('告警数的位移也有过渡，不会瞬跳', () => {
  return /\.nav-badge \{[^}]*transition:[^}]*right[^}]*top[^}]*transform/s.test(css);
});
check('统一缓动曲线变量存在', () => {
  return css.includes('--ease: cubic-bezier(.4, 0, .2, 1)');
});
check('收起按钮图标用 CSS 旋转（过渡连续），不靠 JS 改内联样式', () => {
  return css.includes('.sidebar-toggle-icon svg') && css.includes('rotate(180deg)');
});
check('尊重系统「减少动态效果」设置', () => {
  return css.includes('prefers-reduced-motion');
});
check('减少动态效果下不把侧栏过渡压成 0.01ms（否则 Firefox 会变成瞬跳）', () => {
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)');
  const block = css.slice(start, css.indexOf('}', start) + 1);
  return !block.includes('transition-duration')
    && !block.includes('.01ms')
    && block.includes('transform: none');
});

console.log('=== 加载 app.js ===');
vm.runInContext(src, ctx, { filename: 'app.js' });
console.log('  ✓ 模块加载无异常');
await new Promise((r) => setTimeout(r, 300));

console.log('\n=== 布局辅助函数 ===');

check('moduleSpan 优先取 span', () => {
  return run('moduleSpan({ span: 9 })') === 9;
});
check('moduleSpan 回退到 size 预设', () => {
  return run('moduleSpan({ size: "small" })') === 3
    && run('moduleSpan({ size: "medium" })') === 6
    && run('moduleSpan({ size: "large" })') === 12;
});
check('moduleSpan 限制在 3–12 之间', () => {
  return run('moduleSpan({ span: 99 })') === 12 && run('moduleSpan({ span: 1 })') === 3;
});
check('moduleHeight 读取 height', () => {
  return run('moduleHeight({ height: 420 })') === 420;
});
check('moduleHeight 兼容旧 alertHeight 字段', () => {
  return run('moduleHeight({ alertHeight: 360 })') === 360;
});
check('moduleHeight 归零时表示自适应', () => {
  return run('moduleHeight({ height: 0 })') === 0 && run('moduleHeight({})') === 0;
});
check('moduleHeight 限制在 120–1600 之间', () => {
  return run('moduleHeight({ height: 10 })') === 120 && run('moduleHeight({ height: 99999 })') === 1600;
});
check('normalizeModule 迁移旧 hostid 到 hostids', () => {
  const m = run('normalizeModule({ id: "m1", type: "hostMetrics", hostid: "2001" })');
  return Array.isArray(m.hostids) && m.hostids[0] === '2001';
});
check('normalizeModule 补齐 span', () => {
  const m = run('normalizeModule({ id: "m1", type: "kpi", size: "small" })');
  return m.span === 3;
});
check('moduleHostIds 兼容旧 hostid 字段', () => {
  return run('moduleHostIds({ hostid: "2002" })')[0] === '2002';
});
check('moduleHostIds 去重且过滤空值', () => {
  const ids = run('moduleHostIds({ hostids: ["2001", "2001", "", null, "2002"] })');
  return ids.length === 2 && ids[0] === '2001' && ids[1] === '2002';
});
check('moduleSelectedMetrics 过滤非法参数', () => {
  const keys = run('moduleSelectedMetrics({ metrics: ["cpu", "bogus", "disk"] })');
  return keys.length === 2 && keys[0] === 'cpu' && keys[1] === 'disk';
});
check('moduleMetricKeys 未勾选时返回全部四项', () => {
  return run('moduleMetricKeys({ metrics: [] }).length') === 4;
});
check('moduleMetricKeys 勾选后返回勾选项', () => {
  const keys = run('moduleMetricKeys({ metrics: ["cpu", "memory"] })');
  return keys.length === 2 && keys[0] === 'cpu';
});

console.log('\n=== 仪表盘渲染 ===');

check('模块按 span 渲染栅格列', () => {
  run('state.editing = false; state.modules = [{ id: "m1", type: "kpi", metric: "total", span: 4, height: 200 }];');
  run('renderDash()');
  const out = getEl('dashGrid').innerHTML;
  return out.includes('grid-column: span 4') && out.includes('height:200px');
});
check('非编辑态不渲染拖拽手柄与配置按钮', () => {
  const out = getEl('dashGrid').innerHTML;
  return !out.includes('data-drag') && !out.includes('data-module-config')
    && !out.includes('data-resize');
});
check('编辑态渲染拖拽手柄、宽高输入与配置按钮', () => {
  run('state.editing = true; renderDash();');
  const out = getEl('dashGrid').innerHTML;
  return out.includes('data-drag=') && out.includes('data-span=') && out.includes('data-height=')
    && out.includes('data-module-config=') && out.includes('data-resize=');
});
check('编辑态每个模块都有宽高调整手柄', () => {
  const out = getEl('dashGrid').innerHTML;
  const handles = (out.match(/data-resize=/g) || []).length;
  return handles === run('state.modules.length');
});
check('模块配置按钮存在且带模块 id', () => {
  const out = getEl('dashGrid').innerHTML;
  return out.includes('data-module-config="m1"');
});

console.log('\n=== 模块目录 ===');

check('MODULE_CATALOG 含新增模块样式', () => {
  const catalog = run('Object.keys(MODULE_CATALOG)');
  return catalog.includes('topUsage') && catalog.includes('groupHealth');
});
check('MODULE_HINTS 为每个模块提供说明', () => {
  const missing = run('Object.keys(MODULE_CATALOG).filter((t) => !MODULE_HINTS[t])');
  return missing.length === 0;
});
check('renderModulePalette 生成卡片式目录', () => {
  run('renderModulePalette()');
  const out = getEl('modulePalette').innerHTML;
  return out.includes('palette-card') && out.includes('data-add="hostMetrics"')
    && out.includes('data-add-config="hostMetrics"') && out.includes('palette-card-hint');
});
check('addModule 新增 hostMetrics 带 hostids 与 metrics 字段', () => {
  run('state.modules = []; addModule("hostMetrics");');
  const m = run('state.modules[0]');
  return m.type === 'hostMetrics' && Array.isArray(m.hostids) && Array.isArray(m.metrics);
});
check('addModule 新增 topUsage 带排序参数与条数', () => {
  run('state.modules = []; addModule("topUsage");');
  const m = run('state.modules[0]');
  return m.metricKey === 'cpu' && m.topLimit === 8;
});
check('removeModule 移除指定模块', () => {
  run('state.modules = [{ id: "m1", type: "kpi" }, { id: "m2", type: "clock" }]; removeModule("m1");');
  return run('state.modules.length') === 1 && run('state.modules[0].id') === 'm2';
});

console.log('\n=== 新模块渲染 ===');

check('资源占用榜按 CPU 排序渲染', () => {
  run('state.devices = DEVICES; state.hostMetrics = METRICS.metrics;');
  const out = run('topUsageHtml({ id: "t1", type: "topUsage", metricKey: "cpu", topLimit: 5 })');
  return out.includes('top-list') && out.includes('top-rank') && out.includes('兰州核心');
});
check('资源占用榜可切换为内存排序', () => {
  const out = run('topUsageHtml({ id: "t2", type: "topUsage", metricKey: "memory", topLimit: 5 })');
  return out.includes('top-list') && out.indexOf('兰州核心') < out.indexOf('应用服务器');
});
check('分组健康度渲染分组卡片', () => {
  const out = run('groupHealthHtml({ id: "g1", type: "groupHealth" })');
  return out.includes('group-grid') && out.includes('group-card') && out.includes('兰州');
});
check('moduleBodyHtml 支持新模块类型', () => {
  const out = run('moduleBodyHtml({ id: "x1", type: "topUsage", metricKey: "cpu", topLimit: 5 })');
  const out2 = run('moduleBodyHtml({ id: "x2", type: "groupHealth" })');
  return out.includes('top-list') && out2.includes('group-grid');
});

console.log('\n=== 模块配置弹窗 ===');

check('moduleDraftDefaults 按类型生成默认配置', () => {
  const d = run('moduleDraftDefaults("hostMetrics")');
  return d.type === 'hostMetrics' && Array.isArray(d.hostids) && d.span === 6;
});
check('弹窗草稿默认包含标题、宽高输入', () => {
  run('openModuleModal("hostMetrics")');
  const body = getEl('moduleModalBody').innerHTML;
  return body.includes('id="draftTitle"') && body.includes('id="draftSpan"')
    && body.includes('id="draftHeight"');
});
check('弹窗提供主机多选清单与参数 chips', () => {
  const body = getEl('moduleModalBody').innerHTML;
  return body.includes('id="draftHosts"') && body.includes('data-draft-host=')
    && body.includes('host-pick-list')
    && body.includes('data-draft-metric="cpu"') && body.includes('data-draft-metric="process"');
});
check('弹窗打开后遮罩可见', () => {
  run('openModuleModal("hostMetrics")');
  return getEl('moduleModal').hidden === false;
});
check('closeModuleModal 隐藏弹窗并清空草稿', () => {
  run('closeModuleModal()');
  return getEl('moduleModal').hidden === true && run('state.moduleDraft') === null;
});
check('collectModuleDraft 读取宽高并夹紧范围', () => {
  run('openModuleModal("kpi")');
  getEl('draftSpan').value = '99';
  getEl('draftHeight').value = '500';
  const d = run('collectModuleDraft()');
  return d.span === 12 && d.height === 500;
});
check('collectModuleDraft 读取主机多选结果', () => {
  run('openModuleModal("hostMetrics")');
  const draft = run('state.moduleDraft');
  draft.hostids = ['2001'];
  getEl('draftHosts').querySelectorAll = () => [
    { checked: true, dataset: { draftHost: '2001' } },
    { checked: true, dataset: { draftHost: '2002' } },
    { checked: false, dataset: { draftHost: '2003' } }
  ];
  const d = run('collectModuleDraft()');
  return d.hostids.length === 2 && d.hostids[0] === '2001' && d.hostids[1] === '2002';
});
check('submitModuleModal 新增模块并保存布局', () => {
  run('state.modules = []; openModuleModal("clock");');
  getEl('draftTitle').value = '我的时钟';
  run('submitModuleModal()');
  const m = run('state.modules[0]');
  return m && m.type === 'clock' && m.title === '我的时钟';
});
check('submitModuleModal 更新既有模块配置', () => {
  run('state.modules = [{ id: "m1", type: "kpi", metric: "total", span: 3, title: "旧标题" }];');
  run('openModuleModal("kpi", "m1")');
  getEl('draftTitle').value = '新标题';
  getEl('draftSpan').value = '6';
  run('submitModuleModal()');
  const m = run('state.modules[0]');
  return run('state.modules.length') === 1 && m.title === '新标题' && m.span === 6;
});

console.log('\n=== 左侧页签栏收起 / 展开 ===');

check('toggleSidebar 切换侧栏状态', () => {
  run('state.sidebarCollapsed = false; toggleSidebar(true);');
  const collapsed = run('state.sidebarCollapsed');
  run('toggleSidebar(false);');
  return collapsed === true && run('state.sidebarCollapsed') === false;
});
check('toggleSidebar 持久化到 localStorage', () => {
  run('toggleSidebar(true)');
  const saved = localStorageStub.getItem('jiankong-sidebar-collapsed');
  run('toggleSidebar(false)');
  return saved === '1';
});
check('initSidebar 恢复已保存的收起状态', () => {
  localStorageStub.setItem('jiankong-sidebar-collapsed', '1');
  run('initSidebar()');
  const collapsed = run('state.sidebarCollapsed');
  localStorageStub.setItem('jiankong-sidebar-collapsed', '0');
  run('initSidebar()');
  return collapsed === true && run('state.sidebarCollapsed') === false;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
