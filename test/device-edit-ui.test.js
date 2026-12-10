'use strict';
/**
 * 设备编辑弹窗的前端回填冒烟测试。
 *
 * 验证「以实际为准」在前端的落地：
 *   1. 采集方式按设备真实接口类型回填（IPMI 不再显示成 Agent）
 *   2. 端口回填设备实际值，不被采集方式的默认端口覆盖
 *   3. SNMP 版本回填实际版本
 *   4. 切换采集方式时端口才联动为默认值
 *   5. 提交时把采集方式 / 端口 / SNMP 版本原样带上
 *
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/device-edit-ui.test.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'public', 'js', 'app.js');
const HTML = path.join(__dirname, '..', 'public', 'index.html');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言为 false');
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

/* ---------- 极简 DOM 桩 ---------- */

const created = new Map();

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
    style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
    dataset: {},
    children: [],
    selectedOptions: [],
    options: [],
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
    focus() {}, blur() {}, click() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    insertAdjacentHTML() {},
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; },
    scrollIntoView() {}
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v); }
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

// app.js 顶层会注册 window 事件监听，补一个最小 window 桩
// （放在 localStorageStub 之后：它要引用 localStorageStub）
let windowStub = null;

const localStorageStub = {
  _d: {},
  getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; }
};

windowStub = {
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1440,
  innerHeight: 900,
  scrollTo() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: localStorageStub
};

/* ---------- 模拟后端 ---------- */

const DEVICES = [
  {
    id: '2001', name: '中心汇聚交换机', host: 'CORE-01', ip: '171.12.200.254', port: '161',
    type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线',
    groups: ['网络设备'], group: '网络设备', templates: ['HW_SW VRP by SNMP'],
    protocol: 'SNMP', mode: 'snmp', snmpVersion: 2, ifaceType: 2,
    problemCount: 0, description: '核心交换机'
  },
  {
    id: '2002', name: 'PC-JQ', host: 'PC-JQ', ip: '171.12.200.251', port: '10050',
    type: 'server', typeLabel: '服务器', status: 'online', statusLabel: '在线',
    groups: ['服务器'], group: '服务器', templates: ['Linux by Zabbix agent'],
    protocol: 'Zabbix Agent', mode: 'agent', snmpVersion: 2, ifaceType: 1,
    problemCount: 0, description: ''
  },
  {
    id: '2003', name: '超融合服务器1', host: 'HSF-01', ip: '171.12.200.82', port: '623',
    type: 'host', typeLabel: '虚拟主机', status: 'online', statusLabel: '在线',
    groups: ['虚拟主机'], group: '虚拟主机', templates: [],
    protocol: 'IPMI', mode: 'ipmi', snmpVersion: 2, ifaceType: 3,
    problemCount: 0, description: '带外管理'
  },
  {
    id: '2004', name: 'SNMPv3交换机', host: 'V3-SW', ip: '171.12.5.1', port: '1161',
    type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线',
    groups: ['网络设备'], group: '网络设备', templates: [],
    protocol: 'SNMP', mode: 'snmp', snmpVersion: 3, ifaceType: 2,
    problemCount: 0, description: ''
  }
];

const posted = [];
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  document: documentStub,
  window: windowStub,
  localStorage: localStorageStub,
  location: { href: 'http://x/', search: '', hash: '' },
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  // 拦截 fetch：记录 POST 的路径与请求体（postJson 内部走 fetch）
  fetch: (url, options) => {
    if (options && options.method === 'POST') {
      let body = null;
      try { body = JSON.parse(options.body); } catch (e) { /* 非 JSON */ }
      posted.push({ path: String(url), body });
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({ name: body && body.name }) });
    }
    const p = String(url);
    let payload = {};
    if (p.includes('/api/hosts')) payload = DEVICES;
    else if (p.includes('/api/alerts')) payload = { alerts: [] };
    else if (p.includes('/api/overview')) {
      payload = {
        total: DEVICES.length,
        byType: { network: 2, server: 1, host: 1, other: 0 },
        status: { online: DEVICES.length, offline: 0, unknown: 0 },
        severity: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        alerts: [], recentAlerts: []
      };
    }
    else if (p.includes('/api/hosts/metrics')) payload = { metrics: { metrics: {} } };
    else if (p.includes('/api/meta')) payload = { groups: [], templates: [] };
    else if (p.includes('/api/health')) payload = { ok: true };
    else if (p.includes('/api/config')) payload = { demo: false };
    return Promise.resolve({
      ok: true, status: 200,
      headers: { get: () => null },
      json: () => Promise.resolve(payload)
    });
  },
  showWidget: () => {},
  renderAlertRows: () => {}
};

const ctx = vm.createContext(sandbox);
const code = fs.readFileSync(APP, 'utf8');
vm.runInContext(code, ctx, { filename: 'app.js' });

// 暴露内部函数供测试调用
const api = vm.runInContext('({ openDeviceModal, syncDeviceMode, submitDevice, MODE_PORTS })', ctx);

(async () => {
  console.log('=== 采集方式与连接信息回填（以实际为准） ===');

  // --- SNMP 设备 ---
  await api.openDeviceModal(DEVICES[0]);
  check('SNMP 设备回填 mode=snmp', () => eq(getEl('devMode').value, 'snmp'));
  check('SNMP 设备回填实际端口 161', () => eq(getEl('devPort').value, '161'));
  check('SNMP 设备回填实际 IP', () => eq(getEl('devIp').value, '171.12.200.254'));
  check('SNMP 设备回填版本 2', () => eq(getEl('devSnmpVersion').value, '2'));
  check('主机名字段在编辑态禁用', () => eq(getEl('devHost').disabled, true));

  // --- Agent 设备 ---
  await api.openDeviceModal(DEVICES[1]);
  check('Agent 设备回填 mode=agent', () => eq(getEl('devMode').value, 'agent'));
  check('Agent 设备回填实际端口 10050', () => eq(getEl('devPort').value, '10050'));

  // --- IPMI 设备：核心回归点 ---
  await api.openDeviceModal(DEVICES[2]);
  check('IPMI 设备回填 mode=ipmi（不再显示成 Agent）', () => eq(getEl('devMode').value, 'ipmi'));
  check('IPMI 设备回填实际端口 623（不被 10050 覆盖）', () => eq(getEl('devPort').value, '623'));
  check('IPMI 设备回填实际 IP', () => eq(getEl('devIp').value, '171.12.200.82'));

  // --- SNMPv3 + 非标准端口 ---
  await api.openDeviceModal(DEVICES[3]);
  check('SNMPv3 设备回填版本 3', () => eq(getEl('devSnmpVersion').value, '3'));
  check('非标准端口 1161 被保留', () => eq(getEl('devPort').value, '1161'));

  console.log('\n=== 切换采集方式才联动端口 ===');

  await api.openDeviceModal(DEVICES[0]);
  getEl('devMode').value = 'agent';
  api.syncDeviceMode(true);
  check('切到 Agent → 端口变 10050', () => eq(getEl('devPort').value, '10050'));

  await api.openDeviceModal(DEVICES[0]);
  getEl('devMode').value = 'ipmi';
  api.syncDeviceMode(true);
  check('切到 IPMI → 端口变 623', () => eq(getEl('devPort').value, '623'));

  await api.openDeviceModal(DEVICES[0]);
  getEl('devMode').value = 'jmx';
  api.syncDeviceMode(true);
  check('切到 JMX → 端口变 12345', () => eq(getEl('devPort').value, '12345'));

  await api.openDeviceModal(DEVICES[3]);
  check('打开弹窗不重置端口（仍为实际的 1161）', () => eq(getEl('devPort').value, '1161'));

  console.log('\n=== 提交时带上采集方式 / 端口 / 版本 ===');

  posted.length = 0;
  await api.openDeviceModal(DEVICES[2]);
  await api.submitDevice();
  const last = posted[posted.length - 1];
  check('提交路径是 /api/hosts/update', () => eq(last.path, '/api/hosts/update'));
  check('提交带 mode=ipmi', () => eq(last.body.mode, 'ipmi'));
  check('提交带实际端口 623', () => eq(last.body.port, '623'));
  check('提交带实际 IP', () => eq(last.body.ip, '171.12.200.82'));

  posted.length = 0;
  await api.openDeviceModal(DEVICES[3]);
  await api.submitDevice();
  const last2 = posted[posted.length - 1];
  check('提交带 SNMP 版本 3', () => eq(last2.body.snmpVersion, '3'));
  check('提交带端口 1161', () => eq(last2.body.port, '1161'));

  console.log('\n=== 表单定义 ===');
  const html = fs.readFileSync(HTML, 'utf8');
  check('采集方式下拉含 IPMI 选项', () => html.includes('value="ipmi"'));
  check('采集方式下拉含 JMX 选项', () => html.includes('value="jmx"'));

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) process.exit(1);
  // app.js 注册了定时器（自动刷新等），测试跑完要显式退出，否则进程不会结束
  process.exit(0);
})().catch((e) => { console.error('ERR:', e && e.stack ? e.stack : e); process.exit(1); });
