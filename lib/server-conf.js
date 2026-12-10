'use strict';

/**
 * Zabbix Server 启动参数（服务端配置文件）管理。
 *
 * Zabbix 官方镜像把服务端配置拆成 /etc/zabbix/zabbix_server_*.conf 若干文件，
 * 数值项统一写成 ${ENV_VAR} 占位符，由 zabbix_server 进程在启动时用环境变量替换。
 * 把占位符改写成字面值即可固定该参数 —— 已实测：StartPingers=8 → 启动 8 个 icmp pinger 进程。
 *
 * 平台与 zabbix-server 共享同一个配置卷（compose 里的 zabbix-conf 卷），
 * 平台负责读写配置，zabbix-server 负责加载。
 * 进程数、缓存、超时等参数**必须重启 zabbix-server 才生效**，
 * 重启动作通过受控 SSH 通道完成（见 lib/ops.js）。
 *
 * 官方镜像的 PID 1 直接是 `zabbix_server --foreground -c /etc/zabbix/zabbix_server.conf`，
 * 没有 entrypoint 覆盖配置文件，所以改写后的值能稳定保留（重建容器后仍在共享卷里）。
 */

const fs = require('fs');
const path = require('path');

/** 配置目录：容器内通过共享卷挂到 /etc/zabbix；本地开发时可用环境变量覆盖 */
const CONF_DIR = process.env.ZBX_CONF_DIR || '/etc/zabbix';

/**
 * 参数元数据。
 * type: int | size | duration | enum | text
 *
 * 分组按「用途」而不是按配置文件划分：用户是按「我要解决什么问题」来找参数的，
 * 不是按「这个参数写在哪个文件里」。同一个配置文件里的参数服务于完全不同的目的。
 *
 * 字段说明：
 *   key          —— Zabbix Server 配置项名，**不可改**（改了就对不上配置文件）
 *   title        —— 界面上显示的名称
 *   def          —— Zabbix 官方默认值
 *   min/max      —— 允许范围
 *   hint         —— 这个参数是干什么的、什么时候该调
 *   unit         —— duration 类参数的单位后缀（s/m/h/d），仅用于界面展示
 *   plainSeconds —— true 表示该参数**只接受纯秒数**，不能带 s/m/h 后缀
 *                   （Zabbix 对这几个参数只解析数字，带单位会直接导致启动失败）
 */
const PARAM_GROUPS = [
  {
    id: 'collect',
    title: '数据采集并发',
    desc: '决定各类采集任务并行跑多少个进程。采集项多、队列积压、采集延迟高时，优先加大对应进程数。',
    file: 'zabbix_server_forks.conf',
    params: [
      { key: 'StartPollers', file: 'zabbix_server_forks.conf', title: '通用采集进程', def: 5, min: 0, max: 1000, hint: '处理 Agent、计算项等常规采集。监控项多、采集排队时加大' },
      { key: 'StartSNMPPollers', file: 'zabbix_server_forks.conf', title: 'SNMP 采集进程', def: 1, min: 0, max: 1000, hint: '轮询网络设备。设备数量多或 SNMP 响应慢时建议加大' },
      { key: 'StartAgentPollers', file: 'zabbix_server_forks.conf', title: 'Agent 采集进程', def: 1, min: 0, max: 1000, hint: '被动采集 Zabbix Agent，Agent 主机多时加大' },
      { key: 'StartHTTPAgentPollers', file: 'zabbix_server_forks.conf', title: 'HTTP Agent 采集进程', def: 1, min: 0, max: 1000, hint: '采集 HTTP Agent 类型监控项' },
      { key: 'StartHTTPPollers', file: 'zabbix_server_forks.conf', title: 'HTTP 采集进程', def: 1, min: 0, max: 1000, hint: '采集 HTTP(S) 协议监控项（Web 场景、API 探测）' },
      { key: 'StartJavaPollers', file: 'zabbix_server_forks.conf', title: 'JMX 采集进程', def: 5, min: 0, max: 1000, hint: '采集 Java / JMX 监控项' },
      { key: 'StartODBCPollers', file: 'zabbix_server_forks.conf', title: 'ODBC 采集进程', def: 1, min: 0, max: 1000, hint: '通过数据库直连采集（Database monitor 模板）' },
      { key: 'StartVMwareCollectors', file: 'zabbix_server_forks.conf', title: 'VMware 采集进程', def: 0, min: 0, max: 1000, hint: '采集 VMware 虚拟化数据，未接入 vCenter 时保持 0' },
      { key: 'StartIPMIPollers', file: 'zabbix_server_forks.conf', title: 'IPMI 采集进程', def: 0, min: 0, max: 1000, hint: '带外采集服务器硬件指标，需配置 IPMI 接口' },
      { key: 'StartTelemetryQueryPollers', file: 'zabbix_server_forks.conf', title: '遥测查询进程', def: 0, min: 0, max: 1000, hint: '处理 OT 遥测数据，未启用遥测时保持 0' },
      { key: 'StartBrowserPollers', file: 'zabbix_server_forks.conf', title: '浏览器采集进程', def: 1, min: 0, max: 1000, hint: '采集 Website by Browser 类型的网页场景' }
    ]
  },
  {
    id: 'reachability',
    title: '可达性判定',
    desc: '设备掉线后的判定与重试节奏。这一组直接决定「不可达检查进程利用率过高」这类告警会不会误报。',
    file: 'zabbix_server_timeouts.conf',
    params: [
      { key: 'StartPollersUnreachable', file: 'zabbix_server_forks.conf', title: '不可达检查进程', def: 1, min: 0, max: 1000, hint: '负责重试判定为不可达的设备。只有 1 个进程时，SNMP 假不可达一多就会触发「利用率超过 75%」误报，建议 ≥ 4' },
      { key: 'StartPingers', file: 'zabbix_server_forks.conf', title: 'ICMP Ping 进程', def: 1, min: 0, max: 1000, hint: '每个进程串行处理 ICMP 目标。1 个进程易触发「利用率过高」误报，建议 ≥ 4' },
      { key: 'UnreachablePeriod', file: 'zabbix_server_timeouts.conf', title: '不可达判定周期', def: 45, min: 1, max: 3600, plainSeconds: true, hint: '连续失败多少秒后判定主机不可达。设备本身响应慢时应调大，避免误判' },
      { key: 'UnreachableDelay', file: 'zabbix_server_timeouts.conf', title: '不可达重试间隔', def: 15, min: 1, max: 3600, plainSeconds: true, hint: '判定不可达后每隔多少秒重新检查一次。目标多时可调大以降低 Server 压力' },
      { key: 'UnavailableDelay', file: 'zabbix_server_timeouts.conf', title: '不可用告警延迟', def: 30, min: 1, max: 3600, plainSeconds: true, hint: '判定不可达后再等多少秒才发出告警，调大可过滤瞬时抖动' }
    ]
  },
  {
    id: 'timeout',
    title: '采集超时',
    desc: '单次采集最长等待多久。设备响应慢或链路质量差时，放宽超时往往比加大进程数更有效。',
    file: 'zabbix_server_timeouts.conf',
    params: [
      { key: 'Timeout', file: 'zabbix_server_timeouts.conf', title: '单项采集超时', def: 3, min: 1, max: 30, plainSeconds: true, hint: '单次采集最长等待秒数。注意 Zabbix 只接受纯秒数，不能写 10s' },
      { key: 'TrapperTimeout', file: 'zabbix_server_timeouts.conf', title: '接收数据超时', def: 300, min: 1, max: 300, plainSeconds: true, hint: '接收 Agent 主动上报、代理同步数据时的等待上限' }
    ]
  },
  {
    id: 'internal',
    title: '内部服务',
    desc: 'Zabbix Server 自身的处理进程。除非有明确症状（如历史写入延迟、告警发不出去），否则保持默认。',
    file: 'zabbix_server_forks.conf',
    params: [
      { key: 'StartPreprocessors', file: 'zabbix_server_forks.conf', title: '预处理进程', def: 16, min: 0, max: 1000, hint: '执行依赖项计算与预处理步骤，步骤多时加大' },
      { key: 'StartTrappers', file: 'zabbix_server_forks.conf', title: '数据接收进程', def: 5, min: 0, max: 1000, hint: '接收被管主机与代理主动推送的数据' },
      { key: 'StartHistoryPollers', file: 'zabbix_server_forks.conf', title: '历史写库进程', def: 5, min: 0, max: 1000, hint: '把采集值写入数据库，写入延迟高时加大' },
      { key: 'StartDBSyncers', file: 'zabbix_server_forks.conf', title: '缓存同步进程', def: 4, min: 0, max: 1000, hint: '同步配置与历史缓存到各工作进程' },
      { key: 'StartAlerters', file: 'zabbix_server_forks.conf', title: '告警发送进程', def: 3, min: 0, max: 1000, hint: '执行告警动作（发送通知、调用脚本）' },
      { key: 'StartEscalators', file: 'zabbix_server_forks.conf', title: '告警升级进程', def: 1, min: 0, max: 1000, hint: '处理多级告警升级规则' },
      { key: 'StartTimers', file: 'zabbix_server_forks.conf', title: '定时任务进程', def: 1, min: 0, max: 1000, hint: '周期性维护任务，如主机可用性刷新、事件抑制' },
      { key: 'StartDiscoverers', file: 'zabbix_server_forks.conf', title: '网络发现进程', def: 5, min: 0, max: 1000, hint: '执行自动发现规则，发现范围大时加大' },
      { key: 'StartLLDProcessors', file: 'zabbix_server_forks.conf', title: '低级发现处理进程', def: 2, min: 0, max: 1000, hint: '处理 LLD 规则，规则多时加大' },
      { key: 'StartSNMPTrapper', file: 'zabbix_server_forks.conf', title: 'SNMP Trap 接收进程', def: 1, min: 0, max: 1000, hint: '接收设备主动上报的 Trap 报文' },
      { key: 'StartReportWriters', file: 'zabbix_server_forks.conf', title: '报表生成进程', def: 0, min: 0, max: 1000, hint: '生成 Zabbix 报表，未使用报表功能时保持 0' },
      { key: 'StartConnectors', file: 'zabbix_server_forks.conf', title: '连接器进程', def: 0, min: 0, max: 1000, hint: '对外数据推送（Webhook 等），未接入时保持 0' }
    ]
  },
  {
    id: 'cache',
    title: '缓存',
    desc: '各项缓存在内存中的占用上限。监控项或触发器数量多时必须加大，否则会出现「缓存已满」告警或配置同步变慢。',
    file: 'zabbix_server_cache.conf',
    params: [
      { key: 'CacheSize', file: 'zabbix_server_cache.conf', title: '配置缓存', def: '128M', type: 'size', min: 8, max: 8192, unit: 'M', hint: '缓存监控项与触发器定义。新增大量模板或监控项后必须加大' },
      { key: 'CacheUpdateFrequency', file: 'zabbix_server_cache.conf', title: '配置缓存刷新周期', def: 60, min: 1, max: 3600, plainSeconds: true, hint: '从数据库同步配置变更的间隔（秒）' },
      { key: 'HistoryCacheSize', file: 'zabbix_server_cache.conf', title: '历史数据缓存', def: '16M', type: 'size', min: 8, max: 8192, unit: 'M', hint: '采集值写库前的缓冲，写库慢时加大' },
      { key: 'HistoryIndexCacheSize', file: 'zabbix_server_cache.conf', title: '历史索引缓存', def: '4M', type: 'size', min: 1, max: 8192, unit: 'M', hint: '历史数据索引的缓存' },
      { key: 'TrendCacheSize', file: 'zabbix_server_cache.conf', title: '趋势数据缓存', def: '4M', type: 'size', min: 1, max: 8192, unit: 'M', hint: '趋势数据写库前的缓冲' },
      { key: 'TrendFunctionCacheSize', file: 'zabbix_server_cache.conf', title: '趋势计算缓存', def: '4M', type: 'size', min: 1, max: 8192, unit: 'M', hint: '趋势函数计算结果的缓存' },
      { key: 'ValueCacheSize', file: 'zabbix_server_cache.conf', title: '最新值缓存', def: '8M', type: 'size', min: 1, max: 8192, unit: 'M', hint: '各监控项最新值的缓存' }
    ]
  },
  {
    id: 'housekeeping',
    title: '历史清理',
    desc: '定期删除过期的历史数据与问题记录。周期越短数据库增长越慢，但数据库负载略高。',
    file: 'zabbix_server_housekeeper.conf',
    params: [
      { key: 'HousekeepingFrequency', file: 'zabbix_server_housekeeper.conf', title: '清理任务周期', def: 3600, min: 1, max: 86400, plainSeconds: true, hint: '执行清理的间隔（秒），默认 1 小时' },
      { key: 'MaxHousekeeperDelete', file: 'zabbix_server_housekeeper.conf', title: '每周期最大删除条数', def: 1000, min: 0, max: 100000, hint: '单次清理上限，避免长时间锁库' },
      { key: 'ProblemHousekeepingFrequency', file: 'zabbix_server_housekeeper.conf', title: '问题记录清理周期', def: 86400, min: 1, max: 604800, plainSeconds: true, hint: '清理已恢复问题记录的间隔（秒），默认 1 天' }
    ]
  },
  {
    id: 'logging',
    title: '日志',
    desc: '日志输出位置与调试级别。排查问题时可临时调高 DebugLevel，注意级别越高日志量越大。',
    file: 'zabbix_server_logging.conf',
    params: [
      { key: 'LogType', file: 'zabbix_server_logging.conf', title: '日志输出方式', def: 'console', type: 'enum', options: ['console', 'file', 'system', 'syslog'], hint: 'console=标准输出（容器内推荐），file=写文件，system/syslog=交给系统日志' },
      { key: 'DebugLevel', file: 'zabbix_server_logging.conf', title: '调试级别', def: 3, min: 0, max: 5, hint: '0=关闭 1=严重 2=错误 3=警告 4=调试 5=扩展' },
      { key: 'LogSlowQueries', file: 'zabbix_server_logging.conf', title: '慢查询阈值', def: 0, min: 0, max: 3600, plainSeconds: true, hint: '超过该秒数的数据库查询记入日志，0 表示关闭' }
    ]
  }
];

/**
 * 全部参数的扁平索引。
 *
 * ⚠️ file 必须取**参数自身的** file，不能用分组的 file：
 * 分组是按「用途」划分的，与参数实际写在哪个配置文件无关
 * （例如「可达性判定」组里的 StartPollersUnreachable 实际在 forks 文件里）。
 * 用分组 file 会读错/写错配置文件。
 */
const ALL_PARAMS = PARAM_GROUPS.flatMap((g) => g.params.map((p) => ({
  ...p,
  group: g.id,
  groupTitle: g.title,
  file: p.file || g.file
})));

const PARAM_MAP = new Map(ALL_PARAMS.map((p) => [p.key, p]));

/** 记录「上次改动但还没重启」的标记文件 */
const PENDING_FILE = path.join(CONF_DIR, '.jiankong-pending.json');

/** ---------- 取值解析与校验 ---------- */

const SIZE_UNITS = { K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024 };

function parseSize(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([KMG])?\s*$/i.exec(String(text || ''));
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * (m[2] ? SIZE_UNITS[m[2].toUpperCase()] : 1));
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${Math.round((bytes / 1024 / 1024 / 1024) * 100) / 100}G`;
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / 1024 / 1024) * 100) / 100}M`;
  if (bytes >= 1024) return `${Math.round((bytes / 1024) * 100) / 100}K`;
  return String(bytes);
}

const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86400 };

function parseDuration(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([smhd])?\s*$/i.exec(String(text || ''));
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * (m[2] ? DURATION_UNITS[m[2].toLowerCase()] : 1));
}

function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s % 86400 === 0 && s >= 86400) return `${s / 86400}d`;
  if (s % 3600 === 0 && s >= 3600) return `${s / 3600}h`;
  if (s % 60 === 0 && s >= 60) return `${s / 60}m`;
  return `${s}s`;
}

/**
 * 校验并规范化一个参数值。返回 { value } 或抛出带中文说明的错误。
 *
 * plainSeconds 参数（Timeout / UnreachablePeriod 等）**只接受纯秒数**：
 * Zabbix 对这几项只解析数字，写 `Timeout=10s` 会让 zabbix-server 启动失败
 * （wrong value of "Timeout" in config file），因此这里提前拦下并给出明确提示。
 */
function normalizeParam(key, raw) {
  const meta = PARAM_MAP.get(key);
  if (!meta) throw new Error(`未知的 Zabbix Server 参数：${key}`);
  const text = String(raw == null ? '' : raw).trim();

  if (meta.type === 'enum') {
    if (!meta.options.includes(text)) {
      throw new Error(`${meta.title} 只能是：${meta.options.join(' / ')}`);
    }
    return { value: text };
  }

  if (meta.type === 'size') {
    const bytes = parseSize(text);
    if (bytes == null) throw new Error(`${meta.title} 的值格式不对，例如 128M、2G`);
    const minBytes = meta.min * 1024 * 1024;
    const maxBytes = meta.max * 1024 * 1024;
    if (bytes < minBytes || bytes > maxBytes) {
      throw new Error(`${meta.title} 需在 ${meta.min}M 到 ${meta.max}M 之间`);
    }
    return { value: formatSize(bytes) };
  }

  // 只认纯秒数的参数：既不能带单位后缀，也不能是小数
  if (meta.plainSeconds) {
    if (!/^\d+$/.test(text)) {
      const hasUnit = /[a-z]/i.test(text);
      throw new Error(hasUnit
        ? `${meta.title} 只能填纯秒数（不能带 s/m/h 单位），例如填 10 表示 10 秒`
        : `${meta.title} 必须是整数秒`);
    }
    const num = Number(text);
    if (num < meta.min || num > meta.max) {
      throw new Error(`${meta.title} 需在 ${meta.min} 到 ${meta.max} 秒之间`);
    }
    return { value: String(num) };
  }

  if (meta.type === 'duration') {
    const seconds = parseDuration(text);
    if (seconds == null) throw new Error(`${meta.title} 的值格式不对，例如 30s、5m、1h`);
    if (seconds < meta.min || seconds > meta.max) {
      throw new Error(`${meta.title} 需在 ${formatDuration(meta.min)} 到 ${formatDuration(meta.max)} 之间`);
    }
    return { value: formatDuration(seconds) };
  }

  // 默认按整数处理
  const num = Number(text);
  if (!Number.isInteger(num)) throw new Error(`${meta.title} 必须是整数`);
  if (num < meta.min || num > meta.max) {
    throw new Error(`${meta.title} 需在 ${meta.min} 到 ${meta.max} 之间`);
  }
  return { value: String(num) };
}

/** ---------- 读写配置文件 ---------- */

function confPath(file) {
  return path.join(CONF_DIR, file);
}

function readConfFile(file) {
  try {
    return fs.readFileSync(confPath(file), 'utf8');
  } catch (err) {
    return null;
  }
}

/**
 * 读取某个参数在配置文件里的字面值。
 * 返回 { raw, envVar, literal }：
 *   raw      —— 原始行内容（不含 ${} 时即生效值）
 *   envVar  —— 若值是 ${XXX} 占位符，则 XXX 为环境变量名
 *   literal —— 字面值（不是占位符时才有）
 */
function readParamValue(key) {
  const meta = PARAM_MAP.get(key);
  if (!meta) return null;
  const content = readConfFile(meta.file);
  if (content == null) return null;
  const re = new RegExp(`^${key}=(.*)$`, 'm');
  const m = re.exec(content);
  if (!m) return null;
  const raw = m[1].trim();
  const envMatch = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw);
  if (envMatch) return { raw, envVar: envMatch[1], literal: null };
  return { raw, envVar: null, literal: raw };
}

/**
 * 把参数值写回配置文件：替换 `^Key=...` 那一行。
 * 找不到该行时追加到文件末尾。
 */
function writeParamValue(key, value) {
  const meta = PARAM_MAP.get(key);
  if (!meta) throw new Error(`未知的 Zabbix Server 参数：${key}`);
  const file = confPath(meta.file);
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读不到配置文件 ${meta.file}，请确认平台与 Zabbix Server 共享了配置卷`);
  }
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(content)) {
    content = content.replace(re, line);
  } else {
    content = content.replace(/\s*$/, '\n') + line + '\n';
  }
  fs.writeFileSync(file, content, 'utf8');
  return meta;
}

/** ---------- 待重启标记 ---------- */

function readPending() {
  try {
    const raw = fs.readFileSync(PENDING_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.keys)) return { keys: [], changedAt: 0, originals: {} };
    return { keys: data.keys, changedAt: data.changedAt || 0, originals: data.originals || {} };
  } catch (err) {
    return { keys: [], changedAt: 0, originals: {} };
  }
}

function writePending(keys, changedAt, originals) {
  try {
    fs.writeFileSync(PENDING_FILE, JSON.stringify({ keys, changedAt, originals: originals || {} }), 'utf8');
  } catch (err) {
    // 标记写不进去不影响主流程
  }
}

function clearPending() {
  try {
    fs.unlinkSync(PENDING_FILE);
  } catch (err) { /* ignore */ }
}

/** ---------- 对外接口 ---------- */

/** 配置目录是否可用（平台是否挂到了共享卷） */
function confAvailable() {
  try {
    return fs.existsSync(CONF_DIR) && fs.existsSync(confPath('zabbix_server_forks.conf'));
  } catch (err) {
    return false;
  }
}

/**
 * 列出全部服务端启动参数及当前值。
 *
 * envVars 是 Zabbix Server 容器里的 ZBX_* 环境变量映射（可为空）。
 * 配置文件里的 ${ZBX_STARTPINGERS} 这类占位符由 zabbix_server 启动时替换，
 * 拿到环境变量后就能算出**实际生效值**，而不只是「由环境变量控制」。
 */
function listServerParams(envVars) {
  if (!confAvailable()) {
    return { available: false, dir: CONF_DIR, groups: [], pending: { keys: [], changedAt: 0 } };
  }
  const env = envVars && typeof envVars === 'object' ? envVars : {};
  const pending = readPending();
  const groups = PARAM_GROUPS.map((g) => ({
    id: g.id,
    title: g.title,
    desc: g.desc,
    params: g.params.map((p) => {
      const cur = readParamValue(p.key);
      // effective：当前真正生效的值（字面值，或占位符对应的环境变量取值）
      let effective = null;
      if (cur) {
        if (cur.literal != null) effective = cur.literal;
        else if (cur.envVar && env[cur.envVar] != null) effective = String(env[cur.envVar]);
      }
      return {
        key: p.key,
        title: p.title,
        hint: p.hint || '',
        type: p.type || 'int',
        def: p.def,
        min: p.min,
        max: p.max,
        options: p.options || null,
        // plainSeconds：只接受纯秒数（Zabbix 只解析数字，带单位会导致启动失败）
        plainSeconds: !!p.plainSeconds,
        // unit：界面上的单位后缀提示（s/m/h/d）
        unit: p.unit || (p.plainSeconds ? 's' : ''),
        // displayDefault：默认值的展示形式（纯秒数参数按秒展示，便于对照）
        displayDefault: p.plainSeconds ? String(p.def) : String(p.def),
        current: cur ? cur.literal : null,
        envVar: cur ? cur.envVar : null,
        effective,
        changed: pending.keys.includes(p.key)
      };
    })
  }));
  return { available: true, dir: CONF_DIR, groups, pending };
}

/**
 * 批量写入服务端启动参数。返回改动明细。
 *
 * 改写时会记录每个参数**改动前的原始行内容**（例如 ${ZBX_STARTPINGERS}），
 * 「恢复默认」据此精确还原 —— 不能凭 key 猜占位符名，猜错会让 Zabbix 启动时
 * 读不到环境变量而退化到默认值（例如 StartPingers 退回 1 个进程）。
 */
function updateServerParams(patch) {
  if (!confAvailable()) {
    throw new Error('未挂载 Zabbix 配置卷，无法修改服务端启动参数');
  }
  const input = patch && typeof patch === 'object' ? patch : {};
  const changed = [];
  const skipped = [];
  const pending = readPending();
  const originals = { ...pending.originals };

  // 未知参数必须报错而不是静默跳过 ——
  // 静默跳过会让调用方以为「保存成功了」，实际什么都没改。
  const unknown = Object.keys(input).filter((key) => !PARAM_MAP.has(key));
  if (unknown.length) {
    throw new Error(`未知的 Zabbix Server 参数：${unknown.join('、')}`);
  }
  // 一个参数都没给时也要报错，避免前端把「无改动」当成「保存成功」
  if (!Object.keys(input).length) {
    throw new Error('没有要修改的参数');
  }

  for (const [key, raw] of Object.entries(input)) {
    if (!PARAM_MAP.has(key)) {
      skipped.push({ key, reason: '未知参数' });
      continue;
    }
    const { value } = normalizeParam(key, raw);
    const before = readParamValue(key);
    if (before && before.literal === value) continue;
    writeParamValue(key, value);
    // 记住原始写法，供「恢复默认」精确还原
    if (before && before.raw) originals[key] = before.raw;
    changed.push({ key, from: before ? (before.literal || `环境变量 ${before.envVar}`) : null, to: value });
  }
  if (changed.length) {
    const keys = Array.from(new Set([...pending.keys, ...changed.map((c) => c.key)]));
    writePending(keys, Date.now(), originals);
  }
  return { changed, skipped, pending: readPending() };
}

/**
 * 把某个参数恢复成改动前的样子（通常是环境变量占位符）。
 */
function resetServerParam(key) {
  const meta = PARAM_MAP.get(key);
  if (!meta) throw new Error(`未知的 Zabbix Server 参数：${key}`);
  const file = confPath(meta.file);
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读不到配置文件 ${meta.file}`);
  }
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (!re.test(content)) return { key, reset: false };

  const pending = readPending();
  const original = pending.originals && pending.originals[key];
  // 优先用改动前记录的原始写法；没有记录时退回 ZBX_ 前缀的环境变量占位符
  const restore = original || `\${ZBX_${key.toUpperCase()}}`;
  content = content.replace(re, `${key}=${restore}`);
  fs.writeFileSync(file, content, 'utf8');

  const keys = pending.keys.filter((k) => k !== key);
  const originals = { ...pending.originals };
  delete originals[key];
  writePending(keys, pending.changedAt, originals);
  return { key, reset: true, restored: restore };
}

/** 重启成功后清除待重启标记 */
function markApplied() {
  clearPending();
  return { ok: true };
}

module.exports = {
  CONF_DIR,
  PARAM_GROUPS,
  ALL_PARAMS,
  PARAM_MAP,
  normalizeParam,
  parseSize,
  formatSize,
  parseDuration,
  formatDuration,
  confAvailable,
  listServerParams,
  updateServerParams,
  resetServerParam,
  readPending,
  markApplied
};
