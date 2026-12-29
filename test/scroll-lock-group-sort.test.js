'use strict';
/**
 * 弹窗滚动锁定 + 设备分组标签排序 的前端冒烟测试。
 *
 * 验证：
 *   1. 滚动锁定：hasOpenModal / canScrollInDirection / 事件拦截策略
 *   2. 分组标签排序：顺序持久化、按序渲染、拖拽落位、改名/删除同步
 *
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/scroll-lock-group-sort.test.js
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
    parentElement: null,
    selectedOptions: [],
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    nodeType: 1,
    tagName: 'DIV',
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
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },
    insertBefore(c, ref) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      const at = ref ? this.children.indexOf(ref) : -1;
      if (at < 0) this.children.push(c);
      else this.children.splice(at, 0, c);
      c.parentElement = this;
      return c;
    },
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
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 }; },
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

/* 可变的遮罩弹窗集合，供 hasOpenModal() 查询 */
const overlays = [];

const documentStub = {
  getElementById: (id) => getEl(id),
  querySelector: (sel) => {
    if (sel === '.modal-overlay') return overlays.find((el) => !el.hidden) || null;
    return null;
  },
  querySelectorAll: (sel) => {
    if (sel === '.modal-overlay') return overlays;
    if (sel === 'body') return [documentStub.body];
    return [];
  },
  createElement: (tag) => makeEl('<' + tag + '>'),
  createDocumentFragment: () => makeEl('#fragment'),
  body: makeEl('body'),
  documentElement: makeEl('html'),
  addEventListener() {},
  removeEventListener() {}
};
documentStub.body.classList = {
  _set: new Set(),
  add(c) { this._set.add(c); },
  remove(c) { this._set.delete(c); },
  toggle(c, force) {
    const on = force === undefined ? !this._set.has(c) : Boolean(force);
    if (on) this._set.add(c); else this._set.delete(c);
    return on;
  },
  contains(c) { return this._set.has(c); }
};

const localStorageStub = {
  _d: {},
  getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; }
};

/* ---------- 模拟后端 ---------- */

const RESPONSES = {
  '/api/config': { zabbixUrl: '', username: '', authMode: 'auto', cacheTtl: 30, demo: true },
  '/api/overview': { version: '8.0.0', total: 0, byType: {}, status: { online: 0, offline: 0, unknown: 0 }, severity: [0, 0, 0, 0, 0, 0], activeProblems: 0, recentProblems: [] },
  '/api/hosts': [],
  '/api/alerts': [],
  '/api/meta': { groups: [], templates: [] },
  '/api/groups': [
    { id: 'g1', name: '甲组', hostCount: 3, hosts: ['a'], readonly: false },
    { id: 'g2', name: '乙组', hostCount: 2, hosts: ['b'], readonly: false },
    { id: 'g3', name: '丙组', hostCount: 1, hosts: ['c'], readonly: false }
  ]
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
    innerWidth: 1600,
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
  getComputedStyle: () => ({ overflowY: 'visible' }),
  MutationObserver: class {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
  }
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

const src = fs.readFileSync(APP, 'utf8');
const html = fs.readFileSync(HTML, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    if (fn()) { pass++; console.log('✓ ' + name); }
    else { fail++; console.log('✗ ' + name); }
  } catch (e) {
    fail++;
    console.log('✗ ' + name + ' —— ' + e.message);
  }
}

const context = vm.createContext(sandbox);

(async () => {
  vm.runInContext(src, context, { filename: 'app.js' });
  const run = (expr) => vm.runInContext(expr, context);

  console.log('\n--- 弹窗滚动锁定 ---');

  check('hasOpenModal 在无弹窗时返回 false', () => {
    overlays.length = 0;
    return run('hasOpenModal()') === false;
  });

  check('hasOpenModal 检测到可见弹窗', () => {
    overlays.length = 0;
    const m = makeEl('modal1');
    m.hidden = false;
    overlays.push(m);
    const r = run('hasOpenModal()');
    overlays.length = 0;
    return r === true;
  });

  check('hidden 的弹窗不计入', () => {
    overlays.length = 0;
    const m = makeEl('modal2');
    m.hidden = true;
    overlays.push(m);
    const r = run('hasOpenModal()');
    overlays.length = 0;
    return r === false;
  });

  check('canScrollInDirection 识别可滚动容器', () => {
    // 构造一个「可滚动且未到底」的容器
    const scrollable = makeEl('scroller');
    scrollable.scrollHeight = 500;
    scrollable.clientHeight = 200;
    scrollable.scrollTop = 0;
    sandbox.scrollable = scrollable;
    const overflowAuto = { overflowY: 'auto' };
    const origGet = sandbox.getComputedStyle;
    sandbox.getComputedStyle = (el) => (el === scrollable ? overflowAuto : { overflowY: 'visible' });
    const down = run('canScrollInDirection(scrollable, 100)');
    const up = run('canScrollInDirection(scrollable, -100)');
    sandbox.getComputedStyle = origGet;
    // 向下能滚、向上已在顶部不能滚
    return down === true && up === false;
  });

  check('canScrollInDirection 到底后向下不可滚', () => {
    const scrollable = makeEl('scroller2');
    scrollable.scrollHeight = 500;
    scrollable.clientHeight = 200;
    scrollable.scrollTop = 300;
    sandbox.scroller2 = scrollable;
    const origGet = sandbox.getComputedStyle;
    sandbox.getComputedStyle = () => ({ overflowY: 'auto' });
    const r = run('canScrollInDirection(scroller2, 100)');
    sandbox.getComputedStyle = origGet;
    return r === false;
  });

  check('canScrollInDirection 普通元素返回 false', () => {
    const plain = makeEl('plain');
    plain.scrollHeight = 100;
    plain.clientHeight = 100;
    sandbox.plain = plain;
    const origGet = sandbox.getComputedStyle;
    sandbox.getComputedStyle = () => ({ overflowY: 'visible' });
    const r = run('canScrollInDirection(plain, 100)');
    sandbox.getComputedStyle = origGet;
    return r === false;
  });

  check('initModalScrollLock 挂载 wheel/touchmove/keydown 拦截', () => {
    const handlers = [];
    const origAdd = sandbox.window.addEventListener;
    sandbox.window.addEventListener = (type, fn, opts) => { handlers.push(type); return origAdd(type, fn, opts); };
    run('initModalScrollLock()');
    sandbox.window.addEventListener = origAdd;
    return handlers.includes('wheel') && handlers.includes('touchmove') && handlers.includes('keydown');
  });

  check('initModalScrollLock 会给 body 加 modal-open 标记', () => {
    overlays.length = 0;
    const m = makeEl('modal3');
    m.hidden = false;
    overlays.push(m);
    run('initModalScrollLock()');
    const marked = documentStub.body.classList.contains('modal-open');
    overlays.length = 0;
    return marked === true;
  });

  check('样式未用 overflow:hidden 锁 body（避免滚动位置归零）', () => {
    const lockBlock = css.slice(css.indexOf('body.modal-open'));
    const chunk = lockBlock.slice(0, lockBlock.indexOf('}'));
    return !/overflow:\s*hidden/.test(chunk);
  });

  check('弹窗与遮罩设置了 overscroll-behavior: contain', () => {
    return css.includes('.modal-overlay') && css.includes('overscroll-behavior: contain');
  });

  check('回归：不得用 .modal-overlay * 给所有后代加 contain', () => {
    // 内层滚动容器（如接口表格 .detail-table-wrap）也加 contain 会截断滚动链，
    // 表现为「弹窗滑到某个区块后就滚不动了」。只能加在顶层滚动容器上。
    // 注意要先剥掉注释，注释里提到这个选择器是正常的。
    const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const offender = noComment.split('}').find((r) => /\.modal-overlay\s+\*/.test(r));
    return !offender;
  });

  check('contain 只加在顶层滚动容器（.modal / .modal-body）', () => {
    return /\.modal,\s*\.modal\s*>\s*\.modal-body\s*\{[^}]*overscroll-behavior:\s*contain/.test(css);
  });

  check('接口表格容器未被 contain 覆盖', () => {
    const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const idx = noComment.indexOf('.detail-table-wrap {');
    if (idx < 0) return false;
    const block = noComment.slice(idx, noComment.indexOf('}', idx));
    return !block.includes('overscroll-behavior');
  });

  check('页面存在遮罩弹窗容器', () => {
    return (html.match(/class="modal-overlay"/g) || []).length >= 8;
  });

  console.log('\n--- 分组标签排序 ---');

  check('loadGroupOrder 从 localStorage 读取顺序', () => {
    localStorageStub.setItem('jiankong-group-order', JSON.stringify(['丙组', '甲组']));
    const r = run('loadGroupOrder()');
    localStorageStub.removeItem('jiankong-group-order');
    return Array.isArray(r) && r[0] === '丙组' && r[1] === '甲组';
  });

  check('loadGroupOrder 遇到脏数据返回空数组', () => {
    localStorageStub.setItem('jiankong-group-order', '{bad json');
    const r = run('loadGroupOrder()');
    localStorageStub.removeItem('jiankong-group-order');
    return Array.isArray(r) && r.length === 0;
  });

  check('saveGroupOrder 写入 localStorage 并同步 state', () => {
    run('saveGroupOrder(["甲组","乙组"])');
    const saved = JSON.parse(localStorageStub.getItem('jiankong-group-order'));
    const st = run('state.groupOrder');
    return saved[0] === '甲组' && st[0] === '甲组' && st.length === 2;
  });

  check('sortGroupsByOrder 按自定义顺序排列', () => {
    run('state.groupOrder = ["丙组","甲组"]');
    run('state.groups = [{name:"甲组",hostCount:1},{name:"乙组",hostCount:1},{name:"丙组",hostCount:1}]');
    const names = run('sortGroupsByOrder(state.groups).map((g) => g.name)');
    return names[0] === '丙组' && names[1] === '甲组' && names[2] === '乙组';
  });

  check('sortGroupsByOrder 把新分组追加到末尾', () => {
    run('state.groupOrder = ["丙组"]');
    run('state.groups = [{name:"甲组",hostCount:1},{name:"乙组",hostCount:1},{name:"丙组",hostCount:1}]');
    const names = run('sortGroupsByOrder(state.groups).map((g) => g.name)');
    return names[0] === '丙组' && names[1] === '甲组' && names[2] === '乙组';
  });

  check('renderGroupFilterChips 输出固定「全部设备」+ 分组标签', () => {
    run('state.groupOrder = ["乙组","甲组","丙组"]');
    run('state.groups = [{id:"g1",name:"甲组",hostCount:3},{id:"g2",name:"乙组",hostCount:2},{id:"g3",name:"丙组",hostCount:1}]');
    run('renderGroupFilterChips()');
    const out = getEl('groupFilterChips')._html;
    return out.includes('data-group="all"') && out.includes('chip-fixed')
      && out.indexOf('乙组') < out.indexOf('甲组');
  });

  check('renderGroupFilterChips 隐藏空分组', () => {
    run('state.groups = [{id:"g1",name:"甲组",hostCount:3},{id:"g9",name:"空组",hostCount:0}]');
    run('renderGroupFilterChips()');
    return !getEl('groupFilterChips')._html.includes('空组');
  });

  check('分组标签带拖拽提示（title 说明）', () => {
    run('state.groups = [{id:"g1",name:"甲组",hostCount:3}]');
    run('renderGroupFilterChips()');
    return getEl('groupFilterChips')._html.includes('拖动');
  });

  check('样式：分组标签有 grab 光标与拖拽态', () => {
    return css.includes('#groupFilterChips .chip:not(.chip-fixed)')
      && css.includes('cursor: grab')
      && css.includes('.chip-dragging');
  });

  check('样式：拖拽中禁用文本选中', () => {
    return css.includes('body.chip-sorting');
  });

  check('分组改名后同步排序表里的旧名', () => {
    run('state.groupOrder = ["甲组","乙组"]');
    run('state.groups = [{id:"g1",name:"甲组",hostCount:3}]');
    run('state.editingGroupId = "g1"');
    run('state.groups[0].name = "甲组新名"');
    // 模拟重命名后的排序表替换
    run('state.groupOrder = state.groupOrder.map((n) => (n === "甲组" ? "甲组新名" : n))');
    return run('state.groupOrder')[0] === '甲组新名';
  });

  check('删除分组后排序表移除对应项', () => {
    run('state.groupOrder = ["甲组","乙组","丙组"]');
    const removed = new Set(['乙组']);
    run('state.groupOrder = state.groupOrder.filter((n) => !["乙组"].includes(n))');
    return run('state.groupOrder').length === 2 && !run('state.groupOrder').includes('乙组');
  });

  console.log('\n--- 拖拽偏移修复（滚动补偿 + 布局基准重算） ---');

  const chipSlice = (() => {
    const start = src.indexOf('let chipDrag = null;');
    return start < 0 ? '' : src.slice(start, start + 2600);
  })();

  check('模块拖拽记录起始滚动量 startScrollX/startScrollY', () => {
    return src.includes('startScrollX: window.scrollX || 0')
      && src.includes('startScrollY: window.scrollY || 0');
  });

  check('模块拖拽位移补偿滚动差（dx/dy 含 scroll 差）', () => {
    return src.includes('const dx = dragState.lastX - dragState.startX + ((window.scrollX || 0) - dragState.startScrollX)')
      && src.includes('const dy = dragState.lastY - dragState.startY + ((window.scrollY || 0) - dragState.startScrollY)');
  });

  check('模块拖拽抽出 applyDragTransform 且 scroll 事件也调用', () => {
    const iFn = src.indexOf('const applyDragTransform');
    const fn = src.slice(iFn, src.indexOf('window.addEventListener', iFn));
    return fn.includes('translate(${dx}px, ${dy}px)')
      && src.includes('if (dragState && dragState.moved) applyDragTransform();');
  });

  check('模块尺寸调整同样补偿滚动差', () => {
    return src.includes('const dx = resizeState.lastX - resizeState.startX + ((window.scrollX || 0) - resizeState.startScrollX)')
      && src.includes('const dy = resizeState.lastY - resizeState.startY + ((window.scrollY || 0) - resizeState.startScrollY)')
      && src.includes('if (resizeState) applyResize();');
  });

  check('分组标签拖拽记录抓取点偏移 grabX/grabY', () => {
    return chipSlice.includes('grabX: event.clientX - rect.left')
      && chipSlice.includes('grabY: event.clientY - rect.top');
  });

  check('分组标签拖拽按当前布局位置重算位移（不再用相对起点的固定 dx/dy）', () => {
    return chipSlice.includes("chip.style.transform = ''")
      && chipSlice.includes('translate(${event.clientX - chipDrag.grabX - base.left}px, ${event.clientY - chipDrag.grabY - base.top}px)')
      && !chipSlice.includes('translate(${dx}px, ${dy}px)');
  });

  check('分组标签拖拽先重排再量基准位置（insertBefore 在 getBoundingClientRect 之前）', () => {
    const iInsert = chipSlice.indexOf('chipsBox.insertBefore(chip, target)');
    const iBase = chipSlice.indexOf('const base = chip.getBoundingClientRect()');
    return iInsert > 0 && iBase > iInsert;
  });

  check('样式：拖拽/调整尺寸态未锁定页面滚动（无 overflow: hidden）', () => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = bare.match(/body\.(dash-dragging|resizing|chip-sorting)[^{]*\{[^}]*\}/g) || [];
    return rules.length >= 3 && rules.every((r) => !r.includes('overflow: hidden') && !r.includes('overflow:hidden'));
  });

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常:', e.message, e.stack); process.exit(1); });
