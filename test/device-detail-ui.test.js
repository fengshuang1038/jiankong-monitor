'use strict';
/**
 * 设备详情弹窗的前端冒烟测试。
 *
 * 验证「点击设备名称 → 展示设备具体参数」这条链路：
 *   1. 设备列表里的名称是可点击的详情入口
 *   2. 详情弹窗能渲染占用率 / 温度 / 功率 / 接口状态与吞吐率 / 存储 / 告警
 *   3. 吞吐率、容量、运行时长的单位换算正确
 *   4. 接口筛选（全部 / 正常 / 断开 / 有错包）与「显示全部」生效
 *   5. 没有采集项时给出明确空态，而不是空白
 *
 * 用 Node vm + 极简 DOM 桩加载 public/js/app.js，不连后端。
 *
 * 运行：node test/device-detail-ui.test.js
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
  pass++;
  console.log(`  ✓ ${msg || '值相等'}`);
}
function has(text, needle, msg) {
  if (!String(text).includes(needle)) throw new Error(`${msg || '内容缺失'}：找不到 ${JSON.stringify(needle)}`);
  pass++;
  console.log(`  ✓ ${msg || '内容存在'}`);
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

const localStorageStub = {
  _d: {},
  getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
  setItem(k, v) { this._d[k] = String(v); },
  removeItem(k) { delete this._d[k]; }
};

const windowStub = {
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1440,
  innerHeight: 900,
  scrollTo() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: localStorageStub
};

/* ---------- 模拟后端数据 ---------- */

const DEVICES = [{
  id: '2001', name: '中心汇聚交换机', host: 'CORE-01', ip: '171.12.200.254', port: '161',
  type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线',
  groups: ['网络设备'], group: '网络设备', templates: ['华为 VRP by SNMP'],
  protocol: 'SNMP', mode: 'snmp', snmpVersion: 2, ifaceType: 2,
  problemCount: 1, description: '核心交换机'
}];

const DETAIL = {
  host: {
    id: '2001', name: '中心汇聚交换机', ip: '171.12.200.254', port: '161',
    type: 'network', typeLabel: '网络设备', status: 'online', statusLabel: '在线',
    group: '网络设备', groups: ['网络设备'], templates: ['华为 VRP by SNMP'],
    protocol: 'SNMP', snmpVersion: 2, description: '核心交换机'
  },
  metrics: {
    cpu: { metric: 'cpu', value: 22.5, unit: '%', source: 'system.cpu.util', clock: 1796777000000, stale: false },
    memory: { metric: 'memory', value: 48.1, unit: '%', source: 'vm.memory.util', clock: 1796777000000, stale: false },
    disk: { metric: 'disk', value: 61.2, unit: '%', source: 'vfs.fs.size[/,pused]', clock: 1796777000000, stale: false },
    process: { metric: 'process', value: 128, unit: '个', source: 'proc.num', clock: 1796777000000, stale: false },
    hardware: null
  },
  info: {
    model: 'HUAWEI S5720 Routing Switch',
    serial: '2102350DLUDMJ9002655',
    os: 'Version 5.170 V200R010C00SPC600',
    systemName: 'GYDS-HKYQZ-SW1',
    uptime: 1032546,
    load: [{ label: '1 分钟平均负载', value: 1.83, clock: 1796777000000 }]
  },
  sensors: {
    temperature: [{ label: 'MPU Board 0', value: 51, unit: '°C', clock: 1796777000000, source: 'sensor.temp.value[hwEntityTemperature.1]' }],
    fan: [{ label: '#0', value: 1, text: '正常', state: 'normal', clock: 1796777000000, source: 'sensor.fan.status[hwEntityFanState.0.0]' }],
    power: [{ label: 'CPU Power', value: 96, unit: 'W', clock: 1796777000000, source: 'ipmi.value[CPU Power]' }],
    voltage: [],
    speed: []
  },
  hardware: null,
  interfaces: [
    {
      name: 'GigabitEthernet0/0/1', description: 'to-GYDS-SW2', status: { code: 1, state: 'up', label: '正常' },
      inBps: 812000000, outBps: 640000000, speedBps: 1000000000, ifType: { code: 6, label: '以太网' },
      duplex: { code: 2, label: '全双工' }, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0,
      clock: 1796777000000, totalBps: 1452000000, utilization: 81.2, errorTotal: 0, state: 'up', statusLabel: '正常'
    },
    {
      name: 'GigabitEthernet0/0/8', description: '备用链路', status: { code: 2, state: 'down', label: '断开' },
      inBps: 0, outBps: 0, speedBps: 1000000000, ifType: { code: 6, label: '以太网' },
      duplex: null, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0,
      clock: 1796777000000, totalBps: 0, utilization: 0, errorTotal: 0, state: 'down', statusLabel: '断开'
    }
  ],
  filesystems: [{ name: '/', pused: 61.2, used: 55671455744, total: 101859844096, free: 40966901760, clock: 1796777000000 }],
  alerts: [{ id: '99001', nameZh: 'CPU 使用率高于 85%', severity: 4, severityLabel: '严重', severityKey: 'high', clock: 1796776900000, acknowledged: false }],
  summary: {
    interfaceTotal: 2, interfaceUp: 1, interfaceDown: 1,
    temperatureMax: 51, temperatureMaxLabel: 'MPU Board 0',
    throughputIn: 812000000, throughputOut: 640000000, filesystemMax: 61.2
  },
  updatedAt: 1796777000000
};

const HISTORY = {
  hostid: '2001', name: 'GigabitEthernet0/0/1', range: '24h', label: '24 小时', source: 'history',
  from: 1796690600, to: 1796777000, speedBps: 1000000000,
  points: [
    { t: 1796690600, in: 100000000, out: 60000000 },
    { t: 1796733800, in: 300000000, out: 180000000 },
    { t: 1796777000, in: 200000000, out: 90000000 }
  ],
  stats: {
    inNow: 200000000, outNow: 90000000, inMax: 300000000, outMax: 180000000,
    inAvg: 200000000, outAvg: 110000000, inUtilMax: 30, outUtilMax: 18
  },
  updatedAt: 1796777000000
};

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
  fetch: (url) => {
    const p = String(url);
    let payload = {};
    if (p.includes('/api/hosts/detail')) payload = DETAIL;
    else if (p.includes('/api/hosts/interface-history')) payload = HISTORY;
    else if (p.includes('/api/hosts/metrics')) payload = { metrics: {}, updatedAt: Date.now() };
    else if (p.includes('/api/hosts')) payload = DEVICES;
    else if (p.includes('/api/overview')) payload = { total: 1, byType: {}, status: {}, severity: {}, alerts: [], recentAlerts: [] };
    else if (p.includes('/api/alerts')) payload = [];
    else if (p.includes('/api/meta')) payload = { groups: [], templates: [] };
    else if (p.includes('/api/health')) payload = { ok: true };
    else if (p.includes('/api/config')) payload = { demo: false };
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(payload) });
  },
  showWidget: () => {},
  renderAlertRows: () => {}
};

const ctx = vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(APP, 'utf8'), ctx, { filename: 'app.js' });

const api = vm.runInContext('({ openDeviceDetail, renderDeviceDetail, renderDevices, loadInterfaceChart, formatBps, formatBytes, formatUptime, cliTerminalAppend, cliTerminalStatus, sendCliCommand, sendCliRaw, cliCompletionCandidates, cliCompleteInput, cliHandleTab, cliReadInput, cliWriteInput, cliTerminalPushHistory, cliTerminalHistoryPrev, cliTerminalHistoryNext, cliTerminalHandlePaste, isCliPagingPrompt, cliTerminalHandleMoreKey, closeCliTerminal, openDeviceModal, enableCliCollect, state })', ctx);

(async () => {
  console.log('=== 设备列表里的名称是详情入口 ===');

  api.state.devices = DEVICES;
  api.renderDevices();
  const rows = getEl('deviceRows').innerHTML;
  has(rows, 'data-device-detail="2001"', '设备名称应渲染成详情入口');
  has(rows, '中心汇聚交换机', '设备名称本身要显示出来');

  console.log('\n=== 打开详情并渲染各分区 ===');

  await api.openDeviceDetail('2001');
  eq(getEl('deviceDetailModal').hidden, false, '详情弹窗应打开');
  has(getEl('deviceDetailTitle').textContent, '中心汇聚交换机', '标题应带上设备名');

  const html = getEl('deviceDetailBody').innerHTML;
  has(html, '资源占用率', '应渲染资源占用率区块');
  has(html, 'CPU 使用率', '应有 CPU 使用率');
  has(html, '内存使用率', '应有内存使用率');
  has(html, '硬盘使用率', '应有硬盘使用率');
  has(html, '进程数', '应有进程数');
  has(html, '温度', '应有温度区块');
  has(html, 'MPU Board 0', '应有温度传感器标签');
  has(html, '51', '应显示温度值');
  has(html, '功率', '应有功率区块');
  has(html, '96', '应显示功率值');
  has(html, '风扇', '应有风扇区块');
  has(html, '网络接口', '应有网络接口区块');
  has(html, 'GigabitEthernet0/0/1', '应列出接口名');
  has(html, '链路速率', '接口表应有链路速率列');
  has(html, '存储分区', '应有存储分区区块');
  has(html, '当前告警', '应有当前告警区块');
  has(html, 'CPU 使用率高于 85%', '应显示告警内容');
  has(html, 'HUAWEI S5720 Routing Switch', '应显示设备型号');

  console.log('\n=== 单位换算 ===');

  eq(api.formatBps(999), '999 bps', '小于 1K 用 bps');
  eq(api.formatBps(1500), '1.5 Kbps', '1.5K 用 Kbps');
  eq(api.formatBps(2500000), '2.50 Mbps', '2.5M 用 Mbps');
  eq(api.formatBps(1500000000), '1.50 Gbps', '1.5G 用 Gbps');
  eq(api.formatBytes(512), '512 B', '小于 1K 用 B');
  eq(api.formatBytes(1048576), '1.0 MB', '1M 用 MB');
  eq(api.formatBytes(55671455744), '51.85 GB', '51.8G 用 GB');
  eq(api.formatUptime(1032546), '11 天 22 小时', '运行时间换算');
  eq(api.formatUptime(0), '—', '运行时间为 0 显示占位');

  console.log('\n=== 接口筛选与展开 ===');

  has(html, 'data-detail-filter="all"', '应有筛选按钮');
  has(html, 'data-detail-filter="down"', '应有「断开」筛选');
  has(html, 'data-detail-filter="error"', '应有「有错包」筛选');

  api.state.deviceDetailFilter = 'down';
  api.renderDeviceDetail();
  const downHtml = getEl('deviceDetailBody').innerHTML;
  has(downHtml, 'GigabitEthernet0/0/8', '筛选后应显示断开的接口');
  check('筛选后不应显示正常的接口', () => !downHtml.includes('to-GYDS-SW2'));

  api.state.deviceDetailFilter = 'all';
  api.state.deviceDetailExpanded = true;
  api.renderDeviceDetail();

  // 接口数量超过 20 条时应出现「显示全部」按钮
  const many = JSON.parse(JSON.stringify(DETAIL));
  many.interfaces = [];
  for (let i = 0; i < 25; i++) {
    many.interfaces.push({
      name: `GigabitEthernet0/0/${i + 1}`, description: '', status: { code: 1, state: 'up', label: '正常' },
      inBps: 1000 * (i + 1), outBps: 500 * (i + 1), speedBps: 1000000000, ifType: { code: 6, label: '以太网' },
      duplex: null, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0,
      clock: 1796777000000, totalBps: 1500 * (i + 1), utilization: 0.1, errorTotal: 0, state: 'up', statusLabel: '正常'
    });
  }
  api.state.deviceDetail = many;
  api.state.deviceDetailExpanded = false;
  api.renderDeviceDetail();
  const manyHtml = getEl('deviceDetailBody').innerHTML;
  has(manyHtml, 'data-detail-expand', '接口多时应能展开全部');
  has(manyHtml, '显示全部 25 个接口', '展开按钮应说明总数');
  check('默认只渲染前 20 个接口', () => !manyHtml.includes('GigabitEthernet0/0/21'));
  api.state.deviceDetailExpanded = true;
  api.renderDeviceDetail();
  has(getEl('deviceDetailBody').innerHTML, 'GigabitEthernet0/0/21', '展开后应显示剩余接口');

  console.log('\n=== 接口流量 / 带宽占比 / 双工 / 曲线 ===');

  api.state.deviceDetail = DETAIL;
  api.state.deviceDetailFilter = 'all';
  api.renderDeviceDetail();
  const ifHtml = getEl('deviceDetailBody').innerHTML;
  has(ifHtml, '入向流量 / 带宽占比', '表头应有入向流量与带宽占比');
  has(ifHtml, '出向流量 / 带宽占比', '表头应有出向流量与带宽占比');
  has(ifHtml, '双工', '表头应有双工列');
  has(ifHtml, '全双工', '已上报双工的接口显示全双工');
  has(ifHtml, 'data-if-chart="GigabitEthernet0/0/1"', '每个接口应有流量曲线入口');
  has(ifHtml, '81.2%', '入向带宽占比按 812M/1G 显示 81.2%');
  has(ifHtml, '64%', '出向带宽占比按 640M/1G 显示 64%');

  await api.loadInterfaceChart('GigabitEthernet0/0/1', '24h');
  const chartHtml = getEl('deviceDetailBody').innerHTML;
  has(chartHtml, 'if-chart-panel', '应渲染流量曲线面板');
  has(chartHtml, '流量曲线', '面板标题应为流量曲线');
  has(chartHtml, 'if-chart-svg', '应渲染 SVG 曲线');
  has(chartHtml, '当前入向', '应有当前入向统计');
  has(chartHtml, '峰值出向', '应有峰值出向统计');
  has(chartHtml, '占带宽 30%', '峰值入向占比按 300M/1G 显示 30%');
  has(chartHtml, 'data-if-range="7d"', '应有 7 天范围切换');
  has(chartHtml, 'data-if-close', '应有关闭曲线按钮');
  check('曲线 SVG 应包含两条流量折线', () => (chartHtml.match(/<path /g) || []).length >= 2);

  console.log('\n=== 空态 ===');

  api.state.deviceDetail = {
    host: { id: '2002', name: 'PC-JQ', ip: '10.0.0.1' },
    metrics: { cpu: null, memory: null, disk: null, process: null, hardware: null },
    info: {}, sensors: { temperature: [], fan: [], power: [], voltage: [], speed: [] },
    hardware: null, interfaces: [], filesystems: [], alerts: [],
    summary: { interfaceTotal: 0, interfaceUp: 0, interfaceDown: 0, temperatureMax: null, throughputIn: 0, throughputOut: 0 },
    updatedAt: Date.now()
  };
  api.renderDeviceDetail();
  const emptyHtml = getEl('deviceDetailBody').innerHTML;
  has(emptyHtml, '无采集项', '没有资源指标时要有明确说明');
  has(emptyHtml, '没有网络接口类采集项', '没有接口时要有明确说明');
  has(emptyHtml, '当前没有未恢复的问题', '没有告警时要有明确说明');

  console.log('\n=== 详情 UI 优化（KPI / 搜索 / 紧凑行 / 渐变曲线） ===');

  api.state.deviceDetail = DETAIL;
  api.state.deviceDetailKeyword = '';
  api.renderDeviceDetail();
  const optHtml = getEl('deviceDetailBody').innerHTML;
  has(optHtml, 'detail-kpi-grid', '概要应包含 KPI 卡片网格');
  has(optHtml, 'detail-kpi-label">设备状态', 'KPI 应有设备状态');
  has(optHtml, 'detail-kpi-label">接口状态', 'KPI 应有接口状态');
  has(optHtml, 'detail-kpi-label">总吞吐', 'KPI 应有总吞吐');
  has(optHtml, 'detail-kpi-label">当前告警', 'KPI 应有当前告警');
  has(optHtml, 'kpi-bar', '接口状态 KPI 应有正常率条');
  has(optHtml, 'id="ifSearchInput"', '接口表格应有搜索框');
  has(optHtml, 'if-search-input', '搜索框应有对应样式类');
  has(optHtml, 'if-state-dot', '接口状态应有状态点');
  has(optHtml, 'fs-bar', '存储分区应显示使用率条');
  check('无备注接口不应渲染带 empty 类的描述块', () => !optHtml.includes('detail-if-desc empty'));
  check('接口状态应显示相对时间', () => optHtml.includes('detail-time') && optHtml.includes('title='));
  check('曲线按钮文案应精简为「曲线」', () => optHtml.includes('>曲线</button>'));

  api.state.deviceInterfaceChart = { hostId: '2001', name: 'GigabitEthernet0/0/1', range: '24h', loading: true, data: null, error: null };
  api.renderDeviceDetail();
  has(getEl('deviceDetailBody').innerHTML, 'if-spinner', '曲线加载态应有 spinner');
  api.state.deviceInterfaceChart = null;

  api.state.deviceDetailKeyword = 'to-GYDS';
  api.renderDeviceDetail();
  const searched = getEl('deviceDetailBody').innerHTML;
  has(searched, 'GigabitEthernet0/0/1', '搜索备注应命中对应接口');
  check('搜索备注应过滤掉不匹配的接口', () => !searched.includes('GigabitEthernet0/0/8'));
  api.state.deviceDetailKeyword = '';

  api.state.deviceInterfaceChart = {
    hostId: '2001', name: 'GigabitEthernet0/0/1', range: '24h', loading: false, data: HISTORY, error: null
  };
  api.renderDeviceDetail();
  const chartOpt = getEl('deviceDetailBody').innerHTML;
  has(chartOpt, 'ifGradIn', '曲线应包含入向渐变定义');
  has(chartOpt, 'ifGradOut', '曲线应包含出向渐变定义');
  has(chartOpt, 'class="if-area in"', '曲线应包含入向面积');
  has(chartOpt, 'class="if-area out"', '曲线应包含出向面积');
  has(chartOpt, 'if-chart-stat-bar', '统计卡应包含带宽占比条');
  has(chartOpt, 'if-range-chips', '曲线应有时间范围切换组');

  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  check('CSS 应覆盖 .detail-if-desc.empty 的全局 padding', () => css.includes('.detail-if-desc.empty {') && css.includes('padding: 0'));
  check('CSS 应把详情弹窗设为纵向 flex 布局', () => css.includes('.modal.device-detail {') && css.includes('flex-direction: column; overflow: hidden;'));
  check('CSS 应让详情表格仅横向滚动', () => css.includes('overflow-x: auto; overflow-y: visible; max-height: none;'));
  check('CSS 应定义 KPI / 搜索 / 渐变曲线 / 使用率条样式',
    () => ['.detail-kpi-grid', '.if-search-input', '.if-area.in', '.if-line.in', '.fs-bar', '.if-chart-stat-bar'].every((c) => css.includes(c)));

  console.log('\n=== 弹窗结构 ===');

  const page = fs.readFileSync(HTML, 'utf8');
  has(page, 'id="deviceDetailModal"', '应有详情弹窗容器');
  has(page, 'id="deviceDetailBody"', '应有详情内容容器');
  has(page, 'id="reloadDeviceDetail"', '应有刷新按钮');
  has(page, 'id="cliLoginBtn"', '详情弹窗应有 CLI 登录按钮');
  has(page, 'id="cliTerminalModal"', '应有 CLI 终端弹窗');
  has(page, 'id="cliTerminalScreen"', '应有终端输出区域');
  has(page, 'id="cliTerminalInputLine"', '终端应有黑窗口内联输入行');
  has(page, 'id="cliTerminalInput" contenteditable="true"', '命令输入应直接在黑窗口内联编辑');
  check('终端不应保留独立文本输入框与发送按钮', () =>
    !page.includes('<input id="cliTerminalInput"') && !page.includes('id="cliTerminalForm"'));

  console.log('\n=== CLI 终端入口 ===');
  api.state.deviceDetail = DETAIL;
  api.state.deviceDetail.host.cliSource = { channel: 'telnet', channelLabel: 'Telnet', viaLabel: 'Telnet 采集项', metricLabel: 'CPU / 内存' };
  api.renderDeviceDetail();
  check('有 CLI 采集来源的设备应显示登录按钮', () => getEl('cliLoginBtn').hidden === false);
  api.state.deviceDetail.host.cliSource = null;
  api.renderDeviceDetail();
  check('无 CLI 采集来源的设备也应显示登录按钮', () => getEl('cliLoginBtn').hidden === false);
  has(page, 'data-term-proto="ssh"', '终端应提供 SSH 协议选择');
  has(page, 'data-term-proto="telnet"', '终端应提供 Telnet 协议选择');

  api.cliTerminalAppend('\x1b[32mUsername: raisecom\x1b[0m\r\n<b>ok</b>');
  eq(getEl('cliTerminalScreen').textContent, 'Username: raisecom\n<b>ok</b>', '终端输出应去除 ANSI 且按纯文本渲染');
  api.cliTerminalStatus('已连接', 'ok');
  check('终端状态应带样式类', () => getEl('cliTerminalStatus').className === 'term-status ok' && getEl('cliTerminalStatus').textContent === '已连接');
  const sent = [];
  api.state.cliTerminalProtocol = 'telnet';
  api.state.cliTerminalWs = { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {} };
  api.sendCliCommand('show interface');
  eq(sent[0].data, 'show interface\r\n', 'Telnet 命令应以 CRLF 结尾');
  api.state.cliTerminalProtocol = 'ssh';
  api.sendCliCommand('display cpu');
  eq(sent[1].data, 'display cpu\r', 'SSH 命令应以 CR 结尾');
  api.closeCliTerminal();
  check('关闭终端应清理会话', () => api.state.cliTerminalWs === null && getEl('cliTerminalModal').hidden === true);

  console.log('\n=== 温度 / 风扇紧凑模块（无百分比条） ===');
  check('温度模块不再渲染百分比条', () => !html.includes('sensor-mini-bar') && !html.includes('sensor-temp-bar'));
  has(html, 'detail-sensor-strip', '温度与风扇仍在同一行双栏');
  has(html, 'sensor-card-temp', '应有温度卡片');
  has(html, 'sensor-card-fan', '应有风扇卡片');
  has(html, 'detail-strip-summary', '温度与风扇应有状态摘要');
  has(html, 'sensor-mini-dot', '温度与风扇应以状态点展示');

  console.log('\n=== 终端直接输入 / 复制粘贴 / 命令补全 ===');
  has(page, 'id="cliTerminalConsole"', '应有终端一体化输入区');
  has(page, 'Tab 补全命令', '终端应提示 Tab 补全与复制粘贴');
  has(page, '选中复制 / Ctrl+V 粘贴', '终端应提示复制粘贴');
  check('CSS 应允许终端输出选中复制', () => css.includes('.term-screen') && css.includes('user-select: text'));
  const commandsTelnet = api.cliCompletionCandidates('telnet', ['show custom-stat']);
  check('补全候选应包含协议命令与历史命令', () => commandsTelnet.includes('show interface') && commandsTelnet.includes('show custom-stat'));
  const one = api.cliCompleteInput('show cpu', 'telnet', []);
  eq(one.value, 'show cpu-utilization ', '唯一候选应直接补全并加空格');
  const multi = api.cliCompleteInput('show int', 'telnet', []);
  eq(multi.value, 'show interface', '多候选先补最长公共前缀');
  const multi2 = api.cliCompleteInput('show interface', 'telnet', []);
  check('公共前缀已完整时应给出候选列表', () => multi2.appended.includes('show interface brief') && multi2.candidates.length >= 2);
  const sshOne = api.cliCompleteInput('display ver', 'ssh', []);
  eq(sshOne.value, 'display version ', 'SSH 协议应按 SSH 命令表补全');
  api.state.cliTerminalProtocol = 'telnet';
  const tabInput = { value: 'show interface' };
  api.cliHandleTab(tabInput, false);
  api.cliHandleTab(tabInput, false);
  eq(tabInput.value, 'show interface brief', '连续 Tab 应在候选命令间循环且不带重复前缀');
  api.cliTerminalPushHistory('show interface');
  api.cliTerminalPushHistory('show cpu-utilization');
  eq(api.state.cliTerminalHistory.length, 2, '发送过的命令应记入历史');
  const histInput = { value: '' };
  api.cliTerminalHistoryPrev(histInput);
  eq(histInput.value, 'show cpu-utilization', '↑ 应回到上一条命令');
  api.cliTerminalHistoryPrev(histInput);
  eq(histInput.value, 'show interface', '再次 ↑ 应回到更早的命令');
  api.cliTerminalHistoryNext(histInput);
  eq(histInput.value, 'show cpu-utilization', '↓ 应回到较新的命令');
  const rawSent = [];
  api.state.cliTerminalWs = { readyState: 1, send: (s) => rawSent.push(JSON.parse(s)), close() {} };
  check('Ctrl+C 应发送裸中断字节', () => api.sendCliRaw('\x03') === true && rawSent[0].data === '\x03');
  let prevented = false;
  const pasteInput = { value: 'old' };
  api.cliTerminalHandlePaste({
    target: pasteInput,
    clipboardData: { getData: () => 'show cpu-utilization\nshow memory' },
    preventDefault() { prevented = true; }
  });
  check('多行粘贴应阻止默认并逐行发送', () => prevented === true && pasteInput.value === '');
  api.cliWriteInput(pasteInput, 'display version');
  eq(api.cliReadInput(pasteInput), 'display version', '黑窗口内联输入行应可读写纯文本');
  api.cliWriteInput(pasteInput, 'display ver\n');
  eq(api.cliReadInput(pasteInput), 'display ver', '内联输入行应剔除换行');
  let singlePrevented = false;
  api.cliTerminalHandlePaste({
    target: pasteInput,
    clipboardData: { getData: () => ' <b>display cpu</b> ' },
    preventDefault() { singlePrevented = true; }
  });
  check('单行粘贴应作为纯文本插入且不解析 HTML', () =>
    singlePrevented === true && api.cliReadInput(pasteInput).includes('<b>display cpu</b>'));

  console.log('\n=== 分页输出：空格继续 ===');
  check('应识别 H3C / 华为的 ---- More ---- 提示', () => api.isCliPagingPrompt('---- More ----') === true);
  check('应识别 Raisecom 的 -- More -- 与百分比提示', () =>
    api.isCliPagingPrompt('-- More --') === true && api.isCliPagingPrompt('-- More --(50%)') === true);
  check('普通提示符不应判定为分页', () => api.isCliPagingPrompt('<GYDS-CXSYZ-SW1>#') === false);
  api.cliTerminalAppend('---- More ----');
  check('出现分页提示时应进入分页状态并显示提示条', () =>
    api.state.cliTerminalPaging === true && getEl('cliTerminalPagingBar').hidden === false);
  const moreSent = [];
  api.state.cliTerminalWs = { readyState: 1, send: (s) => moreSent.push(JSON.parse(s)), close() {} };
  let morePrevented = false;
  const moreHandled = api.cliTerminalHandleMoreKey({ key: ' ', preventDefault() { morePrevented = true; } });
  check('分页时空格应直接透传给设备', () =>
    moreHandled === true && morePrevented === true && moreSent[0].data === ' ');
  const qSent = [];
  api.state.cliTerminalWs = { readyState: 1, send: (s) => qSent.push(JSON.parse(s)), close() {} };
  check('分页时 q 应透传给设备以结束分页', () =>
    api.cliTerminalHandleMoreKey({ key: 'q', preventDefault() {} }) === true && qSent[0].data === 'q');
  api.cliTerminalAppend('<GYDS-CXSYZ-SW1>#');
  check('分页结束后应恢复普通输入', () =>
    api.state.cliTerminalPaging === false && getEl('cliTerminalPagingBar').hidden === true &&
    api.cliTerminalHandleMoreKey({ key: ' ', preventDefault() {} }) === false);
  has(page, 'id="cliTerminalPagingBar"', '终端应有分页暂停提示条');
  has(page, 'data-term-more="space"', '分页提示条应提供空格继续按钮');

  console.log('\n=== 新增设备：SNMP 优先与 CLI 兜底 ===');
  has(page, 'id="testSnmpBtn"', '新增设备弹窗应有 SNMP 检测按钮');
  has(page, 'id="snmpProbeResult"', '应有 SNMP 探测结果面板');
  has(page, 'id="cliCollectFields"', '应有 CLI 登录采集字段区');
  has(page, 'id="cliProto"', 'CLI 采集应可选协议');
  await api.openDeviceModal();
  eq(getEl('devMode').value, 'snmp', '新增设备默认采集方式为 SNMP');
  check('新增设备默认隐藏 CLI 采集字段', () => getEl('cliCollectFields').hidden === true && api.state.newDeviceCli === false);
  getEl('cliProto').value = 'telnet';
  api.enableCliCollect();
  check('SNMP 获取不到后可切换到 CLI 登录采集', () => getEl('cliCollectFields').hidden === false && api.state.newDeviceCli === true);
  eq(getEl('cliPort').value, '23', '切换 Telnet 后默认端口应为 23');

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) process.exit(1);
  process.exit(0);
})().catch((e) => { console.error('ERR:', e && e.stack ? e.stack : e); process.exit(1); });
