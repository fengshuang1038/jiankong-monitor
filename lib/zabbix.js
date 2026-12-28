'use strict';

const fs = require('fs');
const path = require('path');
const collectSource = require('./collect-source');

// 配置文件路径：可用 ZABBIX_CONFIG_FILE 覆盖（测试与多实例部署用）
// 配置路径优先级：
//   1. ZABBIX_CONFIG_FILE 显式指定（测试与多实例部署）
//   2. INSTALL_DIR/config/local.json —— 安装目录根，**跨版本保留**
//   3. <项目目录>/config/local.json —— 直接在源码目录运行时
//
// ⚠️ 不要用 <app 目录>/config/local.json：
//    app/ 每次升级都会被替换，配置放那里会在升级时丢失。
const CONFIG_FILE = process.env.ZABBIX_CONFIG_FILE
  || (process.env.INSTALL_DIR
    ? path.join(process.env.INSTALL_DIR, 'config', 'local.json')
    : path.join(__dirname, '..', 'config', 'local.json'));

const DEFAULTS = {
  zabbixUrl: '',
  token: '',
  username: 'Admin',
  password: 'zabbix',
  port: 8080,
  cacheTtl: 30,
  verifyTls: true,
  authMode: 'auto',
  demo: true,
  // Zabbix 官方界面入口开关（反向代理到 /zabbix）。
  //
  // 定位调整：本平台是 Zabbix 的**前端优化与简化层**，不是替代品 ——
  // 官方界面是 Zabbix 能力的一部分，需要时随时可达，不必藏起来。
  // 因此默认开放；只有明确希望「只留精简视图」时才关掉。
  allowZabbixProxy: true
};

function loadConfig() {
  let fileConfig = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('[config] 读取本地配置失败:', err.message);
  }
  const envConfig = {
    zabbixUrl: process.env.ZABBIX_URL,
    token: process.env.ZABBIX_TOKEN,
    username: process.env.ZABBIX_USER,
    password: process.env.ZABBIX_PASSWORD,
    port: process.env.PORT ? Number(process.env.PORT) : undefined,
    demo: process.env.DEMO_MODE === 'true' ? true : process.env.DEMO_MODE === 'false' ? false : undefined,
    allowZabbixProxy: process.env.ALLOW_ZABBIX_PROXY === 'true' ? true
      : process.env.ALLOW_ZABBIX_PROXY === 'false' ? false : undefined
  };
  const merged = { ...DEFAULTS, ...fileConfig };
  for (const [key, value] of Object.entries(envConfig)) {
    if (value !== undefined && value !== '') merged[key] = value;
  }
  return merged;
}

function saveConfig(patch) {
  const current = loadConfig();
  const next = { ...current };
  const allowed = ['zabbixUrl', 'token', 'username', 'password', 'port', 'cacheTtl', 'verifyTls', 'authMode', 'demo',
    'allowZabbixProxy'];
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  }
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  session = null;
  cache.clear();
  return loadConfig();
}

function publicConfig(config = loadConfig()) {
  const publicUrl = require('./public-url');
  const urls = publicUrl.resolveZabbixUrls(config.zabbixUrl || '');
  return {
    // 对外可用地址：复制出去就能用（容器内地址会经平台 /zabbix/ 反向代理暴露）
    zabbixUrl: urls.public,
    // 内部连接地址：平台自己调用时用的，只读展示，不给用户改
    internalZabbixUrl: urls.internal,
    zabbixUrlProxied: urls.proxied,
    username: config.username || '',
    tokenSet: Boolean(config.token),
    authMode: config.authMode || 'auto',
    demo: Boolean(config.demo),
    connected: Boolean(config.zabbixUrl && (config.token || config.username)),
    cacheTtl: config.cacheTtl,
    port: config.port,
    // Zabbix 原生界面反向代理是否开启（默认关闭）
    allowZabbixProxy: Boolean(config.allowZabbixProxy)
  };
}

let rpcId = 0;
let session = null;
let sessionExpireAt = 0;
let cookieSession = null;
const cache = new Map();

function isAuthFailure(err) {
  return /not authorized|unauthorized|invalid token/i.test(err.message || '');
}

const DEFAULT_TIMEOUT = 12000;

/**
 * delete 类方法的 params 归一化。
 *
 * Zabbix 8.0 的删除方法要求 params 是**裸数组**：
 *   host.delete([123])              ✓
 *   host.delete({hostids:[123]})    ✗ "Invalid parameter "/1": a number is expected"
 *   item.delete({itemids:[123]})    ✗ 同上
 *
 * 调用方习惯写对象形式，这里统一转成裸数组，避免各处踩坑。
 */
function normalizeDeleteParams(method, params) {
  if (!/\.delete$/.test(String(method || ''))) return params;
  if (Array.isArray(params)) return params;
  if (params && typeof params === 'object') {
    const keys = Object.keys(params);
    // {hostids:[...]} / {itemids:[...]} / {templateids:[...]} → 取第一个数组值
    if (keys.length === 1 && Array.isArray(params[keys[0]])) return params[keys[0]];
  }
  return params;
}

async function rawCall(method, params, auth, legacyAuth = false, cookie = null, timeoutMs = DEFAULT_TIMEOUT) {
  const config = loadConfig();
  if (!config.zabbixUrl) throw new Error('尚未配置 Zabbix API 地址');
  const payload = {
    jsonrpc: '2.0',
    method,
    params,
    id: ++rpcId
  };
  const headers = {
    'Content-Type': 'application/json-rpc',
    'Accept': 'application/json'
  };
  if (auth && legacyAuth) payload.auth = auth;
  if (auth && !legacyAuth) headers.Authorization = `Bearer ${auth}`;
  if (cookie) headers.Cookie = `zbx_session=${cookie}`;
  const response = await fetch(config.zabbixUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Zabbix API HTTP ${response.status}`);
  const json = await response.json();
  if (json.error) throw new Error(`${json.error.message || 'Zabbix API 错误'}${json.error.data ? '：' + json.error.data : ''}`);
  return json.result;
}

async function getCookieSession(force = false) {
  if (cookieSession && !force) return cookieSession;
  const config = loadConfig();
  if (!config.username || !config.password) {
    throw new Error('Token 认证失败，且未配置 Zabbix 用户名和密码，无法使用会话认证');
  }
  const baseUrl = config.zabbixUrl.replace(/\/api_jsonrpc\.php\/?$/, '');
  const response = await fetch(`${baseUrl}/index.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      name: config.username,
      password: config.password,
      autologin: '1',
      enter: 'Sign in'
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(12000)
  });
  const setCookie = response.headers.get('set-cookie') || '';
  const match = setCookie.match(/zbx_session=([^;]+)/);
  if (!match) throw new Error('Zabbix 前端登录失败，请检查用户名和密码');
  cookieSession = match[1];
  return cookieSession;
}

async function callWithCookie(method, params, legacy, isRetry, timeoutMs = DEFAULT_TIMEOUT) {
  const cookie = await getCookieSession();
  try {
    return await rawCall(method, params, null, legacy, cookie, timeoutMs);
  } catch (err) {
    if (!isRetry && isAuthFailure(err)) {
      cookieSession = null;
      return callWithCookie(method, params, legacy, true, timeoutMs);
    }
    throw err;
  }
}

let apiVersionValue = null;

async function getApiVersion() {
  if (apiVersionValue) return apiVersionValue;
  apiVersionValue = await rawCall('apiinfo.version', {}, null);
  return apiVersionValue;
}

function needsLegacyAuth(version) {
  const parts = String(version || '').split('.').map(Number);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  return major < 6 || (major === 6 && minor < 4);
}

async function getAuth() {
  const config = loadConfig();
  if (config.token) return config.token;
  const version = await getApiVersion();
  if (!session || Date.now() > sessionExpireAt) {
    session = await rawCall('user.login', { username: config.username, password: config.password }, null, needsLegacyAuth(version));
    sessionExpireAt = Date.now() + 25 * 60 * 1000;
  }
  return session;
}

/**
 * 调用 Zabbix API。
 * options.timeout 可单独放宽超时（配置导入等重操作会明显超过默认的 12s）。
 */
/**
 * 用 API 会话（user.login 拿到的令牌）调用。
 *
 * 与 cookie 路径的区别：只走 API，不需要访问 Zabbix 前端登录页。
 * 好处是对「禁用了前端登录」或「前端路径非 /index.php」的部署更可靠。
 */
async function callWithApiSession(method, params, legacy, isRetry, timeoutMs) {
  const token = await getAuth();
  try {
    return await rawCall(method, params, token, legacy, null, timeoutMs);
  } catch (err) {
    if (!isRetry && isAuthFailure(err)) {
      // 会话失效 → 重新登录再试一次
      session = null;
      sessionExpireAt = 0;
      return callWithApiSession(method, params, legacy, true, timeoutMs);
    }
    throw err;
  }
}

async function call(method, params = {}, options = {}) {
  const config = loadConfig();
  const timeoutMs = Number(options.timeout) || DEFAULT_TIMEOUT;
  const payload = normalizeDeleteParams(method, params);
  const legacy = needsLegacyAuth(await getApiVersion());
  const mode = config.authMode || 'auto';
  if (mode === 'cookie') return callWithCookie(method, payload, legacy, false, timeoutMs);
  if (config.token && mode !== 'cookie') {
    try {
      return await rawCall(method, payload, config.token, legacy, null, timeoutMs);
    } catch (err) {
      if (isAuthFailure(err) && config.username && config.password) {
        return callWithCookie(method, payload, legacy, false, timeoutMs);
      }
      throw err;
    }
  }
  // auto 模式（账号密码，无 Token）：
  //   先走 API 会话（user.login + Bearer）—— 设置页的「测试连接」也是这么验证的，
  //   两边路径必须一致，否则会出现「测试连接通过但保存后拉不到数据」。
  //   API 会话不可用时再回退到 cookie 会话。
  if (mode === 'auto' && config.username && config.password) {
    try {
      return await callWithApiSession(method, payload, legacy, false, timeoutMs);
    } catch (err) {
      if (config.username && config.password) {
        return callWithCookie(method, payload, legacy, false, timeoutMs);
      }
      throw err;
    }
  }
  return callWithCookie(method, payload, legacy, false, timeoutMs);
}

async function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expires) return hit.value;
  const value = await producer();
  cache.set(key, { value, expires: Date.now() + ttl * 1000 });
  return value;
}

function deviceType(name, groups, tags, templates = []) {
  const text = [name, ...groups, ...templates, ...tags.map((t) => `${t.tag}:${t.value}`)].join(' ').toLowerCase();
  if (/network|switch|router|firewall|snmp|huawei|h3c|comware|ruijie|vrp|网络|交换|路由|防火墙|交换机/.test(text)) return 'network';
  if (/vmware|hypervisor|虚拟化|esxi|ipmi|host/.test(text)) return 'host';
  if (/server|linux|windows|agent|数据库|服务器|超融合/.test(text)) return 'server';
  return 'other';
}

/**
 * 选出主机「实际在用」的接口。
 *
 * 判定顺序：
 *   1. 被监控项引用最多的接口（真正在采集的就是它）
 *   2. 该类型的 main 接口
 *   3. 第一个接口
 *
 * 切换采集方式后主机会同时存在新旧两个接口（旧的被监控项引用着、删不掉），
 * 此时只有按引用数才能选对 —— 数组顺序靠不住。
 */
function pickActiveInterface(host, usedMap) {
  const list = host.interfaces || [];
  if (!list.length) return {};
  if (usedMap && usedMap.size) {
    const scored = list
      .map((iface) => ({
        iface,
        used: usedMap.get(`${host.hostid}:${iface.interfaceid}`) || 0
      }))
      .filter((x) => x.used > 0);
    if (scored.length) {
      // 引用数相同则取 main 接口
      scored.sort((a, b) => (b.used - a.used) || (Number(b.iface.main) - Number(a.iface.main)));
      return scored[0].iface;
    }
  }
  return list.find((i) => String(i.main) === '1') || list[0];
}

function interfaceInfo(host, usedMap) {
  const preferred = pickActiveInterface(host, usedMap);
  const type = Number(preferred.type) || 0;
  const availableMap = { 0: 'unknown', 1: 'online', 2: 'offline' };
  return {
    ip: preferred.useip === '1' || preferred.useip === 1 ? preferred.ip : preferred.dns || preferred.ip || '-',
    port: preferred.port || '-',
    protocol: IFACE_TYPE_LABEL[type] || '未知',
    // 采集方式按真实接口类型推导：IPMI(3) / JMX(4) 不能当成 agent，
    // 否则前端回填后会凭空造出一个不存在的 agent 接口
    mode: IFACE_TYPE_TO_MODE[type] || 'agent',
    ifaceType: type,
    available: availableMap[preferred.available] || availableMap[host.available] || 'unknown'
  };
}

function normalizeHost(host, usedMap) {
  // Zabbix 8.0 中 host.get 的 selectGroups 会被静默忽略，
  // 主机所属分组要用 selectHostGroups 取，属性名为 hostgroups
  const groups = (host.hostgroups || host.groups || []).map((g) => g.name);
  const tags = host.tags || [];
  const tagObj = {};
  for (const tag of tags) tagObj[tag.tag] = tag.value;
  const iface = interfaceInfo(host, usedMap);
  // SNMP 版本取自**实际在用**的接口，供编辑弹窗回填真实版本（默认 v2c）
  const activeIface = pickActiveInterface(host, usedMap);
  const ifaceDetails = (activeIface.details && typeof activeIface.details === 'object' && !Array.isArray(activeIface.details))
    ? activeIface.details
    : {};
  const snmpVersion = Number(ifaceDetails.version) === 1 ? 1 : Number(ifaceDetails.version) === 3 ? 3 : 2;
  // Zabbix 8.0 中 host.get 的 selectTemplates 会被静默忽略，
  // 主机所关联的模板要用 selectParentTemplates 取
  const templateNames = (host.parentTemplates || []).map((item) => item.name);
  let type = deviceType(tagObj.device_type || '', groups.concat(host.name || ''), tags, templateNames);
  if (type === 'other') {
    if (iface.protocol === 'SNMP') type = 'network';
    else if (iface.protocol === 'IPMI') type = 'host';
    else if (iface.protocol === 'Zabbix Agent' || iface.protocol === 'JMX') type = 'server';
  }
  let status = iface.available;
  if (String(host.status) === '1') status = 'disabled';
  const statusLabel = { online: '在线', offline: '离线', unknown: '未知', disabled: '已停用' }[status];
  const typeLabel = { network: '网络设备', server: '服务器', host: '虚拟主机', other: '其他设备' }[type];
  // 注意：这里**不要**算对外显示地址。
  // fetchHosts 的结果有 30s 缓存，而对外地址依赖「本次请求的 Host」，
  // 写进这里会被缓存住 → 不同入口访问平台会串味。
  // 展示层映射统一在响应边界做（public-url.withDisplayAddresses）。
  return {
    id: host.hostid,
    name: host.name || host.host,
    host: host.host,
    ip: iface.ip,
    // ip 是 Zabbix 里的真实值：编辑回填、CSV 导出必须用它。
    // 对外显示用 displayIp，真实值副本用 rawIp，由响应边界补上。
    port: iface.port,
    protocol: iface.protocol,
    mode: iface.mode,
    snmpVersion,
    ifaceType: iface.ifaceType,
    group: groups[0] || '未分组',
    groups,
    templates: templateNames,
    type,
    typeLabel,
    status,
    statusLabel,
    problemCount: Number(host.problemCount || 0),
    description: (host.description || '').slice(0, 160)
  };
}

const SEVERITY = ['未分类', '信息', '警告', '一般严重', '严重', '灾难'];
const SEVERITY_KEY = ['info', 'info', 'warning', 'average', 'high', 'critical'];

/**
 * 告警名中文化。
 *
 * 生产上有 4000+ 个启用触发器，告警文案由 Zabbix 官方模板生成，格式统一但是英文。
 * 逐条硬编码不现实（新增模板立刻失配），因此分三层处理：
 *
 *   ① ALERT_TRANSLATIONS —— 精确规则。命中即整句替换，用于「结构固定 + 主体是变量」的
 *      告警（接口类告警：接口名是变量，其余固定）。**必须整条匹配**才生效。
 *   ② ALERT_GENERIC —— 通用模式。处理「主体固定 + 前后缀是变量」的告警
 *      （如 "Zabbix server: Utilization of unreachable poller processes over 75%"）。
 *   ③ ALERT_PHRASES —— 词组兜底词典。规则表都没命中时，按词组逐段替换，
 *      把剩下的英文片段换成中文，动态部分（接口名、IP、数值）原样保留。
 *
 * 顺序不能颠倒：精确规则优先，否则 "Link down" 会被词典提前替换掉，
 * 导致接口类规则匹配不到（原来的实现是「命中第一条就 break」，这里保留该语义）。
 */

/** ① 精确规则：整句匹配，命中即替换。$1/$2 对应捕获组。 */
const ALERT_TRANSLATIONS = [
  [/^Huawei VRP:\s*Interface\s+(.+?):\s*Link down\s*$/i, '华为VRP：接口 $1 链路断开'],
  [/^Huawei VRP:\s*Interface\s+(.+?):\s*Ethernet has changed to lower speed than it was before\s*$/i, '华为VRP：接口 $1 速率降低'],
  [/^Huawei VRP:\s*Interface\s+(.+?):\s*High bandwidth usage\s*(.*)$/i, '华为VRP：接口 $1 带宽使用率过高$2'],
  [/^Huawei VRP:\s*Interface\s+(.+?):\s*High error rate\s*(.*)$/i, '华为VRP：接口 $1 错误包率过高$2'],
  [/^Huawei VRP:\s*Interface\s+(.+?):\s*In half-duplex mode\s*$/i, '华为VRP：接口 $1 处于半双工模式'],
  [/^Huawei VRP:\s*MPU slot\s+(.+?):\s*Temperature is too low:\s*(.+)$/i, '华为VRP：主控板槽位 $1 温度过低（$2）'],
  [/^Huawei VRP:\s*No SNMP data collection\s*$/i, '华为VRP：无法采集 SNMP 数据'],
  [/^Huawei VRP:\s*High ICMP ping response time\s*$/i, '华为VRP：ICMP Ping 响应时间过长'],
  [/^Huawei VRP:\s*Unavailable by ICMP ping\s*$/i, '华为VRP：ICMP Ping 不可达'],
  [/^Huawei VRP:\s*High ICMP ping loss\s*(.*)$/i, '华为VRP：ICMP Ping 丢包率过高$1'],
  [/^Windows:\s*FS\s*\[(.+?)\]:\s*Space is critically low\s*(.*)$/i, 'Windows：磁盘 $1 空间严重不足$2'],
  [/^Windows:\s*FS\s*\[(.+?)\]:\s*Space is low\s*(.*)$/i, 'Windows：磁盘 $1 空间不足$2'],
  [/^Windows:\s*High memory utilization\s*(.*)$/i, 'Windows：内存使用率过高$1'],
  [/^Windows:\s*Zabbix agent is not available\s*(.*)$/i, 'Windows：Zabbix Agent 不可用$1'],
  [/^Windows:\s*System time is out of sync\s*(.*)$/i, 'Windows：系统时间不同步$1'],
  [/^Windows:\s*"(.+?)"\s*\((.+)\)\s*is not running\s*(.*)$/i, 'Windows：服务 $1 未运行$3'],
  [/^Windows:\s*"(.+?)"\s*is not running\s*(.*)$/i, 'Windows：服务 $1 未运行$2'],
  [/^Zabbix server:\s*Utilization of icmp pinger processes over\s*(.+)$/i, 'Zabbix Server：ICMP Pinger 进程利用率超过 $1'],
];

/**
 * ② 通用模式规则。
 *
 * 这些是 Zabbix 官方模板生成的固定句式，主体固定、前后是变量。
 * 与①不同，这里允许「句中匹配」，因为告警前缀（厂商/系统名）可能带各种变体。
 * 每条规则给出 [正则, 译文的构造方式]，用函数返回译文以支持多组捕获。
 */
const ALERT_GENERIC = [
  // Zabbix server / proxy 的各类进程利用率告警
  [/^(Zabbix server|Zabbix proxy):\s*Utilization of\s+(.+?)\s+processes\s+over\s*(.+)$/i,
    (m) => `Zabbix Server：${processLabel(m[2])}进程利用率超过 ${m[3]}`],
  [/^(Zabbix server|Zabbix proxy):\s*Utilization of\s+(.+?)\s+processes\s+is high\s*$/i,
    (m) => `Zabbix Server：${processLabel(m[2])}进程利用率过高`],
  [/^(Zabbix server|Zabbix proxy):\s*(\S.+?)\s+is too busy\s*$/i,
    (m) => `Zabbix Server：${processLabel(m[2])}过于繁忙`],
  [/^(Zabbix server|Zabbix proxy):\s*(?:Zabbix\s+)?queue\s+(.+?)\s+is too long\s*$/i,
    (m) => `Zabbix Server：${m[2]}队列过长`],
  [/^(Zabbix server|Zabbix proxy):\s*(.+?)\s+queue\s+is too long\s*$/i,
    (m) => `Zabbix Server：${m[2]}队列过长`],
  [/^(Zabbix server|Zabbix proxy):\s*(.+?)\s+is not available\s*$/i,
    (m) => `Zabbix Server：${m[2]}不可用`],
  [/^(Zabbix server|Zabbix proxy):\s*(.+?)\s+has been (?:restarted|reloaded)\s*$/i,
    (m) => `Zabbix Server：${m[2]}已重启`],
  [/^(Zabbix server|Zabbix proxy):\s*Cache is too small.*$/i,
    () => 'Zabbix Server：缓存过小'],

  // ICMP Ping 类
  [/^ICMP Ping:\s*.*$/i, () => 'ICMP Ping 探测异常'],
  [/^(.+?):\s*Unavailable by ICMP ping\s*$/i, (m) => `${vendorLabel(m[1])}：ICMP Ping 不可达`],
  [/^(.+?):\s*High ICMP ping loss\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：ICMP Ping 丢包率过高${m[2]}`],
  [/^(.+?):\s*High ICMP ping response time\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：ICMP Ping 响应时间过长${m[2]}`],
  [/^(.+?):\s*ICMP ping.*$/i, (m) => `${vendorLabel(m[1])}：ICMP Ping 探测异常`],

  // 网络设备接口类（跨厂商：Interface <名字>: <现象>）
  [/^(.+?):\s*Interface\s+(.+?):\s*Link down\s*$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 链路断开`],
  [/^(.+?):\s*Interface\s+(.+?):\s*Link up\s*$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 链路恢复`],
  [/^(.+?):\s*Interface\s+(.+?):\s*Ethernet has changed to lower speed than it was before\s*$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 速率降低`],
  [/^(.+?):\s*Interface\s+(.+?):\s*High bandwidth usage\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 带宽使用率过高${m[3]}`],
  [/^(.+?):\s*Interface\s+(.+?):\s*High error rate\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 错误包率过高${m[3]}`],
  [/^(.+?):\s*Interface\s+(.+?):\s*In half-duplex mode\s*$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} 处于半双工模式`],
  [/^(.+?):\s*Interface\s+(.+?):\s*(.+)$/i, (m) => `${vendorLabel(m[1])}：接口 ${m[2]} ${m[3]}`],

  // 通用可达性
  [/^(.+?):\s*No SNMP data collection\s*$/i, (m) => `${vendorLabel(m[1])}：无法采集 SNMP 数据`],
  [/^(.+?):\s*Zabbix agent is not available\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：Zabbix Agent 不可用${m[2]}`],
  [/^(.+?):\s*Zabbix agent is not reachable\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：Zabbix Agent 不可达${m[2]}`],
  [/^(.+?):\s*Host has been restarted\s*$/i, (m) => `${vendorLabel(m[1])}：主机已重启`],
  [/^(.+?):\s*Host name has been changed\s*$/i, (m) => `${vendorLabel(m[1])}：主机名已变更`],
  [/^(.+?):\s*System name has changed\s*$/i, (m) => `${vendorLabel(m[1])}：系统名称已变更`],
  [/^(.+?):\s*Version has changed\s*$/i, (m) => `${vendorLabel(m[1])}：版本已变更`],
  [/^(.+?):\s*Firmware has changed\s*$/i, (m) => `${vendorLabel(m[1])}：固件已变更`],
  [/^(.+?):\s*Operating system description has changed\s*$/i, (m) => `${vendorLabel(m[1])}：操作系统描述已变更`],
  [/^(.+?):\s*Device has been replaced\s*$/i, (m) => `${vendorLabel(m[1])}：设备已被替换`],
  [/^(.+?):\s*Device has been restarted\s*$/i, (m) => `${vendorLabel(m[1])}：设备已重启`],
  [/^(.+?):\s*MPU slot\s+(.+?):\s*High CPU utilization\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：主控板槽位 ${m[2]} CPU 使用率过高${m[3]}`],
  [/^(.+?):\s*MPU slot\s+(.+?):\s*High memory utilization\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：主控板槽位 ${m[2]} 内存使用率过高${m[3]}`],
  [/^(.+?):\s*MPU slot\s+(.+?):\s*Temperature is above critical threshold:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：主控板槽位 ${m[2]} 温度超过严重阈值${m[3]}`],
  [/^(.+?):\s*MPU slot\s+(.+?):\s*Temperature is above warning threshold:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：主控板槽位 ${m[2]} 温度超过告警阈值${m[3]}`],
  [/^(.+?):\s*MPU slot\s+(.+?):\s*(.+)$/i, (m) => `${vendorLabel(m[1])}：主控板槽位 ${m[2]} ${m[3]}`],
  [/^(.+?):\s*Temperature is too low:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：温度过低${m[2] ? '：' + m[2] : ''}`],
  [/^(.+?):\s*Temperature is too high:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：温度过高${m[2] ? '：' + m[2] : ''}`],
  [/^(.+?):\s*Temperature is above critical threshold:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：温度超过严重阈值${m[2] ? '：' + m[2] : ''}`],
  [/^(.+?):\s*Temperature is above warning threshold:?\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：温度超过告警阈值${m[2] ? '：' + m[2] : ''}`],
  [/^(.+?):\s*High CPU utilization\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：CPU 使用率过高${m[2]}`],
  [/^(.+?):\s*High memory utilization\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：内存使用率过高${m[2]}`],
  [/^(.+?):\s*CPU utilization is (?:too )?high\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：CPU 使用率过高${m[2]}`],
  [/^(.+?):\s*Memory utilization is (?:too )?high\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：内存使用率过高${m[2]}`],
  [/^(.+?):\s*Disk I\/O is overloaded\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：磁盘 I/O 过载${m[2]}`],
  [/^(.+?):\s*Load average is too high\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：系统负载过高${m[2]}`],
  [/^(.+?):\s*Too many processes\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：进程数过多${m[2]}`],
  [/^(.+?):\s*Storage space is critically low\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：存储空间严重不足${m[2]}`],
  [/^(.+?):\s*Storage space is low\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：存储空间不足${m[2]}`],
  [/^(.+?):\s*Service is down\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：服务已停止${m[2]}`],
  [/^(.+?):\s*Service has been restarted\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：服务已重启${m[2]}`],
  [/^(.+?):\s*"(.*?)"\s*(?:\((.*?)\))?\s*is not running\s*(.*)$/i,
    (m) => `${vendorLabel(m[1])}：服务 ${m[2]} 未运行${m[4]}`],
  [/^(.+?):\s*(.+?)\s+is not running\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：${m[2]} 未运行${m[3]}`],
  [/^(.+?):\s*System time is out of sync\s*(.*)$/i, (m) => `${vendorLabel(m[1])}：系统时间不同步${m[2]}`],
  [/^(.+?):\s*TPM is not present\s*$/i, (m) => `${vendorLabel(m[1])}：未检测到 TPM 安全芯片`],
];

/**
 * ③ 词组兜底词典。
 *
 * 只在前两层都没命中时启用。按「长词优先」逐条替换英文片段。
 * 词典里的 key 全部是 Zabbix 官方模板的固定措辞，出现频率高、含义稳定。
 */
const ALERT_PHRASES = [
  // 资源与性能
  ['High memory utilization', '内存使用率过高'],
  ['Memory utilization is high', '内存使用率过高'],
  ['Memory utilization is too high', '内存使用率过高'],
  ['High CPU utilization', 'CPU 使用率过高'],
  ['CPU utilization is high', 'CPU 使用率过高'],
  ['CPU utilization is too high', 'CPU 使用率过高'],
  ['SYS utilization is high', '系统 CPU 使用率过高'],
  ['SYS utilization is too high', '系统 CPU 使用率过高'],
  ['IO utilization is high', 'IO 使用率过高'],
  ['IO utilization is too high', 'IO 使用率过高'],
  ['Disk I/O is overloaded', '磁盘 I/O 过载'],
  ['Load average is too high', '系统负载过高'],
  ['Processor load is too high', '处理器负载过高'],
  ['Too many processes running', '运行进程数过多'],
  ['Too many processes', '进程数过多'],
  ['Lack of available memory on server', '服务器可用内存不足'],
  ['Current number of open files is too high', '打开的文件数过多'],
  ['Free disk space is less than', '磁盘剩余空间低于'],
  ['System is in unrecoverable state', '系统处于不可恢复状态'],
  ['System status is in critical state', '系统状态为严重'],
  ['System status is in warning state', '系统状态为警告'],
  ['Service response time is too high', '服务响应时间过长'],
  ['Memory amount has changed', '内存容量已变更'],
  // 可达性与采集
  ['No SNMP data collection', '无法采集 SNMP 数据'],
  ['Zabbix agent is not available', 'Zabbix Agent 不可用'],
  ['Zabbix agent is not reachable', 'Zabbix Agent 不可达'],
  ['Unavailable by ICMP ping', 'ICMP Ping 不可达'],
  ['High ICMP ping loss', 'ICMP Ping 丢包率过高'],
  ['High ICMP ping response time', 'ICMP Ping 响应时间过长'],
  ['Active checks are not available', '主动式检查不可用'],
  ['Failed to fetch info data', '获取信息数据失败'],
  ['Failed to get metrics data', '获取指标数据失败'],
  ['Failed to get alarms data', '获取告警数据失败'],
  ['Failed to fetch data', '获取数据失败'],
  ['There are errors in requests to API', 'API 请求存在错误'],
  ['There are errors in method requests to API', 'API 方法请求存在错误'],
  ['There are errors in the', '在以下指标中存在错误：'],
  ['Get device data', '获取设备数据'],
  ['Get devices', '获取设备列表'],
  ['Get interfaces data', '获取接口数据'],
  // 硬件与系统
  ['Temperature is too low', '温度过低'],
  ['Temperature is too high', '温度过高'],
  ['Temperature is above critical threshold', '温度超过严重阈值'],
  ['Temperature is above warning threshold', '温度超过告警阈值'],
  ['Temperature is above non-critical threshold', '温度超过非严重阈值'],
  ['Temperature is above non-recoverable threshold', '温度超过不可恢复阈值'],
  ['Temperature is below critical threshold', '温度低于严重阈值'],
  ['Temperature is below non-critical threshold', '温度低于非严重阈值'],
  ['Temperature is below non-recoverable threshold', '温度低于不可恢复阈值'],
  ['Critically high battery temperature', '电池温度严重过高'],
  ['Critically low battery temperature', '电池温度严重过低'],
  ['High battery temperature', '电池温度过高'],
  ['Low battery temperature', '电池温度过低'],
  ['Device has been replaced', '设备已被替换'],
  ['Device has been restarted', '设备已重启'],
  ['Host has been restarted', '主机已重启'],
  ['Host information was changed', '主机信息已变更'],
  ['Hostname was changed', '主机名已变更'],
  ['System name has changed', '系统名称已变更'],
  ['Operating system description has changed', '操作系统描述已变更'],
  ['Version has changed', '版本已变更'],
  ['Version has been changed', '版本已变更'],
  ['Firmware has changed', '固件已变更'],
  ['Configuration has been changed', '配置已变更'],
  ['Configuration has changed', '配置已变更'],
  ['Service is down', '服务已停止'],
  ['Service is down or unavailable', '服务已停止或不可用'],
  ['Service is unavailable', '服务不可用'],
  ['Service is unreachable', '服务不可达'],
  ['Service has been restarted', '服务已重启'],
  ['Instance has been restarted', '实例已重启'],
  ['Storage space is critically low', '存储空间严重不足'],
  ['Storage space is low', '存储空间不足'],
  ['Disk space is critically low', '磁盘空间严重不足'],
  ['Disk space is low', '磁盘空间不足'],
  ['Space is critically low', '空间严重不足'],
  ['Space is low', '空间不足'],
  ['System time is out of sync', '系统时间不同步'],
  ['TPM is not present', '未检测到 TPM 安全芯片'],
  ['Lack of available memory on server', '服务器可用内存不足'],
  ['Lack of available memory', '可用内存不足'],
  ['Lack of free swap space', '可用交换空间不足'],
  ['High swap space usage', '交换空间使用率过高'],
  ['High swap utilization', '交换空间使用率过高'],
  ['Processor load is too high', '处理器负载过高'],
  ['Current number of open files is too high', '打开的文件数过多'],
  ['Configured max number of opened files is too low', '最大打开文件数配置过低'],
  ['Configured max number of processes is too low', '最大进程数配置过低'],
  ['Total number of connected clients is too high', '已连接客户端总数过多'],
  ['Buffer pool utilization is too low', '缓冲池利用率过低'],
  ['Too many HTTP requests failures', 'HTTP 请求失败次数过多'],
  ['Too many pending tasks', '待处理任务过多'],
  ['Too many', '过多'],
  ['Excessive configuration cache usage', '配置缓存占用过高'],
  ['Excessive history cache usage', '历史缓存占用过高'],
  ['Excessive history index cache usage', '历史索引缓存占用过高'],
  ['Excessive vmware cache usage', 'VMware 缓存占用过高'],
  ['More than 100 items have been missing data for over 10 minutes', '超过 100 个监控项已连续 10 分钟无数据'],
  ['No telemetry data received', '未收到遥测数据'],
  ['Data retrieval failure', '数据获取失败'],
  ['Failed to get metric data', '获取指标数据失败'],
  ['Failed to get stats data', '获取统计数据失败'],
  ['Failed to fetch stats data', '获取统计数据失败'],
  ['Failed to get the instance state', '获取实例状态失败'],
  ['Failed to get Overall Health VC State', '获取集群整体健康状态失败'],
  ['Overall Health VC State is not Green', '集群整体健康状态非正常'],
  ['Instance is not responding', '实例无响应'],
  ['Instance is in failed state', '实例处于失败状态'],
  ['Instance is in suspended state', '实例处于挂起状态'],
  ['Instance is in maintenance', '实例处于维护状态'],
  ['Instance is in unknown state', '实例处于未知状态'],
  ['Instance is stopped by the owner', '实例被所有者停止'],
  ['Server is in a critical state', '服务器处于严重状态'],
  ['Server is in a warning state', '服务器处于告警状态'],
  ['Server has slow queries', '服务器存在慢查询'],
  ['Server has aborted connections', '服务器存在已中止的连接'],
  ['Server has failed connections', '服务器存在失败连接'],
  ['Server has just been restarted', '服务器刚刚重启'],
  ['Server version has changed', '服务器版本已变更'],
  ['Database engine is down', '数据库引擎已停止'],
  ['Refused connections', '存在被拒绝的连接'],
  ['High rate of full table scans', '全表扫描频率过高'],
  ['MySQL server is degraded', 'MySQL 服务器性能降级'],
  ['MySQL server is in unknown state', 'MySQL 服务器状态未知'],
  ['MySQL server is unavailable', 'MySQL 服务器不可用'],
  ['PostgreSQL server is degraded', 'PostgreSQL 服务器性能降级'],
  ['PostgreSQL server is in unknown state', 'PostgreSQL 服务器状态未知'],
  ['PostgreSQL server is unavailable', 'PostgreSQL 服务器不可用'],
  ['Microsoft SQL database is degraded', 'Microsoft SQL 数据库性能降级'],
  ['Microsoft SQL database is in unknown state', 'Microsoft SQL 数据库状态未知'],
  ['Microsoft SQL database is unavailable', 'Microsoft SQL 数据库不可用'],
  ['Authentication has failed', '认证失败'],
  ['Authorization has failed', '授权失败'],
  ['Monitoring API connection has failed', '监控 API 连接失败'],
  ['GCP API is failing', 'GCP API 调用失败'],
  ['State has changed', '状态已变更'],
  ['State table usage is high', '状态表使用率过高'],
  ['Source tracking table usage is high', '源跟踪表使用率过高'],
  ['High connections drop rate', '连接掉线率过高'],
  ['High span error rate', 'Span 错误率过高'],
  ['High cpu utilization', 'CPU 使用率过高'],
  ['Current CPU utilization is high', '当前 CPU 使用率过高'],
  ['Current CPU utilization is too high', '当前 CPU 使用率过高'],
  ['System health is in degraded state', '系统健康状态为降级'],
  ['System health is in fault state', '系统健康状态为故障'],
  ['System health is in unknown state', '系统健康状态未知'],
  ['Wrong template assigned', '分配了错误的模板'],
  ['Restore job has appeared', '出现恢复作业'],
  ['Copy job has appeared', '出现复制作业'],
  ['Byte Credit balance is too low', 'Byte 积分余额过低'],
  ['I/O Credit balance is too low', 'I/O 积分余额过低'],
  ['Instance CPU Credit balance is too low', '实例 CPU 积分余额过低'],
  ['Burst balance is too low', '突发积分余额过低'],
  ['High rate of full table scans', '全表扫描频率过高'],
  ['Too many cursors are timing out', '游标超时过多'],
  ['Too many cursors opened by MongoDB for clients', 'MongoDB 为客户端打开的游标过多'],
  ['Error severity level entries in logs', '日志中存在错误级别条目'],
  ['Fatal severity level entries in logs', '日志中存在致命级别条目'],
  ['Warning severity level entries in logs', '日志中存在警告级别条目'],
  ['There are down nodes in cluster', '集群中存在下线节点'],
  ['There are offline log directories', '存在离线的日志目录'],
  ['There are partitions under the min ISR', '存在副本数低于最小 ISR 的分区'],
  ['Read replica in error state', '只读副本处于错误状态'],
  ['Instance has spent too many CPU surplus credits', '实例已消耗过多 CPU 盈余积分'],
  ['Instance status check failed', '实例状态检查失败'],
  ['System status check failed', '系统状态检查失败'],
  ['Failed to get volumes info', '获取卷信息失败'],
  ['Failed to get events data', '获取事件数据失败'],
  ['Failed to get instance data', '获取实例数据失败'],
  ['Copy job has appeared', '出现复制作业'],
  ['There are too many HTTP 4XX error codes', 'HTTP 4XX 错误码过多'],
  ['There are too many HTTP 5XX error codes', 'HTTP 5XX 错误码过多'],
  ['Too many HTTP 4XX error codes', 'HTTP 4XX 错误码过多'],
  ['Too many HTTP 5XX error codes', 'HTTP 5XX 错误码过多'],
  // 服务类
  ['DHCP server is not running', 'DHCP 服务未运行'],
  ['DNS server is not running', 'DNS 服务未运行'],
  ['Packet filter is not running', '包过滤服务未运行'],
  ['Web server is not running', 'Web 服务未运行'],
  // UPS / 电池
  ['Battery has an internal error condition', '电池存在内部错误'],
  ['Battery has high temperature', '电池温度过高'],
  ['Battery has low capacity', '电池容量过低'],
  ['Battery is Low', '电池电量低'],
  ['Battery needs replacement', '电池需要更换'],
  ['Output load is high', '输出负载过高'],
  ['Unacceptable input frequency', '输入频率不可接受'],
  ['Unacceptable input voltage', '输入电压不可接受'],
  ['UPS is Emergency Static Bypass', 'UPS 处于紧急静态旁路'],
  ['UPS is Hardware Failure Bypass', 'UPS 处于硬件故障旁路'],
  ['UPS is Off', 'UPS 已关闭'],
  ['UPS is On Smart Trim', 'UPS 处于智能稳压'],
  ['UPS is Rebooting', 'UPS 正在重启'],
  ['UPS is Sleeping Until Power Return', 'UPS 处于待机等待市电恢复'],
  ['UPS is Software Bypass', 'UPS 处于软件旁路'],
  ['UPS is Switched Bypass', 'UPS 处于切换旁路'],
  ['UPS is Timed Sleeping', 'UPS 处于定时待机'],
  ['UPS is on Smart Boost', 'UPS 处于智能升压'],
  ['UPS is on battery', 'UPS 正由电池供电'],
  // 接口类
  ['Ethernet has changed to lower speed than it was before', '速率降低'],
  ['High bandwidth usage', '带宽使用率过高'],
  ['High error rate', '错误包率过高'],
  ['In half-duplex mode', '处于半双工模式'],
  ['Link down', '链路断开'],
  ['Link up', '链路恢复'],
  // 通用尾词
  ['is not running', '未运行'],
  ['is not available', '不可用'],
  ['is not responding', '无响应'],
  ['is too high', '过高'],
  ['is too low', '过低'],
  ['is overloaded', '过载'],
  ['has been restarted', '已重启'],
  ['has been changed', '已变更'],
  ['has been replaced', '已被替换'],
  ['is high', '过高'],
  ['is low', '过低'],
  ['is degraded', '性能降级'],
  ['is in critical state', '处于严重状态'],
  ['is in warning state', '处于告警状态'],
  ['is in unknown state', '状态未知'],
  ['is in a critical state', '处于严重状态'],
  ['is in a warning state', '处于告警状态'],
  ['is in fault state', '处于故障状态'],
  ['is in degraded state', '处于降级状态'],
  ['has just been restarted', '刚刚重启'],
  ['was changed', '已变更'],
  ['is down', '已停止'],
  ['is off', '已关闭'],
  ['is on', '已开启'],
  ['has failed', '失败'],
  ['has failed', '失败'],
];

/** 厂商/系统名前缀的中文标签 */
const VENDOR_LABELS = {
  'Huawei VRP': '华为VRP',
  'Huawei': '华为',
  'H3C': '华三',
  'Zabbix server': 'Zabbix Server',
  'Zabbix proxy': 'Zabbix Proxy',
  'Windows': 'Windows',
  'Linux': 'Linux',
  'ICMP Ping': 'ICMP Ping',
};

/**
 * 技术名词白名单 —— 这些词即使留在中文句子里也不算「未翻译」。
 * 用于判断译文是否还有英文残留（长尾模板句式是否需要再处理）。
 */
const KEEP_TECH_WORDS = /\b(VRP|SNMP|ICMP|Ping|Zabbix|Windows|Linux|HTTP|HTTPS|JMX|IPMI|API|CPU|MTU|TCP|UDP|OS|DNS|NTP|SSL|SSH|RAID|PID|BIOS|Power|IO|Agent|Proxy|Server|Cluster|Nginx|Apache|MariaDB|PostgreSQL|MySQL|Redis|MongoDB|Ceph|Kafka|RabbitMQ|Haproxy|Varnish|Memcached|OpenLDAP|Squid|ODBC|VMware|Oracle|MSSQL|AIX|GLPI|GCP|AWS|Azure|VPN|SSL|CIFS|NFS|SMB|FTP|TFTP|SNMPv2|SNMPv3|v2|v3|IPMI|IoT|PDU|IP|BB|CPU|VRF)\b/g;

/**
 * ④ 长尾模板句式（正则兜底）。
 *
 * 生产上 2778 个触发器只出现一次，逐条硬编码不现实。但它们大多来自官方模板，
 * 句式高度模板化，例如：
 *   Status: Device has "batterySense" alarm flag
 *   /etc/passwd has been changed on {HOST.NAME}
 *   <X> on {HOST.NAME}
 * 这几条规则把它们一次性覆盖掉，变量部分原样保留。
 */
const ALERT_TEMPLATED = [
  // Status: Device has "<flag>" <kind> flag —— 硬件告警位的统一句式
  [/(?:^|[:：]\s*)Status:\s*Device has\s+"([^"]+)"\s+(.+?)\s+flag\s*$/i,
    (m) => `状态：设备出现「${m[1]}」${m[2]}标志`],
  [/^Status:\s*Device has\s+"([^"]+)"\s+alarm\s*$/i,
    (m) => `状态：设备出现「${m[1]}」告警`],
  // "<主体> on {HOST.NAME}" —— 结尾带主机占位符的句式
  [/^(.+?)\s+on\s+\{[^}]+\}\s*$/i, (m) => `${m[1]}`],
  // "<主体> on <主机名>"（无花括号）
  [/^(.+?)\s+on\s+([A-Za-z0-9_.-]+)\s*$/i, (m) => `${m[1]}`],
  // "Service [xxx] is down"
  [/^Service\s*\[([^\]]+)\]\s+is down\s*$/i, (m) => `服务 [${m[1]}] 已停止`],
  // "Temperature: <xxx>"
  [/^Temperature:\s*(.+)$/i, (m) => `温度：${m[1]}`],
  // "Battery: <xxx>"
  [/^Battery:\s*(.+)$/i, (m) => `电池：${m[1]}`],
  // "Load: <xxx>"
  [/^Load:\s*(.+)$/i, (m) => `负载：${m[1]}`],
  // "Version has been changed"
  [/^Version has been changed\s*$/i, () => '版本已变更'],
  // "Wrong template assigned"
  [/^Wrong template assigned\s*$/i, () => '分配了错误的模板'],
  // "Power"（UPS 模板里的孤立条目）
  [/^Power\s*$/i, () => '电源状态异常'],
];

/**
 * ⑤ 词级兜底词典。
 *
 * 前四层都没能吃掉的长尾，靠逐词替换收尾。
 * 只收录**含义稳定、不会误伤**的词；接口名 / 型号 / 主机名一类的标识符
 * （GigabitEthernet、OSN、sdrbz…）不在表内，原样保留 —— 它们本来就是该保留的。
 */
const ALERT_WORDS = [
  // 状态与程度
  ['high', '过高'],
  ['low', '过低'],
  ['critical', '严重'],
  ['non-critical', '非严重'],
  ['warning', '警告'],
  ['unavailable', '不可用'],
  ['available', '可用'],
  ['is in unknown state', '处于未知状态'],
  ['unreachable', '不可达'],
  ['degraded', '性能降级'],
  ['fault', '故障'],
  ['problem', '问题'],
  ['failure', '故障'],
  ['failed', '失败'],
  ['failures', '故障'],
  ['error', '错误'],
  ['errors', '错误'],
  ['successfully', '成功'],
  ['excessive', '过高'],
  ['too', '过'],
  ['above', '高于'],
  ['below', '低于'],
  ['over', '超过'],
  ['under', '低于'],
  ['more than', '多于'],
  ['total', '总计'],
  ['number of', '数量'],
  ['maximum', '最大值'],
  ['minimum', '最小值'],
  ['current', '当前'],
  ['average', '平均'],
  ['idle', '空闲'],
  ['active', '活动'],
  ['enabled', '已启用'],
  ['disabled', '已禁用'],
  // 变更类
  ['has changed', '已变更'],
  ['has been changed', '已变更'],
  ['was changed', '已变更'],
  ['changed', '已变更'],
  ['change', '变更'],
  ['restarted', '已重启'],
  ['has been restarted', '已重启'],
  ['replaced', '已被替换'],
  ['detected', '已检测到'],
  ['appeared', '已出现'],
  ['increased', '升高'],
  // 设备与硬件
  ['device', '设备'],
  ['host', '主机'],
  ['server', '服务器'],
  ['system', '系统'],
  ['node', '节点'],
  ['cluster', '集群'],
  ['instance', '实例'],
  ['service', '服务'],
  ['process', '进程'],
  ['processes', '进程'],
  ['processes are too many', '进程数过多'],
  ['thread', '线程'],
  ['threads', '线程'],
  ['memory', '内存'],
  ['swap', '交换空间'],
  ['disk', '磁盘'],
  ['disks', '磁盘'],
  ['storage', '存储'],
  ['space', '空间'],
  ['filesystem', '文件系统'],
  ['file system', '文件系统'],
  ['free', '可用'],
  ['cache', '缓存'],
  ['buffer', '缓冲区'],
  ['pool', '池'],
  ['queue', '队列'],
  ['database', '数据库'],
  ['table', '表'],
  ['item', '监控项'],
  ['items', '监控项'],
  ['metric', '指标'],
  ['data', '数据'],
  ['info', '信息'],
  ['status', '状态'],
  ['state', '状态'],
  ['temperature', '温度'],
  ['temp', '温度'],
  ['fan', '风扇'],
  ['power', '电源'],
  ['battery', '电池'],
  ['charge', '电量'],
  ['voltage', '电压'],
  ['current limit', '电流限制'],
  ['health', '健康状态'],
  ['load', '负载'],
  ['utilization', '利用率'],
  ['usage', '使用率'],
  ['rate', '速率'],
  ['speed', '速率'],
  ['bandwidth', '带宽'],
  ['value', '数值'],
  ['values', '数值'],
  ['version', '版本'],
  ['configuration', '配置'],
  ['config', '配置'],
  ['job', '作业'],
  ['copy', '复制'],
  ['connection', '连接'],
  ['connections', '连接'],
  ['client', '客户端'],
  ['clients', '客户端'],
  ['request', '请求'],
  ['requests', '请求'],
  ['response', '响应'],
  ['responses', '响应'],
  ['network', '网络'],
  ['interface', '接口'],
  ['port', '端口'],
  ['priority', '优先级'],
  ['duration', '持续时间'],
  ['limit', '上限'],
  ['license', '许可证'],
  ['family', '系列'],
  ['series', '系列'],
  ['board', '板卡'],
  ['slot', '槽位'],
  ['disk space', '磁盘空间'],
  ['file', '文件'],
  ['files', '文件'],
  ['console', '控制台'],
  ['boot', '启动'],
  ['page', '页面'],
  ['container', '容器'],
  ['nodes', '节点'],
  ['software', '软件'],
  ['hardware', '硬件'],
  ['core', '核心'],
  ['online', '在线'],
  ['offline', '离线'],
  ['standby', '待机'],
  ['management', '管理'],
  ['monitoring', '监控'],
  ['request handler', '请求处理器'],
  ['network processor', '网络处理器'],
  ['average idle percent', '平均空闲百分比'],
  ['percent', '百分比'],
  ['available memory', '可用内存'],
  ['server has', '服务器'],
  ['failed to get', '获取'],
  ['failed to fetch', '获取'],
  ['has failed', '失败'],
  ['no longer valid', '已失效'],
  ['is not valid', '无效'],
  ['has appeared', '已出现'],
  ['has been detected', '已检测到'],
  ['is failing', '调用失败'],
  ['check failed', '检查失败'],
  ['is too low', '过低'],
  ['is too high', '过高'],
  ['is low', '过低'],
  ['is high', '过高'],
  ['is out of', '已超出'],
  ['is missing', '缺失'],
  ['is not empty', '非空'],
  ['is empty', '为空'],
  ['is degraded', '性能降级'],
  ['is down', '已停止'],
  ['is off', '已关闭'],
  ['is on', '已开启'],
  ['is running', '运行中'],
  ['is stopped', '已停止'],
  ['is suspended', '已挂起'],
  ['is unreachable', '不可达'],
  ['is unknown', '未知'],
  ['state is unknown', '状态未知'],
  ['is enabled', '已启用'],
  ['is disabled', '已禁用'],
  ['is in', '处于'],
  ['are too many', '过多'],
  ['has been', '已'],
  ['have been', '已'],
  ['was just restarted', '刚刚重启'],
  ['has just been restarted', '刚刚重启'],
  ['non-recoverable', '不可恢复'],
  ['threshold', '阈值'],
  ['read-only', '只读'],
  ['running out of', '已耗尽'],
  ['inodes', 'inode'],
  ['reloaded', '已重载'],
  ['election', '选举'],
  ['leader', '主副本'],
  ['partitions', '分区'],
  ['replicated', '副本同步'],
  ['exceptions', '异常'],
  ['surplus credits', '盈余积分'],
  ['check failed', '检查失败'],
  ['leader election', '主副本选举'],
  ['speed', '转速'],
  ['presence', '在位'],
  ['processor', '处理器'],
  ['handler', '处理器'],
  ['broker', '代理'],
  ['percent', '百分比'],
  ['Failed to get', '获取'],
  ['Failed to fetch', '获取'],
  ['no longer valid', '已失效'],
  ['is not valid', '无效'],
  ['is connected to', '已连接到'],
  ['has no leader', '无主副本'],
  ['has appeared', '已出现'],
  ['has been detected', '已检测到'],
  ['is failing', '调用失败'],
  ['one or more', '一个或多个'],
  ['pending', '待处理'],
  ['broker is not connected', '代理未连接'],
  ['ZooKeeper', 'ZooKeeper'],
  ['Many', '过多'],
  ['One or more', '一个或多个'],
  ['There are', '存在'],
  ['There is', '存在'],
  ['are ', '有 '],
  ['have no', '没有'],
  ['has no', '没有'],
  ['tasks', '任务'],
  ['running', '运行中'],
  ['Unclean', '非干净'],
  ['Byte', '字节'],
  ['Burst', '突发'],
  ['balance', '余额'],
  ['Credit', '积分'],
  ['surplus', '盈余'],
  ['pending', '待处理'],
  ['Broker', '代理'],
  ['ZooKeeper', 'ZooKeeper'],
  ['read replica', '只读副本'],
  ['volumes', '卷'],
  ['events', '事件'],
  ['codes', '错误码'],
  ['error codes', '错误码'],
  ['reloaded', '已重载'],
  ['Become', '变为'],
  ['become', '变为'],
  ['Running out of', '已耗尽'],
  ['Filesystem', '文件系统'],
  ['inode', 'inode'],
  ['Presence', '在位'],
  ['Speed', '转速'],
  ['Charge', '电量'],
  ['Device charge in critical state', '设备电量处于严重状态'],
  ['Device charge in warning state', '设备电量处于告警状态'],
  ['Device load in critical state', '设备负载处于严重状态'],
  ['Device load in warning state', '设备负载处于告警状态'],
  ['Is in a critical state', '处于严重状态'],
  ['Is in a warning state', '处于告警状态'],
  ['Is in a problem state', '处于问题状态'],
  ['Has become read-only', '已变为只读'],
  ['Running out of free inodes', '可用 inode 已耗尽'],
  ['High CPU utilization', 'CPU 使用率过高'],
  ['High memory utilization', '内存使用率过高'],
  ['Temperature is above critical threshold', '温度超过严重阈值'],
  ['Temperature is above warning threshold', '温度超过告警阈值'],
  ['Temperature is too low', '温度过低'],
  ['is above', '高于'],
  ['is below', '低于'],
  ['is non-critical', '为非严重'],
  ['is non-recoverable', '为不可恢复'],

  ['Usage', '使用量'],
  ['Free disk space', '磁盘可用空间'],
  ['Free space', '可用空间'],
  ['Workload', '工作负载'],
  ['Change', '变更'],
  ['Problem', '问题'],
  ['Ticket', '工单'],
  ['Current', '当前'],
  ['RAM', '内存'],
  ['vCPU', 'vCPU'],
  ['DTU', 'DTU'],
  ['instances count', '实例数量'],
  ['storage utilization', '存储利用率'],
  ['memory utilization', '内存利用率'],
  ['CPU utilization', 'CPU 使用率'],
  ['efficiency', '效率'],
  ['InnoDB', 'InnoDB'],
  ['DHCP server', 'DHCP 服务'],
  ['DNS server', 'DNS 服务'],
  ['Packet filter', '包过滤服务'],
  ['Web server', 'Web 服务'],
  ['agent poller', 'Agent 采集'],
  ['discovery worker', '发现工作进程'],
  ['housekeeper', '清理进程'],
  ['http agent poller', 'HTTP Agent 采集'],
  ['internal poller', '内部采集'],
  ['java poller', 'JMX 采集'],
  ['telemetry query poller', '遥测查询采集'],
  ['AMI', 'AMI'],
  ['active channels', '活动通道'],
  ['trunks', '中继'],
  ['Availability', '可用性'],
  ['managed instance', '托管实例'],
  ['Average utilization of', '平均利用率：'],
  ['is not connected to', '未连接到'],
  ['has been reloaded', '已重载'],
  ['Value is', '数值'],
  ['value is', '数值'],
  ['has changed', '已变更'],
  ['Critical', '严重'],
  ['Non-Critical', '非严重'],
  ['Fan', '风扇'],
  ['System Fan', '系统风扇'],

  ['alarm', '告警'],
  ['array faults', '阵列故障'],
  ['load faults', '负载故障'],
  ['faults', '故障'],
  ['flag', '标志'],

];

/** 告警前缀 → 中文标签（未登记的保留原文） */
function vendorLabel(prefix) {
  const key = String(prefix || '').trim();
  return VENDOR_LABELS[key] || key;
}

/** Zabbix 内部进程名 → 中文 */
const PROCESS_LABELS = {
  'unreachable poller': '不可达检查',
  'icmp pinger': 'ICMP Ping',
  'poller': '普通采集',
  'snmp poller': 'SNMP 采集',
  'preprocessing manager': '预处理管理器',
  'preprocessing worker': '预处理工作进程',
  'trapper': '数据接收',
  'http poller': 'HTTP 采集',
  'browser poller': '浏览器采集',
  'self-monitoring': '自监控',
  'proxy poller': '代理采集',
  'proxy group manager': '代理组管理',
  'report manager': '报表管理',
  'report writer': '报表写入',
  'task manager': '任务管理',
  'timer': '定时器',
  'alert manager': '告警管理',
  'escalator': '告警升级',
  'history syncer': '历史同步',
  'trigger housekeeper': '触发器清理',
  'vmware collector': 'VMware 采集',
  'LLD worker': '低级发现工作进程',
  'ODBC poller': 'ODBC 采集',
  'availability manager': '可用性管理',
  'configuration syncer': '配置同步',
  'discovery manager': '发现管理',
  'ipmi manager': 'IPMI 管理',
  'ipmi poller': 'IPMI 采集',
  'snmp trapper': 'SNMP Trap 接收',
  'lld manager': '低级发现管理',
  'lld worker': '低级发现工作进程',
};

/** 进程名 → 中文（未登记的保留原文） */
function processLabel(name) {
  const key = String(name || '').trim();
  return PROCESS_LABELS[key] || key;
}

const TIME_UNIT = { s: '秒', m: '分钟', h: '小时', d: '天' };

function chineseDuration(text) {
  return String(text).replace(/(\d+)\s*([smhd])\b/gi, (_, n, unit) => `${n} ${TIME_UNIT[unit.toLowerCase()]}`);
}

const ALERT_DETAIL_TRANSLATIONS = [
  [/\(used >\s*([^,]+?)\s*,\s*total\s+([^)]+?)\s*\)/gi, (_, a, b) => `（已用 >${a.trim()}，总计 ${b.trim()}）`],
  [/\(>\s*([^)]+?)\s*for\s+([^)]+?)\s*\)/gi, (_, a, b) => `（${chineseDuration(b.trim())}内 >${a.trim()}）`],
  [/\(startup type automatic\)/gi, '（启动类型：自动）'],
  [/\(diff with Zabbix server >\s*([^)]+?)\s*\)/gi, (_, a) => `（与 Zabbix Server 相差 >${chineseDuration(a.trim())}）`],
  [/\(for\s+([^)]+?)\s*\)/gi, (_, a) => `（持续 ${chineseDuration(a.trim())}）`],
  [/\(server has been restarted\)/gi, '（服务器已重启）'],
  [/\(host has been restarted\)/gi, '（主机已重启）'],
  [/\(>\s*([^)]+)\)/g, (_, a) => `（>${a.trim()}）`]
];

function translateAlertName(name) {
  if (!name) return name;
  let result = String(name);

  // ① 精确规则：命中即整句替换（接口类告警的接口名是变量，必须整条匹配）
  let hit = false;
  for (const [pattern, template] of ALERT_TRANSLATIONS) {
    const matched = result.match(pattern);
    if (!matched) continue;
    result = pattern.flags.includes('g')
      ? result.replace(pattern, template)
      : template.replace(/\$(\d+)/g, (_, i) => matched[Number(i)] || '');
    hit = true;
    break;
  }

  if (!hit) {
    // ② 通用模式规则：处理「Zabbix server: Utilization of X processes over N」
    //    这类主体固定、前后是变量的句式。
    for (const [pattern, builder] of ALERT_GENERIC) {
      const matched = result.match(pattern);
      if (!matched) continue;
      result = builder(matched);
      hit = true;
      break;
    }
  }

  if (!hit) {
    // ③ 词组兜底：把残留的英文片段换成中文（长词优先，避免短词先命中截断长词）
    const sorted = [...ALERT_PHRASES].sort((a, b) => b[0].length - a[0].length);
    for (const [en, zh] of sorted) {
      if (!result.includes(en)) continue;
      result = result.split(en).join(zh);
    }
    // 「前缀: 主体」里的前缀也要中文化
    const colon = result.indexOf(':');
    if (colon > 0) {
      const head = result.slice(0, colon).trim();
      const zh = VENDOR_LABELS[head];
      if (zh) result = zh + '：' + result.slice(colon + 1);
    }
  }

  // ④ 长尾模板句式：词典没能整句吃掉的（如 Status: Device has "xxx" alarm flag）
  if (!hit && /[A-Za-z]{4,}/.test(result.replace(KEEP_TECH_WORDS, ''))) {
    for (const [pattern, builder] of ALERT_TEMPLATED) {
      const matched = result.match(pattern);
      if (!matched) continue;
      result = builder(matched);
      break;
    }
  }

  // ⑤ 词级兜底：长尾里剩下的英文单词逐个替换（长词优先）
  // 只有「前面几层都没命中」时才做 —— 否则会把精确规则里保留的产品名
  // （Huawei VRP → 华为 VRP）拆坏。
  if (!hit && /[A-Za-z]{4,}/.test(result.replace(KEEP_TECH_WORDS, ''))) {
    const sorted = [...ALERT_WORDS].sort((a, b) => b[0].length - a[0].length);
    for (const [en, zh] of sorted) {
      if (!result.includes(en)) continue;
      // 整词匹配才替换，避免 "high" 命中 "higher" 之类误伤
      result = result.replace(new RegExp(`\\b${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), zh);
    }
    // 词级替换后常出现「中文+英文」粘连，做一次收尾整理
    result = result
      .replace(/([一-鿿])([A-Za-z])/g, '$1 $2')
      .replace(/([A-Za-z])([一-鿿])/g, '$1 $2');
  }

  for (const [pattern, template] of ALERT_DETAIL_TRANSLATIONS) {
    result = result.replace(pattern, template);
  }
  return result.replace(/\(\)/g, '').replace(/\s{2,}/g, ' ').trim();
}

function normalizeProblem(problem, hostMap = {}, userMap = {}) {
  const triggerHost = hostMap[problem.objectid] || {};
  const hosts = problem.hosts || [];
  const severity = Number(problem.severity || 0);
  // 确认记录按时间排序，取最后一条作为最近确认时间
  const acknowledges = (problem.acknowledges || []).slice().sort(
    (a, b) => Number(a.clock || 0) - Number(b.clock || 0)
  );
  const lastAck = acknowledges[acknowledges.length - 1] || null;
  const recoveryClock = Number(problem.r_clock || 0) * 1000;
  return {
    id: problem.eventid,
    name: problem.name,
    nameZh: translateAlertName(problem.name),
    host: triggerHost.name || (hosts[0] ? hosts[0].name : problem.host || '未知主机'),
    hostId: triggerHost.hostid || (hosts[0] ? hosts[0].hostid : ''),
    severity,
    severityLabel: SEVERITY[severity] || '未分类',
    severityKey: SEVERITY_KEY[severity] || 'info',
    clock: Number(problem.clock || 0) * 1000,
    // Zabbix 8.0 的 problem.get 把 acknowledged 返回为**字符串** "0" / "1"，
    // 而 Boolean("0") 是 true —— 直接 Boolean() 会把所有告警都误判成「已确认」，
    // 导致「仅看未确认」筛选永远为空、告警列表状态全错。必须按数值比较。
    acknowledged: Number(problem.acknowledged) === 1,
    ackClock: lastAck ? Number(lastAck.clock || 0) * 1000 : 0,
    ackUser: lastAck
      ? (lastAck.alias || lastAck.username || userMap[String(lastAck.userid)] || (lastAck.userid ? `用户${lastAck.userid}` : ''))
      : '',
    recoveryClock,
    recovered: Number(problem.r_eventid || 0) > 0,
    objectId: problem.objectid
  };
}

/**
 * 取全网主机，并按「实际在用的接口」归一化。
 *
 * 一台主机可以同时存在多个接口（每种类型各一个 main）。
 * 切换过采集方式的设备会留下旧接口，此时「列表里第一个 main」
 * 未必是实际在采集的那一个 —— 显示要以**真正被监控项引用**的接口为准。
 */
async function fetchHosts() {
  const raw = await call('host.get', {
    output: ['hostid', 'host', 'name', 'status', 'available', 'description'],
    selectInterfaces: ['interfaceid', 'ip', 'dns', 'port', 'type', 'available', 'useip', 'main', 'details'],
    selectHostGroups: ['groupid', 'name'],
    selectParentTemplates: ['templateid', 'name'],
    selectTags: 'extend',
    sortfield: 'name'
  });
  // 取全网监控项的接口引用关系，用来判断每台主机「实际在用」哪个接口
  const usedMap = await fetchActiveInterfaceMap();
  // 参数采集来源：这批设备接口是 SNMP，但 CPU/内存是用 SSH/Telnet 命令行采的，
  // 界面上必须单独标注，否则会误以为 CPU/内存也来自 SNMP
  const cliIndex = await collectSource.fetchCliSourceIndex((raw || []).map((h) => String(h.hostid)));
  return (raw || []).map((host) => {
    const normalized = normalizeHost(host, usedMap);
    const cli = cliIndex.get(String(host.hostid));
    return cli ? { ...normalized, cliSource: cli } : normalized;
  });
}

/**
 * 统计每个接口被多少监控项引用（按主机分组）。
 *
 * 全网 29611 个 item 一次取回约 0.8 秒，可以接受；
 * 换来的是「显示哪个接口」有据可依，而不是靠数组顺序猜。
 */
async function fetchActiveInterfaceMap() {
  let raw = [];
  try {
    raw = await call('item.get', {
      output: ['itemid', 'hostid', 'interfaceid']
    }, { timeout: 120000 });
  } catch (err) {
    return new Map();   // 取不到就退回「按 main 顺序」的旧行为，不影响可用性
  }
  const list = Array.isArray(raw) ? raw : Object.values(raw || {});
  const map = new Map();
  for (const item of list) {
    const iid = String(item.interfaceid == null ? '' : item.interfaceid);
    if (!iid || iid === '0') continue;
    const key = `${item.hostid}:${iid}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

/**
 * 取「问题事件」全量历史（含已恢复的）。
 *
 * 为什么不用 problem.get：
 *   problem.get 默认只返回**尚未恢复**的问题（Zabbix 8.0 实测 24 条），
 *   而 problem 表里实际有 140 条（24 未恢复 + 116 已恢复）。
 *   用 problem.get 做导出，「问题状态」列永远只有「持续中」，历史告警根本导不出来。
 *
 * event.get(source=0, value=1) 取的是触发器进入问题状态的事件，
 * 覆盖全部 140 条；r_eventid 指向恢复事件，反查其 clock 即得恢复时间。
 *
 * 已知限制：
 *   event.get 不支持 severity 参数（等级只能在应用层过滤）；
 *   支持 hostids / time_from / time_till，可下推到 API 减少数据量；
 *   事件记录受 housekeeping 保留期约束，超期数据不可查。
 */
async function fetchAlertEvents(options = {}) {
  const params = {
    output: ['eventid', 'source', 'objectid', 'clock', 'value', 'name', 'severity', 'acknowledged', 'r_eventid'],
    source: 0,
    value: 1,
    selectAcknowledges: ['clock', 'message', 'userid', 'action'],
    selectHosts: ['hostid', 'name'],
    sortfield: ['clock'],
    sortorder: 'DESC'
  };
  // 时间范围下推到 API（秒级时间戳）
  const timeFrom = Number(options.timeFrom || 0);
  const timeTill = Number(options.timeTill || 0);
  if (timeFrom > 0) params.time_from = Math.floor(timeFrom / 1000);
  if (timeTill > 0) params.time_till = Math.floor(timeTill / 1000);
  // 主机下推到 API
  const hostIds = (options.hostIds || []).map((id) => String(id)).filter(Boolean);
  if (hostIds.length) params.hostids = hostIds;
  // 指定事件 ID（导出「所选」）
  const eventIds = (options.eventIds || []).map((id) => String(id)).filter(Boolean);
  if (eventIds.length) {
    params.eventids = eventIds.slice(0, 5000);
    delete params.source;
    delete params.value;
  }
  const limit = Math.max(1, Math.min(Number(options.limit) || 20000, 100000));
  params.limit = limit;

  const raw = await call('event.get', params, { timeout: 120000 });
  const events = raw || [];

  // 恢复时间：r_eventid 指向恢复事件，批量反查其 clock
  const recoveryIds = [...new Set(events.map((e) => e.r_eventid).filter((id) => Number(id) > 0).map(String))];
  const recoveryClock = new Map();
  if (recoveryIds.length) {
    try {
      const recoveryEvents = await call('event.get', {
        output: ['eventid', 'clock'],
        eventids: recoveryIds.slice(0, 5000)
      }, { timeout: 60000 });
      for (const item of recoveryEvents || []) {
        recoveryClock.set(String(item.eventid), Number(item.clock || 0) * 1000);
      }
    } catch (err) {
      // 恢复事件取不到不影响主流程，只是恢复时间列为空
      console.error('[zabbix] 反查恢复事件失败:', err.message);
    }
  }

  // 确认人：userid → 用户名（8.0 的 selectAcknowledges 不支持 alias）
  const userIds = [...new Set(events.flatMap((e) =>
    (e.acknowledges || []).map((a) => a.userid).filter((id) => id && Number(id) > 0)
  ))];
  let userMap = {};
  if (userIds.length) {
    try {
      const users = await call('user.get', { userids: userIds, output: 'extend' });
      userMap = Object.fromEntries((users || []).map((u) => [String(u.userid), u.name || u.username || `用户${u.userid}`]));
    } catch (err) {
      // 账号无用户读取权限时忽略，回退为「用户ID」
    }
  }

  return events.map((item) => {
    // 复用 problem 的归一化逻辑：字段名与 problem.get 完全一致
    const normalized = normalizeProblem({
      ...item,
      hosts: item.hosts || [],
      r_clock: recoveryClock.get(String(item.r_eventid)) || 0
    }, {}, userMap);
    normalized.recoveryClock = recoveryClock.get(String(item.r_eventid)) || 0;
    normalized.recovered = Number(item.r_eventid || 0) > 0;
    return normalized;
  });
}

async function fetchProblems() {
  const raw = await call('problem.get', {
    output: 'extend',
    // Zabbix 8.0 的 selectAcknowledges 字段有限，alias 不在允许列表内
    selectAcknowledges: ['clock', 'message', 'userid'],
    sortfield: ['eventid'],
    sortorder: 'DESC'
  });
  const problems = raw || [];
  const triggerIds = [...new Set(problems.map((item) => item.objectid).filter(Boolean))];
  let hostMap = {};
  if (triggerIds.length) {
    const triggers = await call('trigger.get', {
      triggerids: triggerIds,
      output: ['triggerid'],
      selectHosts: ['hostid', 'name']
    });
    hostMap = Object.fromEntries((triggers || []).map((trigger) => [
      trigger.triggerid,
      (trigger.hosts || [])[0] || {}
    ]));
  }
  // 把确认记录里的 userid 解析为用户名（8.0 的 selectAcknowledges 不支持 alias）
  const userIds = [...new Set(problems.flatMap((p) =>
    (p.acknowledges || []).map((a) => a.userid).filter((id) => id && Number(id) > 0)
  ))];
  let userMap = {};
  if (userIds.length) {
    try {
      const users = await call('user.get', {
        userids: userIds,
        output: 'extend'
      });
      userMap = Object.fromEntries((users || []).map((u) => [
        String(u.userid), u.name || u.username || `用户${u.userid}`
      ]));
    } catch (err) {
      // 账号无用户读取权限时忽略，回退为「用户ID」
    }
  }
  return problems.map((item) => normalizeProblem(item, hostMap, userMap));
}

async function fetchOverview(recentLimit = 5) {
  const limit = Math.max(1, Math.min(200, Number(recentLimit) || 5));
  const config = loadConfig();
  const ttl = Number(config.cacheTtl) || 30;
  const [hosts, problems, version] = await Promise.all([
    cached('hosts', ttl, fetchHosts),
    cached('problems', ttl, fetchProblems),
    cached('version', 3600, async () => {
      try {
        return await getApiVersion();
      } catch (_) {
        return '未知';
      }
    })
  ]);
  const byType = { network: 0, server: 0, host: 0, other: 0 };
  const status = { online: 0, offline: 0, unknown: 0, disabled: 0 };
  for (const host of hosts) {
    byType[host.type] = (byType[host.type] || 0) + 1;
    status[host.status] = (status[host.status] || 0) + 1;
  }
  const severity = [0, 0, 0, 0, 0, 0];
  for (const item of problems) severity[item.severity] = (severity[item.severity] || 0) + 1;
  return {
    mode: 'live',
    version,
    total: hosts.length,
    byType,
    status,
    severity,
    activeProblems: problems.length,
    recentProblems: problems.slice(0, limit)
  };
}

async function fetchMeta() {
  const [groups, templates] = await Promise.all([
    call('hostgroup.get', { output: ['groupid', 'name'], sortfield: 'name' }),
    call('template.get', { output: ['templateid', 'name', 'template'], sortfield: 'name' })
  ]);
  return {
    groups: (groups || []).map((item) => ({ id: item.groupid, name: item.name })),
    templates: (templates || []).map((item) => ({ id: item.templateid, name: item.name || item.template }))
  };
}

function normalizeIds(ids) {
  const list = Array.isArray(ids) ? ids : [ids];
  const result = list.map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id));
  if (!result.length) throw new Error('请选择有效的告警');
  if (result.length > 200) throw new Error('单次最多处理 200 条告警');
  return result;
}

async function acknowledgeEvents(ids, message) {
  const eventids = normalizeIds(ids);
  const params = { eventids, action: message ? 6 : 2 };
  if (message) params.message = String(message).slice(0, 255);
  return call('event.acknowledge', params);
}

async function changeEventSeverity(ids, severity, message) {
  const eventids = normalizeIds(ids);
  const level = Number(severity);
  if (!Number.isInteger(level) || level < 0 || level > 5) throw new Error('告警等级必须为 0 到 5');
  const params = { eventids, action: message ? 12 : 8, severity: level };
  if (message) params.message = String(message).slice(0, 255);
  return call('event.acknowledge', params);
}

async function ensureHostGroup(name) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('主机组名称不能为空');
  const existing = await call('hostgroup.get', {
    output: ['groupid'],
    filter: { name: clean },
    limit: 1
  });
  if (existing && existing.length) return existing[0].groupid;
  const created = await call('hostgroup.create', { name: clean });
  return created.groupids[0];
}

function snmpDetails(input) {
  const version = Number(input.snmpVersion || 2);
  if (version === 3) {
    const details = {
      version: 3,
      securityname: input.securityName || '',
      securitylevel: Number(input.securityLevel || 1)
    };
    if (details.securitylevel >= 1) {
      details.authprotocol = input.authProtocol || 'MD5';
      details.authpassphrase = input.authPassphrase || '';
    }
    if (details.securitylevel >= 2) {
      details.privprotocol = input.privProtocol || 'AES';
      details.privpassphrase = input.privPassphrase || '';
    }
    return details;
  }
  return { version: version === 1 ? 1 : 2, community: input.community || '{$SNMP_COMMUNITY}' };
}

async function createHost(input) {
  const host = String(input.host || '').trim();
  const name = String(input.name || '').trim() || host;
  const ip = String(input.ip || '').trim();
  const mode = normalizeMode(input.mode);
  const ifaceType = MODE_TO_IFACE_TYPE[mode];
  if (!host || /\s/.test(host)) throw new Error('主机名不能为空且不能包含空格');
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some((part) => Number(part) > 255)) {
    throw new Error('请填写有效的 IPv4 地址');
  }
  const interfaceItem = {
    type: ifaceType,
    main: 1,
    useip: 1,
    ip,
    dns: '',
    port: String(input.port || MODE_DEFAULT_PORT[mode])
  };
  // 只有 SNMP 接口需要 details（团体名 / v3 认证参数）；
  // Agent / IPMI / JMX 接口的 details 由 Zabbix 自行管理，不能瞎填
  if (ifaceType === 2) interfaceItem.details = snmpDetails(input);

  let groupIds = (input.groupIds || []).map(String).filter((id) => /^\d+$/.test(id));
  if (!groupIds.length) {
    const defaultNames = { network: '网络设备', server: '服务器', host: '虚拟主机', other: '其他设备' };
    groupIds = [await ensureHostGroup(defaultNames[input.type] || '其他设备')];
  }
  const templateIds = (input.templateIds || []).map(String).filter((id) => /^\d+$/.test(id));

  const params = {
    host,
    name,
    description: String(input.description || '').slice(0, 500),
    interfaces: [interfaceItem],
    groups: groupIds.map((groupid) => ({ groupid })),
    tags: [{ tag: 'device_type', value: input.type || 'other' }]
  };
  if (templateIds.length) params.templates = templateIds.map((templateid) => ({ templateid }));
  // CLI 采集方式：把 SSH/Telnet 登录参数写成 Zabbix 主机宏，供采集模板与终端使用
  const macros = (input.macros || []).filter((m) => m && m.macro && m.value !== undefined && m.value !== null)
    .map((m) => ({ macro: String(m.macro), value: String(m.value) }));
  if (macros.length) params.macros = macros;

  const result = await call('host.create', params);
  return { hostids: result && result.hostids ? result.hostids : [], host, name, ip, mode };
}

/**
 * 读取主机现有接口。
 *
 * 更新主机时必须先拿到全部接口：Zabbix 的 host.update 对 interfaces 的语义是
 * **整体替换** —— 传入列表里没有的现有接口会被删除。
 * 删除被监控项引用的接口会直接报错：
 *   Invalid params.：Interface is linked to item "ICMP loss" on "中心汇聚交换机".
 */
async function fetchHostInterfaces(hostid) {
  const raw = await call('host.get', {
    output: ['hostid'],
    hostids: [String(hostid)],
    selectInterfaces: ['interfaceid', 'type', 'main', 'useip', 'ip', 'dns', 'port', 'details']
  });
  const host = (Array.isArray(raw) ? raw : [])[0];
  const list = (host && host.interfaces) || [];
  return list.map((iface) => {
    const details = (iface.details && typeof iface.details === 'object' && !Array.isArray(iface.details))
      ? { ...iface.details }
      : {};
    return {
      interfaceid: String(iface.interfaceid),
      type: Number(iface.type),
      main: Number(iface.main || 0),
      useip: Number(iface.useip === undefined ? 1 : iface.useip),
      ip: String(iface.ip || ''),
      dns: String(iface.dns || ''),
      port: String(iface.port || ''),
      details
    };
  });
}

/**
 * 找出仍被监控项引用的接口 ID 集合。
 *
 * 为什么需要它：Zabbix 不允许删除被 item 引用��接口
 * （`Interface is linked to item "..." on "..."`），
 * 但**没被引用的接口可以安全删**（实测确认）。
 * 「以实际为准」更新采集方式时，旧通道里没人用的接口就该删掉，
 * 前提是能准确判断出哪些接口还在被引用。
 *
 * 注意 item.get 会同时返回主机本地项与**从模板继承的项**，
 * 继承项同样带 interfaceid（实测 10884 的 12 个 item 里 11 个指向接口 145），
 * 所以继承项的引用关系也能被正确识别。
 */
async function fetchReferencedInterfaceIds(hostid) {
  const raw = await call('item.get', {
    output: ['itemid', 'interfaceid'],
    hostids: [String(hostid)]
  });
  const list = Array.isArray(raw) ? raw : Object.values(raw || {});
  const ids = new Set();
  for (const item of list) {
    const id = String(item.interfaceid == null ? '' : item.interfaceid);
    // 0 与空串表示「不绑定具体接口」（如 agent 被动检查），不算引用
    if (id && id !== '0') ids.add(id);
  }
  return ids;
}

/**
 * 合并 SNMP 接口详情。
 *
 * 两条硬约束（均为 Zabbix 8.0 实测）：
 *   1. SNMP 接口更新时**必须带完整 details**，否则 Zabbix 会把详情清空，
 *      并报 `No default interface for "SNMP" type`。
 *   2. 前端编辑弹窗不回填 SNMP 凭据（团体名 / v3 认证参数），
 *      若照表单空值重建，会把真实团体名冲成 `{$SNMP_COMMUNITY}`、把 v3 降级成 v2c。
 *
 * 因此：**用户没填任何凭据就原样沿用旧详情**；填了才按表单重建并保留未涉及的旧字段。
 */
function mergeSnmpDetails(oldDetails, input) {
  const old = (oldDetails && typeof oldDetails === 'object' && !Array.isArray(oldDetails)) ? { ...oldDetails } : {};
  const community = String(input.community || '').trim();
  const securityName = String(input.securityName || '').trim();

  // 未填写凭据 → 原样沿用（含 version、团体名、v3 认证参数），只补齐必填项
  if (!community && !securityName) {
    const version = Number(old.version || 2);
    old.version = version;
    if (version === 3) {
      if (old.securityname === undefined) old.securityname = '';
      if (old.securitylevel === undefined) old.securitylevel = 1;
      const level = Number(old.securitylevel);
      if (level >= 1) {
        if (old.authprotocol === undefined) old.authprotocol = 'MD5';
        if (old.authpassphrase === undefined) old.authpassphrase = '';
      }
      if (level >= 2) {
        if (old.privprotocol === undefined) old.privprotocol = 'AES';
        if (old.privpassphrase === undefined) old.privpassphrase = '';
      }
    } else {
      if (old.community === undefined) old.community = '{$SNMP_COMMUNITY}';
      if (version === 2) {
        if (old.bulk === undefined) old.bulk = 1;
        if (old.max_repetitions === undefined) old.max_repetitions = 10;
        if (old.retries === undefined) old.retries = 5;
      }
    }
    return old;
  }

  const version = Number(input.snmpVersion || old.version || 2);
  if (version === 3) {
    const level = Number(input.securityLevel || old.securitylevel || 1);
    const details = {
      version: 3,
      securityname: securityName || old.securityname || '',
      securitylevel: level
    };
    if (level >= 1) {
      details.authprotocol = input.authProtocol || old.authprotocol || 'MD5';
      details.authpassphrase = input.authPassphrase !== undefined && input.authPassphrase !== ''
        ? input.authPassphrase : (old.authpassphrase || '');
    }
    if (level >= 2) {
      details.privprotocol = input.privProtocol || old.privprotocol || 'AES';
      details.privpassphrase = input.privPassphrase !== undefined && input.privPassphrase !== ''
        ? input.privPassphrase : (old.privpassphrase || '');
    }
    return details;
  }

  const details = {
    version: version === 1 ? 1 : 2,
    community: community || old.community || '{$SNMP_COMMUNITY}'
  };
  if (details.version === 2) {
    details.bulk = old.bulk !== undefined ? old.bulk : 1;
    details.max_repetitions = old.max_repetitions !== undefined ? old.max_repetitions : 10;
    details.retries = old.retries !== undefined ? old.retries : 5;
  }
  return details;
}

/**
 * 采集方式 → Zabbix 接口类型。
 *
 * 平台原来的采集方式只有 snmp / agent 两种，但 Zabbix 的接口类型有四种：
 *   1 = Zabbix Agent、2 = SNMP、3 = IPMI（带外）、4 = JMX
 * 现场 68 台设备里有 3 台超融合服务器用的是 IPMI(3)，
 * 把它们当成 agent 会凭空造出一个假接口，必须能区分。
 */
const MODE_TO_IFACE_TYPE = { snmp: 2, agent: 1, ipmi: 3, jmx: 4 };
const IFACE_TYPE_TO_MODE = { 1: 'agent', 2: 'snmp', 3: 'ipmi', 4: 'jmx' };
const IFACE_TYPE_LABEL = { 1: 'Zabbix Agent', 2: 'SNMP', 3: 'IPMI', 4: 'JMX' };
/** 各采集方式的默认端口（前端表单会按采集方式联动） */
const MODE_DEFAULT_PORT = { snmp: '161', agent: '10050', ipmi: '623', jmx: '12345' };

/**
 * 归一化采集方式。
 * 兼容两种输入：
 *   - 平台内部的 'snmp' / 'agent' / 'ipmi' / 'jmx'
 *   - Zabbix 接口类型号或中文标签（导入 CSV 时会带 'IPMI'、'SNMP' 等）
 */
function normalizeMode(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (MODE_TO_IFACE_TYPE[raw]) return raw;
  if (raw === '2' || raw === 'snmpv2' || raw === 'snmpv1' || raw === 'snmpv3') return 'snmp';
  if (raw === '1' || raw === 'zabbix agent' || raw === 'zabbixagent' || raw === 'agent2') return 'agent';
  if (raw === '3' || raw === 'ipmi' || raw === 'ipmi agent' || raw === 'ipmibmc' || raw === '带外') return 'ipmi';
  if (raw === '4' || raw === 'jmx' || raw === 'jmx agent') return 'jmx';
  return 'snmp';
}

/**
 * 更新已有主机：可改显示名、IP/端口、主机组、关联模板、设备类型标签与描述。
 *
 * 接口处理是这里最容易踩坑的地方，Zabbix 8.0 实测结论：
 *   - interfaces 语义是「整体替换」：漏列的现有接口会被删除；
 *     删除被监控项引用的接口 → `Interface is linked to item "..." on "..."`。
 *   - 被监控项引用的接口**不允许改 type**（改 type 报同一个错），
 *     所以切换采集方式只能「新增一个目标类型的接口」，旧接口原样保留。
 *   - 每种接口类型都必须有且仅有一个 main 接口，否则报
 *     `No default interface for "SNMP" type`。
 *   - SNMP 接口必须带完整 details，否则详情被清空后同样报上面那条错。
 *   - **未被任何监控项引用的接口可以安全删除**（实测确认）——
 *     这是「以实际为准」能落地的前提：切换采集方式时，
 *     旧通道里没人用的接口应当删掉，而不是永远留着。
 */
async function updateHost(input) {
  const hostid = String(input.hostid || '');
  if (!/^\d+$/.test(hostid)) throw new Error('缺少有效的主机 ID');
  const name = String(input.name || '').trim();
  const ip = String(input.ip || '').trim();
  if (!name) throw new Error('设备显示名称不能为空');
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some((part) => Number(part) > 255)) {
    throw new Error('请填写有效的 IPv4 地址');
  }
  const mode = normalizeMode(input.mode);
  const wantType = MODE_TO_IFACE_TYPE[mode];

  const existing = await fetchHostInterfaces(hostid);
  const sameType = existing.filter((i) => i.type === wantType);
  // 优先沿用该类型的默认接口；没有就取第一个同类型接口
  const target = sameType.find((i) => i.main === 1) || sameType[0] || null;
  const base = {
    type: wantType,
    main: 1,
    useip: 1,
    ip,
    dns: '',
    port: String(input.port || MODE_DEFAULT_PORT[mode])
  };

  // 找出还被监控项引用的接口 —— 这些不能删，删了就报 linked to item
  const referenced = await fetchReferencedInterfaceIds(hostid);

  let interfaces;
  if (target) {
    // 原地更新：带上 interfaceid，Zabbix 走 UPDATE 分支，监控项关联不断
    interfaces = existing.map((iface) => {
      if (iface.type !== wantType) {
        // 其它采集通道：
        //   仍被监控项引用 → 原样保留（删不掉，也不该删）
        //   没人引用了   → 删掉，让实际状态与用户选择一致
        return referenced.has(iface.interfaceid) ? iface : null;
      }
      if (iface.interfaceid === target.interfaceid) {
        const patch = { ...iface, ...base };
        if (wantType === 2) patch.details = mergeSnmpDetails(iface.details, input);
        return patch;
      }
      // 同类型的其余接口：保留（可能被引用），但让出 main 位置
      return { ...iface, main: 0 };
    }).filter(Boolean);
  } else if (!existing.length) {
    // 全新主机：建一个接口
    const created = { ...base };
    if (wantType === 2) created.details = mergeSnmpDetails({}, input);
    interfaces = [created];
  } else {
    // 该采集类型还没有接口 → 新增一个；
    // 旧通道里没人用的接口删掉，有人用的保留
    const created = { ...base };
    if (wantType === 2) created.details = mergeSnmpDetails({}, input);
    const kept = existing.filter((iface) => referenced.has(iface.interfaceid));
    interfaces = kept.concat([created]);
  }

  // 主机组：未指定时保持原样（不传 groups），指定时整体替换
  const params = {
    hostid,
    name,
    description: String(input.description || '').slice(0, 500),
    interfaces
  };
  const groupIds = (input.groupIds || []).map(String).filter((id) => /^\d+$/.test(id));
  if (groupIds.length) params.groups = groupIds.map((groupid) => ({ groupid }));
  const templateIds = (input.templateIds || []).map(String).filter((id) => /^\d+$/.test(id));
  if (input.hasOwnProperty('templateIds')) params.templates = templateIds.map((templateid) => ({ templateid }));
  if (input.type) params.tags = [{ tag: 'device_type', value: input.type }];

  await call('host.update', params);
  cache.clear();
  return { hostid, name, ip, mode };
}

function clearCache() {
  cache.clear();
  session = null;
  cookieSession = null;
  apiVersionValue = null;
  // 参数采集来源的索引也要清：改设备配置 / 增删主机后来源可能变化
  collectSource.clearCache();
}

async function fetchItems(hostId) {
  if (!hostId) return [];
  const raw = await call('item.get', {
    hostids: [String(hostId)],
    output: ['itemid', 'name', 'key_', 'lastvalue', 'units', 'value_type', 'status', 'lastclock'],
    filter: { status: 0 },
    sortfield: 'name'
  });
  return (raw || []).map((item) => ({
    id: item.itemid,
    name: item.name,
    key: item.key_,
    value: item.lastvalue == null ? '' : String(item.lastvalue),
    unit: item.units || '',
    clock: Number(item.lastclock || 0) * 1000,
    valueType: String(item.value_type || '')
  }));
}

module.exports = {
  loadConfig,
  saveConfig,
  publicConfig,
  call,
  fetchHosts,
  fetchProblems,
  fetchAlertEvents,
  fetchOverview,
  fetchMeta,
  fetchItems,
  createHost,
  updateHost,
  ensureHostGroup,
  acknowledgeEvents,
  changeEventSeverity,
  clearCache,
  translateAlertName,
  normalizeProblem,
  normalizeHost,
  pickActiveInterface,
  normalizeMode,
  SEVERITY,
  SEVERITY_KEY
};
