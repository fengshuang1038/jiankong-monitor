'use strict';

const state = {
  config: null,
  overview: null,
  devices: [],
  alerts: [],
  view: 'overview',
  typeFilter: 'all',
  statusFilter: 'all',
  deviceSearch: '',
  selectedDevices: new Set(),
  editingDeviceId: null,
  templates: [],
  templateFilter: 'all',
  templateSearch: '',
  selectedTemplates: new Set(),
  groups: [],
  groupFilter: 'all',
  groupSearch: '',
  // 设备分组：分组标签的自定义顺序（分组名数组），持久化在 localStorage
  groupOrder: [],
  // 拖拽排序刚结束时抑制一次 click，避免误触发筛选
  suppressChipClick: false,
  editingGroupId: null,
  severityFilter: 'all',
  unackOnly: false,
  alertHost: 'all',
  alertKeyword: '',
  alertTime: '0',
  alertSortBy: 'severity',
  alertSortDir: 'desc',
  selectedAlerts: new Set(),
  meta: { groups: [], templates: [] },
  modules: [],
  moduleItems: {},
  layoutHistory: [],
  editing: false,
  dragOverId: null,
  // 左侧页签栏是否收起
  sidebarCollapsed: false,
  // 模块配置弹窗草稿
  moduleDraft: null,
  theme: 'blue',
  // 主机资源指标（CPU / 内存 / 硬盘使用率、进程数），按 hostid 索引
  hostMetrics: {},
  metricsLoaded: false,
  metricsLoading: false,
  // 设备详情弹窗：点设备名称打开
  deviceDetail: null,
  deviceDetailHostId: null,
  deviceDetailLoading: false,
  deviceDetailFilter: 'all',
  deviceDetailKeyword: '',
  deviceDetailExpanded: false,
  newDeviceCli: false,
  devActionMenu: null,
  // 接口流量曲线面板：{ hostId, name, range, loading, data, error }
  deviceInterfaceChart: null,
  // CLI 交互式终端
  cliTerminalHostId: null,
  cliTerminalProtocol: '',
  cliTerminalWs: null,
  cliTerminalHistory: [],
  cliTerminalHistoryIndex: -1,
  cliTerminalHistoryDraft: '',
  cliTerminalCompletion: null,
  cliTerminalPaging: false,
  zparams: {
    tab: 'collection',
    loading: false,
    collection: null,
    timeouts: null,
    macros: null,
    macroKeyword: '',
    server: null,
    scope: 'template',
    category: 'icmp',
    delay: '5m',
    timeout: '3s',
    preview: null,
    selectedGroups: [],
    selectedHosts: [],
    serverEdits: {},
    serverCollapsed: {},
    exportAlert: {
      scope: 'current',
      severities: [],
      hostIds: [],
      timePreset: '0',
      from: '',
      to: '',
      ack: 'all',
      problemState: 'all',
      keyword: '',
      sortBy: 'severity',
      sortDir: 'desc'
    }
  }
};

const THEMES = [
  { id: 'blue', name: '科技蓝', color: '#2563eb', soft: '#eff6ff' },
  { id: 'green', name: '翡翠绿', color: '#0d9488', soft: '#ecfdf5' },
  { id: 'purple', name: '典雅紫', color: '#7c3aed', soft: '#f5f3ff' },
  { id: 'orange', name: '活力橙', color: '#ea580c', soft: '#fff7ed' },
  { id: 'red', name: '稳重红', color: '#dc2626', soft: '#fef2f2' },
  { id: 'slate', name: '深空灰', color: '#475569', soft: '#f1f5f9' }
];

const MODULE_CATALOG = {
  kpi: '指标卡',
  typeBars: '设备分布',
  severityBars: '告警分布',
  recentAlerts: '最近告警',
  clock: '时钟',
  deviceStatus: '设备状态',
  deviceAlerts: '设备告警',
  itemValue: '监控项数值',
  hostMetrics: '主机监控',
  topUsage: '资源占用榜',
  groupHealth: '分组健康度'
};

/** 模块类型说明：用于「添加模块」面板 */
const MODULE_HINTS = {
  kpi: '总览关键数字，可选纳管设备 / 在线设备 / 当前告警 / 严重告警',
  typeBars: '按设备类型（网络设备 / 服务器 / 虚拟主机 / 其他）统计数量',
  severityBars: '按告警级别统计分布',
  recentAlerts: '展示最近的活跃告警，可设置条数与高度',
  clock: '当前日期与时间',
  deviceStatus: '单台设备的类型、地址、采集方式与告警数',
  deviceAlerts: '单台设备当前的活跃告警',
  itemValue: '单台设备的某个监控项当前值',
  hostMetrics: '多台主机的若干共同参数对比（CPU / 内存 / 硬盘 / 进程数）',
  topUsage: '按 CPU / 内存排序的资源占用排行',
  groupHealth: '按分组统计在线率与告警分布'
};

/** 预设尺寸 → 栅格列数（12 列栅格） */
const MODULE_SPANS = { small: 3, medium: 6, large: 12 };

/** 主机监控可对比的参数 */
const METRIC_OPTIONS = [
  { key: 'cpu', label: 'CPU 使用率', percent: true },
  { key: 'memory', label: '内存使用率', percent: true },
  { key: 'disk', label: '硬盘使用率', percent: true },
  { key: 'process', label: '进程数', percent: false }
];

const DEFAULT_MODULES = [
  { id: 'm1', type: 'kpi', metric: 'total', size: 'small', span: 3, title: '纳管设备' },
  { id: 'm2', type: 'kpi', metric: 'online', size: 'small', span: 3, title: '在线设备' },
  { id: 'm3', type: 'kpi', metric: 'alerts', size: 'small', span: 3, title: '当前告警' },
  { id: 'm4', type: 'kpi', metric: 'critical', size: 'small', span: 3, title: '严重及以上' },
  { id: 'm5', type: 'typeBars', size: 'medium', span: 6, title: '设备分布' },
  { id: 'm6', type: 'severityBars', size: 'medium', span: 6, title: '告警分布' },
  { id: 'm7', type: 'recentAlerts', size: 'large', span: 12, title: '最近告警', alertLimit: 5, height: 360 },
  { id: 'm8', type: 'clock', size: 'small', span: 3, title: '当前时间' }
];

const SEVERITY_OPTIONS = [
  { value: '5', label: '灾难' },
  { value: '4', label: '严重' },
  { value: '3', label: '一般严重' },
  { value: '2', label: '警告' },
  { value: '1', label: '信息' },
  { value: '0', label: '未分类' }
];

const $ = (id) => document.getElementById(id);

/* ---------- 弹窗滚动锁定 ---------- */

/**
 * 判断元素所在链上是否有容器还能沿 deltaY 方向滚动。
 *
 * 用于滚轮事件拦截：弹窗内容已经滚到底时，事件本会沿滚动链冒泡到 body，
 * 让被遮罩的页面跟着滑动。这里先确认「还有没有地方能滚」，
 * 没有就吃掉事件。
 */
function canScrollInDirection(el, deltaY) {
  let node = el;
  while (node && node !== document.body && node.nodeType === 1) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const style = getComputedStyle(node);
      const overflowY = style.overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        const max = node.scrollHeight - node.clientHeight;
        if (deltaY < 0 && node.scrollTop > 0) return true;
        if (deltaY > 0 && node.scrollTop < max - 0.5) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

/** 当前是否有可见的遮罩弹窗 */
function hasOpenModal() {
  return [...document.querySelectorAll('.modal-overlay')].some((el) => !el.hidden);
}

/**
 * 锁定背景页面滚动。
 *
 * 不使用 body { overflow: hidden } —— 那会让页面的滚动位置瞬间归零（跳回顶部），
 * 关掉弹窗还要再滚回去。这里改为事件拦截：
 * 滚轮 / 触摸 / 键盘在弹窗内已经滚到底时，把事件吃掉，不让它冒泡到页面。
 */
function initModalScrollLock() {
  // 给 body 加一个标记类，便于样式里做额外的兜底
  const overlays = document.querySelectorAll('.modal-overlay');
  if (overlays.length) {
    const observer = new MutationObserver(() => {
      document.body.classList.toggle('modal-open', hasOpenModal());
    });
    overlays.forEach((el) => observer.observe(el, { attributes: true, attributeFilter: ['hidden'] }));
    document.body.classList.toggle('modal-open', hasOpenModal());
  }

  // 滚轮：在捕获阶段拦，弹窗内滚到底后不再传给页面
  window.addEventListener('wheel', (event) => {
    if (!hasOpenModal()) return;
    if (canScrollInDirection(event.target, event.deltaY)) return;
    event.preventDefault();
  }, { passive: false, capture: true });

  // 触摸滑动：同理，用两次 touchmove 之间的位移算方向
  let lastTouchY = null;
  window.addEventListener('touchstart', (event) => {
    const touch = event.touches && event.touches[0];
    lastTouchY = touch ? touch.clientY : null;
  }, { passive: true, capture: true });
  window.addEventListener('touchmove', (event) => {
    if (!hasOpenModal()) return;
    const touch = event.touches && event.touches[0];
    if (!touch) return;
    const deltaY = lastTouchY == null ? 0 : lastTouchY - touch.clientY;
    lastTouchY = touch.clientY;
    if (canScrollInDirection(event.target, deltaY)) return;
    event.preventDefault();
  }, { passive: false, capture: true });
  window.addEventListener('touchend', () => { lastTouchY = null; }, { passive: true, capture: true });

  // 键盘：空格 / PageDown / PageUp / Home / End 会滚动页面，弹窗打开时拦掉
  window.addEventListener('keydown', (event) => {
    if (!hasOpenModal()) return;
    if (event.defaultPrevented) return;
    if (![' ', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) return;
    // 焦点在弹窗内时交给弹窗自己处理；但输入框里的空格要能正常输入
    const inModal = event.target && event.target.closest && event.target.closest('.modal-overlay');
    if (inModal) {
      const tag = (event.target && event.target.tagName) || '';
      const editable = event.target && (event.target.isContentEditable
        || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag));
      if (editable) return;
      // 弹窗内若没有可滚动区域，键盘滚动也不该传给背后的页面
      if (!canScrollInDirection(event.target, event.key === 'PageUp' || event.key === ' ' ? -1 : 1)) {
        event.preventDefault();
      }
      return;
    }
    // 焦点落在弹窗外的控件上（如背后的按钮）时也要拦，
    // 否则 PageDown 之类的键会把被遮罩的页面滚走
    event.preventDefault();
  }, { capture: true });
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

/**
 * 设备的「对外显示地址」。
 *
 * Zabbix 自监控主机的真实接口是 127.0.0.1（Agent 与 Server 共享网络命名空间），
 * 对外没有意义 —— 后端会把它换成平台实际地址放在 displayIp 上。
 * 真实值仍在 ip 字段里（编辑回填、导出依赖它），这里只负责展示。
 */
function displayIpOf(item) {
  if (!item) return '';
  return item.displayIp || item.ip || '';
}

/**
 * 地址单元格：显示对外地址，鼠标悬停可看到 Zabbix 里的真实接口值。
 */
function addressCell(item) {
  const display = displayIpOf(item);
  const raw = item && item.rawIp ? item.rawIp : '';
  if (!raw || raw === display) return `<td>${esc(display)}</td>`;
  return `<td title="Zabbix 真实接口：${esc(raw)}${item.port ? ':' + esc(item.port) : ''}">${esc(display)}</td>`;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  const fallback = response.headers.get('X-Monitor-Fallback');
  if (fallback) {
    state.lastFallback = `Zabbix 连接失败，当前显示演示数据：${decodeURIComponent(fallback)}。请在设置页更新 Token。`;
  }
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data;
}

function postJson(path, body) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

function toast(message, isError) {
  const node = $('toast');
  node.textContent = message;
  node.className = 'toast' + (isError ? ' error' : '');
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 4000);
}

function duration(ms) {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
  return `${Math.floor(minutes / 1440)} 天 ${Math.floor((minutes % 1440) / 60)} 小时`;
}

function setError(message) {
  const bar = $('errorBar');
  if (!message) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.textContent = message;
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
  document.querySelectorAll('.view').forEach((section) => { section.hidden = section.id !== `view-${view}`; });
  const titles = {
    overview: ['总览', '设备与告警的整体运行状态'],
    devices: ['设备', '主机、网络设备与服务器的统一视图'],
    templates: ['模板', '监控模板库：导入、导出与关联到设备'],
    alerts: ['告警', '当前活跃问题与处理状态'],
    settings: ['设置', '连接配置与接入说明']
  };
  $('pageTitle').textContent = titles[view][0];
  $('pageSub').textContent = titles[view][1];
  if (view === 'templates' && !state.templates.length) loadTemplates();
  if (view === 'devices' && !state.groups.length) loadGroups();
  if (view === 'devices') loadHostMetrics();
  if (view === 'settings') loadZpParams(false);
}

function barsHtml(rows) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return '<div class="bar-list">' + rows.map((row) => `
    <div class="bar-row ${row.nav ? 'clickable' : ''}" ${row.nav ? `data-nav="${esc(row.nav)}" role="button" tabindex="0" title="点击筛选"` : ''}>
      <span class="bar-name">${esc(row.label)}</span>
      <div class="bar-track"><div class="bar-fill ${row.color || ''}" style="width:${Math.round((row.value / max) * 100)}%"></div></div>
      <span class="bar-value">${row.value}</span>
    </div>`).join('') + '</div>';
}

// 总览模块跳转：切换页面并预置筛选条件
function applyNav(nav) {
  if (!nav) return;
  const [view, filter] = nav.split(':');
  if (view === 'devices') {
    const statusFilters = ['online', 'offline', 'unknown', 'disabled'];
    state.statusFilter = statusFilters.includes(filter) ? filter : 'all';
    state.typeFilter = state.statusFilter === 'all' && filter && filter !== 'all' ? filter : 'all';
    $('typeChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.type === state.typeFilter));
    $('statusFilter').value = state.statusFilter;
    renderDevices();
  } else if (view === 'alerts') {
    state.severityFilter = filter || 'all';
    state.unackOnly = false;
    state.alertHost = 'all';
    state.alertKeyword = '';
    state.alertTime = '0';
    $('severityChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.severity === state.severityFilter));
    $('unackOnly').checked = false;
    $('alertHostFilter').value = 'all';
    $('alertKeyword').value = '';
    $('alertTimeFilter').value = '0';
    state.alertSortBy = 'severity';
    state.alertSortDir = 'desc';
    $('alertSortBy').value = 'severity';
    $('alertSortDir').dataset.dir = 'desc';
    $('alertSortDir').querySelector('span').textContent = '降序';
    renderAlerts();
  } else {
    return;
  }
  switchView(view);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function alertLabel(item) {
  return item.nameZh || item.name;
}

function alertTip(item) {
  return item.nameZh && item.nameZh !== item.name ? `原文：${item.name}` : item.name;
}

function timeStamp(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 告警时间轴：发生 → 确认 → 消除（活跃告警显示「持续中」） */
function alertTimeline(item, compact) {
  const steps = [
    { cls: 'start', label: '发生', time: item.clock, value: timeStamp(item.clock) }
  ];
  if (item.acknowledged || item.ackClock) {
    steps.push({
      cls: 'ack',
      label: '确认',
      time: item.ackClock,
      value: item.ackClock ? timeStamp(item.ackClock) + (item.ackUser ? ' · ' + item.ackUser : '') : '已确认'
    });
  }
  if (item.recovered || item.recoveryClock) {
    steps.push({ cls: 'end', label: '消除', time: item.recoveryClock, value: timeStamp(item.recoveryClock) });
  } else {
    steps.push({ cls: 'ongoing', label: '当前', time: 0, value: '持续中' });
  }
  return `<div class="alert-timeline ${compact ? 'compact' : ''}">` + steps.map((step, index) => `
    <span class="tl-step ${step.cls}">
      <span class="tl-dot"></span>
      <span class="tl-label">${step.label}</span>
      <span class="tl-time">${esc(step.value)}</span>
      ${index < steps.length - 1 ? '<span class="tl-line">›</span>' : ''}
    </span>`).join('') + '</div>';
}

function alertRow(item, compact) {
  return `
    <div class="alert-row">
      <span class="sev-tag k-${esc(item.severityKey)}">${esc(item.severityLabel)}</span>
      <div class="alert-main">
        <div class="alert-headline">
          <div class="alert-title" title="${esc(alertTip(item))}">${esc(alertLabel(item))}</div>
          ${alertTimeline(item, true)}
        </div>
        <div class="alert-meta">${esc(item.host)}${compact ? '' : ' · 持续 ' + duration(item.clock)}</div>
      </div>
      <div class="alert-side ${item.acknowledged ? 'ack' : 'unack'}">${item.acknowledged ? '已确认' : '未确认'}</div>
      ${compact ? '' : `<div class="alert-side">${duration(item.clock)}</div>`}
    </div>`;
}

function severitySelect(item) {
  return `<select class="select sev-select" data-id="${esc(item.id)}" title="修改告警等级">` +
    SEVERITY_OPTIONS.map((opt) => `<option value="${opt.value}" ${String(item.severity) === opt.value ? 'selected' : ''}>${opt.label}</option>`).join('') +
    '</select>';
}

function fullAlertRow(item) {
  return `
    <div class="alert-row">
      <input type="checkbox" class="alert-check" data-id="${esc(item.id)}" ${state.selectedAlerts.has(item.id) ? 'checked' : ''}>
      <span class="sev-tag k-${esc(item.severityKey)}">${esc(item.severityLabel)}</span>
      <div class="alert-main">
        <div class="alert-headline">
          <div class="alert-title" title="${esc(alertTip(item))}">${esc(alertLabel(item))}</div>
          ${alertTimeline(item)}
        </div>
        <div class="alert-meta">${esc(item.host)} · 持续 ${duration(item.clock)}</div>
      </div>
      <div class="alert-side ${item.acknowledged ? 'ack' : 'unack'}">${item.acknowledged ? '已确认' : '未确认'}</div>
      <div class="alert-actions">
        ${severitySelect(item)}
        <button class="mini-btn ${item.acknowledged ? 'done' : ''}" data-ack="${esc(item.id)}" ${item.acknowledged ? 'disabled' : ''}>${item.acknowledged ? '已确认' : '确认'}</button>
      </div>
    </div>`;
}

/* ---------- 主题 ---------- */
function applyTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  state.theme = theme.id;
  if (document.documentElement && document.documentElement.style) {
    document.documentElement.style.setProperty('--primary', theme.color);
    document.documentElement.style.setProperty('--primary-soft', theme.soft);
  }
  try { localStorage.setItem('jiankong-theme', theme.id); } catch (_) {}
  document.querySelectorAll('[data-theme]').forEach((node) => node.classList.toggle('active', node.dataset.theme === theme.id));
}

function renderThemeGrid() {
  $('themeGrid').innerHTML = THEMES.map((t) => `
    <button class="theme-item ${t.id === state.theme ? 'active' : ''}" data-theme="${t.id}">
      <span class="theme-swatch" style="background:${t.color}"></span><span>${t.name}</span>
    </button>`).join('');
}

/* ---------- 左侧页签栏收起 / 展开 ---------- */

/**
 * 收起或展开左侧页签栏。
 *
 * @param {boolean} [collapsed] 传入布尔值则设置为指定状态，否则取反
 */
function toggleSidebar(collapsed) {
  const next = typeof collapsed === 'boolean' ? collapsed : !state.sidebarCollapsed;
  state.sidebarCollapsed = next;
  const app = document.querySelector('.app');
  if (app) app.classList.toggle('sidebar-collapsed', next);
  const btn = $('sidebarToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', next ? 'false' : 'true');
    btn.setAttribute('aria-label', next ? '展开左侧页签栏' : '收起左侧页签栏');
    btn.title = next ? '展开左侧页签栏' : '收起左侧页签栏';
  }
  try { localStorage.setItem('jiankong-sidebar-collapsed', next ? '1' : '0'); } catch (_) {}
}

/** 恢复上次保存的侧栏收起状态 */
function initSidebar() {
  let saved = false;
  try { saved = localStorage.getItem('jiankong-sidebar-collapsed') === '1'; } catch (_) {}
  toggleSidebar(saved);
}

/* ---------- 仪表盘布局 ---------- */

/** 模块占用的栅格列数：优先取 span，其次按旧版 size 预设换算 */
function moduleSpan(m) {
  const span = Number(m && m.span);
  if (Number.isFinite(span) && span > 0) return Math.max(3, Math.min(12, Math.round(span)));
  return MODULE_SPANS[(m && m.size) || 'medium'] || 6;
}

/** 模块内容区高度（像素）；0 表示自适应 */
function moduleHeight(m) {
  const h = Number(m && (m.height != null ? m.height : m.alertHeight));
  if (!Number.isFinite(h) || h <= 0) return 0;
  return Math.max(120, Math.min(1600, Math.round(h)));
}

/** 旧布局迁移：补齐 span / height / 多主机参数字段 */
function normalizeModule(m) {
  if (!m || !m.type) return m;
  if (!m.span) m.span = moduleSpan(m);
  if (m.height == null && m.alertHeight != null) m.height = m.alertHeight;
  if (m.type === 'recentAlerts' && !m.alertLimit) m.alertLimit = 5;
  if (m.type === 'hostMetrics') {
    if (!Array.isArray(m.hostids)) m.hostids = m.hostid ? [String(m.hostid)] : [];
    if (!Array.isArray(m.metrics)) m.metrics = [];
  }
  return m;
}

/** 模块监控的主机列表（兼容旧的单主机字段） */
function moduleHostIds(m) {
  const ids = Array.isArray(m && m.hostids) ? m.hostids : (m && m.hostid ? [m.hostid] : []);
  return [...new Set(ids.map((x) => String(x || '')).filter(Boolean))];
}

/** 模块监控的有效对比参数：用户勾选过则用勾选项，未勾选则展示全部四项 */
function moduleMetricKeys(m) {
  const selected = moduleSelectedMetrics(m);
  return selected.length ? selected : METRIC_OPTIONS.map((o) => o.key);
}

/** 用户显式勾选的对比参数；未勾选时返回空数组（表示不限定） */
function moduleSelectedMetrics(m) {
  const keys = Array.isArray(m && m.metrics) ? m.metrics : [];
  return [...new Set(keys.map(String).filter((k) => METRIC_OPTIONS.some((o) => o.key === k)))];
}

function loadLayout() {
  let modules;
  try {
    const saved = JSON.parse(localStorage.getItem('jiankong-layout') || 'null');
    modules = Array.isArray(saved) && saved.length && saved.every((m) => m && m.type)
      ? saved : DEFAULT_MODULES.map((m) => ({ ...m }));
  } catch (_) {
    modules = DEFAULT_MODULES.map((m) => ({ ...m }));
  }
  // 兼容旧布局：补齐列宽、高度与多主机参数
  modules.forEach((m) => normalizeModule(m));
  return modules;
}

/** 总览需要拉取的最近告警条数（取所有告警模块的最大值） */
function requiredAlertLimit(modules = state.modules) {
  return (modules || []).reduce((max, m) => (
    m && m.type === 'recentAlerts' ? Math.max(max, Number(m.alertLimit) || 5) : max
  ), 5);
}

/** 布局快照：每次修改前压栈，供「撤销」逐步回退 */
function snapshotLayout(snapshot) {
  state.layoutHistory.push(snapshot || JSON.stringify(state.modules));
  if (state.layoutHistory.length > 30) state.layoutHistory.shift();
  updateUndoBtn();
}

function saveLayout() {
  try { localStorage.setItem('jiankong-layout', JSON.stringify(state.modules)); } catch (_) {}
  updateUndoBtn();
}

function updateUndoBtn() {
  const btn = $('undoLayoutBtn');
  if (!btn) return;
  const canUndo = state.layoutHistory.length > 0;
  btn.disabled = !canUndo;
  btn.textContent = canUndo ? `撤销上一步（${state.layoutHistory.length}）` : '撤销上一步';
}

function undoLayout() {
  if (!state.layoutHistory.length) return toast('没有可撤销的布局操作', true);
  const prev = JSON.parse(state.layoutHistory.pop());
  const needMoreAlerts = requiredAlertLimit(prev) > requiredAlertLimit(state.modules);
  state.modules = prev;
  saveLayout();
  renderDash();
  // 撤销到更大的显示条数时，重新拉取总览数据
  if (needMoreAlerts) loadAll(false);
  toast('已撤销上一步布局调整');
}

function clockHtml() {
  const now = new Date();
  return `<div class="clock-display">
    <div class="clock-time" data-clock-time>${now.toLocaleTimeString('zh-CN', { hour12: false })}</div>
    <div class="clock-date" data-clock-date>${now.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</div>
  </div>`;
}

function deviceStatusHtml(m) {
  const host = state.devices.find((x) => x.id === m.hostid);
  if (!host) return '<div class="empty">请在编辑模式中选择设备</div>';
  return `<div class="mini-device">
    <div class="mini-device-name">${esc(host.name)}</div>
    <div class="mini-device-meta"><span class="tag ${esc(host.type)}">${esc(host.typeLabel)}</span><span class="status ${esc(host.status)}">${esc(host.statusLabel)}</span></div>
    <div class="mini-device-grid">
      <div><span>IP 地址</span><strong>${esc(displayIpOf(host))}</strong></div>
      <div><span>采集方式</span><strong>${esc(host.protocol)}</strong></div>
      <div><span>所属分组</span><strong title="${esc(host.group)}">${esc(host.group)}</strong></div>
      <div><span>活动告警</span><strong>${host.problemCount}</strong></div>
    </div>
  </div>`;
}

function deviceAlertsHtml(m) {
  const host = state.devices.find((x) => x.id === m.hostid);
  if (!host) return '<div class="empty">请在编辑模式中选择设备</div>';
  const rows = state.alerts.filter((a) => a.host === host.name || a.hostId === host.id)
    .sort((a, b) => b.clock - a.clock).slice(0, 5);
  return rows.length
    ? `<div class="alert-list">${rows.map((item) => alertRow(item, true)).join('')}</div>`
    : '<div class="empty">该设备当前没有告警</div>';
}

function itemValueHtml(m) {
  const item = (state.moduleItems[m.id] || []).find((x) => x.id === m.itemid);
  if (!item) return '<div class="empty">请在编辑模式中选择监控项</div>';
  return `<div class="item-value">
    <div class="item-value-main">${esc(item.value || '—')} <small>${esc(item.unit)}</small></div>
    <div class="item-value-name">${esc(item.name)}</div>
    <div class="item-value-time">更新于 ${duration(item.clock)}</div>
  </div>`;
}

/* ---------- 主机资源指标（CPU / 内存 / 硬盘 / 进程数） ---------- */

/** 使用率对应的颜色档位 */
function usageLevel(value) {
  if (value >= 90) return 'danger';
  if (value >= 75) return 'warn';
  return 'ok';
}

/** 资源指标的展示文案：数值 + 单位 + 数据来源提示 */
function usageText(metric) {
  if (!metric) return '—';
  if (metric.stale) return '陈旧';
  const unit = metric.unit || '%';
  const value = metric.value;
  const text = unit === '%' ? `${value.toFixed(1)}%` : `${value} ${unit}`;
  const tip = metric.source ? `来源：${metric.source}` : '';
  return tip ? `${text}` : text;
}

/** 使用率进度条 */
function usageBar(metric, className) {
  if (!metric) return '<div class="usage-empty">—</div>';
  const pct = Math.max(0, Math.min(100, Number(metric.value) || 0));
  const level = usageLevel(pct);
  const stale = metric.stale ? ' stale' : '';
  const tip = [metric.source, metric.detail, metric.stale ? '数据超过 10 分钟未更新' : ''].filter(Boolean).join(' · ');
  return `<div class="usage ${className || ''}${stale}" title="${esc(tip)}">
    <div class="usage-track"><div class="usage-fill ${level}${stale}" style="width:${pct.toFixed(1)}%"></div></div>
    <span class="usage-value ${level}${stale}">${esc(usageText(metric))}</span>
  </div>`;
}

/** 取某台设备的指标数据 */
function metricsOf(hostId) {
  if (!hostId) return null;
  return state.hostMetrics[String(hostId)] || null;
}

/** 取某台设备的带外硬件指标（IPMI / BMC） */
function hardwareOf(hostId) {
  const m = metricsOf(hostId);
  return (m && m.hardware) || null;
}

/** 带外指标的展示顺序（按运维关注度） */
const HARDWARE_ORDER = [
  'cpuTemp', 'cpuPower', 'cpuAuxTemp', 'inletTemp', 'outletTemp',
  'diskTemp', 'psTemp', 'power', 'dimmPresence', 'diskPresence'
];

/** 带外指标的简短文案：43℃ · 96W */
function hardwareBrief(hw) {
  if (!hw) return '';
  const parts = [];
  if (hw.cpuTemp) parts.push(`${hw.cpuTemp.value}℃`);
  if (hw.cpuPower) parts.push(`${hw.cpuPower.value}W`);
  return parts.join(' · ');
}

/** 带外指标的完整提示文本 */
function hardwareTip(hw) {
  if (!hw) return '';
  const parts = [];
  for (const key of HARDWARE_ORDER) {
    const m = hw[key];
    if (!m) continue;
    parts.push(`${m.label || key} ${m.value}${m.unit || ''}`);
  }
  if (hw.sensors) parts.push(`共 ${hw.sensors} 个传感器有数据`);
  return parts.join(' · ');
}

/**
 * 带外监控单元格。
 *
 * 带外（IPMI / BMC）采集只能拿到硬件传感器，**看不到操作系统**，
 * 因此 CPU / 内存 / 硬盘使用率与进程数这几列对这类设备是空的，
 * 用这一列把真正拿得到的信息（CPU 温度、功耗、电源/内存/磁盘在位）呈现出来。
 */
function hardwareCell(hw) {
  if (!hw) return '<span class="usage-empty">—</span>';
  const brief = hardwareBrief(hw);
  if (!brief) return '<span class="usage-empty">—</span>';
  const stale = hw.cpuTemp && hw.cpuTemp.stale ? ' stale' : '';
  return `<div class="hw-cell${stale}" title="${esc(hardwareTip(hw))}">
    <span class="hw-temp">${esc(brief)}</span>
  </div>`;
}

/** 「主机监控」模块里的带外硬件面板 */
function hardwarePanel(hw) {
  if (!hw) return '';
  const items = [];
  for (const key of HARDWARE_ORDER) {
    const m = hw[key];
    if (!m) continue;
    const value = `${m.value}${m.unit || ''}`;
    const stale = m.stale ? ' stale' : '';
    items.push(`<div class="host-hw-item${stale}" title="${esc([m.source, m.detail].filter(Boolean).join(' · '))}">
      <span class="host-hw-label">${esc(m.label || key)}</span>
      <span class="host-hw-value">${esc(value)}</span>
    </div>`);
  }
  if (!items.length) return '';
  return `<div class="host-hw">
    <div class="host-hw-note">该设备为<b>带外（IPMI / BMC）采集</b>，看不到操作系统，因此没有 CPU / 内存 / 硬盘使用率与进程数；以下为硬件传感器实测值。</div>
    <div class="host-hw-grid">${items.join('')}</div>
    ${hw.sensors ? `<div class="host-hw-time">共 ${esc(hw.sensors)} 个传感器有数据</div>` : ''}
  </div>`;
}

/** 「主机监控」模块：展示指定主机的资源指标（按模块选定的参数过滤） */
function hostMetricsHtml(m) {
  const host = state.devices.find((x) => String(x.id) === String(m.hostid));
  if (!host) return '<div class="empty">请在编辑模式中选择设备</div>';
  const data = metricsOf(m.hostid);
  if (!data) return '<div class="empty">该设备暂无资源指标数据</div>';
  const keys = moduleSelectedMetrics(m);
  const all = [
    { key: 'cpu', label: 'CPU 使用率', metric: data.cpu },
    { key: 'memory', label: '内存使用率', metric: data.memory },
    { key: 'disk', label: '硬盘使用率', metric: data.disk },
    { key: 'process', label: '进程数', metric: data.process }
  ];
  // 模块未勾选参数时默认展示全部四项
  const rows = keys.length ? all.filter((row) => keys.includes(row.key)) : all;
  const hasAny = rows.some((row) => row.metric);
  const hardware = data.hardware || null;
  // 带外采集的设备没有操作系统层资源指标，改用硬件传感器面板
  if (!hasAny && hardware) {
    const panel = hardwarePanel(hardware);
    if (panel) return hostMetricsShell(host, panel, hardware);
  }
  if (!hasAny) return '<div class="empty">该设备尚未采集 CPU / 内存 / 硬盘 / 进程数指标</div>';
  const stamp = rows.map((row) => row.metric && row.metric.clock).filter(Boolean).sort((a, b) => b - a)[0];
  return hostMetricsShell(host, `<div class="host-metrics-grid">
      ${rows.map((row) => `
        <div class="host-metrics-item">
          <span class="host-metrics-label">${esc(row.label)}</span>
          ${usageBar(row.metric)}
        </div>`).join('')}
    </div>`, null, stamp);
}

/** 「主机监控」模块外壳：主机名 / IP / 采集方式 + 内容 + 更新时间 */
function hostMetricsShell(host, bodyHtml, hardware, stamp) {
  return `<div class="host-metrics">
    <div class="host-metrics-head">
      <span class="host-metrics-name">${esc(host.name)}</span>
      <span class="host-metrics-meta">${esc(displayIpOf(host))} · ${esc(host.protocol)}</span>
    </div>
    ${bodyHtml}
    ${stamp ? `<div class="host-metrics-time">更新于 ${duration(stamp)}</div>` : ''}
  </div>`;
}

/** 多主机 × 多参数对比表：横向看共同参数，纵向看多台设备 */
function hostMetricsCompareHtml(m) {
  const hostIds = moduleHostIds(m);
  const keys = moduleMetricKeys(m);
  if (!hostIds.length) return '<div class="empty">请在编辑模式中选择要监控的主机</div>';
  const head = `<tr><th>设备</th>${keys.map((k) => {
    const opt = METRIC_OPTIONS.find((o) => o.key === k) || { label: k };
    return `<th>${esc(opt.label)}</th>`;
  }).join('')}</tr>`;
  const rows = hostIds.map((id) => {
    const host = state.devices.find((x) => String(x.id) === id);
    const data = metricsOf(id);
    const name = host ? host.name : id;
    const meta = host ? `${displayIpOf(host)} · ${host.protocol}` : '设备未在列表中';
    const cells = keys.map((k) => {
      const opt = METRIC_OPTIONS.find((o) => o.key === k) || {};
      const metric = data ? data[k] : null;
      if (!metric) return '<td class="cmp-cell cmp-empty">—</td>';
      if (opt.percent === false) {
        return `<td class="cmp-cell"><span class="cmp-plain">${esc(metric.value)} ${esc(metric.unit || '')}</span></td>`;
      }
      return `<td class="cmp-cell">${usageBar(metric)}</td>`;
    }).join('');
    return `<tr><td class="cmp-host"><span class="cmp-name">${esc(name)}</span><span class="cmp-meta">${esc(meta)}</span></td>${cells}</tr>`;
  }).join('');
  return `<div class="host-metrics module-compare">
    <table class="cmp-table"><thead>${head}</thead><tbody>${rows}</tbody></table>
  </div>`;
}

/** 「资源占用榜」：按 CPU 或内存排序 */
function topUsageHtml(m) {
  const key = m.metricKey === 'memory' ? 'memory' : 'cpu';
  const rows = Object.entries(state.hostMetrics)
    .map(([id, data]) => {
      const metric = data && data[key];
      if (!metric) return null;
      const host = state.devices.find((x) => String(x.id) === String(id));
      return { id, name: host ? host.name : id, value: Number(metric.value) || 0, metric };
    })
    .filter(Boolean)
    .sort((a, b) => b.value - a.value)
    .slice(0, Math.max(3, Math.min(20, Number(m.topLimit) || 8)));
  if (!rows.length) return '<div class="empty">暂无资源指标数据，可在设备页刷新后重试</div>';
  const max = Math.max(...rows.map((r) => r.value), 1);
  return `<div class="top-list">${rows.map((r, i) => {
    const pct = Math.max(0, Math.min(100, (r.value / max) * 100));
    const level = usageLevel(r.value);
    const text = usageText(r.metric);
    return `<div class="top-row ${i < 3 ? 'top-' + (i + 1) : ''}">
      <span class="top-rank">${i + 1}</span>
      <div class="top-body">
        <div class="top-name"><strong title="${esc(r.name)}">${esc(r.name)}</strong><em>${esc(text)}</em></div>
        <div class="top-bar ${level}"><span style="width:${pct.toFixed(1)}%"></span></div>
      </div>
    </div>`;
  }).join('')}</div>`;
}

/** 「分组健康度」：按分组统计在线率与告警数 */
function groupHealthHtml(m) {
  const groups = new Map();
  for (const d of state.devices) {
    const key = d.group || '未分组';
    if (!groups.has(key)) groups.set(key, { total: 0, online: 0, alerts: 0 });
    const row = groups.get(key);
    row.total++;
    if (d.status === 'online') row.online++;
    row.alerts += Number(d.problemCount) || 0;
  }
  const list = [...groups.entries()].sort((a, b) => b[1].total - a[1].total);
  if (!list.length) return '<div class="empty">暂无设备数据</div>';
  return `<div class="group-grid">${list.map(([name, row]) => {
    const pct = row.total ? Math.round((row.online / row.total) * 100) : 0;
    const level = pct >= 90 ? 'ok' : pct >= 60 ? 'warn' : 'danger';
    return `<div class="group-card ${level}">
      <div class="group-name" title="${esc(name)}">${esc(name)}</div>
      <div class="group-stat"><b>${row.online}</b> / ${row.total} 在线</div>
      <div class="group-stat"><b>${row.alerts}</b> 条告警</div>
      <div class="group-rate ${level}"><span style="width:${pct}%"></span></div>
    </div>`;
  }).join('')}</div>`;
}

function moduleBodyHtml(m) {
  const data = state.overview;
  switch (m.type) {
    case 'kpi': {
      const metrics = {
        total: { value: data ? data.total : '—', cls: '', foot: data ? `${data.byType.network} 台网络设备 · ${data.byType.server} 台服务器` : '主机、网络设备与服务器' },
        online: { value: data ? data.status.online : '—', cls: 'ok', foot: data && data.total ? `在线率 ${Math.round((data.status.online / data.total) * 100)}%` : '暂无设备' },
        alerts: { value: data ? data.activeProblems : '—', cls: 'warn', foot: '活跃问题数量' },
        critical: { value: data ? (data.severity[4] || 0) + (data.severity[5] || 0) : '—', cls: 'danger', foot: '严重与灾难级告警' }
      };
      const cfg = metrics[m.metric] || metrics.total;
      return `<div class="module-kpi-value ${cfg.cls}">${cfg.value}</div><div class="module-kpi-foot">${esc(cfg.foot)}</div>`;
    }
    case 'typeBars':
      return barsHtml([
        { label: '网络设备', value: data ? data.byType.network || 0 : 0, nav: 'devices:network' },
        { label: '服务器', value: data ? data.byType.server || 0 : 0, nav: 'devices:server' },
        { label: '虚拟主机', value: data ? data.byType.host || 0 : 0, nav: 'devices:host' },
        { label: '其他设备', value: data ? data.byType.other || 0 : 0, nav: 'devices:other' }
      ]);
    case 'severityBars':
      return barsHtml([
        { label: '灾难', value: data ? data.severity[5] || 0 : 0, color: 'sev-5', nav: 'alerts:5' },
        { label: '严重', value: data ? data.severity[4] || 0 : 0, color: 'sev-4', nav: 'alerts:4' },
        { label: '一般严重', value: data ? data.severity[3] || 0 : 0, color: 'sev-3', nav: 'alerts:3' },
        { label: '警告', value: data ? data.severity[2] || 0 : 0, color: 'sev-2', nav: 'alerts:2' },
        { label: '信息', value: data ? (data.severity[1] || 0) + (data.severity[0] || 0) : 0, color: 'sev-1', nav: 'alerts:1' }
      ]);
    case 'recentAlerts': {
      const rows = (data && data.recentProblems || []).slice(0, Number(m.alertLimit) || 5);
      return rows.length
        ? `<div class="alert-list alert-scroll">${rows.map((item) => alertRow(item, true)).join('')}</div>`
        : '<div class="empty">当前没有活跃告警</div>';
    }
    case 'clock': return clockHtml();
    case 'deviceStatus': return deviceStatusHtml(m);
    case 'deviceAlerts': return deviceAlertsHtml(m);
    case 'itemValue': return itemValueHtml(m);
    case 'hostMetrics': {
      const ids = moduleHostIds(m);
      if (!ids.length) return hostMetricsHtml(m);
      if (ids.length === 1) return hostMetricsHtml(Object.assign({}, m, { hostid: ids[0] }));
      return hostMetricsCompareHtml(m);
    }
    case 'topUsage': return topUsageHtml(m);
    case 'groupHealth': return groupHealthHtml(m);
    default: return '<div class="empty">未知模块</div>';
  }
}

function moduleConfigHtml(m) {
  const deviceOptions = state.devices.map((h) => `<option value="${esc(h.id)}" ${m.hostid === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('');
  if (m.type === 'kpi') {
    const metrics = [
      ['total', '纳管设备'], ['online', '在线设备'], ['alerts', '当前告警'], ['critical', '严重及以上']
    ];
    return `<label class="module-config"><span>指标</span><select data-config="metric" data-id="${esc(m.id)}">${metrics.map(([v, l]) => `<option value="${v}" ${m.metric === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
  }
  if (m.type === 'recentAlerts') {
    const limits = [5, 10, 20, 50, 100];
    return `<div class="module-config-row">
      <label class="module-config"><span>显示</span><select data-config="alertLimit" data-id="${esc(m.id)}">${limits.map((n) => `<option value="${n}" ${(Number(m.alertLimit) || 5) === n ? 'selected' : ''}>${n} 条</option>`).join('')}</select></label>
    </div>`;
  }
  if (m.type === 'deviceStatus' || m.type === 'deviceAlerts') {
    return `<label class="module-config"><span>设备</span><select data-config="hostid" data-id="${esc(m.id)}"><option value="">请选择</option>${deviceOptions}</select></label>`;
  }
  if (m.type === 'itemValue') {
    const items = state.moduleItems[m.id] || [];
    return `<div class="module-config-row">
      <label class="module-config"><span>设备</span><select data-config="hostid" data-id="${esc(m.id)}"><option value="">请选择</option>${deviceOptions}</select></label>
      <label class="module-config"><span>监控项</span><select data-config="itemid" data-id="${esc(m.id)}"><option value="">请选择</option>${items.map((i) => `<option value="${esc(i.id)}" ${m.itemid === i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select></label>
    </div>`;
  }
  if (m.type === 'hostMetrics') {
    const ids = moduleHostIds(m);
    const keys = moduleSelectedMetrics(m);
    const picks = state.devices.map((h) => `<label class="host-pick">
      <input type="checkbox" data-config-host="${esc(h.id)}" data-id="${esc(m.id)}" ${ids.includes(String(h.id)) ? 'checked' : ''}>
      <span class="host-pick-name" title="${esc(h.name)}">${esc(h.name)}</span>
    </label>`).join('');
    const chips = METRIC_OPTIONS.map((o) => `<label class="metric-chip ${keys.includes(o.key) ? 'on' : ''}">
      <input type="checkbox" data-config-metric="${o.key}" data-id="${esc(m.id)}" ${keys.includes(o.key) ? 'checked' : ''}>
      <span>${esc(o.label)}</span></label>`).join('');
    return `<div class="module-config-row module-config-wide">
      <div class="module-config"><span>主机（可多选）</span>
        <div class="host-pick-list" data-config="hostids" data-id="${esc(m.id)}">${picks}</div></div>
      <div class="module-config"><span>对比参数</span><div class="metric-chips">${chips}</div></div>
    </div>`;
  }
  if (m.type === 'topUsage') {
    const limits = [5, 8, 10, 15, 20];
    return `<div class="module-config-row">
      <label class="module-config"><span>参数</span><select data-config="metricKey" data-id="${esc(m.id)}">
        <option value="cpu" ${m.metricKey !== 'memory' ? 'selected' : ''}>CPU 使用率</option>
        <option value="memory" ${m.metricKey === 'memory' ? 'selected' : ''}>内存使用率</option></select></label>
      <label class="module-config"><span>条数</span><select data-config="topLimit" data-id="${esc(m.id)}">${limits.map((n) => `<option value="${n}" ${(Number(m.topLimit) || 8) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>`;
  }
  return '';
}

function renderDash() {
  const grid = $('dashGrid');
  if (!grid) return;
  const kpiNav = { total: 'devices:all', online: 'devices:online', alerts: 'alerts:all', critical: 'alerts:4+' };
  const simpleNav = { typeBars: 'devices:all', severityBars: 'alerts:all', recentAlerts: 'alerts:all' };
  const flushTypes = ['typeBars', 'severityBars', 'recentAlerts', 'deviceAlerts'];
  grid.innerHTML = state.modules.map((m) => {
    const navTarget = m.type === 'kpi' ? (kpiNav[m.metric] || '') : (simpleNav[m.type] || '');
    const navAttr = !state.editing && navTarget ? ` data-nav="${esc(navTarget)}" role="button" tabindex="0"` : '';
    const span = moduleSpan(m);
    const height = moduleHeight(m);
    const bodyStyle = height ? ` style="height:${height}px"` : '';
    const sizeClass = `span-${esc(m.size || 'medium')}`;
    return `<div class="dash-module ${sizeClass} ${state.editing ? 'editing' : ''} ${state.dragOverId === m.id ? 'drag-over' : ''}" data-id="${esc(m.id)}" style="grid-column: span ${span}"${navAttr}>
      <div class="module-head">
        <span class="module-title">${esc(m.title || MODULE_CATALOG[m.type] || '模块')}</span>
        ${state.editing ? `<div class="module-edit-tools">
          <span class="drag-handle" data-drag="${esc(m.id)}" title="按住拖动排序">⋮⋮</span>
          <label class="module-config compact" title="模块宽度（占用的栅格列数）"><span>宽</span>
            <input type="number" class="config-number" min="3" max="12" step="1" value="${span}" data-span="${esc(m.id)}"></label>
          <label class="module-config compact" title="模块高度（像素），也可拖动右下角手柄调整"><span>高</span>
            <input type="number" class="config-number" min="120" max="1600" step="20" value="${height || 300}" data-height="${esc(m.id)}"></label>
          <select class="size-select" data-size="${esc(m.id)}" title="模块大小预设">
            <option value="small" ${m.size === 'small' ? 'selected' : ''}>小</option>
            <option value="medium" ${m.size === 'medium' ? 'selected' : ''}>中</option>
            <option value="large" ${m.size === 'large' ? 'selected' : ''}>大</option>
          </select>
          <button class="mini-btn" type="button" data-module-config="${esc(m.id)}" title="打开配置面板：内容与参数">配置</button>
          <button class="remove-module" data-remove="${esc(m.id)}" title="移除模块">×</button>
        </div>` : ''}
      </div>
      <div class="module-body ${flushTypes.includes(m.type) ? 'flush' : ''} ${m.type === 'recentAlerts' ? 'alert-body' : ''}"${bodyStyle}>${moduleBodyHtml(m)}</div>
      ${state.editing ? `<div class="resize-handle" data-resize="${esc(m.id)}" title="拖动调整模块宽高">⤡</div>` : ''}
    </div>`;
  }).join('');

  const data = state.overview;
  if (data) {
    $('navAlertCount').textContent = data.activeProblems;
    $('sideMode').textContent = data.mode === 'demo' ? '演示数据模式' : 'Zabbix 已连接';
    $('sideVersion').textContent = `Zabbix ${data.version}`;
    $('modeBadge').textContent = data.mode === 'demo' ? '演示数据' : '实时数据';
    $('modeBadge').classList.toggle('live', data.mode !== 'demo');
    $('sideDot').className = 'dot ' + (data.mode === 'demo' ? 'demo' : 'ok');
  }
}

async function loadModuleItems() {
  const needed = state.modules.filter((m) => m.type === 'itemValue' && m.hostid && !state.moduleItems[m.id]);
  for (const m of needed) {
    try {
      state.moduleItems[m.id] = await api(`/api/items?hostid=${encodeURIComponent(m.hostid)}`);
    } catch (_) {
      state.moduleItems[m.id] = [];
    }
  }
}

/**
 * 拉取主机资源指标（CPU / 内存 / 硬盘使用率、进程数）。
 *
 * @param {string[]} hostIds 为空表示全部主机
 * @param {boolean} force 忽略缓存重新拉取
 */
async function loadHostMetrics(hostIds, force) {
  if (state.metricsLoading) return;
  const ids = (hostIds || []).map(String).filter(Boolean);
  // 已经拿到且非强制刷新时直接跳过
  if (!force && !ids.length && state.metricsLoaded) return;
  if (!force && ids.length && ids.every((id) => state.hostMetrics[id])) return;
  state.metricsLoading = true;
  try {
    const query = ids.length ? '?hostids=' + encodeURIComponent(ids.join(',')) : '';
    const data = await api('/api/hosts/metrics' + query);
    const incoming = (data && data.metrics) || {};
    for (const [hostid, item] of Object.entries(incoming)) {
      state.hostMetrics[hostid] = item;
    }
    if (!ids.length) state.metricsLoaded = true;
  } catch (err) {
    if (!ids.length) toast('资源指标加载失败：' + err.message, true);
  } finally {
    state.metricsLoading = false;
  }
}

/** 拉取「主机监控」模块所需的主机指标 */
async function loadModuleMetrics() {
  const ids = state.modules
    .filter((m) => m.type === 'hostMetrics')
    .flatMap((m) => moduleHostIds(m))
    .filter((id) => !state.hostMetrics[id]);
  if (ids.length) await loadHostMetrics([...new Set(ids)]);
  // 「资源占用榜」需要全部主机的指标才能排序
  if (state.modules.some((m) => m.type === 'topUsage')) await loadHostMetrics([], true);
}

function toggleEditMode() {
  state.editing = !state.editing;
  $('customizeBtn').textContent = state.editing ? '完成编辑' : '自定义布局';
  $('dashEditor').hidden = !state.editing;
  $('dashHint').textContent = state.editing
    ? '编辑中：拖动 ⋮⋮ 排序 · 拖右下角手柄调整宽高 · 也可用「宽 / 高」输入框精确设置 · 点击「添加模块」可配置多主机对比'
    : '点击模块可跳转到对应功能页';
  if (!state.editing) saveLayout();
  if (state.editing) renderModulePalette();
  renderDash();
}

/** 「添加模块」面板：卡片式模块目录 */
function renderModulePalette() {
  const palette = $('modulePalette');
  if (!palette) return;
  palette.innerHTML = Object.keys(MODULE_CATALOG).map((type) => `
    <div class="palette-card" data-palette-type="${esc(type)}">
      <div class="palette-card-main">
        <span class="palette-card-title">${esc(MODULE_CATALOG[type])}</span>
        <span class="palette-card-hint">${esc(MODULE_HINTS[type] || '')}</span>
      </div>
      <div class="palette-card-actions">
        <button class="mini-btn" type="button" data-add="${esc(type)}">添加</button>
        <button class="mini-btn primary" type="button" data-add-config="${esc(type)}">配置</button>
      </div>
    </div>`).join('');
}

function addModule(type) {
  snapshotLayout();
  const m = {
    id: 'm' + Date.now().toString(36), type,
    size: type === 'clock' || type === 'kpi' ? 'small' : 'medium',
    span: type === 'clock' || type === 'kpi' ? 3 : 6,
    title: MODULE_CATALOG[type] || '模块',
    ...(type === 'recentAlerts' ? { alertLimit: 5, height: 360 } : {})
  };
  if (type === 'hostMetrics') m.hostids = [];
  if (type === 'hostMetrics') m.metrics = [];
  if (type === 'itemValue') m.metrics = [];
  if (type === 'topUsage') { m.metricKey = 'cpu'; m.topLimit = 8; }
  state.modules.push(m);
  saveLayout();
  renderDash();
  if (type === 'hostMetrics') toast('已添加「主机监控」模块，请在标题栏选择要监控的主机与参数');
  else if (type === 'itemValue') toast('已添加「监控项数值」模块，请选择设备与监控项');
  else toast(`已添加「${MODULE_CATALOG[type] || '模块'}」模块`);
}

function removeModule(id) {
  snapshotLayout();
  state.modules = state.modules.filter((m) => m.id !== id);
  delete state.moduleItems[id];
  saveLayout();
  renderDash();
}

/* ---------- 添加 / 配置模块弹窗 ---------- */

/** 新建模块时的默认配置 */
function moduleDraftDefaults(type) {
  const base = {
    type,
    title: MODULE_CATALOG[type] || '模块',
    size: type === 'clock' || type === 'kpi' ? 'small' : 'medium',
    span: type === 'clock' || type === 'kpi' ? 3 : 6,
    height: 0
  };
  if (type === 'kpi') base.metric = 'total';
  if (type === 'recentAlerts') { base.alertLimit = 5; base.height = 360; }
  if (type === 'hostMetrics') { base.hostids = []; base.metrics = []; }
  if (type === 'topUsage') { base.metricKey = 'cpu'; base.topLimit = 8; }
  return base;
}

/** 打开模块配置弹窗：moduleId 为空表示新增 */
function openModuleModal(type, moduleId) {
  const existing = moduleId ? state.modules.find((m) => m.id === moduleId) : null;
  state.moduleDraft = existing
    ? JSON.parse(JSON.stringify(existing))
    : moduleDraftDefaults(type);
  state.moduleDraft.__editing = Boolean(existing);
  delete state.moduleItems['__draft__'];
  renderModuleModal();
  const modal = $('moduleModal');
  if (modal) modal.hidden = false;
  const title = $('draftTitle');
  if (title && typeof title.focus === 'function') {
    try { title.focus(); title.select && title.select(); } catch (_) {}
  }
  // 「监控项数值」需要先拿到该设备的监控项列表
  const draft = state.moduleDraft;
  if (draft && draft.type === 'itemValue' && draft.hostid) {
    const hostid = draft.hostid;
    Promise.resolve(api(`/api/items?hostid=${encodeURIComponent(hostid)}`))
      .then((list) => { state.moduleItems['__draft__'] = list || []; if (state.moduleDraft) renderModuleModal(); })
      .catch(() => { state.moduleItems['__draft__'] = []; });
  }
}

function closeModuleModal() {
  const modal = $('moduleModal');
  if (modal) modal.hidden = true;
  state.moduleDraft = null;
}

function renderModuleModal() {
  const draft = state.moduleDraft;
  const body = $('moduleModalBody');
  if (!draft || !body) return;
  const type = draft.type;
  const devices = state.devices;
  const deviceOptions = devices.map((h) => `<option value="${esc(h.id)}" ${String(draft.hostid) === String(h.id) ? 'selected' : ''}>${esc(h.name)} · ${esc(displayIpOf(h))}</option>`).join('');
  const metrics = moduleSelectedMetrics(draft);
  const metricChips = METRIC_OPTIONS.map((o) => `<label class="metric-chip ${metrics.includes(o.key) ? 'on' : ''}">
    <input type="checkbox" data-draft-metric="${o.key}" ${metrics.includes(o.key) ? 'checked' : ''}><span>${esc(o.label)}</span></label>`).join('');
  const items = state.moduleItems[draft.id] || state.moduleItems['__draft__'] || [];
  const itemOptions = items.map((i) => `<option value="${esc(i.id)}" ${draft.itemid === i.id ? 'selected' : ''}>${esc(i.name)}</option>`).join('');

  const typeFields = [];
  if (type === 'kpi') {
    typeFields.push(`<label class="field"><span>指标</span><select class="select" id="draftKpi">
      <option value="total" ${draft.metric === 'total' ? 'selected' : ''}>纳管设备</option>
      <option value="online" ${draft.metric === 'online' ? 'selected' : ''}>在线设备</option>
      <option value="alerts" ${draft.metric === 'alerts' ? 'selected' : ''}>当前告警</option>
      <option value="critical" ${draft.metric === 'critical' ? 'selected' : ''}>严重及以上</option></select></label>`);
  }
  if (type === 'recentAlerts') {
    typeFields.push(`<label class="field"><span>显示条数</span><select class="select" id="draftAlertLimit">
      ${[5, 10, 20, 50, 100].map((n) => `<option value="${n}" ${(Number(draft.alertLimit) || 5) === n ? 'selected' : ''}>${n} 条</option>`).join('')}</select></label>`);
  }
  if (type === 'deviceStatus' || type === 'deviceAlerts') {
    typeFields.push(`<label class="field"><span>设备</span><select class="select" id="draftHost"><option value="">请选择</option>${deviceOptions}</select></label>`);
  }
  if (type === 'itemValue') {
    typeFields.push(`<label class="field"><span>设备</span><select class="select" id="draftHost"><option value="">请选择</option>${deviceOptions}</select></label>`);
    typeFields.push(`<label class="field"><span>监控项</span><select class="select" id="draftItem"><option value="">请选择</option>${itemOptions}</select></label>`);
  }
  if (type === 'hostMetrics') {
    const selected = new Set((draft.hostids || []).map(String));
    const picks = devices.length
      ? devices.map((h) => `<label class="host-pick">
          <input type="checkbox" data-draft-host="${esc(h.id)}" ${selected.has(String(h.id)) ? 'checked' : ''}>
          <span class="host-pick-name" title="${esc(h.name)}">${esc(h.name)}</span>
          <span class="host-pick-ip">${esc(displayIpOf(h))}</span>
        </label>`).join('')
      : '<div class="host-pick-empty">暂无设备，请先在设备页纳管主机</div>';
    typeFields.push(`<div class="field field-full"><span>对比主机（可多选）</span>
      <div class="host-pick-list" id="draftHosts">${picks}</div>
      <span class="field-tip">勾选 2–8 台主机横向对比；不勾选则该模块留空待配置</span></div>`);
    typeFields.push(`<div class="field field-full"><span>对比参数</span><div class="metric-chips">${metricChips}</div>
      <span class="field-tip">勾选需要横向对比的参数；一个都不勾选则展示全部四项</span></div>`);
  }
  if (type === 'topUsage') {
    typeFields.push(`<label class="field"><span>排序参数</span><select class="select" id="draftMetricKey">
      <option value="cpu" ${draft.metricKey !== 'memory' ? 'selected' : ''}>CPU 使用率</option>
      <option value="memory" ${draft.metricKey === 'memory' ? 'selected' : ''}>内存使用率</option></select></label>`);
    typeFields.push(`<label class="field"><span>显示条数</span><select class="select" id="draftTopLimit">
      ${[5, 8, 10, 15, 20].map((n) => `<option value="${n}" ${(Number(draft.topLimit) || 8) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`);
  }

  body.innerHTML = `
    <div class="modal-note draft-note">${esc(MODULE_HINTS[type] || '')}</div>
    <div class="form-grid">
      <label class="field"><span>模块标题</span><input id="draftTitle" type="text" value="${esc(draft.title || '')}"></label>
      <label class="field"><span>宽度（栅格列数）</span><input id="draftSpan" type="number" min="3" max="12" step="1" value="${moduleSpan(draft)}"></label>
      <label class="field"><span>高度（像素，0 = 自适应）</span><input id="draftHeight" type="number" min="0" max="1600" step="20" value="${moduleHeight(draft)}"></label>
      ${typeFields.join('')}
    </div>`;
}

/** 读取弹窗中的配置 */
function collectModuleDraft() {
  const draft = state.moduleDraft;
  if (!draft) return null;
  const read = (id) => $(id);
  const title = read('draftTitle');
  if (title) draft.title = String(title.value || '').trim() || draft.title;
  const span = read('draftSpan');
  if (span) draft.span = Math.max(3, Math.min(12, Math.round(Number(span.value) || draft.span || 6)));
  const height = read('draftHeight');
  if (height) draft.height = Math.max(0, Math.min(1600, Math.round(Number(height.value) || 0)));
  const host = read('draftHost');
  if (host) draft.hostid = host.value;
  const hosts = read('draftHosts');
  if (hosts) {
    const picked = [];
    if (typeof hosts.querySelectorAll === 'function') {
      for (const cb of hosts.querySelectorAll('[data-draft-host]')) {
        if (cb.checked) picked.push(String(cb.dataset.draftHost));
      }
    }
    draft.hostids = picked.filter(Boolean);
  }
  const item = read('draftItem');
  if (item) draft.itemid = item.value;
  const kpi = read('draftKpi');
  if (kpi) draft.metric = kpi.value;
  const limit = read('draftAlertLimit');
  if (limit) draft.alertLimit = Number(limit.value) || 5;
  const key = read('draftMetricKey');
  if (key) draft.metricKey = key.value;
  const top = read('draftTopLimit');
  if (top) draft.topLimit = Number(top.value) || 8;
  const metrics = [];
  if (typeof document.querySelectorAll === 'function') {
    for (const cb of document.querySelectorAll('[data-draft-metric]')) {
      if (cb.checked) metrics.push(cb.dataset.draftMetric);
    }
  }
  draft.metrics = metrics;
  return draft;
}

/** 保存模块配置：新增或更新 */
function submitModuleModal() {
  const draft = collectModuleDraft();
  if (!draft) return;
  const editing = Boolean(draft.__editing);
  delete draft.__editing;
  if (editing) {
    const target = state.modules.find((x) => x.id === draft.id);
    if (target) {
      snapshotLayout();
      Object.assign(target, draft);
    }
  } else {
    snapshotLayout();
    draft.id = 'm' + Date.now().toString(36);
    state.modules.push(draft);
  }
  saveLayout();
  closeModuleModal();
  renderDash();
  Promise.resolve(loadModuleMetrics()).then(() => renderDash());
  toast(editing ? '模块配置已更新' : `已添加「${draft.title}」模块`);
}

function startClockTicker() {
  setInterval(() => {
    if (state.view !== 'overview' || state.editing) return;
    document.querySelectorAll('[data-clock-time]').forEach((el) => { el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false }); });
    document.querySelectorAll('[data-clock-date]').forEach((el) => { el.textContent = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }); });
  }, 1000);
}

function renderDevices() {
  const keyword = state.deviceSearch.trim().toLowerCase();
  const rows = state.devices.filter((item) =>
    (state.groupFilter === 'all' || (item.groups || []).includes(state.groupFilter) || item.group === state.groupFilter) &&
    (state.typeFilter === 'all' || item.type === state.typeFilter) &&
    (state.statusFilter === 'all' || item.status === state.statusFilter) &&
    (!keyword || item.name.toLowerCase().includes(keyword) || item.ip.toLowerCase().includes(keyword) || String(item.displayIp || '').toLowerCase().includes(keyword))
  );
  for (const id of [...state.selectedDevices]) {
    if (!state.devices.some((item) => item.id === id)) state.selectedDevices.delete(id);
  }
  $('deviceRows').innerHTML = rows.map((item) => {
    const metrics = metricsOf(item.id) || {};
    return `
    <tr>
      <td class="pick-col"><input type="checkbox" class="dev-check" data-id="${esc(item.id)}" ${state.selectedDevices.has(item.id) ? 'checked' : ''}></td>
      <td><button class="device-link" data-device-detail="${esc(item.id)}" title="查看设备具体参数：占用率、温度、功率、网络接口状态与吞吐率">${esc(item.name)}</button><div class="cell-desc">${esc(item.description || item.host || '')}</div></td>
      <td><span class="tag ${esc(item.type)}">${esc(item.typeLabel)}</span></td>
      ${addressCell(item)}
      <td>${esc(item.protocol)}${item.cliSource ? `<div class="cell-desc"><span class="tag ${item.cliSource.channel === 'telnet' ? 'tag-cli-telnet' : 'tag-cli-ssh'}" title="${esc(item.cliSource.detail || '')}">${esc(item.cliSource.channelLabel || '')}</span> 命令行采集</div>` : ''}</td>
      <td title="${esc((item.groups || []).join('、'))}">${esc(item.group)}</td>
      <td><span class="status ${esc(item.status)}">${esc(item.statusLabel)}</span></td>
      <td class="usage-col">${usageBar(metrics.cpu)}</td>
      <td class="usage-col">${usageBar(metrics.memory)}</td>
      <td class="hw-col">${hardwareCell(metrics.hardware)}</td>
      <td class="right"><span class="problem-num ${item.problemCount ? '' : 'zero'}">${item.problemCount}</span></td>
      <td class="right">
        <button class="mini-btn dev-action-btn" data-dev-action="${esc(item.id)}" title="设备详情 / CLI 登录 / 编辑 / 删除" aria-haspopup="true">操作 ▾</button>
      </td>
    </tr>`;
  }).join('');
  $('deviceEmpty').hidden = rows.length > 0;
  $('batchDeleteDevicesBtn').disabled = state.selectedDevices.size === 0;
  $('selectAllDevices').checked = rows.length > 0 && rows.every((item) => state.selectedDevices.has(item.id));
}

/** 关闭设备列表的统一操作菜单 */
function closeDevActionMenu() {
  state.devActionMenu = null;
  const menu = $('devActionMenu');
  if (menu) menu.hidden = true;
}

/** 在「操作」按钮旁弹出统一菜单（fixed 定位，避免被表格滚动容器裁切） */
function openDevActionMenu(btn) {
  const id = String(btn.dataset.devAction || '');
  const device = state.devices.find((d) => String(d.id) === id);
  if (!device) return;
  const menu = $('devActionMenu');
  if (!menu) return;
  state.devActionMenu = { id, name: device.name };
  menu.hidden = false;
  const rect = btn.getBoundingClientRect ? btn.getBoundingClientRect() : { right: 0, bottom: 0 };
  const mw = menu.offsetWidth || 132;
  const mh = menu.offsetHeight || 150;
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 900;
  menu.style.left = `${Math.max(8, Math.min(vw - mw - 8, rect.right - mw))}px`;
  menu.style.top = `${Math.max(8, Math.min(vh - mh - 8, rect.bottom + 4))}px`;
}

/** 执行统一操作菜单里的动作 */
function runDevAction(act) {
  const current = state.devActionMenu;
  closeDevActionMenu();
  if (!current) return;
  if (act === 'detail') openDeviceDetail(current.id);
  else if (act === 'cli') openCliTerminal(current.id);
  else if (act === 'edit') {
    const device = state.devices.find((d) => String(d.id) === current.id);
    if (device) openDeviceModal(device);
  } else if (act === 'delete') deleteDevices([current.id]);
}

/* ===========================================================================
 * 设备详情
 *
 * 点击「设备名称」打开，展示该设备在 Zabbix 里真实采集到的参数：
 * 占用率、温度、功率、网络接口状态与吞吐率、存储分区、当前告警。
 * 数据来自 /api/hosts/detail（后端 lib/host-detail.js）。
 * ========================================================================= */

/** 格式化比特率：bps → Kbps / Mbps / Gbps */
function formatBps(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1000) return `${Math.round(num)} bps`;
  if (num < 1000000) return `${(num / 1000).toFixed(1)} Kbps`;
  if (num < 1000000000) return `${(num / 1000000).toFixed(2)} Mbps`;
  return `${(num / 1000000000).toFixed(2)} Gbps`;
}

/** 格式化字节数：B → KB / MB / GB / TB */
function formatBytes(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / 1024 / 1024).toFixed(1)} MB`;
  if (num < 1024 * 1024 * 1024 * 1024) return `${(num / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(num / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`;
}

/** 格式化运行时长（秒 → 天/小时/分） */
function formatUptime(seconds) {
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const days = Math.floor(num / 86400);
  const hours = Math.floor((num % 86400) / 3600);
  const minutes = Math.floor((num % 3600) / 60);
  if (days) return `${days} 天 ${hours} 小时`;
  if (hours) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分钟`;
}

/** 格式化时间戳（毫秒 → MM-DD HH:mm:ss） */
function detailTime(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const d = new Date(num);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 相对时间（列表里更易读；完整时间放在 title 里） */
function detailAgo(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const diff = Math.max(0, Date.now() - num);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day <= 7) return `${day} 天前`;
  return detailTime(num);
}

/** 接口状态对应的样式类 */
function ifaceStateClass(state) {
  if (state === 'up') return 'ok';
  if (state === 'down') return 'danger';
  return 'muted';
}

/** 资源占用率一行（详情弹窗用） */
function detailUsage(metric, label) {
  if (!metric) {
    return `<div class="detail-usage">
      <span class="detail-usage-label">${esc(label)}</span>
      <div class="usage"><div class="usage-empty">无采集项</div></div>
    </div>`;
  }
  const pct = Math.max(0, Math.min(100, Number(metric.value) || 0));
  const level = usageLevel(pct);
  const stale = metric.stale ? ' stale' : '';
  const tip = [metric.source, metric.detail, metric.stale ? '超过 10 分钟未更新' : ''].filter(Boolean).join(' · ');
  return `<div class="detail-usage">
    <span class="detail-usage-label">${esc(label)}</span>
    <div class="usage${stale}" title="${esc(tip)}">
      <div class="usage-track"><div class="usage-fill ${level}${stale}" style="width:${pct.toFixed(1)}%"></div></div>
      <span class="usage-value ${level}${stale}">${esc(usageText(metric))}</span>
    </div>
  </div>`;
}

/**
 * 详情弹窗里的「地址」行。
 *
 * 显示对外地址；当它与 Zabbix 里的真实接口不同（自监控主机的 127.0.0.1），
 * 在下面补一行小字说明真实值，保证可查、也不会误以为是配置错误。
 */
function detailAddressHtml(host) {
  const display = displayIpOf(host);
  const raw = host && host.rawIp ? host.rawIp : '';
  const port = host && host.port ? ':' + host.port : '';
  const main = `<code>${esc(display || '—')}${port}</code>`;
  if (!raw || raw === display) return main;
  return `${main}<div class="detail-sub">Zabbix 真实接口：${esc(raw)}${port}</div>`;
}

/**
 * 详情弹窗里的「参数来源」行。
 *
 * 【为什么需要它】
 * 有 15 台网络设备的 **SNMP 接口是通的**，但设备侧不提供 CPU / 内存 MIB
 * （华三私有 MIB、锐捷私有 OID 在这些机型上查不到），
 * 它们的 CPU / 内存是用 **SSH / Telnet 命令行**采的。
 * 只看「采集方式：SNMP」会让人以为 CPU/内存也来自 SNMP —— 这里单独标出来。
 */
function detailCliSourceHtml(host) {
  const cli = host && host.cliSource;
  if (!cli) return '';
  const channel = esc(cli.channelLabel || '');
  const via = esc(cli.viaLabel || '');
  const metrics = cli.metricLabel ? esc(cli.metricLabel) : '';
  const tagClass = cli.channel === 'telnet' ? 'tag-cli-telnet' : 'tag-cli-ssh';
  const parts = [`<span class="tag ${tagClass}">${channel}</span>`];
  if (via) parts.push(`<span class="detail-sub">${via}</span>`);
  if (metrics) parts.push(`<span class="detail-sub">${metrics} 由此通道采集</span>`);
  return parts.join(' ');
}

/**
 * 详情弹窗：设备概要
 *
 * 分两层：
 *   1) KPI 卡片（状态 / 接口正常与断开 / 总吞吐 / 当前告警）—— 一眼看健康度
 *   2) 设备信息网格（地址、采集方式、型号、版本、运行时间…）—— 需要时细看
 */
function detailSummaryHtml(detail) {
  const host = detail.host || {};
  const info = detail.info || {};
  const summary = detail.summary || {};
  const alerts = Array.isArray(detail.alerts) ? detail.alerts : [];
  const ifTotal = Number(summary.interfaceTotal) || 0;
  const ifUp = Number(summary.interfaceUp) || 0;
  const ifDown = Number(summary.interfaceDown) || 0;
  const upPct = ifTotal ? Math.max(0, Math.min(100, (ifUp / ifTotal) * 100)) : 0;
  const modeText = [host.typeLabel, host.protocol
    ? `${host.protocol}${host.snmpVersion ? ` v${host.snmpVersion}` : ''}`
    : ''].filter(Boolean).join(' · ') || '—';

  const kpi = (label, main, sub, extra) => `<div class="detail-kpi">
    <span class="detail-kpi-label">${esc(label)}</span>
    <span class="detail-kpi-main">${main}</span>
    ${extra || ''}
    <span class="detail-kpi-sub">${sub}</span>
  </div>`;

  const kpis = [
    kpi('设备状态',
      `<span class="status ${esc(host.status || 'unknown')}">${esc(host.statusLabel || '未知')}</span>`,
      esc(modeText)),
    kpi('接口状态',
      `<span class="detail-ok">${ifUp}</span><span class="kpi-unit">正常</span><span class="kpi-divider"></span><span class="detail-danger">${ifDown}</span><span class="kpi-unit">断开</span>`,
      `共 ${ifTotal} 个接口`,
      ifTotal ? `<div class="kpi-bar" title="正常 ${ifUp} / 断开 ${ifDown}"><i class="ok" style="width:${upPct.toFixed(1)}%"></i></div>` : ''),
    kpi('总吞吐',
      `<span class="kpi-in">↓ ${esc(formatBps(summary.throughputIn || 0))}</span>`,
      `<span class="kpi-out">↑ ${esc(formatBps(summary.throughputOut || 0))}</span>`),
    kpi('当前告警',
      alerts.length ? `<span class="detail-danger">${alerts.length}</span><span class="kpi-unit">条</span>` : '<span class="detail-ok">0</span>',
      alerts.length ? '未恢复问题' : '运行正常')
  ].join('');

  const items = [
    ['地址', detailAddressHtml(host)],
    ['采集方式', `${esc(host.protocol || '—')}${host.snmpVersion ? ` <span class="detail-sub">v${esc(host.snmpVersion)}</span>` : ''}`],
    ['分组', esc(host.group || '—')],
    ['最高温度', summary.temperatureMax === null || summary.temperatureMax === undefined
      ? '—'
      : `${esc(summary.temperatureMax)}℃ <span class="detail-sub">${esc(summary.temperatureMaxLabel || '')}</span>`],
    ['型号', esc(info.model || '—')],
    ['序列号', esc(info.serial || '—')],
    ['系统版本', esc(info.os || '—')],
    ['运行时间', esc(formatUptime(info.uptime !== null && info.uptime !== undefined ? info.uptime : info.netUptime))]
  ];
  // 参数来源（命令行采集）：只在确有命令行通道时出现，其它设备展示不变
  const cliHtml = detailCliSourceHtml(host);
  if (cliHtml) items.splice(2, 0, ['参数来源', cliHtml]);
  if (Array.isArray(info.load) && info.load.length) {
    items.push(['系统负载', info.load.map((l) => `${esc(l.label)} ${esc(l.value)}`).join(' · ')]);
  }
  if (host.description) items.push(['备注', esc(host.description)]);
  if (Array.isArray(host.templates) && host.templates.length) {
    items.push(['关联模板', esc(host.templates.join('、'))]);
  }

  return `<div class="detail-kpi-grid">${kpis}</div>
    <div class="detail-summary">${items.map(([label, value]) =>
      `<div class="detail-summary-item"><span class="detail-summary-label">${esc(label)}</span><span class="detail-summary-value">${value}</span></div>`
    ).join('')}</div>`;
}

/** 温度阈值：≥60℃ 关注，≥75℃ 严重 */
function tempLevel(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return 'muted';
  return v >= 75 ? 'danger' : v >= 60 ? 'warn' : 'ok';
}

/** 详情弹窗：硬件传感器（温度 / 功率 / 风扇 / 电压） */
function detailSensorsHtml(detail) {
  const sensors = detail.sensors || {};
  const hardware = detail.hardware;
  const blocks = [];

  const group = (title, list, render) => {
    if (!list || !list.length) return;
    blocks.push(`<div class="detail-block">
      <div class="detail-block-title">${esc(title)}<span class="detail-count">${list.length}</span></div>
      <div class="detail-sensor-grid">${list.map(render).join('')}</div>
    </div>`);
  };

  // 温度与风扇做成同一行双栏卡片，紧凑展示；温度不显示百分比条
  const temps = sensors.temperature || [];
  const fans = sensors.fan || [];
  const miniTemp = (s) => {
    const level = tempLevel(s.value);
    return `<div class="sensor-mini sensor-temp ${level}" title="阈值：≥60℃ 关注，≥75℃ 严重 · ${esc(detailTime(s.clock))}">
      <i class="sensor-mini-dot ${level}"></i>
      <span class="sensor-mini-label">${esc(s.label)}</span>
      <span class="sensor-mini-value detail-${level}">${esc(s.value)}${esc(s.unit || '℃')}</span>
    </div>`;
  };
  const miniFan = (s) => {
    const state = s.state === 'normal' ? 'ok' : (s.state === 'alarm' ? 'danger' : 'muted');
    return `<div class="sensor-mini sensor-fan ${state}" title="${esc(detailTime(s.clock))}">
      <i class="sensor-mini-dot ${state}"></i>
      <span class="sensor-mini-label">${esc(s.label)}</span>
      <span class="sensor-mini-value detail-${state}">${esc(s.text || s.value)}</span>
    </div>`;
  };
  const tempSummary = (() => {
    if (!temps.length) return '<span class="detail-strip-summary muted">暂无读数</span>';
    const max = temps.reduce((a, b) => (Number(b.value) > Number(a.value) ? b : a), temps[0]);
    const level = tempLevel(max.value);
    return `<span class="detail-strip-summary ${level}">最高 ${esc(max.value)}${esc(max.unit || '℃')} · ${level === 'danger' ? '严重' : level === 'warn' ? '关注' : '正常'}</span>`;
  })();
  const fanSummary = (() => {
    if (!fans.length) return '<span class="detail-strip-summary muted">无采集项</span>';
    const bad = fans.filter((s) => s.state === 'alarm').length;
    return `<span class="detail-strip-summary ${bad ? 'danger' : 'ok'}">${bad ? `${bad} 异常 · ${fans.length - bad} 正常` : `${fans.length} 正常`}</span>`;
  })();
  if (temps.length || fans.length) {
    const stripHints = [];
    if (!temps.length) stripHints.push('未提供有效温度读数（0℃ 已过滤），可通过「CLI 登录」采集');
    if (!fans.length) stripHints.push('未提供风扇状态采集项');
    blocks.push(`<div class="detail-block detail-sensor-strip">
      <div class="detail-strip-row">
        <div class="detail-strip-col sensor-card-temp">
          <div class="detail-strip-head">
            <div class="detail-strip-title"><svg class="strip-icon" viewBox="0 0 24 24"><path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0Z"/><path d="M12 11v6"/></svg>温度<span class="detail-count">${temps.length}</span></div>
            ${tempSummary}
          </div>
          <div class="sensor-mini-grid">${temps.length ? temps.map(miniTemp).join('') : '<span class="sensor-mini-empty">无有效读数</span>'}</div>
        </div>
        <div class="detail-strip-col sensor-card-fan">
          <div class="detail-strip-head">
            <div class="detail-strip-title"><svg class="strip-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 2-7 5-7s2 5-1 7M14 12c4 0 7 2 7 5s-5 2-7-1M12 14c0 4-2 7-5 7s-2-5 1-7M10 12c-4 0-7-2-7-5s5-2 7 1"/></svg>风扇<span class="detail-count">${fans.length}</span></div>
            ${fanSummary}
          </div>
          <div class="sensor-mini-grid">${fans.length ? fans.map(miniFan).join('') : '<span class="sensor-mini-empty">无采集项</span>'}</div>
        </div>
      </div>
      ${stripHints.length ? `<div class="detail-sensor-hint">${esc(stripHints.join('；'))}</div>` : ''}
    </div>`);
  }

  group('功率', sensors.power, (s) => `<div class="detail-sensor">
    <span class="detail-sensor-label">${esc(s.label)}</span>
    <span class="detail-sensor-value">${esc(s.value)} ${esc(s.unit || 'W')}</span>
    <span class="detail-sensor-time">${esc(detailTime(s.clock))}</span>
  </div>`);

  group('电压', sensors.voltage, (s) => `<div class="detail-sensor">
    <span class="detail-sensor-label">${esc(s.label)}</span>
    <span class="detail-sensor-value">${esc(s.value)} ${esc(s.unit || 'V')}</span>
    <span class="detail-sensor-time">${esc(detailTime(s.clock))}</span>
  </div>`);

  // 带外（IPMI / BMC）硬件指标：电源在位、内存条在位、磁盘在位等
  if (hardware) {
    const hwItems = [];
    for (const key of ['power', 'diskPresence', 'dimmPresence', 'cpuTemp', 'cpuPower', 'cpuAuxTemp', 'inletTemp', 'outletTemp', 'diskTemp', 'psTemp']) {
      const m = hardware[key];
      if (!m) continue;
      hwItems.push(`<div class="detail-sensor">
        <span class="detail-sensor-label">${esc(m.label || key)}</span>
        <span class="detail-sensor-value">${esc(m.value)}${esc(m.unit || '')}</span>
        <span class="detail-sensor-time">${esc(detailTime(m.clock))}</span>
      </div>`);
    }
    if (hwItems.length) {
      blocks.push(`<div class="detail-block">
        <div class="detail-block-title">带外硬件（IPMI / BMC）</div>
        <div class="detail-sensor-grid">${hwItems.join('')}</div>
      </div>`);
    }
  }

  if (!blocks.length) {
    return `<div class="detail-empty-line">暂无温度 / 功率 / 风扇等传感器数据
      <span class="detail-hint-inline">网络设备的温度来自 SNMP 传感器，带外设备来自 IPMI；也可点击右上角「CLI 登录」手动采集。</span>
    </div>`;
  }
  return blocks.join('');
}

/** 接口某方向的带宽占比（优先用后端算好的值，兼容旧数据自行计算） */
function ifaceUtilOf(iface, dir) {
  const key = dir === 'in' ? 'inUtilization' : 'outUtilization';
  const pre = iface ? iface[key] : null;
  if (pre !== null && pre !== undefined && Number.isFinite(Number(pre))) return Number(pre);
  const bps = dir === 'in' ? iface.inBps : iface.outBps;
  const speed = Number(iface.speedBps) || 0;
  if (!speed || bps === null || bps === undefined) return null;
  return Math.round((Number(bps) / speed) * 1000) / 10;
}

/** 带宽占比对应的颜色级别 */
function ifaceUtilLevel(pct) {
  if (pct === null || pct === undefined) return 'muted';
  if (pct >= 80) return 'danger';
  if (pct >= 60) return 'warn';
  return 'ok';
}

/** 流量单元格：实际流量 + 带宽占比条 */
function ifaceTrafficCell(iface, dir) {
  const bps = dir === 'in' ? iface.inBps : iface.outBps;
  const pct = ifaceUtilOf(iface, dir);
  const hasPct = pct !== null && pct !== undefined;
  const width = hasPct ? Math.max(0, Math.min(100, pct)) : 0;
  const level = ifaceUtilLevel(pct);
  return `<div class="if-traffic">${esc(formatBps(bps))}</div>
    <div class="if-util-row" title="${hasPct ? `占链路速率 ${pct}%` : '缺少链路速率或流量数据'}">
      <span class="if-util-bar"><i class="if-util-fill ${level}" style="width:${width.toFixed(1)}%"></i></span>
      <span class="if-util-text ${level}">${hasPct ? pct + '%' : '—'}</span>
    </div>`;
}

/** 双工单元格：全双工 / 半双工 / 未知（设备未上报） */
function ifaceDuplexHtml(iface) {
  const known = iface.duplexKnown !== undefined
    ? Boolean(iface.duplexKnown)
    : Boolean(iface.duplex && (iface.duplex.code === 1 || iface.duplex.code === 2));
  const label = iface.duplexLabel || (iface.duplex && iface.duplex.label) || '未知';
  if (!known) {
    return `<span class="if-duplex unknown" title="设备未上报双工状态（dot3StatsDuplexStatus=3，常见于光口或老型号）">${esc(label)}</span>`;
  }
  const full = iface.duplex && iface.duplex.code === 2;
  return `<span class="if-duplex ${full ? 'full' : 'half'}">${esc(label)}</span>`;
}

/** 详情弹窗：网络接口表格 */
function detailInterfacesHtml(detail) {
  const all = detail.interfaces || [];
  if (!all.length) {
    return `<div class="detail-empty">该设备没有网络接口类采集项
      <span class="detail-hint">接口数据来自 net.if.* 系列监控项，需要在 Zabbix 侧关联对应模板。</span>
    </div>`;
  }
  const filter = state.deviceDetailFilter;
  const keyword = String(state.deviceDetailKeyword || '').trim().toLowerCase();
  let rows = all;
  if (filter === 'down') rows = rows.filter((i) => i.state === 'down');
  else if (filter === 'up') rows = rows.filter((i) => i.state === 'up');
  else if (filter === 'error') rows = rows.filter((i) => i.errorTotal > 0);
  if (keyword) {
    rows = rows.filter((i) => `${i.name || ''} ${i.description || ''}`.toLowerCase().includes(keyword));
  }

  const LIMIT = 20;
  const expanded = state.deviceDetailExpanded;
  const shown = expanded ? rows : rows.slice(0, LIMIT);
  const activeChart = state.deviceInterfaceChart;

  const body = shown.length ? shown.map((i) => {
    const active = activeChart && activeChart.name === i.name;
    const speed = i.speedBps ? esc(formatBps(i.speedBps)) : '<span class="detail-muted">—</span>';
    return `<tr class="${active ? 'if-row-active' : ''}">
      <td><div class="detail-if-name">${esc(i.name)}</div>${i.description
        ? `<div class="detail-if-desc" title="${esc(i.description)}">${esc(i.description)}</div>` : ''}</td>
      <td><span class="detail-state ${ifaceStateClass(i.state)}"><i class="if-state-dot"></i>${esc(i.statusLabel)}</span></td>
      <td class="right detail-if-speed">${speed}</td>
      <td class="right">${ifaceDuplexHtml(i)}</td>
      <td class="right">${ifaceTrafficCell(i, 'in')}</td>
      <td class="right">${ifaceTrafficCell(i, 'out')}</td>
      <td class="right">${i.errorTotal ? `<span class="if-err-badge">${esc(i.errorTotal)}</span>` : '<span class="detail-muted">0</span>'}</td>
      <td class="right detail-time" title="${esc(detailTime(i.clock))}">${esc(detailAgo(i.clock))}</td>
      <td class="right"><button class="mini-btn if-chart-btn${active ? ' active' : ''}" data-if-chart="${esc(i.name)}" title="查看该接口的入向 / 出向流量曲线">曲线</button></td>
    </tr>`;
  }).join('') : `<tr><td colspan="9" class="empty detail-if-empty">没有符合条件的接口</td></tr>`;

  const counts = {
    all: all.length,
    up: all.filter((i) => i.state === 'up').length,
    down: all.filter((i) => i.state === 'down').length,
    error: all.filter((i) => i.errorTotal > 0).length
  };
  const chips = [
    ['all', `全部 ${counts.all}`],
    ['up', `正常 ${counts.up}`],
    ['down', `断开 ${counts.down}`],
    ['error', `有错包 ${counts.error}`]
  ].map(([key, label]) => `<button class="chip${filter === key ? ' active' : ''}" data-detail-filter="${key}">${esc(label)}</button>`).join('');

  return `<div class="detail-block">
    <div class="detail-block-head">
      <div class="detail-block-title">网络接口<span class="detail-count">${all.length}</span></div>
      <div class="if-toolbar">
        <label class="if-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="ifSearchInput" class="if-search-input" type="search" placeholder="搜索接口 / 备注" value="${esc(state.deviceDetailKeyword || '')}" autocomplete="off" aria-label="搜索接口或备注">
        </label>
        <div class="chips">${chips}</div>
      </div>
    </div>
    ${detailInterfaceChartHtml(detail)}
    <div class="detail-table-wrap">
      <table class="table detail-table detail-if-table">
        <thead><tr>
          <th>接口 / 备注</th><th>状态</th><th class="right">链路速率</th><th class="right">双工</th>
          <th class="right">入向流量 / 带宽占比</th><th class="right">出向流量 / 带宽占比</th>
          <th class="right">错/丢包</th><th class="right">更新时间</th><th class="right">操作</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    <div class="detail-hint if-table-hint">备注取自设备接口描述（ifAlias）；双工由设备上报，显示「未知」表示设备未提供该状态（常见于光口或老型号）。点击「曲线」查看该接口近 1 小时 ~ 30 天的实际流量变化。</div>
    ${rows.length > LIMIT ? `<div class="detail-more">
      <button class="btn btn-ghost" data-detail-expand>${expanded ? '收起' : `显示全部 ${rows.length} 个接口`}</button>
    </div>` : ''}
  </div>`;
}

/** 详情弹窗：接口流量曲线面板（点击某个接口的「曲线」后出现在表格上方） */
function detailInterfaceChartHtml(detail) {
  const chart = state.deviceInterfaceChart;
  if (!chart) return '';
  const hostId = (detail.host && detail.host.id) || '';
  if (String(chart.hostId) !== String(hostId)) return '';
  const ranges = [['1h', '1 小时'], ['6h', '6 小时'], ['24h', '24 小时'], ['7d', '7 天'], ['30d', '30 天']];
  const tabs = ranges.map(([key, label]) =>
    `<button class="chip${chart.range === key ? ' active' : ''}" data-if-range="${key}">${label}</button>`).join('');

  let inner;
  if (chart.loading) inner = `<div class="if-chart-state"><span class="if-spinner"></span>正在加载流量历史…</div>`;
  else if (chart.error) inner = `<div class="error-bar" style="margin:8px 0">加载流量曲线失败：${esc(chart.error)}</div>`;
  else if (chart.data) inner = detailTrafficChartHtml(chart.data);
  else inner = `<div class="if-chart-state">暂无数据</div>`;

  return `<div class="if-chart-panel">
    <div class="if-chart-head">
      <div class="if-chart-title">
        <span class="if-chart-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 17l5-6 4 3 5-8 4 5"/></svg></span>
        流量曲线<span class="if-chart-ifname">${esc(chart.name)}</span>
      </div>
      <div class="if-chart-actions">
        <div class="chips if-range-chips">${tabs}</div>
        <button class="mini-btn" data-if-close title="关闭流量曲线">关闭</button>
      </div>
    </div>
    ${inner}
  </div>`;
}

/** 把最大值向上取整到 1 / 2 / 2.5 / 5 × 10^n，作为 Y 轴上限 */
function niceBpsCeil(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 1;
  const exp = Math.floor(Math.log10(num));
  const base = Math.pow(10, exp);
  const f = num / base;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * base;
}

/** 曲线 X 轴时间标签 */
function chartTimeLabel(sec, range) {
  const d = new Date(Number(sec) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  if (range === '1h' || range === '6h' || range === '24h') return `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (range === '7d') return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 画入向 / 出向流量曲线（纯 SVG，无第三方依赖） */
function buildTrafficSvg(data) {
  const W = 920;
  const H = 260;
  const M = { top: 18, right: 20, bottom: 30, left: 78 };
  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  const points = (data.points || []).filter((p) => p && Number.isFinite(Number(p.t)));
  if (!points.length) {
    return `<div class="if-chart-state">该时间范围内没有采样数据（设备可能离线、刚接入或该接口未采集流量）</div>`;
  }
  const from = Number(data.from) || Number(points[0].t);
  const to = Number(data.to) || Number(points[points.length - 1].t);
  const span = Math.max(1, to - from);
  const maxVal = points.reduce((m, p) => Math.max(m, Number(p.in) || 0, Number(p.out) || 0), 0);
  const yMax = niceBpsCeil(maxVal || 1);
  const xOf = (t) => M.left + ((Number(t) - from) / span) * plotW;
  const yOf = (v) => M.top + plotH - (Math.max(0, Number(v)) / yMax) * plotH;

  const pathOf = (key) => {
    let d = '';
    let pen = false;
    for (const p of points) {
      const v = p[key];
      if (v === null || v === undefined || !Number.isFinite(Number(v))) { pen = false; continue; }
      const px = xOf(p.t).toFixed(1);
      const py = yOf(v).toFixed(1);
      d += (pen ? ' L' : ' M') + px + ' ' + py;
      pen = true;
    }
    return d.trim();
  };

  // 曲线下方渐变面积：按连续有值的分段闭合，缺失处不补 0
  const areaOf = (key) => {
    let d = '';
    let seg = [];
    const flush = () => {
      if (seg.length >= 2) {
        const baseY = (M.top + plotH).toFixed(1);
        d += ` M${seg[0][0]} ${baseY} L` + seg.map((s) => `${s[0]} ${s[1]}`).join(' L')
          + ` L${seg[seg.length - 1][0]} ${baseY} Z`;
      }
      seg = [];
    };
    for (const p of points) {
      const v = p[key];
      if (v === null || v === undefined || !Number.isFinite(Number(v))) { flush(); continue; }
      seg.push([xOf(p.t).toFixed(1), yOf(v).toFixed(1)]);
    }
    flush();
    return d.trim();
  };

  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const v = yMax * f;
    const gy = yOf(v).toFixed(1);
    return `<line x1="${M.left}" y1="${gy}" x2="${W - M.right}" y2="${gy}" class="if-chart-grid"/>`
      + `<text x="${M.left - 8}" y="${(Number(gy) + 3).toFixed(1)}" text-anchor="end" class="if-chart-axis">${esc(formatBps(v))}</text>`;
  }).join('');

  const xLabels = [];
  for (let i = 0; i <= 4; i++) {
    const t = from + (span * i) / 4;
    const px = xOf(t);
    const anchor = i === 0 ? 'start' : (i === 4 ? 'end' : 'middle');
    xLabels.push(`<text x="${px.toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" class="if-chart-axis">${esc(chartTimeLabel(t, data.range))}</text>`);
  }

  const last = points[points.length - 1];
  const lastDot = (key) => {
    const v = last[key];
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
    return `<circle class="if-dot ${key}" cx="${xOf(last.t).toFixed(1)}" cy="${yOf(v).toFixed(1)}" r="3.5"/>`;
  };

  return `<div class="if-chart-wrap">
    <svg class="if-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="接口流量曲线">
      <defs>
        <linearGradient id="ifGradIn" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--if-in, #2563eb)" stop-opacity="0.18"/>
          <stop offset="100%" stop-color="var(--if-in, #2563eb)" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="ifGradOut" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--if-out, #f59e0b)" stop-opacity="0.16"/>
          <stop offset="100%" stop-color="var(--if-out, #f59e0b)" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${grid}
      ${xLabels.join('')}
      <line x1="${M.left}" y1="${M.top + plotH}" x2="${W - M.right}" y2="${M.top + plotH}" class="if-chart-axis-line"/>
      <path class="if-area out" d="${areaOf('out')}"/>
      <path class="if-area in" d="${areaOf('in')}"/>
      <path class="if-line out" d="${pathOf('out')}"/>
      <path class="if-line in" d="${pathOf('in')}"/>
      ${lastDot('out')}
      ${lastDot('in')}
    </svg>
  </div>`;
}

/** 流量曲线：统计卡片 + 图例 + SVG */
function detailTrafficChartHtml(data) {
  const stats = data.stats || {};
  const card = (label, value, sub, cls, pct) => `<div class="if-chart-stat ${cls || ''}">
    <span class="if-chart-stat-label">${esc(label)}</span>
    <span class="if-chart-stat-value ${cls || ''}">${esc(value)}</span>
    ${pct === null || pct === undefined
    ? ''
    : `<span class="if-chart-stat-bar"><i class="${ifaceUtilLevel(pct)}" style="width:${Math.max(0, Math.min(100, Number(pct) || 0)).toFixed(1)}%"></i></span>`}
    <span class="if-chart-stat-sub">${esc(sub || '')}</span>
  </div>`;
  const utilText = (v) => (v === null || v === undefined ? '—' : `占带宽 ${v}%`);
  const inNowPct = ifaceUtilOf({ inBps: stats.inNow, speedBps: data.speedBps, inUtilization: null }, 'in');
  const outNowPct = ifaceUtilOf({ outBps: stats.outNow, speedBps: data.speedBps, outUtilization: null }, 'out');
  const cards = [
    card('当前入向', formatBps(stats.inNow), utilText(inNowPct), 'in', inNowPct),
    card('当前出向', formatBps(stats.outNow), utilText(outNowPct), 'out', outNowPct),
    card('峰值入向', formatBps(stats.inMax), utilText(stats.inUtilMax), 'in', stats.inUtilMax),
    card('峰值出向', formatBps(stats.outMax), utilText(stats.outUtilMax), 'out', stats.outUtilMax),
    card('平均入向', formatBps(stats.inAvg), '', 'in', null),
    card('平均出向', formatBps(stats.outAvg), '', 'out', null)
  ].join('');

  const legend = `<div class="if-chart-legend">
    <span class="if-legend-item"><i class="if-legend-dot in"></i>入向流量</span>
    <span class="if-legend-item"><i class="if-legend-dot out"></i>出向流量</span>
    <span class="if-legend-meta">链路速率 ${esc(formatBps(data.speedBps))} · ${data.source === 'trend' ? 'Zabbix 小时趋势' : 'Zabbix 历史采样'} · ${data.points ? data.points.length : 0} 个点</span>
  </div>`;

  return `<div class="if-chart-stats">${cards}</div>
    ${legend}
    ${buildTrafficSvg(data)}`;
}

/** 加载接口流量曲线并重绘详情弹窗 */
async function loadInterfaceChart(name, range) {
  const hostId = state.deviceDetailHostId;
  if (!hostId || !name) return;
  const chart = { hostId: String(hostId), name, range: range || '24h', loading: true, data: null, error: null };
  state.deviceInterfaceChart = chart;
  renderDeviceDetail();
  try {
    const data = await api(`/api/hosts/interface-history?hostid=${encodeURIComponent(hostId)}&name=${encodeURIComponent(name)}&range=${encodeURIComponent(chart.range)}`);
    const current = state.deviceInterfaceChart;
    if (!current || current.hostId !== chart.hostId || current.name !== name || current.range !== chart.range) return;
    state.deviceInterfaceChart = { ...chart, loading: false, data };
  } catch (err) {
    const current = state.deviceInterfaceChart;
    if (!current || current.hostId !== chart.hostId || current.name !== name || current.range !== chart.range) return;
    state.deviceInterfaceChart = { ...chart, loading: false, error: err.message };
  }
  renderDeviceDetail();
  const panel = typeof document.querySelector === 'function' ? document.querySelector('.if-chart-panel') : null;
  if (panel && typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'nearest' });
}

/** 详情弹窗：存储分区 */
function detailFilesystemsHtml(detail) {
  const list = detail.filesystems || [];
  if (!list.length) return '';
  const rows = list.map((f) => {
    const pct = f.pused === null || f.pused === undefined ? null : Math.max(0, Math.min(100, Number(f.pused) || 0));
    const usage = pct === null
      ? '<span class="detail-muted">—</span>'
      : `<div class="fs-usage" title="已用 ${pct.toFixed(1)}%">
          <span class="fs-bar"><i class="${usageLevel(pct)}" style="width:${pct.toFixed(1)}%"></i></span>
          <span class="fs-pct">${pct.toFixed(1)}%</span>
        </div>`;
    return `<tr>
    <td>${esc(f.name)}</td>
    <td class="right">${usage}</td>
    <td class="right">${esc(formatBytes(f.used))}</td>
    <td class="right">${esc(formatBytes(f.total))}</td>
    <td class="right">${esc(formatBytes(f.free))}</td>
    <td class="right detail-time">${esc(detailTime(f.clock))}</td>
  </tr>`;
  }).join('');
  return `<div class="detail-block">
    <div class="detail-block-title">存储分区<span class="detail-count">${list.length}</span></div>
    <div class="detail-table-wrap">
      <table class="table detail-table">
        <thead><tr><th>分区</th><th class="right">使用率</th><th class="right">已用</th><th class="right">总量</th><th class="right">可用</th><th class="right">更新时间</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

/** 详情弹窗：当前告警 */
function detailAlertsHtml(detail) {
  const list = detail.alerts || [];
  if (!list.length) {
    return `<div class="detail-block">
      <div class="detail-block-title">当前告警</div>
      <div class="detail-empty">该设备当前没有未恢复的问题</div>
    </div>`;
  }
  const rows = list.map((a) => `<div class="detail-alert-row">
    <span class="sev-tag k-${esc(a.severityKey || 'info')}">${esc(a.severityLabel || '未分类')}</span>
    <span class="detail-alert-name">${esc(a.nameZh || a.name)}</span>
    <span class="detail-time">${esc(detailTime(a.clock))}</span>
    <span class="${a.acknowledged ? 'ack' : 'unack'}">${a.acknowledged ? '已确认' : '未确认'}</span>
  </div>`).join('');
  return `<div class="detail-block">
    <div class="detail-block-title">当前告警<span class="detail-count">${list.length}</span></div>
    <div class="detail-alert-list">${rows}</div>
  </div>`;
}

/** 渲染设备详情弹窗内容 */
function renderDeviceDetail() {
  const body = $('deviceDetailBody');
  if (!body) return;
  const detail = state.deviceDetail;
  if (!detail) {
    body.innerHTML = `<div class="empty">${state.deviceDetailLoading ? '加载中…' : '没有数据'}</div>`;
    return;
  }
  if (detail.error) {
    body.innerHTML = `<div class="error-bar" style="margin:14px 0">加载设备详情失败：${esc(detail.error)}</div>`;
    return;
  }
  const host = detail.host || {};
  $('deviceDetailTitle').textContent = `设备详情 · ${host.name || ''}`;
  const prevScroll = body.scrollTop || 0;

  const metrics = detail.metrics || {};
  // 参数来源提示：这批设备的 CPU/内存走命令行采集，与 SNMP 通道无关
  const cli = host.cliSource;
  const cliNote = cli
    ? `<div class="detail-note detail-note-cli">该设备的 <b>${esc(cli.metricLabel || 'CPU / 内存')}</b> 由 <b>${esc(cli.channelLabel || '')}</b> 命令行采集
        （${esc(cli.viaLabel || '')}）—— 设备侧不提供对应 SNMP MIB，SNMP 通道仅用于接口与设备基础信息。
        点击右上角「CLI 登录」可选择 SSH / Telnet 登录设备执行命令。</div>`
    : '';
  const loginBtn = $('cliLoginBtn');
  if (loginBtn) loginBtn.hidden = false;
  const usage = `<div class="detail-block">
    <div class="detail-block-title">资源占用率</div>
    <div class="detail-usage-grid">
      ${detailUsage(metrics.cpu, 'CPU 使用率')}
      ${detailUsage(metrics.memory, '内存使用率')}
      ${detailUsage(metrics.disk, '硬盘使用率')}
      ${metrics.process
        ? `<div class="detail-usage">
            <span class="detail-usage-label">进程数</span>
            <div class="usage"><span class="usage-value">${esc(metrics.process.value)} ${esc(metrics.process.unit || '个')}</span></div>
          </div>`
        : `<div class="detail-usage">
            <span class="detail-usage-label">进程数</span>
            <div class="usage"><div class="usage-empty">无采集项</div></div>
          </div>`}
    </div>
    ${cliNote}
    ${metrics.hardware ? `<div class="detail-note">该设备为<b>带外（IPMI / BMC）采集</b>，看不到操作系统，因此没有 CPU / 内存 / 硬盘使用率与进程数。</div>` : ''}
  </div>`;

  body.innerHTML = `
    ${detailSummaryHtml(detail)}
    ${usage}
    ${detailSensorsHtml(detail)}
    ${detailInterfacesHtml(detail)}
    ${detailFilesystemsHtml(detail)}
    ${detailAlertsHtml(detail)}
    <div class="detail-foot">数据更新时间：${esc(detailTime(detail.updatedAt))}（来源：Zabbix 实时采集值）</div>
  `;
  // 重绘会重置滚动位置：筛选/展开/曲线刷新时保持在原位置
  if (prevScroll && typeof body.scrollTop === 'number') body.scrollTop = prevScroll;
}

/** 打开设备详情 */
async function openDeviceDetail(hostId) {
  const id = String(hostId || '');
  if (!id) return;
  state.deviceDetailHostId = id;
  state.deviceDetailFilter = 'all';
  state.deviceDetailKeyword = '';
  state.deviceDetailExpanded = false;
  state.deviceInterfaceChart = null;
  state.deviceDetail = null;
  state.deviceDetailLoading = true;
  $('deviceDetailModal').hidden = false;
  renderDeviceDetail();
  try {
    const data = await api(`/api/hosts/detail?hostid=${encodeURIComponent(id)}`);
    state.deviceDetail = data;
  } catch (err) {
    state.deviceDetail = { error: err.message };
  } finally {
    state.deviceDetailLoading = false;
    renderDeviceDetail();
  }
}

/** 关闭设备详情 */
function closeDeviceDetail() {
  $('deviceDetailModal').hidden = true;
  state.deviceDetail = null;
  state.deviceDetailHostId = null;
  state.deviceInterfaceChart = null;
  state.deviceDetailKeyword = '';
  closeCliTerminal();
}

/* ---------- 设备 CLI 交互式终端（SSH / Telnet） ---------- */

const CLI_QUICK_COMMANDS = {
  telnet: [
    ['关闭分页', 'terminal page-break disable'],
    ['CPU', 'show cpu-utilization'],
    ['内存', 'show memory'],
    ['接口', 'show interface']
  ],
  ssh: [
    ['关闭分页', 'screen-length 0 temporary'],
    ['CPU', 'display cpu'],
    ['内存', 'display memory'],
    ['接口概要', 'display interface brief']
  ]
};

/** Tab 补全候选：按协议区分，历史命令会自动追加到候选表 */
const CLI_COMPLETIONS = {
  telnet: [
    'terminal page-break disable', 'terminal length 0',
    'show cpu-utilization', 'show memory', 'show interface', 'show interface brief',
    'show interface status', 'show running-config', 'show startup-config',
    'show version', 'show system', 'show vlan', 'show mac-address-table',
    'show ip route', 'show ip interface brief', 'show arp', 'show lldp neighbor',
    'show snmp', 'show clock', 'show log', 'show users', 'show environment',
    'show fan', 'show temperature', 'show power', 'show transceiver',
    'ping', 'traceroute', 'telnet', 'ssh', 'exit', 'logout', 'clear',
    'enable', 'disable', 'configure terminal', 'end', 'write memory', 'reload'
  ],
  ssh: [
    'screen-length 0 temporary', 'display cpu', 'display cpu-usage',
    'display memory', 'display interface brief', 'display interface',
    'display ip interface brief', 'display current-configuration',
    'display saved-configuration', 'display version', 'display device',
    'display environment', 'display fan', 'display temperature',
    'display power', 'display vlan', 'display mac-address',
    'display ip routing-table', 'display logbuffer', 'display users',
    'display arp', 'display lldp neighbor-information', 'display clock',
    'display transceiver', 'ping', 'tracert', 'ssh', 'telnet',
    'system-view', 'quit', 'return', 'save force', 'reboot',
    'undo terminal monitor', 'terminal monitor', 'exit', 'clear',
    'ls', 'cd', 'pwd', 'cat', 'grep', 'top', 'df -h', 'free -m', 'uname -a', 'ifconfig', 'ip addr'
  ]
};

function cliTerminalStatus(text, kind) {
  const el = $('cliTerminalStatus');
  if (!el) return;
  el.textContent = text;
  el.className = `term-status${kind ? ' ' + kind : ''}`;
}

/** 网络设备分页暂停提示（H3C / 华为 / Raisecom 等常见形态） */
const CLI_MORE_RE = /-{2,}\s*more\s*-{2,}|more\s*\(\d+%\)|press any key to continue|--\s*more\s*--/i;

function isCliPagingPrompt(text) {
  return CLI_MORE_RE.test(String(text == null ? '' : text).slice(-160));
}

function cliTerminalSetPaging(on) {
  state.cliTerminalPaging = Boolean(on);
  const bar = $('cliTerminalPagingBar');
  if (bar) bar.hidden = !state.cliTerminalPaging;
}

/** 分页暂停时把空格/q 直接透传给设备，不进入命令行输入 */
function cliTerminalHandleMoreKey(event) {
  if (!state.cliTerminalPaging) return false;
  if (event.key === ' ' || event.code === 'Space') {
    event.preventDefault();
    sendCliRaw(' ');
    return true;
  }
  if (event.key === 'q' || event.key === 'Q') {
    event.preventDefault();
    sendCliRaw('q');
    return true;
  }
  return false;
}

function cliTerminalAppend(data) {
  const screen = $('cliTerminalScreen');
  if (!screen) return;
  // 去掉 ANSI 控制序列，纯文本渲染（textContent 天然防 XSS）
  const clean = String(data == null ? '' : data)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][A-Za-z0-9]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const buf = String(screen.textContent || '') + clean;
  screen.textContent = buf.length > 200000 ? buf.slice(-200000) : buf;
  screen.scrollTop = screen.scrollHeight;
  cliTerminalSetPaging(isCliPagingPrompt(clean));
}

/** 断开终端会话（保留弹窗便于重新配置连接参数） */
function disconnectCliTerminal() {
  const ws = state.cliTerminalWs;
  state.cliTerminalWs = null;
  if (ws) {
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'close' })); } catch (_) {}
    try { ws.close(); } catch (_) {}
  }
  cliTerminalStatus('已断开', 'muted');
  const disconnectBtn = $('cliTerminalReconnect');
  if (disconnectBtn) disconnectBtn.hidden = true;
}

/** 关闭终端弹窗：立即发送 close 帧并关闭 WebSocket，服务端同步断开设备连接 */
function closeCliTerminal() {
  disconnectCliTerminal();
  state.cliTerminalHostId = null;
  state.cliTerminalProtocol = '';
  state.cliTerminalInfo = null;
  cliTerminalResetCompletion();
  cliTerminalSetPaging(false);
  state.cliTerminalHistoryIndex = -1;
  state.cliTerminalHistoryDraft = '';
  const modal = $('cliTerminalModal');
  if (modal) modal.hidden = true;
}

function renderCliTerminalQuick() {
  const proto = state.cliTerminalProtocol === 'telnet' ? 'telnet' : 'ssh';
  const quick = CLI_QUICK_COMMANDS[proto] || [];
  $('cliTerminalQuick').innerHTML = quick.map(([label, cmd]) =>
    `<button class="term-quick-btn" data-term-cmd="${esc(cmd)}" title="${esc(cmd)}">${esc(label)}</button>`
  ).join('');
  const buttons = typeof document.querySelectorAll === 'function'
    ? document.querySelectorAll('[data-term-proto]') : [];
  Array.from(buttons || []).forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.termProto === proto);
  });
}

function selectCliProtocol(proto) {
  state.cliTerminalProtocol = proto === 'telnet' ? 'telnet' : 'ssh';
  cliTerminalResetCompletion();
  const port = $('termPort');
  if (port && (!port.value || port.value === '22' || port.value === '23')) {
    port.value = state.cliTerminalProtocol === 'telnet' ? '23' : '22';
  }
  renderCliTerminalQuick();
  const title = $('cliTerminalTitle');
  const host = ($('termHost') && $('termHost').value) || state.cliTerminalHostId || '';
  if (title) title.textContent = `CLI 终端 · ${state.cliTerminalProtocol.toUpperCase()} · ${host}`;
}

function cliTerminalFormValues() {
  const proto = state.cliTerminalProtocol === 'telnet' ? 'telnet' : 'ssh';
  return {
    protocol: proto,
    host: String(($('termHost') && $('termHost').value) || '').trim(),
    port: String(($('termPort') && $('termPort').value) || (proto === 'telnet' ? '23' : '22')).trim(),
    username: String(($('termUser') && $('termUser').value) || '').trim(),
    password: String(($('termPass') && $('termPass').value) || '')
  };
}

function sendCliRaw(data) {
  const ws = state.cliTerminalWs;
  if (!ws || ws.readyState !== 1) return false;
  ws.send(JSON.stringify({ type: 'input', data: String(data || '') }));
  return true;
}

function sendCliCommand(cmd) {
  const text = String(cmd || '').trim();
  if (!text) return;
  const ws = state.cliTerminalWs;
  if (!ws || ws.readyState !== 1) {
    cliTerminalAppend('\n[终端未连接]\n');
    return;
  }
  const eol = state.cliTerminalProtocol === 'telnet' ? '\r\n' : '\r';
  ws.send(JSON.stringify({ type: 'input', data: text + eol }));
}

/** 终端补全候选表（协议命令 + 本次会话历史命令） */
function cliCompletionCandidates(protocol, history) {
  const base = CLI_COMPLETIONS[protocol === 'telnet' ? 'telnet' : 'ssh'] || [];
  const seen = new Set(base);
  const out = base.slice();
  for (const cmd of (history || [])) {
    const text = String(cmd || '').trim();
    if (text && !seen.has(text)) { seen.add(text); out.push(text); }
  }
  return out;
}

function cliCommonPrefix(list) {
  if (!list || !list.length) return '';
  let prefix = list[0];
  for (const item of list.slice(1)) {
    let i = 0;
    while (i < prefix.length && i < item.length && prefix[i] === item[i]) i++;
    prefix = prefix.slice(0, i);
  }
  return prefix;
}

/** 按当前光标前的词补全命令；多候选时给出公共前缀与候选列表 */
function cliCompleteInput(value, protocol, history) {
  const raw = String(value || '');
  const m = /(^|\s)([^\s]*)$/.exec(raw);
  const token = m ? m[2] : '';
  const head = raw.slice(0, raw.length - token.length);
  const rawLower = raw.toLowerCase();
  const candidates = cliCompletionCandidates(protocol, history)
    .filter((c) => c.toLowerCase().startsWith(rawLower));
  if (!candidates.length) return { value: raw, candidates: [], appended: '', head };
  const lcp = cliCommonPrefix(candidates);
  let next = lcp.length > raw.length ? lcp : raw;
  if (candidates.length === 1) next = candidates[0] + ' ';
  return {
    value: next,
    candidates,
    appended: candidates.length > 1 && lcp.length <= raw.length ? candidates.join('  ') : '',
    head
  };
}

function cliTerminalResetCompletion() {
  state.cliTerminalCompletion = null;
}

/** 读取黑窗口内联输入行的纯文本（兼容 contenteditable 与极简 DOM 桩） */
function cliReadInput(el) {
  return String((el && (el.textContent || el.value)) || '').replace(/[\r\n]+/g, '');
}

/** 写入黑窗口内联输入行的纯文本，并把光标移到末尾 */
function cliWriteInput(el, text) {
  if (!el) return;
  const clean = String(text == null ? '' : text).replace(/[\r\n]+/g, '');
  if ('textContent' in el) el.textContent = clean;
  if ('value' in el) el.value = clean;
  cliTerminalCaretEnd(el);
}

function cliTerminalFocusInput() {
  const input = $('cliTerminalInput');
  if (input && typeof input.focus === 'function') {
    try { input.focus(); } catch (_) {}
    cliTerminalCaretEnd(input);
  }
}

function cliTerminalCaretEnd(input) {
  if (!input) return;
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
  if (sel && typeof document !== 'undefined' && document.createRange) {
    try {
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    } catch (_) {}
  }
  if (typeof input.setSelectionRange === 'function') {
    try {
      const end = cliReadInput(input).length;
      input.setSelectionRange(end, end);
    } catch (_) {}
  }
}

/** 在 contenteditable 当前光标处插入纯文本（防富文本 HTML 注入） */
function cliTerminalInsertText(el, text) {
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
  if (sel && sel.rangeCount && typeof el.contains === 'function' && el.contains(sel.anchorNode)) {
    try {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    } catch (_) {}
  }
  cliWriteInput(el, cliReadInput(el) + text);
}

/** Tab 补全：首次补公共前缀/列出候选，连续 Tab 在候选间循环 */
function cliHandleTab(input, reverse) {
  const c = state.cliTerminalCompletion;
  if (c && c.candidates.length > 1) {
    const step = reverse ? -1 : 1;
    c.index = (c.index + step + c.candidates.length) % c.candidates.length;
    cliWriteInput(input, c.candidates[c.index]);
    return;
  }
  const result = cliCompleteInput(cliReadInput(input), state.cliTerminalProtocol, state.cliTerminalHistory);
  if (!result.candidates.length) { cliTerminalResetCompletion(); return; }
  cliWriteInput(input, result.value);
  if (result.appended) {
    cliTerminalAppend(`\n${result.appended}\n`);
    state.cliTerminalCompletion = { index: 0, candidates: result.candidates };
  } else {
    cliTerminalResetCompletion();
  }
}

function cliTerminalPushHistory(cmd) {
  const text = String(cmd || '').trim();
  if (!text) return;
  const h = state.cliTerminalHistory;
  if (h[h.length - 1] !== text) h.push(text);
  if (h.length > 100) h.splice(0, h.length - 100);
  state.cliTerminalHistoryIndex = -1;
  state.cliTerminalHistoryDraft = '';
}

function cliTerminalHistoryPrev(input) {
  const h = state.cliTerminalHistory;
  if (!h.length) return;
  if (state.cliTerminalHistoryIndex === -1) {
    state.cliTerminalHistoryDraft = cliReadInput(input);
    state.cliTerminalHistoryIndex = h.length - 1;
  } else if (state.cliTerminalHistoryIndex > 0) {
    state.cliTerminalHistoryIndex--;
  }
  cliWriteInput(input, h[state.cliTerminalHistoryIndex]);
}

function cliTerminalHistoryNext(input) {
  const h = state.cliTerminalHistory;
  if (state.cliTerminalHistoryIndex === -1) return;
  if (state.cliTerminalHistoryIndex < h.length - 1) {
    state.cliTerminalHistoryIndex++;
    cliWriteInput(input, h[state.cliTerminalHistoryIndex]);
  } else {
    state.cliTerminalHistoryIndex = -1;
    cliWriteInput(input, state.cliTerminalHistoryDraft);
  }
}

/** 粘贴：单行插入纯文本，多行按行依次发送，避免换行破坏设备行编辑 */
function cliTerminalHandlePaste(event) {
  const input = event.target;
  const text = event.clipboardData && typeof event.clipboardData.getData === 'function'
    ? event.clipboardData.getData('text') : '';
  if (!text) return;
  event.preventDefault();
  const clean = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.includes('\n')) {
    cliTerminalInsertText(input, clean);
    cliTerminalResetCompletion();
    return;
  }
  const lines = clean.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return;
  cliWriteInput(input, '');
  cliTerminalResetCompletion();
  lines.forEach((line, i) => {
    setTimeout(() => {
      cliTerminalPushHistory(line);
      sendCliCommand(line);
    }, i * 80);
  });
}

/** 打开设备 CLI 终端：所有设备均可用，可选 SSH / Telnet 并手工输入凭据 */
async function openCliTerminal(hostId) {
  const id = String(hostId || '');
  if (!id) return;
  closeCliTerminal();
  const modal = $('cliTerminalModal');
  if (modal) modal.hidden = false;
  state.cliTerminalHostId = id;
  $('cliTerminalTitle').textContent = 'CLI 终端 · 连接中…';
  $('cliTerminalScreen').textContent = '';
  cliWriteInput($('cliTerminalInput'), '');
  cliTerminalSetPaging(false);
  $('cliTerminalInfo').textContent = '正在读取设备 CLI 登录配置…';
  $('cliTerminalQuick').innerHTML = '';
  cliTerminalStatus('连接中…', 'warn');
  $('termPass').value = '';
  cliTerminalResetCompletion();
  state.cliTerminalHistoryIndex = -1;
  state.cliTerminalHistoryDraft = '';

  let info;
  try {
    info = await api(`/api/hosts/terminal-info?hostid=${encodeURIComponent(id)}`);
  } catch (err) {
    cliTerminalStatus('配置读取失败', 'err');
    $('cliTerminalInfo').textContent = err.message;
    cliTerminalAppend(`\n[错误] ${err.message}\n`);
    return;
  }
  if (!info || !info.available) {
    const reason = (info && info.reason) || '该设备没有可登录的 IP 地址';
    cliTerminalStatus('不可登录', 'err');
    $('cliTerminalInfo').textContent = reason;
    cliTerminalAppend(`\n[提示] ${reason}\n`);
    return;
  }
  state.cliTerminalInfo = info;
  const disconnectBtn = $('cliTerminalReconnect');
  if (disconnectBtn) disconnectBtn.hidden = true;
  const detailHost = (state.deviceDetail && state.deviceDetail.host) || {};
  const cliSrc = detailHost.cliSource || {};
  const proto = cliSrc.channel || info.protocol || 'ssh';
  $('termHost').value = info.host || detailHost.ip || '';
  $('termUser').value = info.username || '';
  selectCliProtocol(proto);
  $('termPort').value = info.port || (proto === 'telnet' ? '23' : '22');
  $('cliTerminalInfo').textContent = info.ready
    ? `${proto.toUpperCase()} ${info.host}:${info.port} · 用户 ${info.username || '—'}（宏凭据已配置，口令留空即使用；可切换协议或手工填写）`
    : `${proto.toUpperCase()} ${info.host}:${info.port} · 未配置 CLI 登录宏，请填写用户名与口令后点击「连接」`;
  // 已有宏凭据时自动登录；无凭据时等待用户填写后点「连接」
  if (info.ready) connectCliTerminal(id, cliTerminalFormValues());
  else cliTerminalStatus('待连接', 'warn');
}

function connectCliTerminal(hostId, values) {
  const id = String(hostId || state.cliTerminalHostId || '');
  if (!id) return;
  if (state.cliTerminalWs) closeCliTerminal();
  state.cliTerminalHostId = id;
  const v = values || cliTerminalFormValues();
  state.cliTerminalProtocol = v.protocol === 'telnet' ? 'telnet' : 'ssh';
  const protoLabel = state.cliTerminalProtocol.toUpperCase();
  $('cliTerminalTitle').textContent = `CLI 终端 · ${protoLabel} · ${v.host || id}`;
  $('cliTerminalInfo').textContent = `${protoLabel} ${v.host}:${v.port} · 用户 ${v.username || '—'}${v.password ? '（本次会话手工凭据）' : '（口令留空时使用 Zabbix 宏凭据）'}`;
  renderCliTerminalQuick();
  $('cliTerminalScreen').textContent = '';
  cliTerminalResetCompletion();
  cliTerminalSetPaging(false);
  cliTerminalStatus('连接中…', 'warn');
  const disconnectBtn = $('cliTerminalReconnect');
  if (disconnectBtn) disconnectBtn.hidden = false;

  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  try {
    ws = new WebSocket(`${scheme}//${location.host}/api/hosts/terminal`);
  } catch (err) {
    cliTerminalStatus('连接失败', 'err');
    cliTerminalAppend(`\n[错误] 无法创建终端连接：${err.message}\n`);
    return;
  }
  state.cliTerminalWs = ws;
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'open', hostid: id, ...v }));
  });
  ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    if (msg.type === 'output') cliTerminalAppend(msg.data);
    else if (msg.type === 'status') {
      if (msg.state === 'connected') cliTerminalStatus('已连接', 'ok');
      else if (msg.state === 'connecting') cliTerminalStatus('连接中…', 'warn');
      else if (msg.state === 'error') cliTerminalStatus('连接失败', 'err');
      else if (msg.state === 'closed') {
        cliTerminalStatus('已断开', 'muted');
        const btn = $('cliTerminalReconnect');
        if (btn) btn.hidden = true;
      }
      if (msg.message) cliTerminalAppend(`\n[${msg.state === 'error' ? '错误' : '状态'}] ${msg.message}\n`);
    } else if (msg.type === 'error' && msg.message) {
      cliTerminalAppend(`\n[错误] ${msg.message}\n`);
    }
  });
  ws.addEventListener('close', () => {
    if (state.cliTerminalWs === ws) cliTerminalStatus('已断开', 'muted');
  });
  ws.addEventListener('error', () => {
    cliTerminalStatus('连接失败', 'err');
    cliTerminalAppend('\n[错误] 无法连接设备，请检查协议、端口、用户名与口令。\n');
  });
  cliWriteInput($('cliTerminalInput'), '');
  setTimeout(cliTerminalFocusInput, 60);
}

/** 重新拉取设备详情 */
async function reloadDeviceDetail() {
  if (!state.deviceDetailHostId) return;
  state.deviceDetailLoading = true;
  renderDeviceDetail();
  try {
    const data = await api(`/api/hosts/detail?hostid=${encodeURIComponent(state.deviceDetailHostId)}&force=1`);
    state.deviceDetail = data;
  } catch (err) {
    toast('刷新设备详情失败：' + err.message, true);
  } finally {
    state.deviceDetailLoading = false;
    renderDeviceDetail();
  }
}

function filteredAlerts() {
  const keyword = state.alertKeyword.trim().toLowerCase();
  const hours = Number(state.alertTime || 0);
  const now = Date.now();
  const sorted = state.alerts.filter((item) => {
    if (state.severityFilter === '4+') {
      if (Number(item.severity) < 4) return false;
    } else if (state.severityFilter !== 'all' && String(item.severity) !== state.severityFilter) return false;
    if (state.unackOnly && item.acknowledged) return false;
    if (state.alertHost !== 'all' && item.host !== state.alertHost) return false;
    if (keyword && !(`${item.nameZh || ''} ${item.name} ${item.host}`).toLowerCase().includes(keyword)) return false;
    if (hours && now - item.clock > hours * 3600000) return false;
    return true;
  });
  const field = state.alertSortBy;
  const sign = state.alertSortDir === 'asc' ? 1 : -1;
  const value = (item) => {
    if (field === 'severity') return Number(item.severity || 0);
    if (field === 'clock') return Number(item.clock || 0);
    if (field === 'acknowledged') return item.acknowledged ? 1 : 0;
    if (field === 'host') return String(item.host || '').toLowerCase();
    if (field === 'name') return String(alertLabel(item)).toLowerCase();
    return Number(item.severity || 0);
  };
  return sorted.sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    // 相同值时按级别 + 时间兜底，保证顺序稳定
    return (Number(b.severity) - Number(a.severity)) || (Number(b.clock) - Number(a.clock));
  });
}

function renderAlertHostOptions() {
  const hosts = [...new Set(state.alerts.map((item) => item.host))].sort();
  const select = $('alertHostFilter');
  const current = state.alertHost;
  select.innerHTML = '<option value="all">全部主机</option>' +
    hosts.map((host) => `<option value="${esc(host)}">${esc(host)}</option>`).join('');
  select.value = hosts.includes(current) ? current : 'all';
  state.alertHost = select.value;
}

function renderAlerts() {
  const rows = filteredAlerts();
  for (const id of [...state.selectedAlerts]) {
    if (!state.alerts.some((item) => item.id === id)) state.selectedAlerts.delete(id);
  }
  $('alertList').innerHTML = rows.length
    ? `<div class="alert-list">${rows.map(fullAlertRow).join('')}</div>`
    : '<div class="empty">没有符合条件的告警</div>';
  $('selectedCount').textContent = `已选 ${state.selectedAlerts.size} 条`;
  $('selectAllAlerts').checked = rows.length > 0 && rows.every((item) => state.selectedAlerts.has(item.id));
}

/** 设置页连接状态卡片 */
function renderSettingsStatus() {
  const cfg = state.config || {};
  const ov = state.overview || {};
  const demo = Boolean(cfg.demo);
  const cards = [
    { label: '运行状态', value: demo ? '演示数据' : '实时连接', cls: demo ? 'warn' : 'ok' },
    { label: 'Zabbix 版本', value: ov.version ? `Zabbix ${ov.version}` : '—' },
    { label: '纳管设备', value: state.devices.length ? `${state.devices.length} 台` : '—' },
    { label: '当前告警', value: ov.activeProblems != null ? `${ov.activeProblems} 条` : '—', cls: ov.activeProblems > 0 ? 'warn' : 'ok' },
    { label: '认证方式', value: { auto: '自动', token: 'API Token', cookie: '账号密码' }[cfg.authMode] || '自动' },
    { label: '缓存时间', value: `${cfg.cacheTtl || 30} 秒` }
  ];
  const box = $('settingsStatus');
  if (box) box.innerHTML = cards.map((c) => `
    <div class="status-card"><div class="status-label">${esc(c.label)}</div><div class="status-value ${c.cls || ''}">${esc(String(c.value))}</div></div>`).join('');
}

function fillConfigForm() {
  const config = state.config;
  if (!config) return;
  // 地址框展示的是「服务器地址」（用户视角），不是完整 API 端点。
  //
  // ⚠️ 必须用 internalZabbixUrl（内部真实地址），不能用 zabbixUrl（对外地址）：
  //    对外地址是平台自己的 /zabbix/ 代理入口（形如 http://宿主:8080/zabbix/...），
  //    那个入口背后不是 Zabbix API —— 平台拿它去探测会 404，
  //    用户照着填就会踩「已连上但没找到 Zabbix API 接口」。
  //    内部地址（如 http://zabbix-web:8080/api_jsonrpc.php）才是平台真正能连的。
  $('cfgUrl').value = serverAddressOf(config.internalZabbixUrl || config.zabbixUrl || '');
  // 内部通道地址只读展示
  const internal = $('cfgInternalUrl');
  if (internal) internal.value = config.internalZabbixUrl || '';
  $('cfgUser').value = config.username || '';
  $('cfgPassword').value = '';
  $('cfgToken').value = '';
  $('cfgToken').placeholder = config.tokenSet ? '已保存 Token，留空表示不修改' : '留空表示不修改已保存的 Token';
  $('cfgTtl').value = config.cacheTtl || 30;
  $('cfgAuthMode').value = config.authMode || 'auto';
  $('cfgDemo').checked = Boolean(config.demo);
  const proxy = $('cfgAllowProxy');
  if (proxy) proxy.checked = Boolean(config.allowZabbixProxy);
  // 官方界面入口的可达性跟着开关走 —— 关掉了就别给人点一个 404 的链接
  const official = $('openZabbixUi');
  if (official) {
    const on = Boolean(config.allowZabbixProxy);
    official.setAttribute('aria-disabled', on ? 'false' : 'true');
    official.setAttribute('title', on ? '在新窗口打开 Zabbix 官方 Web' : '官方界面入口已关闭，可在设置中打开');
  }
}

/**
 * 取提示的第一行（用于按钮旁的主提示位，位置有限放不下全文）。
 */
function firstLineOf(text) {
  const line = String(text || '').split('\n').map((v) => v.trim()).filter(Boolean)[0] || '';
  return line;
}

/**
 * 在地址框下方显示探测/连接结果。
 * @param {string} msg   主文案
 * @param {string} level '' | 'ok' | 'err' | 'warn' | 'busy'
 * @param {string} hint  次要说明（可选）
 */
function setConnProbe(msg, level, hint) {
  const box = $('cfgProbeHint');
  if (!box) return;
  box.className = 'conn-probe' + (level ? ' is-' + level : '');
  if (!msg) { box.innerHTML = ''; return; }
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // 提示可能多行（如「当前可用地址」另起一行），保留换行
  const escNl = (v) => esc(v).replace(/\n/g, '<br>');
  box.innerHTML = esc(msg) + (hint ? '<span class="conn-probe-hint">' + escNl(hint) + '</span>' : '');
}

/**
 * 从完整 API 端点反推「服务器地址」。
 *   http://host:8080/zabbix/api_jsonrpc.php → http://host:8080
 */
function serverAddressOf(zabbixUrl) {
  const raw = String(zabbixUrl || '').trim();
  if (!raw) return '';
  return raw.replace(/\/(api_jsonrpc\.php|zabbix)\/?$/i, '').replace(/\/+$/, '') || raw;
}

/* ==================== Zabbix 参数面板 ==================== */

const ZP_SCOPES = [
  { id: 'template', label: '模板（全局生效）', hint: '修改模板主项，所有继承该模板的主机都会跟随变化' },
  { id: 'group', label: '按主机组', hint: '修改该组下主机自己的监控项，不影响其它主机' },
  { id: 'host', label: '指定设备', hint: '只修改所选设备的监控项' }
];

/** 采集间隔/超时的作用域选择器 */
function zpScopeHtml() {
  const zp = state.zparams;
  const groups = state.meta.groups || [];
  const devices = state.devices || [];
  let extra = '';
  if (zp.scope === 'group') {
    extra = `
      <label class="field"><span>主机组（可多选）</span>
        <select id="zpGroups" class="select" multiple size="5">
          ${groups.map((g) => `<option value="${esc(g.id)}"${zp.selectedGroups.includes(String(g.id)) ? ' selected' : ''}>${esc(g.name)}（${g.count != null ? g.count + ' 台' : ''}）</option>`).join('')}
        </select>
      </label>`;
  } else if (zp.scope === 'host') {
    extra = `
      <label class="field"><span>设备（可多选）</span>
        <select id="zpHosts" class="select" multiple size="5">
          ${devices.map((d) => `<option value="${esc(d.id)}"${zp.selectedHosts.includes(String(d.id)) ? ' selected' : ''}>${esc(d.name || d.host)}</option>`).join('')}
        </select>
      </label>`;
  }
  return `
    <div class="form-grid">
      <label class="field"><span>调整范围</span>
        <select id="zpScope" class="select">
          ${ZP_SCOPES.map((s) => `<option value="${s.id}"${zp.scope === s.id ? ' selected' : ''}>${s.label}</option>`).join('')}
        </select>
      </label>
      ${extra}
    </div>
    <p class="zp-hint">${esc(ZP_SCOPES.find((s) => s.id === zp.scope).hint)}</p>`;
}

/** 采集间隔 tab */
function renderZpCollection() {
  const zp = state.zparams;
  const data = zp.collection;
  if (!data) return '<div class="zp-loading">正在加载采集间隔数据…</div>';
  const cat = data.categories.find((c) => c.id === zp.category) || data.categories[0];
  const presets = data.presets || [];
  const isTemplate = zp.scope === 'template';
  const stat = isTemplate ? cat.template : cat.host;
  const dist = (stat.dist || []).map((d) => `<span class="zp-chip">${esc(d.delay)} × ${d.count}</span>`).join('') || '<span class="zp-muted">无固定间隔项</span>';
  return `
    <div class="zp-form">
      ${zpScopeHtml()}
      <div class="form-grid">
        <label class="field"><span>监控项分类</span>
          <select id="zpCategory" class="select">
            ${data.categories.map((c) => `<option value="${c.id}"${c.id === zp.category ? ' selected' : ''}>${esc(c.title)}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span>${isTemplate ? '模板' : '主机'}当前间隔分布</span>
          <div class="zp-chips">${dist}</div>
        </label>
        <label class="field"><span>新的采集间隔</span>
          <select id="zpDelay" class="select">
            ${presets.map((p) => `<option value="${p}"${p === zp.delay ? ' selected' : ''}>${p}</option>`).join('')}
            ${presets.includes(zp.delay) ? '' : `<option value="${esc(zp.delay)}" selected>${esc(zp.delay)}</option>`}
          </select>
        </label>
      </div>
      <div class="form-actions">
        <button class="btn btn-ghost" id="zpPreview">预览影响范围</button>
        <button class="btn btn-primary" id="zpApplyDelay">应用采集间隔</button>
        <span class="save-hint" id="zpHint"></span>
      </div>
      <div class="zp-preview" id="zpPreviewBox"${zp.preview ? '' : ' hidden'}>
        ${zp.preview ? `
          <b>${esc(zp.preview.categoryTitle)}</b> · ${esc(ZP_SCOPES.find((s) => s.id === zp.preview.scope).label)} ·
          将影响 <b>${zp.preview.count}</b> 个监控项
          <div class="zp-chips">${zp.preview.distribution.map((d) => `<span class="zp-chip">${esc(d.delay)} × ${d.count}</span>`).join('')}</div>
        ` : ''}
      </div>
      <p class="zp-hint">
        调整模板会改变所有继承该模板主机的采集频率；调整主机则是给该主机的监控项单独设值。
        间隔越短采集越及时，但 Server 与网络负载越高。调度型（形如 <code>0;m0-59s3</code>）与宏型间隔不在此处批量修改。
      </p>
    </div>`;
}

/** 采集超时 tab */
function renderZpTimeouts() {
  const zp = state.zparams;
  const data = zp.timeouts;
  if (!data) return '<div class="zp-loading">正在加载超时数据…</div>';
  const cat = data.categories.find((c) => c.id === zp.category) || data.categories[0];
  const rows = data.categories.map((c) => `
    <tr${c.id === zp.category ? ' class="is-focus"' : ''}>
      <td>${esc(c.title)}</td>
      <td class="num">${c.total}</td>
      <td class="num">${c.empty}</td>
      <td>${(c.dist || []).map((d) => `<span class="zp-chip">${esc(d.timeout)} × ${d.count}</span>`).join('') || '<span class="zp-muted">未单独设置</span>'}</td>
    </tr>`).join('');
  return `
    <div class="zp-form">
      ${zpScopeHtml()}
      <div class="form-grid">
        <label class="field"><span>监控项分类</span>
          <select id="zpCategory" class="select">
            ${data.categories.map((c) => `<option value="${c.id}"${c.id === zp.category ? ' selected' : ''}>${esc(c.title)}</option>`).join('')}
          </select>
        </label>
        <label class="field"><span>新的采集超时</span>
          <select id="zpTimeout" class="select">
            ${['1s', '2s', '3s', '5s', '10s', '15s', '30s'].map((p) => `<option value="${p}"${p === zp.timeout ? ' selected' : ''}>${p}</option>`).join('')}
            ${['1s', '2s', '3s', '5s', '10s', '15s', '30s'].includes(zp.timeout) ? '' : `<option value="${esc(zp.timeout)}" selected>${esc(zp.timeout)}</option>`}
          </select>
        </label>
      </div>
      <div class="form-actions">
        <button class="btn btn-primary" id="zpApplyTimeout">应用采集超时</button>
        <span class="save-hint" id="zpHint"></span>
      </div>
      <div class="zp-table-wrap">
        <table class="zp-table">
          <thead><tr><th>分类</th><th class="num">监控项总数</th><th class="num">未单独设置</th><th>已设置的超时值分布</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="zp-hint">
        Zabbix 8.0 的采集超时已收敛到<b>监控项级</b>（主机与接口级字段已移除）。此处设置的超时只对所选范围内的监控项生效。
        网络质量较差、SNMP 响应慢的设备可以适当放宽到 10s 以上。
      </p>
    </div>`;
}

/** 告警阈值 tab */
function renderZpMacros() {
  const zp = state.zparams;
  const data = zp.macros;
  if (!data) return '<div class="zp-loading">正在加载告警阈值…</div>';
  const rows = data.macros.map((m) => {
    const vals = m.values.map((v) => `${v.value}（${v.count} 处）`).join('、');
    return `
      <tr>
        <td><code>${esc(m.macro)}</code><div class="zp-sub">${esc(m.description || '')}</div></td>
        <td><b>${esc(vals)}</b><div class="zp-sub">${m.scopeTotal} 个模板 / 主机在用</div></td>
        <td class="zp-edit">
          <input type="text" data-macro="${esc(m.macro)}" placeholder="新值" class="zp-input">
          <button class="btn btn-mini" data-macro-apply="${esc(m.macro)}">应用到全部</button>
        </td>
      </tr>`;
  }).join('');
  return `
    <div class="zp-form">
      <div class="form-grid">
        <label class="field full"><span>搜索宏名或当前值</span>
          <input type="text" id="zpMacroSearch" value="${esc(zp.macroKeyword)}" placeholder="例如 ICMP_LOSS、SZABBIX、SERVER.UTIL">
        </label>
      </div>
      <div class="zp-table-wrap">
        <table class="zp-table">
          <thead><tr><th>宏</th><th>当前值</th><th>修改</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="3" class="zp-muted">没有匹配的宏</td></tr>'}</tbody>
        </table>
      </div>
      <p class="zp-hint">
        Zabbix 8.0 的告警阈值统一用<b>用户宏</b>表达，并挂在模板 / 主机上。
        「应用到全部」会同时修改所有使用同名宏的模板与主机，因此这里只影响该宏本身，不会波及其它阈值。
      </p>
    </div>`;
}

/** 服务端参数 tab */

/**
 * 参数值的展示形态。
 *
 * Zabbix 的配置项有两类写法：
 *   - 纯秒数（Timeout、UnreachablePeriod…）—— 只能写数字，写 `10s` 会让 zabbix-server 启动失败
 *   - 其它（缓存大小、进程数…）—— 直接写数值或带单位的容量
 * 界面上要区分开，否则用户很容易按习惯写上单位后重启失败。
 */
function zpParamValueClass(p) {
  if (p.plainSeconds) return 'zp-unit-seconds';
  if (p.type === 'size') return 'zp-unit-size';
  return '';
}

/** 当前值的来源标签：当前 / 生效 / 默认 */
function zpParamStateText(p) {
  if (p.current != null) {
    return `<span class="zp-state-tag is-current">当前</span> <b>${esc(p.current)}</b>`;
  }
  if (p.effective != null) {
    return `<span class="zp-state-tag is-env">生效</span> <b>${esc(p.effective)}</b>` +
      (p.envVar ? `<span class="zp-sub">由环境变量 ${esc(p.envVar)} 控制</span>` : '');
  }
  if (p.envVar) {
    return `<span class="zp-state-tag is-env">环境变量</span> <b>${esc(p.envVar)}</b>`;
  }
  return `<span class="zp-state-tag is-default">默认</span> <b>${esc(String(p.def))}</b>`;
}

/** 参数输入控件：按类型给合适的控件 */
function zpParamInput(p, current) {
  if (p.type === 'enum') {
    return `<select class="select zp-input" data-param="${esc(p.key)}" data-type="enum">` +
      (p.options || []).map((o) => `<option value="${esc(o)}"${String(current) === o ? ' selected' : ''}>${esc(o)}</option>`).join('') +
      `</select>`;
  }
  if (p.type === 'size') {
    const m = /^([0-9.]+)\s*([KMG]?)$/i.exec(String(current || ''));
    const num = m ? m[1] : '';
    const unit = m ? (m[2] || 'M').toUpperCase() : 'M';
    return `<span class="zp-input-group">
      <input type="number" class="zp-input zp-num" data-param="${esc(p.key)}" data-type="size" value="${esc(num)}" min="0" step="1" inputmode="numeric">
      <select class="select zp-unit" data-param-unit="${esc(p.key)}" aria-label="单位">
        ${['M', 'G', 'K'].map((u) => `<option value="${u}"${u === unit ? ' selected' : ''}>${u}</option>`).join('')}
      </select>
    </span>`;
  }
  // 整数 / 纯秒数
  const isSeconds = !!p.plainSeconds;
  return `<span class="zp-input-group">
    <input type="number" class="zp-input zp-num" data-param="${esc(p.key)}" data-type="${isSeconds ? 'seconds' : 'int'}" value="${esc(current)}"
      min="${p.min}" max="${p.max}" step="1" inputmode="numeric"
      aria-label="${esc(p.title)}">
    ${isSeconds ? '<span class="zp-unit">秒</span>' : ''}
  </span>`;
}

function renderZpServer() {
  const zp = state.zparams;
  const data = zp.server;
  if (!data) return '<div class="zp-loading">正在加载服务端参数…</div>';
  if (!data.available) {
    return `
      <div class="zp-note zp-note-warn">
        <b>服务端参数暂不可用</b>
        <div>平台未挂载 Zabbix Server 的配置目录（当前查找路径：<code>${esc(data.dir || '')}</code>）。
        请在 compose 中为「简控」与「Zabbix Server」挂载同一个配置卷后再使用本功能。</div>
      </div>`;
  }
  const pending = (data.pending && data.pending.keys) || [];
  const opsOk = data.ops && data.ops.configured;
  const collapsed = zp.serverCollapsed || {};

  const groups = data.groups.map((g) => {
    const isOpen = !collapsed[g.id];
    const changedCount = g.params.filter((p) => p.changed).length;
    return `
    <details class="zp-group"${isOpen ? ' open' : ''} data-group="${esc(g.id)}">
      <summary class="zp-group-head">
        <b>${esc(g.title)}</b>
        <span class="zp-sub">${esc(g.desc)}</span>
        <span class="zp-group-count">${g.params.length} 项${changedCount ? ` · <b class="zp-changed-count">${changedCount} 项待重启</b>` : ''}</span>
      </summary>
      <div class="zp-params">
        ${g.params.map((p) => {
          const edited = zp.serverEdits[p.key] !== undefined ? zp.serverEdits[p.key] : '';
          const current = edited !== '' ? edited : (p.current != null ? p.current : '');
          const placeholder = p.current != null ? p.current : (p.envVar ? `环境变量 ${p.envVar}` : String(p.def));
          return `
            <div class="zp-param${p.changed ? ' is-changed' : ''}" data-param-row="${esc(p.key)}">
              <div class="zp-param-main">
                <label class="zp-param-label" for="zpParam_${esc(p.key)}">${esc(p.title)}</label>
                <code class="zp-param-key">${esc(p.key)}</code>
                ${p.hint ? `<div class="zp-sub">${esc(p.hint)}</div>` : ''}
                ${p.plainSeconds ? '<div class="zp-sub zp-warn-text">该参数只接受纯秒数，不能带 s/m/h 单位</div>' : ''}
              </div>
              <div class="zp-param-input">
                ${zpParamInput(p, current)}
                <div class="zp-param-state">${zpParamStateText(p)}
                  ${p.changed ? '<span class="zp-badge">待重启</span>' : ''}</div>
                <div class="zp-param-error" data-param-error="${esc(p.key)}" hidden></div>
              </div>
              <div class="zp-param-actions">
                <button class="btn btn-mini" data-param-save="${esc(p.key)}" title="只保存这一项">保存此项</button>
                <button class="btn btn-mini" data-param-reset="${esc(p.key)}" title="恢复为环境变量控制">恢复默认</button>
              </div>
            </div>`;
        }).join('')}
      </div>
    </details>`;
  }).join('');

  return `
    <div class="zp-form">
      ${pending.length ? `
        <div class="zp-note zp-note-warn">
          <b>有 ${pending.length} 项参数待重启生效</b>
          <div>已改动的参数：<code>${pending.map(esc).join('</code>、<code>')}</code>。修改已写入配置文件，但需要重启 Zabbix Server 才会加载。</div>
          <div class="form-actions">
            <button class="btn btn-primary" id="zpRestart">重启 Zabbix Server</button>
            <span class="save-hint" id="zpHint"></span>
          </div>
          ${opsOk ? '' : `<div class="zp-sub">未配置自动重启通道，可在部署机执行：<code>${esc((data.ops && data.ops.manual) || 'cd ~/jiankong-deploy/deploy && docker compose restart zabbix-server')}</code></div>`}
        </div>` : `
        <div class="zp-note">
          <b>当前配置与运行中一致</b>
          <div>服务端启动参数保存在 Zabbix Server 的配置文件里，修改后需重启 Zabbix Server 才会生效。</div>
        </div>`}
      ${groups}
      <div class="form-actions zp-save-bar">
        <button class="btn btn-primary" id="zpSaveServer">保存服务端参数</button>
        <button class="btn btn-ghost" id="zpResetEdits">放弃未保存的改动</button>
        <span class="save-hint" id="zpHint"></span>
      </div>
      <p class="zp-hint">
        修改的是 <code>/etc/zabbix/zabbix_server_*.conf</code> 中的配置项，只影响 Zabbix Server 自身的运行
        （进程数、缓存、超时、清理周期），与监控项的采集间隔是两回事。
        标有「只接受纯秒数」的参数请直接填数字 —— 写成 <code>10s</code> 会让 Zabbix Server 启动失败。
      </p>
    </div>`;
}

function renderZpParams() {
  const zp = state.zparams;
  const body = $('zparamsBody');
  if (!body) return;
  if (zp.loading) {
    body.innerHTML = '<div class="zp-loading">正在加载…</div>';
    return;
  }
  const renderers = {
    collection: renderZpCollection,
    timeouts: renderZpTimeouts,
    macros: renderZpMacros,
    server: renderZpServer
  };
  body.innerHTML = (renderers[zp.tab] || renderZpCollection)();
  bindZpEvents();
}

/** 按当前 tab 懒加载数据 */
async function loadZpParams(force) {
  const zp = state.zparams;
  zp.loading = true;
  renderZpParams();
  try {
    if (zp.tab === 'collection') {
      if (force || !zp.collection) zp.collection = await api('/api/zabbix-params/collection');
    } else if (zp.tab === 'timeouts') {
      if (force || !zp.timeouts) zp.timeouts = await api('/api/zabbix-params/timeouts');
    } else if (zp.tab === 'macros') {
      zp.macros = await api('/api/zabbix-params/macros?keyword=' + encodeURIComponent(zp.macroKeyword));
    } else if (zp.tab === 'server') {
      if (force || !zp.server) zp.server = await api('/api/zabbix-params/server');
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    zp.loading = false;
    renderZpParams();
  }
}

/** 组装采集间隔/超时的请求体 */
function zpScopePayload() {
  const zp = state.zparams;
  const body = { scope: zp.scope, category: zp.category };
  if (zp.scope === 'group') body.groupids = zp.selectedGroups;
  if (zp.scope === 'host') body.hostids = zp.selectedHosts;
  return body;
}

/**
 * 服务端参数的前端校验。
 *
 * 与后端 lib/server-conf.js 的 normalizeParam 保持同一套规则，
 * 前端先拦一道给出即时反馈，后端再兜一道防止绕过界面写入非法值。
 *
 * 返回空字符串表示通过，否则返回中文错误说明。
 */
function zpValidateParam(p, raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (text === '') return `${p.title} 不能为空`;
  if (p.type === 'enum') {
    if (!(p.options || []).includes(text)) return `${p.title} 只能是：${(p.options || []).join(' / ')}`;
    return '';
  }
  if (p.type === 'size') {
    const m = /^([0-9]+(?:\.[0-9]+)?)\s*([KMG])?$/i.exec(text);
    if (!m) return `${p.title} 的格式不对，例如 128M、2G`;
    const units = { K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024 };
    const bytes = Math.round(Number(m[1]) * units[(m[2] || 'M').toUpperCase()]);
    const minBytes = p.min * 1024 * 1024;
    const maxBytes = p.max * 1024 * 1024;
    if (bytes < minBytes || bytes > maxBytes) return `${p.title} 需在 ${p.min}M 到 ${p.max}M 之间`;
    return '';
  }
  if (p.plainSeconds) {
    if (/[a-z]/i.test(text)) return `${p.title} 只能填纯秒数（不能带 s/m/h 单位），例如填 10 表示 10 秒`;
    if (!/^\d+$/.test(text)) return `${p.title} 必须是整数秒`;
    const num = Number(text);
    if (num < p.min || num > p.max) return `${p.title} 需在 ${p.min} 到 ${p.max} 秒之间`;
    return '';
  }
  if (!/^\d+$/.test(text)) return `${p.title} 必须是整数`;
  const num = Number(text);
  if (num < p.min || num > p.max) return `${p.title} 需在 ${p.min} 到 ${p.max} 之间`;
  return '';
}

/** 把输入框的原始值拼成后端期望的最终值（容量类要带单位） */
function zpParamSubmitValue(p, input) {
  if (!input) return '';
  const raw = input.value.trim();
  if (p.type === 'size') {
    const unitSel = document.querySelector(`[data-param-unit="${CSS.escape(p.key)}"]`);
    const unit = unitSel ? unitSel.value : 'M';
    return raw === '' ? '' : `${raw}${unit}`;
  }
  return raw;
}

/** 在参数行下方显示/清除错误提示 */
function zpShowParamError(key, message) {
  const box = document.querySelector(`[data-param-error="${CSS.escape(key)}"]`);
  const row = document.querySelector(`[data-param-row="${CSS.escape(key)}"]`);
  if (box) {
    box.textContent = message || '';
    box.hidden = !message;
  }
  if (row) row.classList.toggle('is-invalid', !!message);
}

/** 校验当前所有已改动的参数，返回 { key: 错误说明 } */
function zpValidateAll(params) {
  const errors = {};
  for (const p of params) {
    const input = document.querySelector(`[data-param="${CSS.escape(p.key)}"]`);
    if (!input) continue;
    const raw = input.value.trim();
    // 没改动的项不校验，避免历史遗留的非法值挡住保存
    if (zp.serverEdits[p.key] === undefined && raw === String(p.current != null ? p.current : '')) continue;
    const message = zpValidateParam(p, raw);
    if (message) errors[p.key] = message;
    zpShowParamError(p.key, message);
  }
  return errors;
}

/** 面板内事件绑定（每次渲染后重新绑定） */
function bindZpEvents() {
  const zp = state.zparams;
  const hint = $('zpHint');
  const setHint = (text, isError) => { if (hint) { hint.textContent = text; hint.className = isError ? 'save-hint error' : 'save-hint'; } };

  const scope = $('zpScope');
  if (scope) scope.addEventListener('change', () => {
    zp.scope = scope.value;
    zp.preview = null;
    renderZpParams();
  });

  const category = $('zpCategory');
  if (category) category.addEventListener('change', () => {
    zp.category = category.value;
    zp.preview = null;
    renderZpParams();
  });

  const groups = $('zpGroups');
  if (groups) groups.addEventListener('change', () => {
    zp.selectedGroups = Array.from(groups.selectedOptions).map((o) => o.value);
  });

  const hosts = $('zpHosts');
  if (hosts) hosts.addEventListener('change', () => {
    zp.selectedHosts = Array.from(hosts.selectedOptions).map((o) => o.value);
  });

  const delay = $('zpDelay');
  if (delay) delay.addEventListener('change', () => { zp.delay = delay.value; zp.preview = null; });

  const timeout = $('zpTimeout');
  if (timeout) timeout.addEventListener('change', () => { zp.timeout = timeout.value; });

  const preview = $('zpPreview');
  if (preview) preview.addEventListener('click', async () => {
    setHint('正在统计…');
    try {
      zp.preview = await postJson('/api/zabbix-params/collection', { ...zpScopePayload(), preview: true });
      setHint('');
      renderZpParams();
    } catch (err) { setHint(err.message, true); }
  });

  const applyDelay = $('zpApplyDelay');
  if (applyDelay) applyDelay.addEventListener('click', async () => {
    setHint('正在应用…');
    try {
      const result = await postJson('/api/zabbix-params/collection', { ...zpScopePayload(), delay: zp.delay });
      setHint(`已更新 ${result.ok} 项${result.fail ? `，失败 ${result.fail} 项` : ''}${result.skipped ? `，跳过自定义间隔 ${result.skipped} 项` : ''}`);
      toast(`采集间隔已更新为 ${result.delay}（${result.ok} 项）`);
      zp.collection = null;
      zp.preview = null;
      await loadZpParams(true);
    } catch (err) { setHint(err.message, true); }
  });

  const applyTimeout = $('zpApplyTimeout');
  if (applyTimeout) applyTimeout.addEventListener('click', async () => {
    setHint('正在应用…');
    try {
      const result = await postJson('/api/zabbix-params/timeouts', { ...zpScopePayload(), timeout: zp.timeout });
      setHint(`已更新 ${result.ok} 项${result.fail ? `，失败 ${result.fail} 项` : ''}`);
      toast(`采集超时已更新为 ${result.timeout}（${result.ok} 项）`);
      zp.timeouts = null;
      await loadZpParams(true);
    } catch (err) { setHint(err.message, true); }
  });

  const search = $('zpMacroSearch');
  if (search) {
    let timer = null;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        zp.macroKeyword = search.value.trim();
        loadZpParams(true);
      }, 350);
    });
  }

  document.querySelectorAll('[data-macro-apply]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const macro = btn.getAttribute('data-macro-apply');
      const input = document.querySelector(`[data-macro="${CSS.escape(macro)}"]`);
      const value = input ? input.value.trim() : '';
      if (!value) return toast('请先填写新的宏值', true);
      const ok = await confirmDialog('修改告警阈值', `将把 ${macro} 在所有模板 / 主机上的取值统一改为「${value}」，是否继续？`, '确认修改');
      if (!ok) return;
      try {
        const result = await postJson('/api/zabbix-params/macros', { macro, value, scope: 'all' });
        toast(`${macro} 已更新 ${result.ok} 处`);
        await loadZpParams(true);
      } catch (err) { toast(err.message, true); }
    });
  });

  // 参数输入：实时校验 + 记录改动
  const paramMeta = new Map();
  if (zp.server && zp.server.available) {
    for (const g of zp.server.groups) for (const p of g.params) paramMeta.set(p.key, p);
  }
  document.querySelectorAll('[data-param]').forEach((input) => {
    const key = input.getAttribute('data-param');
    const p = paramMeta.get(key);
    const onEdit = () => {
      zp.serverEdits[key] = input.value;
      if (p) zpShowParamError(key, zpValidateParam(p, input.value));
      const row = document.querySelector(`[data-param-row="${CSS.escape(key)}"]`);
      if (row) row.classList.toggle('is-dirty', input.value !== (p && p.current != null ? p.current : ''));
    };
    input.addEventListener('input', onEdit);
    input.addEventListener('change', onEdit);
    // 回车即保存该行 —— 改一个参数不用滚到页面底部点「保存」
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (p) {
        const message = zpValidateParam(p, input.value);
        zpShowParamError(key, message);
        if (message) return toast(message, true);
      }
      zpSaveServerParam(key);
    });
  });

  // 容量类参数的单位下拉：改单位同样算一次改动
  document.querySelectorAll('[data-param-unit]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const key = sel.getAttribute('data-param-unit');
      const input = document.querySelector(`[data-param="${CSS.escape(key)}"]`);
      if (!input) return;
      zp.serverEdits[key] = input.value;
      const row = document.querySelector(`[data-param-row="${CSS.escape(key)}"]`);
      if (row) row.classList.add('is-dirty');
    });
  });

  // 分组折叠状态
  document.querySelectorAll('[data-group]').forEach((box) => {
    box.addEventListener('toggle', () => {
      const id = box.getAttribute('data-group');
      zp.serverCollapsed = zp.serverCollapsed || {};
      zp.serverCollapsed[id] = !box.open;
    });
  });

  // 逐项保存
  document.querySelectorAll('[data-param-save]').forEach((btn) => {
    btn.addEventListener('click', () => zpSaveServerParam(btn.getAttribute('data-param-save')));
  });

  document.querySelectorAll('[data-param-reset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-param-reset');
      try {
        await postJson('/api/zabbix-params/server', { reset: key });
        delete zp.serverEdits[key];
        toast('已恢复为环境变量控制，重启后生效');
        await loadZpParams(true);
      } catch (err) { toast(err.message, true); }
    });
  });

  const saveServer = $('zpSaveServer');
  if (saveServer) saveServer.addEventListener('click', async () => {
    const all = [];
    if (zp.server && zp.server.available) {
      for (const g of zp.server.groups) for (const p of g.params) all.push(p);
    }
    // 先整体校验，有错就逐条标出来，不发请求
    const errors = zpValidateAll(all);
    if (Object.keys(errors).length) {
      const first = Object.values(errors)[0];
      setHint(`有 ${Object.keys(errors).length} 项填写有误：${first}`, true);
      toast(first, true);
      const firstKey = Object.keys(errors)[0];
      const bad = document.querySelector(`[data-param="${CSS.escape(firstKey)}"]`);
      if (bad && bad.focus) bad.focus();
      return;
    }
    const params = {};
    document.querySelectorAll('[data-param]').forEach((input) => {
      const key = input.getAttribute('data-param');
      const p = all.find((x) => x.key === key);
      params[key] = p ? zpParamSubmitValue(p, input) : input.value;
    });
    const keys = Object.keys(params);
    if (!keys.length) return toast('没有需要保存的改动', true);
    setHint('正在保存…');
    try {
      const result = await postJson('/api/zabbix-params/server', { params });
      if (!result.changed || !result.changed.length) {
        setHint('配置没有变化');
        toast('配置没有变化');
      } else {
        const names = result.changed.map((c) => c.key).join('、');
        setHint(`已写入 ${result.changed.length} 项（${names}），重启 Zabbix Server 后生效`);
        toast(`已保存 ${result.changed.length} 项参数，请重启 Zabbix Server 使其生效`);
      }
      zp.serverEdits = {};
      await loadZpParams(true);
    } catch (err) { setHint(err.message, true); }
  });

  // 放弃未保存的改动
  const resetEdits = $('zpResetEdits');
  if (resetEdits) resetEdits.addEventListener('click', async () => {
    if (!Object.keys(zp.serverEdits || {}).length) return toast('没有未保存的改动');
    zp.serverEdits = {};
    await loadZpParams(true);
    toast('已放弃未保存的改动');
  });

  const restart = $('zpRestart');
  if (restart) restart.addEventListener('click', async () => {
    const ok = await confirmDialog('重启 Zabbix Server', '重启期间 Zabbix 将短暂停止采集与告警计算，通常 10 秒内恢复。是否继续？', '确认重启');
    if (!ok) return;
    setHint('正在重启…');
    try {
      const result = await postJson('/api/zabbix-params/server/restart', {});
      if (result.ok) {
        setHint('重启完成，新参数已生效');
        toast('Zabbix Server 已重启');
        await loadZpParams(true);
      } else {
        setHint(result.error || '重启失败', true);
        toast(result.error || '重启失败', true);
      }
    } catch (err) { setHint(err.message, true); }
  });
}

/**
 * 保存单个服务端参数（回车或点「保存此项」时调用）。
 * 校验不通过就地标错，不发请求。
 */
async function zpSaveServerParam(key) {
  const zp = state.zparams;
  const hint = $('zpHint');
  const setHint = (text, isError) => { if (hint) { hint.textContent = text; hint.className = isError ? 'save-hint error' : 'save-hint'; } };
  const p = (zp.server && zp.server.groups || []).flatMap((g) => g.params).find((x) => x.key === key);
  const input = document.querySelector(`[data-param="${CSS.escape(key)}"]`);
  if (!p || !input) return;
  const message = zpValidateParam(p, input.value);
  zpShowParamError(key, message);
  if (message) {
    setHint(message, true);
    return toast(message, true);
  }
  const value = zpParamSubmitValue(p, input);
  setHint('正在保存…');
  try {
    const result = await postJson('/api/zabbix-params/server', { params: { [key]: value } });
    if (!result.changed || !result.changed.length) {
      setHint('配置没有变化');
      toast('配置没有变化');
    } else {
      setHint(`${p.title} 已写入，重启 Zabbix Server 后生效`);
      toast(`${p.title} 已保存，请重启 Zabbix Server 使其生效`);
    }
    delete zp.serverEdits[key];
    await loadZpParams(true);
  } catch (err) { setHint(err.message, true); }
}

/** tab 切换 */
function bindZpTabs() {
  const tabs = $('zparamsTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-tab]');
    if (!btn) return;
    state.zparams.tab = btn.getAttribute('data-tab');
    tabs.querySelectorAll('.zparams-tab').forEach((b) => b.classList.toggle('is-active', b === btn));
    loadZpParams(false);
  });
}

async function loadAll(showError) {
  if (showError) setError('');
  state.lastFallback = null;
  try {
    const [overview, devices, alerts] = await Promise.all([
      api(`/api/overview?recent=${requiredAlertLimit()}`), api('/api/hosts'), api('/api/alerts')
    ]);
    state.overview = overview;
    state.devices = devices;
    state.alerts = alerts;
    await loadModuleItems();
    await loadModuleMetrics();
    renderDash();
    renderDevices();
    renderAlertHostOptions();
    renderAlerts();
    $('updateTime').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setError(state.lastFallback);
    renderSettingsStatus();
  } catch (err) {
    setError(err.message + (err.hint ? ' ' + err.hint : ''));
    renderDash();
    renderSettingsStatus();
  }
}

async function runAcknowledge(ids) {
  if (!ids.length) return toast('请先选择告警', true);
  try {
    const result = await postJson('/api/alerts/acknowledge', { eventids: ids, message: '平台一键确认' });
    const count = result && result.eventids ? result.eventids.length : ids.length;
    ids.forEach((id) => state.selectedAlerts.delete(id));
    toast(`已确认 ${count} 条告警`);
    await loadAll(false);
  } catch (err) {
    toast(err.message, true);
  }
}

async function runChangeSeverity(ids, severity) {
  if (!ids.length) return toast('请先选择告警', true);
  try {
    const result = await postJson('/api/alerts/severity', { eventids: ids, severity: Number(severity), message: '平台调整告警等级' });
    const count = result && result.eventids ? result.eventids.length : ids.length;
    toast(`已调整 ${count} 条告警等级`);
    await loadAll(false);
  } catch (err) {
    toast(err.message, true);
  }
}

/** 各采集方式的默认端口 */
const MODE_PORTS = { snmp: '161', agent: '10050', ipmi: '623', jmx: '12345' };

/**
 * 按采集方式联动表单显隐与端口。
 *
 * @param {boolean} syncPort 是否把端口重置为该采集方式的默认值。
 *   只有用户**主动切换**采集方式时才重置；
 *   打开编辑弹窗时不能重置 —— 那会把设备实际的端口覆盖成默认值，
 *   而端口正是「以实际为准」要保留的东西之一。
 */
function syncDeviceMode(syncPort) {
  const mode = $('devMode').value;
  const snmp = mode === 'snmp';
  const v3 = snmp && $('devSnmpVersion').value === '3';
  $('snmpVersionField').hidden = !snmp;
  $('communityField').hidden = !snmp || v3;
  $('v3Fields').hidden = !v3;
  if (syncPort) $('devPort').value = MODE_PORTS[mode] || '';
}

function fillMetaOptions(meta) {
  const group = $('devGroup');
  const keepGroup = group.value;
  group.innerHTML = '<option value="">自动创建（按设备类型）</option>' +
    meta.groups.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  group.value = keepGroup;
  const template = $('devTemplate');
  const keepTemplates = Array.from(template.selectedOptions || []).map((o) => o.value);
  template.innerHTML = meta.templates.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  if (keepTemplates.length) {
    Array.from(template.options).forEach((o) => { o.selected = keepTemplates.includes(o.value); });
  }
}

/**
 * 编辑设备弹窗里的「参数来源」标注。
 *
 * 【必须提示的原因】
 * 这些设备的 Zabbix 接口类型是 SNMP（弹窗「采集方式」回填的就是 SNMP），
 * 但它们的 CPU / 内存是用 SSH / Telnet 命令行采集的 ——
 * 设备侧不提供对应 SNMP MIB（华三用私有 MIB、锐捷私有 OID 在这些机型上查不到）。
 * 不提示的话，看到「采集方式 SNMP」会以为 CPU/内存也是 SNMP 采的。
 *
 * 只在确有命令行通道时显示；其它设备的弹窗保持原样。
 */
function renderDeviceCliSourceNotice(device) {
  const box = $('devCliSourceNotice');
  if (!box) return;
  const cli = device && device.cliSource;
  if (!cli) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const channel = esc(cli.channelLabel || '');
  const via = esc(cli.viaLabel || '');
  const metrics = cli.metricLabel ? esc(cli.metricLabel) : 'CPU / 内存';
  const tagClass = cli.channel === 'telnet' ? 'tag-cli-telnet' : 'tag-cli-ssh';
  box.hidden = false;
  box.innerHTML = `
    <div class="cli-source-title"><span class="tag ${tagClass}">${channel}</span>参数来源：${metrics} 由 ${channel} 命令行采集</div>
    <div class="cli-source-detail">采集通道：${via}。设备侧不提供对应的 SNMP MIB，因此 CPU / 内存等参数走命令行通道获取；上方「采集方式」仅为 SNMP 接口通道（用于接口与设备基础信息），两者不是同一回事。</div>`;
}

/** 打开设备弹窗；传入 device 则进入编辑模式并回填现有配置 */
async function openDeviceModal(device) {
  state.editingDeviceId = device ? device.id : null;
  const editing = Boolean(device);
  $('deviceModalTitle').textContent = editing ? '编辑设备' : '添加设备到 Zabbix';
  $('submitDevice').textContent = editing ? '保存修改' : '添加到 Zabbix';
  $('devHost').disabled = editing;  // 主机名是唯一标识，不允许编辑
  // 先清空/回填基础字段
  $('devName').value = device ? device.name : '';
  $('devHost').value = device ? (device.host || device.name) : '';
  $('devIp').value = device ? device.ip : '';
  $('devType').value = device ? device.type : 'network';
  // 采集方式按 Zabbix 实际接口类型回填（IPMI / JMX 不再被当成 agent）
  $('devMode').value = device && device.mode ? device.mode : 'snmp';
  // 端口回填设备实际值，不被默认端口覆盖
  $('devPort').value = device && device.port ? device.port : MODE_PORTS[$('devMode').value] || '161';
  $('devDescription').value = device ? (device.description || '') : '';
  // SNMP 版本回填实际值
  $('devSnmpVersion').value = device && device.snmpVersion ? String(device.snmpVersion) : '2';
  // 新增设备默认走 SNMP；探测失败后才提示改用 CLI 登录采集
  state.newDeviceCli = false;
  $('snmpProbeResult').hidden = true;
  $('snmpProbeResult').innerHTML = '';
  $('cliCollectFields').hidden = true;
  $('cliProto').value = 'ssh';
  $('cliPort').value = '22';
  $('cliUser').value = '';
  $('cliPass').value = '';
  $('testSnmpBtn').disabled = false;
  $('testSnmpBtn').textContent = '检测 SNMP 采集';
  syncDeviceMode(false);
  // 参数来源标注：这批设备的 CPU/内存是走 SSH/Telnet 命令行采的，
  // 编辑弹窗里「采集方式」显示的 SNMP 只是接口通道，必须提示清楚两者不是一回事
  renderDeviceCliSourceNotice(device);

  $('deviceModal').hidden = false;
  try {
    state.meta = await api('/api/meta');
    fillMetaOptions(state.meta);
    if (device) {
      // 按名称反查分组 / 模板 ID（列表接口只返回名称）
      const group = state.meta.groups.find((g) => g.name === device.group);
      if (group) $('devGroup').value = group.id;
      const templateIds = (device.templates || [])
        .map((name) => state.meta.templates.find((t) => t.name === name))
        .filter(Boolean)
        .map((t) => String(t.id));
      Array.from($('devTemplate').options).forEach((o) => { o.selected = templateIds.includes(o.value); });
    }
  } catch (err) {
    toast(err.message, true);
  }
  $('modalNote').textContent = state.config && state.config.demo
    ? '当前为演示模式，提交不会真正写入 Zabbix。请先在设置页连接 Zabbix。'
    : editing
      ? '修改将调用 Zabbix API 更新主机：显示名称、IP/端口、主机组、关联模板与设备类型。主机名不可变更。'
      : '提交后会调用 Zabbix API 创建主机；创建成功即可在该主机上关联模板与告警规则。';
}

function closeDeviceModal() {
  $('deviceModal').hidden = true;
  state.editingDeviceId = null;
}

/** 新增设备：先探测 SNMP 是否可用，失败时给出 CLI 登录采集入口 */
async function probeNewDeviceSnmp() {
  const resultBox = $('snmpProbeResult');
  const btn = $('testSnmpBtn');
  const ip = String($('devIp').value || '').trim();
  if (!ip) { toast('请先填写设备 IP 地址', true); return; }
  resultBox.hidden = false;
  resultBox.innerHTML = '<div class="probe-loading">正在通过 SNMP 读取设备 sysName / sysDescr / 接口数…</div>';
  btn.disabled = true;
  btn.textContent = '检测中…';
  try {
    const result = await postJson('/api/hosts/snmp-probe', {
      ip,
      port: $('devPort').value.trim(),
      snmpVersion: $('devSnmpVersion').value,
      community: $('devCommunity').value.trim(),
      securityName: $('devSecurityName').value.trim(),
      securityLevel: $('devSecurityLevel').value,
      authProtocol: $('devAuthProtocol').value,
      authPassphrase: $('devAuthPass').value,
      privProtocol: $('devPrivProtocol').value,
      privPassphrase: $('devPrivPass').value
    });
    if (result.ok) {
      state.newDeviceCli = false;
      $('cliCollectFields').hidden = true;
      const bits = [];
      if (result.sysName) bits.push(`系统名 <b>${esc(result.sysName)}</b>`);
      if (result.interfaces) bits.push(`<b>${esc(result.interfaces)}</b> 个接口`);
      if (result.uptime) bits.push(`运行时间 <b>${esc(result.uptime)}</b>`);
      resultBox.innerHTML = `<div class="probe-ok">SNMP 采集正常${bits.length ? ' · ' + bits.join(' · ') : ''}</div>`
        + (result.sysDescr ? `<div class="probe-desc">${esc(result.sysDescr.slice(0, 220))}</div>` : '');
    } else {
      resultBox.innerHTML = `<div class="probe-fail">${esc(result.error || 'SNMP 未获取到数据')}</div>
        <div class="probe-hint">${esc(result.hint || '可改用 CLI 登录采集：选择 SSH 或 Telnet 并填写登录凭据。')}</div>
        <button class="btn btn-primary probe-cli-btn" id="useCliCollectBtn" type="button">改用 CLI 登录采集</button>`;
    }
  } catch (err) {
    resultBox.innerHTML = `<div class="probe-fail">SNMP 探测失败：${esc(err.message)}</div>
      <div class="probe-hint">可改用 CLI 登录采集：选择 SSH 或 Telnet 并填写登录凭据。</div>
      <button class="btn btn-primary probe-cli-btn" id="useCliCollectBtn" type="button">改用 CLI 登录采集</button>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '检测 SNMP 采集';
  }
}

/** 切换到 CLI 登录采集模式（创建后写入 Zabbix CLI 宏并关联 CLI 模板） */
function enableCliCollect() {
  state.newDeviceCli = true;
  $('cliCollectFields').hidden = false;
  const proto = $('cliProto').value || 'ssh';
  if (!$('cliPort').value || $('cliPort').value === '22' || $('cliPort').value === '23') {
    $('cliPort').value = proto === 'telnet' ? '23' : '22';
  }
  if (typeof $('cliUser').focus === 'function') $('cliUser').focus();
}

async function submitDevice() {
  const mode = $('devMode').value;
  const payload = {
    name: $('devName').value.trim(),
    host: $('devHost').value.trim(),
    ip: $('devIp').value.trim(),
    type: $('devType').value,
    mode,
    port: $('devPort').value.trim(),
    snmpVersion: $('devSnmpVersion').value,
    community: $('devCommunity').value.trim(),
    securityName: $('devSecurityName').value.trim(),
    securityLevel: $('devSecurityLevel').value,
    authProtocol: $('devAuthProtocol').value,
    authPassphrase: $('devAuthPass').value,
    privProtocol: $('devPrivProtocol').value,
    privPassphrase: $('devPrivPass').value,
    groupIds: $('devGroup').value ? [$('devGroup').value] : [],
    templateIds: Array.from($('devTemplate').selectedOptions || []).map((o) => o.value).filter(Boolean),
    description: $('devDescription').value.trim()
  };
  if (state.newDeviceCli) {
    const cliUser = $('cliUser').value.trim();
    const cliPass = $('cliPass').value;
    if (!cliUser || !cliPass) {
      toast('使用 CLI 登录采集时，请填写登录用户名与口令', true);
      return;
    }
    const proto = $('cliProto').value === 'telnet' ? 'telnet' : 'ssh';
    payload.macros = [
      { macro: '{$CLI.HOST}', value: payload.ip },
      { macro: '{$CLI.PORT}', value: $('cliPort').value.trim() || (proto === 'telnet' ? '23' : '22') },
      { macro: '{$CLI.USER}', value: cliUser },
      { macro: '{$CLI.PASS}', value: cliPass },
      { macro: '{$CLI.PROTO}', value: proto }
    ];
    const tplName = proto === 'telnet' ? 'CLI 参数采集（Telnet）' : 'CLI 参数采集（SSH）';
    const tpl = (state.meta.templates || []).find((t) => t.name === tplName);
    if (tpl && !payload.templateIds.includes(String(tpl.id))) payload.templateIds.push(String(tpl.id));
  }
  const editing = Boolean(state.editingDeviceId);
  if (editing) payload.hostid = state.editingDeviceId;
  const button = $('submitDevice');
  button.disabled = true;
  button.textContent = editing ? '正在保存…' : '正在创建…';
  try {
    const result = editing
      ? await postJson('/api/hosts/update', payload)
      : await postJson('/api/hosts/create', payload);
    closeDeviceModal();
    toast(editing ? `设备 ${result.name} 已更新` : `设备 ${result.name} 已添加到 Zabbix`);
    await loadAll(true);
  } catch (err) {
    toast(err.message, true);
  } finally {
    button.disabled = false;
    button.textContent = editing ? '保存修改' : '添加到 Zabbix';
  }
}

/* ---------- 通用确认弹窗 ---------- */
function confirmDialog(title, text, okText) {
  return new Promise((resolve) => {
    $('confirmTitle').textContent = title;
    $('confirmText').textContent = text;
    $('okConfirmModal').textContent = okText || '确定';
    $('confirmModal').hidden = false;
    const finish = (value) => {
      $('confirmModal').hidden = true;
      $('okConfirmModal').removeEventListener('click', onOk);
      $('cancelConfirmModal').removeEventListener('click', onCancel);
      $('closeConfirmModal').removeEventListener('click', onCancel);
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    $('okConfirmModal').addEventListener('click', onOk);
    $('cancelConfirmModal').addEventListener('click', onCancel);
    $('closeConfirmModal').addEventListener('click', onCancel);
  });
}

function downloadUrl(url) {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/* ---------- 删除设备 ---------- */
async function deleteDevices(ids) {
  const list = Array.from(ids);
  if (!list.length) return toast('请先选择要删除的设备', true);
  const names = list.map((id) => {
    const device = state.devices.find((item) => item.id === id);
    return device ? device.name : id;
  });
  const preview = names.slice(0, 8).join('、') + (names.length > 8 ? ` 等 ${names.length} 台` : '');
  const ok = await confirmDialog(
    '删除设备',
    `即将从 Zabbix 删除 ${names.length} 台设备：\n${preview}\n\n该设备的监控项、触发器与历史告警关联会一并移除，且不可恢复。`,
    '确认删除'
  );
  if (!ok) return;
  try {
    const result = await postJson('/api/hosts/delete', { hostids: list });
    toast(`已删除 ${result.hostids.length} 台设备`);
    state.selectedDevices.clear();
    await loadAll(true);
  } catch (err) {
    toast(err.message, true);
  }
}

/* ---------- 设备导入导出 ---------- */
function openImportDeviceModal() {
  $('importDeviceModal').hidden = false;
  $('importDeviceText').value = '';
  $('importDeviceFile').value = '';
  $('importDevicePreview').innerHTML = '';
  $('submitImportDevice').textContent = '开始导入';
  $('submitImportDevice').disabled = false;
}

function closeImportDeviceModal() {
  $('importDeviceModal').hidden = true;
}

function renderImportDevicePreview(text) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.trim());
  const preview = $('importDevicePreview');
  if (!lines.length) {
    preview.innerHTML = '';
    return;
  }
  preview.innerHTML = `<div class="preview-box">解析到 <b>${Math.max(0, lines.length - 1)}</b> 行数据（不含表头）</div>`;
}

async function submitImportDevice() {
  const text = $('importDeviceText').value.trim();
  if (!text) return toast('请粘贴 CSV 内容或选择 CSV 文件', true);
  const button = $('submitImportDevice');
  button.disabled = true;
  button.textContent = '正在导入…';
  try {
    const result = await postJson('/api/hosts/import', { csv: text });
    const failed = result.results.filter((item) => !item.ok);
    const preview = $('importDevicePreview');
    preview.innerHTML = `
      <div class="preview-box ok">导入完成：成功 <b>${result.created}</b> 台，失败 <b>${result.failed}</b> 台</div>
      ${failed.length ? `<div class="preview-box error"><b>失败明细</b>${failed.map((item) => `<div>第 ${item.line} 行 ${esc(item.host || '')}：${esc(item.error)}</div>`).join('')}</div>` : ''}`;
    toast(`导入完成：成功 ${result.created} 台，失败 ${result.failed} 台`, result.failed > 0);
    button.textContent = '完成';
    button.disabled = false;
    state.selectedDevices.clear();
    await loadAll(true);
  } catch (err) {
    toast(err.message, true);
    button.disabled = false;
    button.textContent = '开始导入';
  }
}

function exportDevices() {
  const params = new URLSearchParams();
  if (state.typeFilter !== 'all') params.set('type', state.typeFilter);
  if (state.deviceSearch.trim()) params.set('keyword', state.deviceSearch.trim());
  downloadUrl('/api/hosts/export' + (params.toString() ? '?' + params.toString() : ''));
  toast('设备清单已导出为 CSV');
}

/* ---------- 告警导出 ---------- */
/**
 * 导出告警 CSV。
 * 导出内容与界面上看到的完全一致（同样的筛选与排序）：
 * 告警主机、地址、连接方式、告警内容、告警等级、原文、发生时间、确认状态等。
 * 若勾选了告警，则只导出所选；否则导出当前筛选结果。
 */
function exportAlerts() {
  const selected = Array.from(state.selectedAlerts);
  const params = new URLSearchParams();
  if (selected.length) {
    params.set('eventids', selected.join(','));
  } else {
    params.set('severity', state.severityFilter);
    if (state.alertHost && state.alertHost !== 'all') params.set('host', state.alertHost);
    if (state.alertKeyword.trim()) params.set('keyword', state.alertKeyword.trim());
    if (state.alertTime && state.alertTime !== '0') params.set('hours', state.alertTime);
    if (state.unackOnly) params.set('unack', '1');
    params.set('sortBy', state.alertSortBy);
    params.set('sortDir', state.alertSortDir);
  }
  downloadUrl('/api/alerts/export?' + params.toString());
  const count = selected.length || filteredAlerts().length;
  toast(selected.length
    ? `已导出所选 ${count} 条告警`
    : `已导出 ${count} 条告警`);
}

/* ---------- 告警筛选导出面板 ---------- */
/**
 * 打开导出筛选面板。
 *
 * 与「导出告警」（一键导出当前筛选）不同，这里可以自由组合：
 * 主机多选、告警等级多选、发生时间范围（预设或自定义起止）、确认状态、问题状态、关键字。
 * 支持两种数据范围：
 *   current —— 当前未恢复告警，与告警页所见完全一致；
 *   history —— 历史告警（含已恢复），取自 Zabbix 事件记录。
 */
function openExportAlertModal() {
  const zp = state.zparams;
  zp.exportAlert = zp.exportAlert || {};
  const cfg = zp.exportAlert;

  // 打开时沿用告警页当前的筛选作为初值
  cfg.scope = 'current';
  cfg.severities = state.severityFilter === 'all' || state.severityFilter === '4+'
    ? []
    : [Number(state.severityFilter)];
  cfg.hostIds = state.alertHost && state.alertHost !== 'all'
    ? (state.alerts.find((a) => a.host === state.alertHost) || {}).hostId
      ? [String((state.alerts.find((a) => a.host === state.alertHost) || {}).hostId)]
      : []
    : [];
  cfg.timePreset = state.alertTime || '0';
  cfg.from = '';
  cfg.to = '';
  cfg.ack = state.unackOnly ? 'unack' : 'all';
  cfg.problemState = 'all';
  cfg.keyword = state.alertKeyword.trim();
  cfg.sortBy = state.alertSortBy;
  cfg.sortDir = state.alertSortDir;

  $('expScope').value = cfg.scope;
  $('expTimePreset').value = cfg.timePreset;
  $('expFrom').value = cfg.from;
  $('expTo').value = cfg.to;
  $('expAck').value = cfg.ack;
  $('expProblemState').value = cfg.problemState;
  $('expKeyword').value = cfg.keyword;
  $('expSortBy').value = cfg.sortBy;
  $('expSortDir').value = cfg.sortDir;
  $('expHostSearch').value = '';
  $('expPreview').hidden = true;

  // 等级芯片
  for (const chip of $('expSeverityChips').querySelectorAll('.chip')) {
    chip.classList.toggle('active', cfg.severities.includes(Number(chip.dataset.severity)));
  }

  renderExportHostOptions();
  $('exportAlertModal').hidden = false;
}

function closeExportAlertModal() {
  $('exportAlertModal').hidden = true;
}

/** 渲染主机多选列表（支持关键字过滤） */
function renderExportHostOptions() {
  const cfg = state.zparams.exportAlert || {};
  const keyword = ($('expHostSearch').value || '').trim().toLowerCase();
  // 主机来源：优先用设备列表（含全部纳管设备），告警里的主机作为补充
  const list = [];
  const seen = new Set();
  for (const device of state.devices || []) {
    if (seen.has(String(device.id))) continue;
    seen.add(String(device.id));
    list.push({ id: String(device.id), name: device.name, ip: displayIpOf(device) });
  }
  for (const alert of state.alerts || []) {
    if (!alert.hostId || seen.has(String(alert.hostId))) continue;
    seen.add(String(alert.hostId));
    list.push({ id: String(alert.hostId), name: alert.host, ip: '' });
  }
  const filtered = keyword
    ? list.filter((item) => `${item.name} ${item.ip}`.toLowerCase().includes(keyword))
    : list;
  const selected = new Set((cfg.hostIds || []).map(String));
  $('expHostSelect').innerHTML = filtered
    .map((item) => `<option value="${esc(item.id)}"${selected.has(String(item.id)) ? ' selected' : ''}>${esc(item.name)}${item.ip ? '（' + esc(item.ip) + '）' : ''}</option>`)
    .join('');
}

/** 把 datetime-local 的值转成毫秒时间戳 */
function localInputToMs(value) {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

/** 组装导出请求参数 */
function buildExportQuery() {
  const cfg = state.zparams.exportAlert || {};
  const params = new URLSearchParams();
  params.set('scope', cfg.scope || 'current');
  if ((cfg.severities || []).length) params.set('severities', cfg.severities.join(','));
  if ((cfg.hostIds || []).length) params.set('hostIds', cfg.hostIds.join(','));
  if (cfg.timePreset && cfg.timePreset !== '0') params.set('hours', cfg.timePreset);
  const from = localInputToMs(cfg.from);
  const to = localInputToMs(cfg.to);
  if (from) params.set('from', String(from));
  if (to) params.set('to', String(to));
  if (cfg.ack && cfg.ack !== 'all') params.set('ack', cfg.ack);
  if (cfg.problemState && cfg.problemState !== 'all') params.set('problemState', cfg.problemState);
  if (cfg.keyword) params.set('keyword', cfg.keyword);
  params.set('sortBy', cfg.sortBy || 'severity');
  params.set('sortDir', cfg.sortDir || 'desc');
  return params;
}

/** 从面板控件回读配置到 state */
function syncExportConfig() {
  const cfg = state.zparams.exportAlert;
  cfg.scope = $('expScope').value;
  cfg.timePreset = $('expTimePreset').value;
  cfg.from = $('expFrom').value;
  cfg.to = $('expTo').value;
  cfg.ack = $('expAck').value;
  cfg.problemState = $('expProblemState').value;
  cfg.keyword = $('expKeyword').value.trim();
  cfg.sortBy = $('expSortBy').value;
  cfg.sortDir = $('expSortDir').value;
  cfg.severities = Array.from($('expSeverityChips').querySelectorAll('.chip.active'))
    .map((chip) => Number(chip.dataset.severity));
  cfg.hostIds = Array.from($('expHostSelect').selectedOptions).map((opt) => opt.value);
}

/** 预览：显示将导出多少条及分布 */
async function previewExportAlerts() {
  syncExportConfig();
  const button = $('expPreviewBtn');
  const box = $('expPreview');
  button.disabled = true;
  button.textContent = '统计中…';
  try {
    const data = await api('/api/alerts/export/preview?' + buildExportQuery().toString());
    const sev = Object.entries(data.bySeverity || {})
      .map(([k, v]) => `${k} ${v}`).join(' · ');
    const state = Object.entries(data.byProblemState || {})
      .filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(' · ');
    box.innerHTML = `
      <div class="exp-preview-main">将导出 <b>${data.count}</b> 条告警，涉及 <b>${data.hosts}</b> 台主机</div>
      ${sev ? `<div class="exp-preview-row"><span>等级分布</span><span>${esc(sev)}</span></div>` : ''}
      ${state ? `<div class="exp-preview-row"><span>问题状态</span><span>${esc(state)}</span></div>` : ''}
      <div class="exp-preview-row"><span>确认状态</span><span>已确认 ${data.acknowledged} · 未确认 ${data.unacknowledged}</span></div>`;
    box.hidden = false;
  } catch (err) {
    box.hidden = false;
    box.innerHTML = `<div class="exp-preview-main">预览失败：${esc(err.message)}</div>`;
  } finally {
    button.disabled = false;
    button.textContent = '预览条数';
  }
}

/** 按面板条件导出 */
function submitExportAlerts() {
  syncExportConfig();
  const cfg = state.zparams.exportAlert;
  const params = buildExportQuery();
  downloadUrl('/api/alerts/export?' + params.toString());
  closeExportAlertModal();
  const desc = [];
  if ((cfg.hostIds || []).length) desc.push(`${cfg.hostIds.length} 台主机`);
  if ((cfg.severities || []).length) desc.push(`${cfg.severities.length} 个等级`);
  if (cfg.timePreset && cfg.timePreset !== '0') desc.push(`最近 ${cfg.timePreset} 小时`);
  if (cfg.from || cfg.to) desc.push('自定义时间范围');
  toast(desc.length ? `已按筛选条件导出（${desc.join('、')}）` : '已导出告警');
}

/* ---------- 设备分组（设备列表的子功能） ---------- */

/** 读取本地保存的分组标签顺序（分组名数组） */
function loadGroupOrder() {
  try {
    const raw = localStorage.getItem('jiankong-group-order');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}

/** 保存分组标签顺序 */
function saveGroupOrder(order) {
  state.groupOrder = (order || []).map(String).filter(Boolean);
  try { localStorage.setItem('jiankong-group-order', JSON.stringify(state.groupOrder)); } catch (_) {}
}

/**
 * 按自定义顺序排列分组。
 * 已记录顺序的按顺序排在前，未记录的新分组按原有顺序追加到末尾。
 */
function sortGroupsByOrder(groups) {
  const order = state.groupOrder || [];
  const index = new Map(order.map((name, i) => [name, i]));
  return groups.slice().sort((a, b) => {
    const ia = index.has(a.name) ? index.get(a.name) : Number.MAX_SAFE_INTEGER;
    const ib = index.has(b.name) ? index.get(b.name) : Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
}

/** 渲染设备列表顶部的分组筛选芯片：全部设备 + 有设备的分组 */
function renderGroupFilterChips() {
  const groups = sortGroupsByOrder(state.groups.filter((item) => item.hostCount > 0));
  if (state.groupFilter !== 'all' && !groups.some((g) => g.name === state.groupFilter)) {
    state.groupFilter = 'all';
  }
  $('groupFilterChips').innerHTML =
    `<button class="chip chip-fixed active" data-group="all" title="显示全部设备">全部设备</button>` +
    groups.map((item) => `
      <button class="chip ${state.groupFilter === item.name ? 'active' : ''}" data-group="${esc(item.name)}"
        title="只看「${esc(item.name)}」下的 ${item.hostCount} 台设备 · 按住拖动可调整标签先后顺序">${esc(item.name)}<span class="chip-count">${item.hostCount}</span></button>`).join('');
}

function setGroupFilter(name) {
  state.groupFilter = name === 'all' ? 'all' : String(name);
  renderGroupFilterChips();
  renderDevices();
}

function openGroupManageModal() {
  if (!state.groups.length) loadGroups();
  else renderGroups();
  $('groupManageModal').hidden = false;
}

function closeGroupManageModal() {
  $('groupManageModal').hidden = true;
}

async function loadGroups() {
  try {
    state.groups = await api('/api/groups');
    renderGroupFilterChips();
    renderGroups();
    renderDevices();
  } catch (err) {
    toast('加载分组失败：' + err.message, true);
  }
}

function filteredGroups() {
  const keyword = state.groupSearch.trim().toLowerCase();
  // 只保留有设备的分组，空分组不展示（新建分组后暂无设备，也不显示）
  return state.groups.filter((item) => {
    if (!item.hostCount) return false;
    if (keyword && !item.name.toLowerCase().includes(keyword)) return false;
    return true;
  });
}

function renderGroups() {
  const rows = filteredGroups();
  $('groupManageCount').textContent = rows.length;
  $('groupRows').innerHTML = rows.map((item) => `
    <tr>
      <td><button class="group-link" data-view-group="${esc(item.name)}" title="在设备列表中查看该分组的设备">${esc(item.name)}</button>${item.readonly ? '<div class="cell-desc">系统分组（只读）</div>' : ''}</td>
      <td class="right"><span class="problem-num">${item.hostCount}</span></td>
      <td class="cell-desc" title="${esc((item.hosts || []).join('、'))}">${esc((item.hosts || []).slice(0, 3).join('、')) || '—'}${(item.hosts || []).length > 3 ? ` 等 ${item.hosts.length} 台` : ''}</td>
      <td class="right">
        ${item.readonly ? '<span class="cell-desc">—</span>' : `<button class="mini-btn" data-rename-group="${esc(item.id)}" data-group-name="${esc(item.name)}" title="重命名"><svg><use href="#i-edit"/></svg> 重命名</button>
        <button class="mini-btn danger" data-del-group="${esc(item.id)}" data-group-name="${esc(item.name)}" title="删除分组">删除</button>`}
      </td>
    </tr>`).join('');
  $('groupEmpty').hidden = rows.length > 0;
}

function openGroupModal(id, name) {
  state.editingGroupId = id || null;
  $('groupModalTitle').textContent = id ? '重命名分组' : '新建设备分组';
  $('groupNameInput').value = id ? (name || '') : '';
  $('groupModalNote').textContent = id
    ? '重命名不会影响组内设备的其他配置。'
    : '分组用于归类设备，可在添加设备、导入 CSV 时选择。';
  $('submitGroup').textContent = id ? '保存修改' : '创建分组';
  $('groupModal').hidden = false;
  $('groupNameInput').focus();
}

function closeGroupModal() {
  $('groupModal').hidden = true;
  state.editingGroupId = null;
}

async function submitGroup() {
  const name = $('groupNameInput').value.trim();
  if (!name) return toast('请输入分组名称', true);
  const button = $('submitGroup');
  button.disabled = true;
  button.textContent = '保存中…';
  // 重命名前的旧名称，用于同步自定义排序表
  const oldName = state.editingGroupId
    ? ((state.groups.find((g) => g.id === state.editingGroupId) || {}).name || '')
    : '';
  try {
    if (state.editingGroupId) {
      await postJson('/api/groups/update', { id: state.editingGroupId, name });
      toast(`分组已重命名为「${name}」`);
      // 分组改名后把排序表里的旧名替换成新名，保持已调整的先后位置
      if (oldName && oldName !== name && state.groupOrder.includes(oldName)) {
        saveGroupOrder(state.groupOrder.map((n) => (n === oldName ? name : n)));
      }
    } else {
      await postJson('/api/groups/create', { name });
      toast(`分组「${name}」已创建`);
    }
    closeGroupModal();
    await loadGroups();
    // 同步刷新添加设备表单里的分组下拉
    const meta = await api('/api/meta');
    state.meta.groups = meta.groups;
    fillMetaOptions(state.meta);
  } catch (err) {
    toast(err.message, true);
  } finally {
    button.disabled = false;
    button.textContent = state.editingGroupId ? '保存修改' : '创建分组';
  }
}

async function deleteGroups(ids) {
  const list = Array.from(ids);
  if (!list.length) return toast('请先选择要删除的分组', true);
  const names = list.map((id) => {
    const group = state.groups.find((item) => item.id === id);
    return group ? group.name : id;
  });
  const ok = await confirmDialog(
    '删除设备分组',
    `即将删除 ${names.length} 个分组：\n${names.slice(0, 8).join('、')}${names.length > 8 ? ` 等 ${names.length} 个` : ''}\n\n仅空分组可被删除，组内设备不会受影响。`,
    '确认删除'
  );
  if (!ok) return;
  try {
    const result = await postJson('/api/groups/delete', { groupids: list });
    toast(`已删除 ${result.groupids.length} 个分组`);
    // 从自定义排序表里移除已删除的分组，避免留下无效记录
    if (state.groupOrder.length) {
      const removed = new Set(names);
      const next = state.groupOrder.filter((n) => !removed.has(n));
      if (next.length !== state.groupOrder.length) saveGroupOrder(next);
    }
    await loadGroups();
  } catch (err) {
    toast(err.message, true);
  }
}

/* ---------- 模板管理 ---------- */
const DOMESTIC_TPL = /huawei|h3c|comware|ruijie|zte|vrp|华为|华三|锐捷|中兴|新华|h3c|hillstone|天融信|深信服|junos|mikrotik/i;

function templateKind(item) {
  const text = `${item.name} ${(item.groups || []).join(' ')}`;
  if (/linux|windows|aix|freebsd|solaris|服务器|server/i.test(text)) return 'server';
  if (/snmp|interface|switch|router|cisco|huawei|h3c|network|交换机|路由/i.test(text)) return 'network';
  return 'other';
}

function filteredTemplates() {
  const keyword = state.templateSearch.trim().toLowerCase();
  return state.templates.filter((item) => {
    const text = `${item.name} ${item.nameZh || ''} ${(item.groups || []).join(' ')}`;
    if (state.templateFilter === 'domestic' && !DOMESTIC_TPL.test(text)) return false;
    if (state.templateFilter === 'server' && templateKind(item) !== 'server') return false;
    if (state.templateFilter === 'network' && templateKind(item) !== 'network') return false;
    if (keyword && !text.toLowerCase().includes(keyword)) return false;
    return true;
  });
}

function renderTemplates() {
  const rows = filteredTemplates();
  for (const id of [...state.selectedTemplates]) {
    if (!state.templates.some((item) => item.id === id)) state.selectedTemplates.delete(id);
  }
  $('templateRows').innerHTML = rows.map((item) => `
    <tr>
      <td class="pick-col"><input type="checkbox" class="tpl-check" data-id="${esc(item.id)}" ${state.selectedTemplates.has(item.id) ? 'checked' : ''}></td>
      <td><div class="cell-name" title="${esc(item.nameZh && item.nameZh !== item.name ? '原文：' + item.name : item.name)}">${esc(item.nameZh || item.name)}</div>${item.description ? `<div class="cell-desc">${esc(item.description)}</div>` : ''}</td>
      <td>${esc((item.groups || []).join('、') || '—')}</td>
      <td class="right">${item.items}</td>
      <td class="right">${item.triggers}</td>
      <td class="right">${item.graphs}</td>
      <td class="right">${item.hostCount}</td>
      <td class="right"><button class="mini-btn" data-link-tpl="${esc(item.id)}" title="把该模板关联到设备">关联设备</button></td>
    </tr>`).join('');
  $('templateEmpty').hidden = rows.length > 0;
  $('exportTemplatesBtn').disabled = state.selectedTemplates.size === 0;
  $('selectAllTemplates').checked = rows.length > 0 && rows.every((item) => state.selectedTemplates.has(item.id));
}

async function loadTemplates() {
  try {
    state.templates = await api('/api/templates');
    renderTemplates();
  } catch (err) {
    setError(err.message);
  }
}

function openImportTemplateModal() {
  $('importTemplateModal').hidden = false;
  $('importTemplateText').value = '';
  $('importTemplateFile').value = '';
  $('submitImportTemplate').textContent = '开始导入';
  $('submitImportTemplate').disabled = false;
}

function closeImportTemplateModal() {
  $('importTemplateModal').hidden = true;
}

async function submitImportTemplate() {
  const source = $('importTemplateText').value.trim();
  if (!source) return toast('请粘贴模板 XML 或选择 XML 文件', true);
  const button = $('submitImportTemplate');
  button.disabled = true;
  button.textContent = '正在导入…';
  try {
    const result = await postJson('/api/templates/import', { source });
    const missing = (result && result.missingObjects) || [];
    toast(`模板导入完成${missing.length ? `，缺失引用 ${missing.length} 项` : ''}`);
    closeImportTemplateModal();
    await loadTemplates();
  } catch (err) {
    toast(err.message, true);
  } finally {
    button.disabled = false;
    button.textContent = '开始导入';
  }
}

function exportTemplates() {
  const ids = Array.from(state.selectedTemplates);
  if (!ids.length) return toast('请先勾选要导出的模板', true);
  downloadUrl('/api/templates/export?templateids=' + encodeURIComponent(ids.join(',')));
  toast(`正在导出 ${ids.length} 个模板`);
}

function openLinkTemplateModal(templateId) {
  if (!state.templates.length) return toast('模板列表为空，请先刷新', true);
  $('linkTemplateSelect').innerHTML = state.templates.map((item) =>
    `<option value="${esc(item.id)}" ${String(item.id) === String(templateId) ? 'selected' : ''}>${esc(item.name)}</option>`).join('');
  $('linkHostSelect').innerHTML = state.devices.map((item) =>
    `<option value="${esc(item.id)}">${esc(item.name)}（${esc(displayIpOf(item))}）</option>`).join('');
  if (!$('linkHostSelect').value) $('linkHostSelect').selectedIndex = 0;
  $('linkTemplateModal').hidden = false;
}

function closeLinkTemplateModal() {
  $('linkTemplateModal').hidden = true;
}

async function linkTemplate(action) {
  const hostid = $('linkHostSelect').value;
  const templateid = $('linkTemplateSelect').value;
  if (!hostid || !templateid) return toast('请选择设备与模板', true);
  try {
    await postJson('/api/hosts/templates', { hostid, templateids: [templateid], action });
    toast(action === 'unlink' ? '已解除模板关联' : '模板已关联到设备');
    closeLinkTemplateModal();
    await loadAll(true);
    await loadTemplates();
  } catch (err) {
    toast(err.message, true);
  }
}

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  bindZpTabs();
  document.addEventListener('click', (event) => {
    if (state.editing) return;
    const target = event.target instanceof Element ? event.target : null;
    const node = target && target.closest('[data-nav]');
    if (node) applyNav(node.dataset.nav);
  });
  document.addEventListener('keydown', (event) => {
    if (state.editing || (event.key !== 'Enter' && event.key !== ' ')) return;
    const target = event.target instanceof Element ? event.target : null;
    const node = target && target.closest('[data-nav]');
    if (node) {
      event.preventDefault();
      applyNav(node.dataset.nav);
    }
  });
  $('refreshBtn').addEventListener('click', async () => {
    await loadAll(true);
    if (state.view === 'templates') await loadTemplates();
    if (state.view === 'devices') {
      await loadGroups();
      await loadHostMetrics([], true);
      renderDevices();
    }
  });

  // 主题色
  $('themeQuickBtn').addEventListener('click', () => {
    switchView('settings');
    const panel = $('themePanel');
    if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('themeGrid').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-theme]');
    if (!btn) return;
    applyTheme(btn.dataset.theme);
    renderThemeGrid();
  });

  // 总览自定义布局
  $('customizeBtn').addEventListener('click', toggleEditMode);
  $('resetLayout').addEventListener('click', () => {
    snapshotLayout();
    state.modules = DEFAULT_MODULES.map((m) => ({ ...m }));
    state.moduleItems = {};
    saveLayout();
    renderDash();
    toast('已恢复默认布局，可用「撤销上一步」回退');
  });
  $('undoLayoutBtn').addEventListener('click', undoLayout);
  $('modulePalette').addEventListener('click', (event) => {
    const quick = event.target.closest('[data-add]');
    if (quick) { addModule(quick.dataset.add); return; }
    const cfg = event.target.closest('[data-add-config]');
    if (cfg) openModuleModal(cfg.dataset.addConfig);
  });

  // 左侧页签栏收起 / 展开
  const sidebarToggle = $('sidebarToggle');
  if (sidebarToggle) sidebarToggle.addEventListener('click', () => toggleSidebar());

  // 模块配置弹窗
  const moduleModal = $('moduleModal');
  if (moduleModal) {
    moduleModal.addEventListener('click', (event) => {
      if (event.target === moduleModal) closeModuleModal();
    });
  }
  const closeModuleModalBtn = $('closeModuleModal');
  if (closeModuleModalBtn) closeModuleModalBtn.addEventListener('click', closeModuleModal);
  const cancelModuleModalBtn = $('cancelModuleModal');
  if (cancelModuleModalBtn) cancelModuleModalBtn.addEventListener('click', closeModuleModal);
  const submitModuleModalBtn = $('submitModuleModal');
  if (submitModuleModalBtn) submitModuleModalBtn.addEventListener('click', submitModuleModal);

  // 弹窗内选择设备后，实时拉取该设备的监控项
  const moduleModalBody = $('moduleModalBody');
  if (moduleModalBody) {
    moduleModalBody.addEventListener('change', async (event) => {
      const host = event.target.closest('#draftHost');
      if (!host) return;
      if (state.moduleDraft) state.moduleDraft.hostid = host.value;
      if (state.moduleDraft && state.moduleDraft.type === 'itemValue' && host.value) {
        try {
          const list = await api(`/api/items?hostid=${encodeURIComponent(host.value)}`);
          state.moduleItems['__draft__'] = list;
        } catch (_) {
          state.moduleItems['__draft__'] = [];
        }
        renderModuleModal();
      }
    });
  }

  const dashGrid = $('dashGrid');
  dashGrid.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove]');
    if (remove) { removeModule(remove.dataset.remove); return; }
    const config = event.target.closest('[data-module-config]');
    if (config) {
      const m = state.modules.find((x) => x.id === config.dataset.moduleConfig);
      if (m) openModuleModal(m.type, m.id);
    }
  });
  dashGrid.addEventListener('change', async (event) => {
    const size = event.target.closest('[data-size]');
    if (size) {
      const m = state.modules.find((x) => x.id === size.dataset.size);
      if (m && m.size !== size.value) {
        snapshotLayout();
        m.size = size.value;
        m.span = MODULE_SPANS[size.value] || moduleSpan(m);
        saveLayout();
        renderDash();
      }
      return;
    }
    const spanInput = event.target.closest('[data-span]');
    if (spanInput) {
      const m = state.modules.find((x) => x.id === spanInput.dataset.span);
      const next = Math.max(3, Math.min(12, Math.round(Number(spanInput.value) || 6)));
      if (m && moduleSpan(m) !== next) {
        snapshotLayout();
        m.span = next;
        spanInput.value = next;
        saveLayout();
        renderDash();
      }
      return;
    }
    const heightInput = event.target.closest('[data-height]');
    if (heightInput) {
      const m = state.modules.find((x) => x.id === heightInput.dataset.height);
      const value = Math.max(120, Math.min(1600, Math.round(Number(heightInput.value) || 300)));
      if (m && moduleHeight(m) !== value) {
        snapshotLayout();
        m.height = value;
        if (m.type === 'recentAlerts') m.alertHeight = value;
        heightInput.value = value;
        saveLayout();
        renderDash();
      }
      return;
    }
    const hostCheck = event.target.closest('[data-config-host]');
    if (hostCheck) {
      const m = state.modules.find((x) => x.id === hostCheck.dataset.id);
      if (!m) return;
      const picked = [];
      dashGrid.querySelectorAll(`[data-config-host][data-id="${m.id}"]`).forEach((cb) => {
        if (cb.checked) picked.push(String(cb.dataset.configHost));
      });
      if (picked.join() !== moduleHostIds(m).join()) {
        snapshotLayout();
        m.hostids = picked;
        saveLayout();
        renderDash();
        if (picked.length) loadHostMetrics(picked, true).then(() => renderDash());
      }
      return;
    }
    const metricChip = event.target.closest('[data-config-metric]');
    if (metricChip) {
      const m = state.modules.find((x) => x.id === metricChip.dataset.id);
      if (!m) return;
      const keys = new Set(moduleSelectedMetrics(m));
      if (metricChip.checked) keys.add(metricChip.dataset.configMetric);
      else keys.delete(metricChip.dataset.configMetric);
      const next = [...keys].filter((k) => METRIC_OPTIONS.some((o) => o.key === k));
      if (next.join() !== moduleSelectedMetrics(m).join()) {
        snapshotLayout();
        m.metrics = next;
        saveLayout();
        renderDash();
      }
      return;
    }
    const config = event.target.closest('[data-config]');
    if (!config) return;
    const m = state.modules.find((x) => x.id === config.dataset.id);
    if (!m) return;
    if (config.dataset.config === 'alertLimit') {
      const next = Math.max(5, Number(config.value) || 5);
      if (Number(m.alertLimit) === next) return;
      snapshotLayout();
      m.alertLimit = next;
      // 扩容时同步放大可视高度，超出部分在框内滚动
      if (next > 5 && moduleHeight(m) < next * 56) {
        m.height = Math.min(1600, Math.max(360, next * 56));
        if (m.type === 'recentAlerts') m.alertHeight = m.height;
      }
      saveLayout();
      await loadAll(false);
      toast(`最近告警显示上限已调整为 ${next} 条`);
      return;
    }
    if (config.dataset.config === 'hostid') {
      if (m[config.dataset.config] !== config.value) snapshotLayout();
      m[config.dataset.config] = config.value;
      m.itemid = '';
      if (m.type === 'itemValue' && config.value) {
        try { state.moduleItems[m.id] = await api(`/api/items?hostid=${encodeURIComponent(config.value)}`); }
        catch (_) { state.moduleItems[m.id] = []; }
      }
      // 「主机监控」模块切换设备后，需要拉取该设备的资源指标
      if (m.type === 'hostMetrics' && config.value) {
        await loadHostMetrics([String(config.value)], true);
      }
      saveLayout();
      renderDash();
      return;
    }
    if (m[config.dataset.config] !== config.value) snapshotLayout();
    m[config.dataset.config] = config.value;
    saveLayout();
    renderDash();
  });

  /* ---- 模块拖动：指针事件 + 实时预览，比原生 HTML5 拖放更顺滑 ---- */
  let dragState = null;
  const clearDragStyles = () => {
    dashGrid.querySelectorAll('.dash-module.dragging').forEach((el) => {
      el.classList.remove('dragging');
      el.style.transform = '';
      el.style.zIndex = '';
    });
    dashGrid.querySelectorAll('.dash-module.drop-target').forEach((el) => el.classList.remove('drop-target'));
    document.body.classList.remove('dash-dragging');
  };
  dashGrid.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-drag]');
    if (!handle || !state.editing || event.button !== 0) return;
    const card = handle.closest('.dash-module');
    if (!card) return;
    event.preventDefault();
    const rect = card.getBoundingClientRect();
    dragState = {
      id: handle.dataset.drag,
      card,
      startX: event.clientX,
      startY: event.clientY,
      // 记录起始滚动量：拖动中滚轮滚动页面时，卡片相对视口的位置会变，
      // 位移必须把滚动差补回来，否则卡片会偏离鼠标
      startScrollX: window.scrollX || 0,
      startScrollY: window.scrollY || 0,
      lastX: event.clientX,
      lastY: event.clientY,
      width: rect.width,
      moved: false,
      overId: null
    };
    card.classList.add('dragging');
    document.body.classList.add('dash-dragging');
  });
  /** 按当前鼠标位置 + 当前滚动量重算拖动中的位移（pointermove 与 scroll 都调用） */
  const applyDragTransform = () => {
    if (!dragState) return;
    const dx = dragState.lastX - dragState.startX + ((window.scrollX || 0) - dragState.startScrollX);
    const dy = dragState.lastY - dragState.startY + ((window.scrollY || 0) - dragState.startScrollY);
    dragState.card.style.transform = `translate(${dx}px, ${dy}px)`;
    dragState.card.style.zIndex = '30';
  };
  window.addEventListener('scroll', () => {
    if (dragState && dragState.moved) applyDragTransform();
  }, { passive: true });
  window.addEventListener('pointermove', (event) => {
    if (!dragState) return;
    dragState.lastX = event.clientX;
    dragState.lastY = event.clientY;
    const dx = event.clientX - dragState.startX + ((window.scrollX || 0) - dragState.startScrollX);
    const dy = event.clientY - dragState.startY + ((window.scrollY || 0) - dragState.startScrollY);
    if (!dragState.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    dragState.moved = true;
    applyDragTransform();
    const card = dragState.card;
    // 命中检测：鼠标落在哪张卡片上，就插入到它之前
    let target = null;
    dashGrid.querySelectorAll('.dash-module').forEach((el) => {
      if (el === card) return;
      const r = el.getBoundingClientRect();
      if (event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) target = el;
    });
    const overId = target ? target.dataset.id : null;
    if (overId !== dragState.overId) {
      dragState.overId = overId;
      dashGrid.querySelectorAll('.dash-module.drop-target').forEach((el) => el.classList.remove('drop-target'));
      if (target) target.classList.add('drop-target');
    }
  });
  window.addEventListener('pointerup', () => {
    if (!dragState) return;
    const { id, overId, moved, card } = dragState;
    dragState = null;
    clearDragStyles();
    if (!moved || !overId || overId === id) return;
    const from = state.modules.findIndex((x) => x.id === id);
    const to = state.modules.findIndex((x) => x.id === overId);
    if (from < 0 || to < 0) return;
    snapshotLayout();
    const [movedModule] = state.modules.splice(from, 1);
    state.modules.splice(to, 0, movedModule);
    saveLayout();
    renderDash();
    toast('布局顺序已调整，可用「撤销上一步」回退');
  });

  /* ---- 模块宽高调整：拖右下角手柄，横拖改列数、竖拖改高度 ---- */
  let resizeState = null;
  dashGrid.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-resize]');
    if (!handle || !state.editing) return;
    const m = state.modules.find((x) => x.id === handle.dataset.resize);
    const card = handle.closest('.dash-module');
    if (!m || !card) return;
    event.preventDefault();
    const gridRect = dashGrid.getBoundingClientRect();
    const colWidth = (gridRect.width - 16 * 11) / 12;
    resizeState = {
      id: m.id,
      startX: event.clientX,
      startY: event.clientY,
      // 同样记录起始滚动量，滚动页面时尺寸仍跟手
      startScrollX: window.scrollX || 0,
      startScrollY: window.scrollY || 0,
      lastX: event.clientX,
      lastY: event.clientY,
      startSpan: moduleSpan(m),
      startHeight: moduleHeight(m) || card.getBoundingClientRect().height,
      colWidth: Math.max(40, colWidth),
      before: JSON.stringify(state.modules),
      changed: false
    };
    document.body.classList.add('resizing');
  });
  /** 按当前鼠标位置 + 滚动量重算尺寸（pointermove 与 scroll 都调用） */
  const applyResize = () => {
    if (!resizeState) return;
    const dx = resizeState.lastX - resizeState.startX + ((window.scrollX || 0) - resizeState.startScrollX);
    const dy = resizeState.lastY - resizeState.startY + ((window.scrollY || 0) - resizeState.startScrollY);
    const span = Math.max(3, Math.min(12, Math.round(resizeState.startSpan + dx / (resizeState.colWidth + 16))));
    const height = Math.max(120, Math.min(1600, Math.round(resizeState.startHeight + dy)));
    const m = state.modules.find((x) => x.id === resizeState.id);
    if (!m) return;
    if (moduleSpan(m) !== span) { m.span = span; resizeState.changed = true; }
    if (moduleHeight(m) !== height) { m.height = height; resizeState.changed = true; }
    if (!resizeState.changed) return;
    const card = dashGrid.querySelector(`.dash-module[data-id="${m.id}"]`);
    if (card) {
      card.style.gridColumn = `span ${span}`;
      const body = card.querySelector('.module-body');
      if (body) body.style.height = `${height}px`;
    }
    const spanInput = dashGrid.querySelector(`[data-span="${m.id}"]`);
    if (spanInput) spanInput.value = span;
    const heightInput = dashGrid.querySelector(`[data-height="${m.id}"]`);
    if (heightInput) heightInput.value = height;
  };
  window.addEventListener('scroll', () => {
    if (resizeState) applyResize();
  }, { passive: true });
  window.addEventListener('pointermove', (event) => {
    if (!resizeState) return;
    resizeState.lastX = event.clientX;
    resizeState.lastY = event.clientY;
    applyResize();
  });
  window.addEventListener('pointerup', () => {
    if (!resizeState) return;
    if (resizeState.changed) {
      snapshotLayout(resizeState.before);
      saveLayout();
      toast('模块尺寸已调整，可继续拖动或撤销');
    }
    resizeState = null;
    document.body.classList.remove('resizing');
  });

  $('typeChips').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    state.typeFilter = chip.dataset.type;
    $('typeChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderDevices();
  });
  $('severityChips').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    state.severityFilter = chip.dataset.severity;
    $('severityChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderAlerts();
  });
  $('deviceSearch').addEventListener('input', (event) => {
    state.deviceSearch = event.target.value;
    renderDevices();
  });
  $('statusFilter').addEventListener('change', (event) => {
    state.statusFilter = event.target.value;
    renderDevices();
  });
  $('unackOnly').addEventListener('change', (event) => {
    state.unackOnly = event.target.checked;
    renderAlerts();
  });
  $('alertHostFilter').addEventListener('change', (event) => {
    state.alertHost = event.target.value;
    renderAlerts();
  });
  $('alertKeyword').addEventListener('input', (event) => {
    state.alertKeyword = event.target.value;
    renderAlerts();
  });
  $('alertTimeFilter').addEventListener('change', (event) => {
    state.alertTime = event.target.value;
    renderAlerts();
  });
  $('alertSortBy').addEventListener('change', (event) => {
    state.alertSortBy = event.target.value;
    renderAlerts();
  });
  $('alertSortDir').addEventListener('click', () => {
    state.alertSortDir = state.alertSortDir === 'desc' ? 'asc' : 'desc';
    const button = $('alertSortDir');
    button.dataset.dir = state.alertSortDir;
    button.querySelector('span').textContent = state.alertSortDir === 'desc' ? '降序' : '升序';
    renderAlerts();
  });
  $('resetAlertFilter').addEventListener('click', () => {
    state.severityFilter = 'all';
    state.unackOnly = false;
    state.alertHost = 'all';
    state.alertKeyword = '';
    state.alertTime = '0';
    $('severityChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.severity === 'all'));
    $('unackOnly').checked = false;
    $('alertHostFilter').value = 'all';
    $('alertKeyword').value = '';
    $('alertTimeFilter').value = '0';
    state.alertSortBy = 'severity';
    state.alertSortDir = 'desc';
    $('alertSortBy').value = 'severity';
    $('alertSortDir').dataset.dir = 'desc';
    $('alertSortDir').querySelector('span').textContent = '降序';
    renderAlerts();
  });
  $('exportAlertsBtn').addEventListener('click', exportAlerts);
  $('exportAlertsFilterBtn').addEventListener('click', openExportAlertModal);

  // ---- 告警筛选导出面板 ----
  $('closeExportAlertModal').addEventListener('click', closeExportAlertModal);
  $('cancelExportAlertModal').addEventListener('click', closeExportAlertModal);
  $('exportAlertModal').addEventListener('click', (event) => {
    if (event.target === $('exportAlertModal')) closeExportAlertModal();
  });
  $('expSeverityChips').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    chip.classList.toggle('active');
  });
  $('expHostSearch').addEventListener('input', renderExportHostOptions);
  $('expScope').addEventListener('change', () => {
    // 切到历史范围时给个提示：历史数据受保留期限制
    const note = $('expNote');
    if ($('expScope').value === 'history') {
      note.textContent = '历史告警取自 Zabbix 事件记录，包含已恢复的告警；受数据保留期限制，超期数据无法查询。';
    } else {
      note.textContent = '当前范围只含尚未恢复的告警，与告警页所见完全一致。';
    }
  });
  $('expPreviewBtn').addEventListener('click', previewExportAlerts);
  $('submitExportAlert').addEventListener('click', submitExportAlerts);
  $('alertList').addEventListener('change', (event) => {
    if (event.target.classList.contains('alert-check')) {
      const id = event.target.dataset.id;
      if (event.target.checked) state.selectedAlerts.add(id);
      else state.selectedAlerts.delete(id);
      renderAlerts();
    }
    if (event.target.classList.contains('sev-select')) {
      runChangeSeverity([event.target.dataset.id], event.target.value);
    }
  });
  $('alertList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-ack]');
    if (button) runAcknowledge([button.dataset.ack]);
  });
  $('selectAllAlerts').addEventListener('change', (event) => {
    const rows = filteredAlerts();
    rows.forEach((item) => {
      if (event.target.checked) state.selectedAlerts.add(item.id);
      else state.selectedAlerts.delete(item.id);
    });
    renderAlerts();
  });
  $('batchAckBtn').addEventListener('click', () => runAcknowledge([...state.selectedAlerts]));
  $('batchSeverityBtn').addEventListener('click', () => runChangeSeverity([...state.selectedAlerts], $('batchSeverity').value));

  // 注意：不能直接传 openDeviceModal —— click 事件对象会被当成 device，
  // 导致新增时误判为编辑（主机名被禁用）、采集方式等字段回填成 "undefined"
  $('addDeviceBtn').addEventListener('click', () => openDeviceModal());
  $('closeDeviceModal').addEventListener('click', closeDeviceModal);
  $('cancelDeviceModal').addEventListener('click', closeDeviceModal);
  $('deviceModal').addEventListener('click', (event) => {
    if (event.target === $('deviceModal')) closeDeviceModal();
  });
  // 切换采集方式 → 端口跟着换成该方式的默认端口
  $('devMode').addEventListener('change', () => syncDeviceMode(true));
  $('testSnmpBtn').addEventListener('click', probeNewDeviceSnmp);
  $('snmpProbeResult').addEventListener('click', (event) => {
    if (event.target.closest && event.target.closest('#useCliCollectBtn')) enableCliCollect();
  });
  $('cliProto').addEventListener('change', () => {
    const proto = $('cliProto').value === 'telnet' ? 'telnet' : 'ssh';
    $('cliPort').value = proto === 'telnet' ? '23' : '22';
  });
  // SNMP 版本变化只影响字段显隐，不动端口
  $('devSnmpVersion').addEventListener('change', () => syncDeviceMode(false));
  $('submitDevice').addEventListener('click', submitDevice);

  // ---- 设备详情（点击设备名称打开）----
  $('cliLoginBtn').addEventListener('click', () => {
    if (state.deviceDetailHostId) openCliTerminal(state.deviceDetailHostId);
  });
  $('closeCliTerminalModal').addEventListener('click', closeCliTerminal);
  $('cliTerminalModal').addEventListener('click', (event) => {
    if (event.target === $('cliTerminalModal')) closeCliTerminal();
    const q = event.target.closest && event.target.closest('[data-term-cmd]');
    if (q) {
      cliTerminalPushHistory(q.dataset.termCmd);
      sendCliCommand(q.dataset.termCmd);
    }
  });
  $('cliTerminalReconnect').addEventListener('click', disconnectCliTerminal);
  $('cliTerminalClearBtn').addEventListener('click', () => {
    const screen = $('cliTerminalScreen');
    if (screen) screen.textContent = '';
  });
  $('cliTerminalConnectBtn').addEventListener('click', () => {
    if (!state.cliTerminalHostId) return;
    connectCliTerminal(state.cliTerminalHostId, cliTerminalFormValues());
  });
  $('cliTerminalConnect').addEventListener('click', (event) => {
    const btn = event.target.closest && event.target.closest('[data-term-proto]');
    if (btn) selectCliProtocol(btn.dataset.termProto);
  });
  window.addEventListener('beforeunload', closeCliTerminal);
  // 点击黑窗口任意空白处直接聚焦内联输入行（有选中文本时放行复制）
  const consoleEl = $('cliTerminalConsole');
  if (consoleEl && consoleEl.addEventListener) {
    // 分页暂停时用空格继续输出（捕获阶段优先拦截，避免空格进入命令行）
    consoleEl.addEventListener('keydown', (event) => {
      if (event.target && event.target.closest && event.target.closest('button')) return;
      if (!cliTerminalHandleMoreKey(event)) return;
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    }, true);
    consoleEl.addEventListener('click', (event) => {
      if (event.target && event.target.closest && event.target.closest('button')) return;
      if (event.target === $('cliTerminalInput')) return;
      const sel = typeof window !== 'undefined' && window.getSelection
        ? String(window.getSelection() || '') : '';
      if (sel) return;
      cliTerminalFocusInput();
    });
  }
  // 分页提示条上的「空格继续」按钮
  const pagingBtn = document.querySelector && document.querySelector('[data-term-more]');
  if (pagingBtn && pagingBtn.addEventListener) {
    pagingBtn.addEventListener('click', (event) => {
      event.preventDefault();
      sendCliRaw(' ');
    });
  }
  // 焦点落在输出区时，直接键入字符自动转入内联输入
  $('cliTerminalScreen').addEventListener('keydown', (event) => {
    if (!event.key || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
    const input = $('cliTerminalInput');
    if (!input) return;
    event.preventDefault();
    cliTerminalFocusInput();
    cliTerminalInsertText(input, event.key);
  });
  $('cliTerminalInput').addEventListener('keydown', (event) => {
    const input = event.target;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const cmd = cliReadInput(input).trim();
      cliWriteInput(input, '');
      cliTerminalResetCompletion();
      if (!cmd) return;
      cliTerminalPushHistory(cmd);
      sendCliCommand(cmd);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      cliHandleTab(input, event.shiftKey);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      cliTerminalHistoryPrev(input);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      cliTerminalHistoryNext(input);
      return;
    }
    if (event.key === 'c' && (event.ctrlKey || event.metaKey)) {
      const sel = typeof window !== 'undefined' && window.getSelection
        ? String(window.getSelection() || '') : '';
      if (sel) return; // 有选中文本时保持浏览器默认复制
      event.preventDefault();
      if (sendCliRaw('\x03')) cliTerminalAppend('^C\n');
      return;
    }
    if (event.key === 'l' && event.ctrlKey) {
      event.preventDefault();
      const screen = $('cliTerminalScreen');
      if (screen) screen.textContent = '';
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      cliTerminalResetCompletion();
    }
  });
  $('cliTerminalInput').addEventListener('paste', cliTerminalHandlePaste);
  $('cliTerminalInput').addEventListener('input', () => {
    const input = $('cliTerminalInput');
    if (input && /[\r\n]/.test(String(input.textContent || ''))) {
      cliWriteInput(input, cliReadInput(input));
    }
    cliTerminalResetCompletion();
  });
  $('closeDeviceDetailModal').addEventListener('click', closeDeviceDetail);
  $('reloadDeviceDetail').addEventListener('click', reloadDeviceDetail);
  $('deviceDetailModal').addEventListener('click', (event) => {
    if (event.target === $('deviceDetailModal')) {
      closeDeviceDetail();
      return;
    }
    const chartBtn = event.target.closest('[data-if-chart]');
    if (chartBtn) {
      loadInterfaceChart(chartBtn.dataset.ifChart, '24h');
      return;
    }
    const rangeBtn = event.target.closest('[data-if-range]');
    if (rangeBtn && state.deviceInterfaceChart) {
      loadInterfaceChart(state.deviceInterfaceChart.name, rangeBtn.dataset.ifRange);
      return;
    }
    if (event.target.closest('[data-if-close]')) {
      state.deviceInterfaceChart = null;
      renderDeviceDetail();
      return;
    }
    const filter = event.target.closest('[data-detail-filter]');
    if (filter) {
      state.deviceDetailFilter = filter.dataset.detailFilter;
      renderDeviceDetail();
      return;
    }
    const expand = event.target.closest('[data-detail-expand]');
    if (expand) {
      state.deviceDetailExpanded = !state.deviceDetailExpanded;
      renderDeviceDetail();
    }
  });
  // 接口搜索：边输入边过滤，重绘后把焦点与光标还给输入框
  $('deviceDetailModal').addEventListener('input', (event) => {
    const input = event.target;
    if (!input || input.id !== 'ifSearchInput') return;
    state.deviceDetailKeyword = input.value || '';
    state.deviceDetailExpanded = false;
    renderDeviceDetail();
    const next = $('ifSearchInput');
    if (next && typeof next.focus === 'function') {
      next.focus();
      if (typeof next.setSelectionRange === 'function') {
        const end = String(next.value || '').length;
        try { next.setSelectionRange(end, end); } catch (_) {}
      }
    }
  });

  // ---- 设备：选择与删除 ----
  $('deviceRows').addEventListener('change', (event) => {
    const check = event.target.closest('.dev-check');
    if (!check) return;
    if (check.checked) state.selectedDevices.add(check.dataset.id);
    else state.selectedDevices.delete(check.dataset.id);
    renderDevices();
  });
  $('deviceRows').addEventListener('click', (event) => {
    const action = event.target.closest('[data-dev-action]');
    if (action) {
      if (state.devActionMenu && state.devActionMenu.id === action.dataset.devAction) closeDevActionMenu();
      else openDevActionMenu(action);
      return;
    }
    // 点击设备名称 → 打开设备详情（占用率 / 温度 / 功率 / 接口状态与吞吐率）
    const detail = event.target.closest('[data-device-detail]');
    if (detail) openDeviceDetail(detail.dataset.deviceDetail);
  });
  $('devActionMenu').addEventListener('click', (event) => {
    const item = event.target.closest('[data-dev-act]');
    if (item) runDevAction(item.dataset.devAct);
  });
  document.addEventListener('click', (event) => {
    if (!state.devActionMenu) return;
    if (event.target.closest && (event.target.closest('#devActionMenu') || event.target.closest('[data-dev-action]'))) return;
    closeDevActionMenu();
  });
  window.addEventListener('scroll', closeDevActionMenu, true);
  $('selectAllDevices').addEventListener('change', (event) => {
    const keyword = state.deviceSearch.trim().toLowerCase();
    const rows = state.devices.filter((item) =>
      (state.groupFilter === 'all' || (item.groups || []).includes(state.groupFilter) || item.group === state.groupFilter) &&
      (state.typeFilter === 'all' || item.type === state.typeFilter) &&
      (state.statusFilter === 'all' || item.status === state.statusFilter) &&
      (!keyword || item.name.toLowerCase().includes(keyword) || item.ip.toLowerCase().includes(keyword) || String(item.displayIp || '').toLowerCase().includes(keyword))
    );
    rows.forEach((item) => {
      if (event.target.checked) state.selectedDevices.add(item.id);
      else state.selectedDevices.delete(item.id);
    });
    renderDevices();
  });
  $('batchDeleteDevicesBtn').addEventListener('click', () => deleteDevices(Array.from(state.selectedDevices)));

  // ---- 设备：导入导出 ----
  $('importDevicesBtn').addEventListener('click', openImportDeviceModal);
  $('closeImportDeviceModal').addEventListener('click', closeImportDeviceModal);
  $('cancelImportDevice').addEventListener('click', closeImportDeviceModal);
  $('importDeviceModal').addEventListener('click', (event) => {
    if (event.target === $('importDeviceModal')) closeImportDeviceModal();
  });
  $('importDeviceFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      $('importDeviceText').value = text;
      renderImportDevicePreview(text);
    } catch (err) {
      toast('读取文件失败：' + err.message, true);
    }
  });
  $('importDeviceText').addEventListener('input', (event) => renderImportDevicePreview(event.target.value));
  $('submitImportDevice').addEventListener('click', submitImportDevice);
  $('exportDevicesBtn').addEventListener('click', exportDevices);
  $('downloadImportTemplateBtn').addEventListener('click', () => {
    downloadUrl('/api/hosts/import-template');
    toast('导入模板已下载，请按示例填写后上传');
  });

  // ---- 设备分组（设备列表的子功能） ----
  const chipsBox = $('groupFilterChips');
  chipsBox.addEventListener('click', (event) => {
    // 刚刚完成一次拖拽排序时，抑制随之而来的 click，避免误触发筛选
    if (state.suppressChipClick) { state.suppressChipClick = false; return; }
    const chip = event.target.closest('.chip');
    if (chip) setGroupFilter(chip.dataset.group);
  });

  /* ---- 分组标签拖拽排序 ----
   * 用 Pointer Events 实现：按住标签拖动，其余标签实时让位，松手落位。
   * 「全部设备」是固定筛选项，不参与排序，始终留在最前。
   */
  let chipDrag = null;
  chipsBox.addEventListener('pointerdown', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip || chip.classList.contains('chip-fixed')) return;
    if (event.button !== 0) return;
    const rect = chip.getBoundingClientRect();
    chipDrag = {
      chip,
      startX: event.clientX,
      startY: event.clientY,
      // 抓取点在标签内的偏移：拖拽时标签要「粘」在鼠标的这个相对位置上
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      moved: false,
      placeholderIndex: Array.prototype.indexOf.call(chipsBox.children, chip)
    };
  });
  window.addEventListener('pointermove', (event) => {
    if (!chipDrag) return;
    const dx = event.clientX - chipDrag.startX;
    const dy = event.clientY - chipDrag.startY;
    if (!chipDrag.moved) {
      // 移动 5px 才算拖动，避免普通点击被误判成排序
      if (Math.abs(dx) + Math.abs(dy) < 5) return;
      chipDrag.moved = true;
      chipDrag.chip.classList.add('chip-dragging');
      document.body.classList.add('chip-sorting');
    }
    const chip = chipDrag.chip;
    // 1) 先命中检测 + 重排（insertBefore 会改变标签在 flex 里的布局位置）
    const chips = Array.prototype.slice.call(chipsBox.querySelectorAll('.chip:not(.chip-dragging)'));
    let target = null;
    let before = true;
    for (const el of chips) {
      const r = el.getBoundingClientRect();
      if (event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) {
        target = el;
        before = event.clientX < r.left + r.width / 2;
        break;
      }
    }
    if (target) {
      if (before) chipsBox.insertBefore(chip, target);
      else chipsBox.insertBefore(chip, target.nextSibling);
    }
    // 2) 再按「当前布局位置」重算位移。
    //    不能沿用相对起点的固定 dx/dy —— insertBefore 后布局基准变了，
    //    旧偏移会叠加在新基准上，越拖越偏。
    chip.style.transform = '';
    const base = chip.getBoundingClientRect();
    chip.style.transform = `translate(${event.clientX - chipDrag.grabX - base.left}px, ${event.clientY - chipDrag.grabY - base.top}px)`;
    chip.style.zIndex = '30';
  });
  window.addEventListener('pointerup', () => {
    if (!chipDrag) return;
    const { chip, moved } = chipDrag;
    chipDrag = null;
    chip.classList.remove('chip-dragging');
    chip.style.transform = '';
    chip.style.zIndex = '';
    document.body.classList.remove('chip-sorting');
    if (!moved) return;
    // 读取当前 DOM 顺序写回状态并持久化（跳过固定的「全部设备」）
    const order = Array.prototype.slice
      .call(chipsBox.querySelectorAll('.chip'))
      .filter((el) => !el.classList.contains('chip-fixed'))
      .map((el) => el.dataset.group)
      .filter(Boolean);
    saveGroupOrder(order);
    state.suppressChipClick = true;
    toast('分组标签顺序已调整');
  });

  $('manageGroupsBtn').addEventListener('click', openGroupManageModal);
  $('closeGroupManageModal').addEventListener('click', closeGroupManageModal);
  $('groupManageModal').addEventListener('click', (event) => {
    if (event.target === $('groupManageModal')) closeGroupManageModal();
  });
  $('groupSearch').addEventListener('input', (event) => {
    state.groupSearch = event.target.value;
    renderGroups();
  });
  $('groupRows').addEventListener('click', (event) => {
    const view = event.target.closest('[data-view-group]');
    if (view) {
      closeGroupManageModal();
      setGroupFilter(view.dataset.viewGroup);
      switchView('devices');
      return;
    }
    const rename = event.target.closest('[data-rename-group]');
    if (rename) return openGroupModal(rename.dataset.renameGroup, rename.dataset.groupName);
    const del = event.target.closest('[data-del-group]');
    if (del) deleteGroups([del.dataset.delGroup]);
  });
  $('addGroupBtn').addEventListener('click', () => openGroupModal());
  $('closeGroupModal').addEventListener('click', closeGroupModal);
  $('cancelGroupModal').addEventListener('click', closeGroupModal);
  $('groupModal').addEventListener('click', (event) => {
    if (event.target === $('groupModal')) closeGroupModal();
  });
  $('submitGroup').addEventListener('click', submitGroup);
  $('groupNameInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitGroup();
  });

  // ---- 模板 ----
  $('templateChips').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    state.templateFilter = chip.dataset.tpl;
    $('templateChips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderTemplates();
  });
  $('templateSearch').addEventListener('input', (event) => {
    state.templateSearch = event.target.value;
    renderTemplates();
  });
  $('templateRows').addEventListener('change', (event) => {
    const check = event.target.closest('.tpl-check');
    if (!check) return;
    if (check.checked) state.selectedTemplates.add(check.dataset.id);
    else state.selectedTemplates.delete(check.dataset.id);
    renderTemplates();
  });
  $('templateRows').addEventListener('click', (event) => {
    const button = event.target.closest('[data-link-tpl]');
    if (button) openLinkTemplateModal(button.dataset.linkTpl);
  });
  $('selectAllTemplates').addEventListener('change', (event) => {
    filteredTemplates().forEach((item) => {
      if (event.target.checked) state.selectedTemplates.add(item.id);
      else state.selectedTemplates.delete(item.id);
    });
    renderTemplates();
  });
  $('exportTemplatesBtn').addEventListener('click', exportTemplates);
  $('importTemplatesBtn').addEventListener('click', openImportTemplateModal);
  $('closeImportTemplateModal').addEventListener('click', closeImportTemplateModal);
  $('cancelImportTemplate').addEventListener('click', closeImportTemplateModal);
  $('importTemplateModal').addEventListener('click', (event) => {
    if (event.target === $('importTemplateModal')) closeImportTemplateModal();
  });
  $('importTemplateFile').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      $('importTemplateText').value = await file.text();
    } catch (err) {
      toast('读取文件失败：' + err.message, true);
    }
  });
  $('submitImportTemplate').addEventListener('click', submitImportTemplate);
  $('linkTemplateBtn').addEventListener('click', () => linkTemplate('link'));
  $('unlinkTemplateBtn').addEventListener('click', () => linkTemplate('unlink'));
  $('closeLinkTemplateModal').addEventListener('click', closeLinkTemplateModal);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    closeDevActionMenu();
    if (!$('deviceModal').hidden) closeDeviceModal();
    if (!$('cliTerminalModal').hidden) closeCliTerminal();
    if (!$('deviceDetailModal').hidden) closeDeviceDetail();
    if (!$('importDeviceModal').hidden) closeImportDeviceModal();
    if (!$('importTemplateModal').hidden) closeImportTemplateModal();
    if (!$('linkTemplateModal').hidden) closeLinkTemplateModal();
    if (!$('exportAlertModal').hidden) closeExportAlertModal();
  });

  $('saveConfig').addEventListener('click', async () => {
    const hint = $('saveHint');
    const address = $('cfgUrl').value.trim();
    const username = $('cfgUser').value.trim();
    const password = $('cfgPassword').value;
    const demo = $('cfgDemo').checked;

    // 前置校验 —— 在发请求前就给出明确提示
    if (!demo) {
      if (!address) {
        hint.className = 'save-hint error';
        hint.textContent = '请填写 Zabbix 服务器地址';
        $('cfgUrl').focus();
        return;
      }
      if (!username) {
        hint.className = 'save-hint error';
        hint.textContent = '请填写 Zabbix 账号';
        $('cfgUser').focus();
        return;
      }
      if (!password) {
        hint.className = 'save-hint error';
        hint.textContent = '请填写 Zabbix 密码';
        $('cfgPassword').focus();
        return;
      }
    }

    hint.className = 'save-hint';
    hint.textContent = '正在连接…';

    try {
      // 1) 先探测地址 —— 用户只填服务器地址，平台自动找 API 端点。
      //    探测不到**不阻断保存**：只要与 zabbix 互通就能连，
      //    网络可能只是此刻不通，先存下来，后续调用时再判定。
      let endpoint = address;
      if (!demo) {
        const resolved = await postJson('/api/zabbix/resolve', { address });
        if (resolved.ok) {
          endpoint = resolved.endpoint;
        } else {
          endpoint = resolved.endpoint || address;
          setConnProbe(resolved.error || '尚未连通 Zabbix', 'warn', resolved.hint);
        }
      }

      // 2) 保存（提交的必须是完整端点，不能是用户输入的服务器地址）
      const payload = {
        zabbixUrl: endpoint,
        username,
        password,
        demo,
        cacheTtl: Number($('cfgTtl').value) || 30,
        authMode: $('cfgAuthMode').value,
        allowZabbixProxy: $('cfgAllowProxy') ? $('cfgAllowProxy').checked : false
      };
      const token = $('cfgToken').value.trim();
      if (token) payload.token = token;

      state.config = await postJson('/api/config', payload);
      fillConfigForm();

      // 3) 回填探测结果 + 重新加载数据
      if (!demo) {
        const check = await postJson('/api/zabbix/test-connection', { address: endpoint, username, password });
        if (check.ok) {
          // 已连通：数据接口受限也仍算连接成功，只是附一句提醒
          const detail = 'Zabbix ' + (check.version || '?')
            + (check.hostCount != null ? ' · ' + check.hostCount + ' 台设备' : '');
          setConnProbe('已连接 · ' + detail, check.limited ? 'warn' : 'ok', check.hint);
          hint.className = check.limited ? 'save-hint warn' : 'save-hint';
          hint.textContent = check.limited
            ? '已连通（数据读取受限）· ' + detail
            : '已连接，正在加载数据';
        } else {
          const msg = check.error || '连接失败';
          setConnProbe(msg, 'err', check.hint);
          hint.className = 'save-hint error';
          // 主提示（按钮旁）也带 hint 首行 —— 否则关键建议藏在下方提示条里
          hint.textContent = '已保存，尚未连通：' + msg
            + (check.hint ? '　' + firstLineOf(check.hint) : '');
        }
      } else {
        hint.textContent = '已保存（演示模式），正在重新加载数据';
      }
      await loadAll(true);
      setTimeout(() => { if (hint.textContent.indexOf('正在') >= 0) hint.textContent = ''; }, 5000);
    } catch (err) {
      hint.className = 'save-hint error';
      hint.textContent = '保存失败：' + err.message;
    }
  });

  // ---- 地址输入框：失焦后自动探测 ----
  $('cfgUrl').addEventListener('blur', async () => {
    const address = $('cfgUrl').value.trim();
    if (!address) { setConnProbe('', ''); return; }
    setConnProbe('正在探测 ' + address + '…', 'busy');
    try {
      const resolved = await postJson('/api/zabbix/resolve', { address });
      if (resolved.ok) {
        const extra = resolved.verified
          ? '已找到 Zabbix API（' + resolved.version + '）'
          : '地址看起来完整，未做联网验证';
        setConnProbe('地址可用 · ' + extra, 'ok');
      } else {
        setConnProbe(resolved.error || '探测失败', 'err', resolved.hint);
      }
    } catch (err) {
      setConnProbe('探测失败：' + err.message, 'err');
    }
  });

  // ---- 设置页：状态与快捷操作 ----
  // 「测试连接」：用表单当前填写的地址+账号+密码做一次真实连通性验证。
  // 不依赖已保存的配置 —— 用户填完就能立刻知道能不能连上。
  $('testConnectionBtn').addEventListener('click', async () => {
    const hint = $('testHint');
    const address = $('cfgUrl').value.trim();
    const username = $('cfgUser').value.trim();
    const password = $('cfgPassword').value;

    if (!address) { hint.className = 'save-hint error'; hint.textContent = '请先填写 Zabbix 服务器地址'; $('cfgUrl').focus(); return; }
    if (!username) { hint.className = 'save-hint error'; hint.textContent = '请先填写 Zabbix 账号'; $('cfgUser').focus(); return; }
    if (!password) { hint.className = 'save-hint error'; hint.textContent = '请先填写 Zabbix 密码'; $('cfgPassword').focus(); return; }

    hint.className = 'save-hint';
    hint.textContent = '正在测试连接…';
    setConnProbe('正在测试连接…', 'busy');
    try {
      const result = await postJson('/api/zabbix/test-connection', { address, username, password });
      if (result.ok) {
        const msg = '已连接 · Zabbix ' + (result.version || '?')
          + (result.hostCount != null ? ' · ' + result.hostCount + ' 台设备' : '');
        hint.className = result.limited ? 'save-hint warn' : 'save-hint';
        hint.textContent = result.limited ? '已连通（数据读取受限）· ' + msg : msg;
        setConnProbe(msg, result.limited ? 'warn' : 'ok', result.hint || ('接口地址 ' + result.endpoint));
      } else {
        hint.className = 'save-hint error';
        hint.textContent = (result.error || '连接失败')
          + (result.hint ? '　' + firstLineOf(result.hint) : '');
        setConnProbe(result.error || '连接失败', 'err', result.hint);
      }
    } catch (err) {
      hint.className = 'save-hint error';
      hint.textContent = '连接失败：' + err.message;
      setConnProbe('连接失败：' + err.message, 'err');
    }
  });
  $('clearCacheBtn').addEventListener('click', async () => {
    try {
      await postJson('/api/cache/clear', {});
      toast('数据缓存已清除');
      await loadAll(true);
    } catch (err) {
      toast('清除缓存失败：' + err.message, true);
    }
  });
  $('settingsResetLayout').addEventListener('click', async () => {
    const ok = await confirmDialog('恢复默认布局', '将总览布局恢复为初始状态，是否继续？', '恢复默认');
    if (!ok) return;
    snapshotLayout();
    state.modules = DEFAULT_MODULES.map((m) => ({ ...m }));
    state.moduleItems = {};
    saveLayout();
    renderDash();
    toast('已恢复默认布局，可从总览编辑栏撤销');
  });
  $('settingsExportDevices').addEventListener('click', () => {
    const params = new URLSearchParams();
    if (state.typeFilter !== 'all') params.set('type', state.typeFilter);
    if (state.groupFilter !== 'all') params.set('group', state.groupFilter);
    downloadUrl('/api/hosts/export' + (params.toString() ? '?' + params.toString() : ''));
    toast('设备清单已导出为 CSV');
  });
  $('settingsGoTemplates').addEventListener('click', () => switchView('templates'));
  $('settingsReload').addEventListener('click', async () => {
    await loadAll(true);
    if (state.view === 'templates') await loadTemplates();
    toast('数据已重新加载');
  });
}

(async function init() {
  state.modules = loadLayout();
  state.groupOrder = loadGroupOrder();
  let savedTheme = 'blue';
  try { savedTheme = localStorage.getItem('jiankong-theme') || 'blue'; } catch (_) {}
  applyTheme(savedTheme);
  renderThemeGrid();
  initSidebar();
  initModalScrollLock();
  bindEvents();
  syncDeviceMode();
  startClockTicker();
  updateUndoBtn();
  renderDash();
  try {
    state.config = await api('/api/config');
    fillConfigForm();
  } catch (err) {
    setError(err.message);
  }
  await loadAll(false);
})();
