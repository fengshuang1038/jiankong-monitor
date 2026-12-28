'use strict';

/**
 * 设备详情：把一台主机的 Zabbix 采集项整理成「运维看得懂」的一页。
 *
 * 【为什么单独写一套抽取规则】
 *
 * 设备列表只显示 CPU / 内存 / 硬盘 / 进程数四项，运维点开设备后真正关心的是：
 *   - 占用率：CPU、内存、硬盘（复用 host-metrics）
 *   - 温度：设备温度、板卡/传感器温度、IPMI 核心温度
 *   - 功率：CPU 功耗、电压、风扇转速等硬件传感器（IPMI 带外）
 *   - 网络接口状态：哪个口 up、哪个口 down
 *   - 吞吐率：每个口进出多少 bps、占链路速率多少
 *   - 存储：各分区使用率
 *   - 告警：该设备当前还挂着哪些问题
 *
 * 这些数据在 Zabbix 里分散在不同的 key 上，且不同厂商模板的 key 形态差异很大，
 * 所以这里按「key 语义」而不是按 key 前缀硬匹配。
 *
 * 【Zabbix 8.0 实测结论（2026-12-09，全网 69 台 / 20902 个监控项核对）】
 *
 * 1) 网络接口类监控项（SNMP 模板，LLD 自动发现）：
 *      net.if.in[ifHCInOctets.N]      入向吞吐率，单位 bps
 *      net.if.out[ifHCOutOctets.N]    出向吞吐率，单位 bps
 *      net.if.speed[ifHighSpeed.N]    链路速率，单位 bps
 *      net.if.status[ifOperStatus.N]  接口状态，**原始 ifOperStatus 值**（无预处理）
 *      net.if.type[ifType.N]          接口类型（ifType 码）
 *      net.if.in.errors / out.errors  错包数
 *      net.if.in.discards / out.discards  丢包数
 *      net.if.duplex[dot3StatsDuplexStatus.N]  双工模式
 *    ⚠️ net.if.in 的「Change per second」预处理已由 Zabbix 算好，
 *       触发器是拿 net.if.in 与 (IF.UTIL.MAX/100)*net.if.speed 比较的，
 *       所以**它就是速率（bps），不是累计计数器**。
 *
 * 2) 接口状态语义**分两种**，而且 2 的含义正好相反，必须区分，否则 up/down 会整体读反：
 *      SNMP 模板（key 参数形如 ifOperStatus.19）→ 原始 ifOperStatus：
 *        1=up 2=down 3=testing 4=unknown 5=dormant 6=notPresent 7=lowerLayerDown
 *        （Zabbix 官方「Link down」触发器就是 `{net.if.status}=2`，即 2=断开）
 *      Agent 模板（key 参数形如 "enp4s0" / "{4975EC36-…}"）→ Zabbix 官方 net.if.status：
 *        0=接口不存在 1=存在但不可用(down) **2=正常(up)**
 *        （生产实例实测：Windows 主机 net.if.status=2，且它是正常工作的网卡）
 *
 * 3) 接口名**不能从 key 参数取**（SNMP 侧是 ifIndex 序号），要从 item 的 name 取：
 *      SNMP 模板： "Interface GigabitEthernet0/0/1(描述): Operational status"
 *      Agent 模板："Interface enp4s0: Bits received"
 *
 * 4) 温度类 key：sensor.temp.value[hwEntityTemperature.OID]（网络设备）、
 *    system.temp[rcTEMP.0]、ipmi.value[xxx Temp]。
 *    ⚠️ 单位不在 key 里，在 units / name 后缀上。
 */

const hostMetrics = require('./host-metrics');

const { parseKey, toNumber, parseIpmiSensorName, classifyIpmiSensor } = hostMetrics;

/* ---------------------------------------------------------------------------
 * 网络接口
 * ------------------------------------------------------------------------ */

/** SNMP 原始 ifOperStatus → 状态文案 */
const SNMP_OPER_STATUS = {
  1: { state: 'up', label: '正常' },
  2: { state: 'down', label: '断开' },
  3: { state: 'testing', label: '检测中' },
  4: { state: 'unknown', label: '未知' },
  5: { state: 'dormant', label: '休眠' },
  6: { state: 'notPresent', label: '不存在' },
  7: { state: 'lowerLayerDown', label: '下层断开' }
};

/**
 * Agent 侧 net.if.status 的取值 → 状态文案。
 *
 * ⚠️ 这是最容易读反的一处：**Agent 与 SNMP 的 2 含义完全相反**
 *   - Agent（Zabbix 官方 net.if.status 语义）：0=接口不存在 1=存在但不可用 2=**正常**
 *   - SNMP（原始 ifOperStatus）：1=正常 2=**断开**
 * 生产实例实测：Windows 主机 net.if.status=2（正常）；
 *   SNMP 侧 Zabbix 官方「Link down」触发器就是 `{net.if.status}=2`（即 2=断开）。
 */
const AGENT_OPER_STATUS = {
  0: { state: 'unknown', label: '不存在' },
  1: { state: 'down', label: '不可用' },
  2: { state: 'up', label: '正常' }
};

/** ifType 码 → 中文（只收录现场常见的） */
const IF_TYPE_LABEL = {
  0: '未知',
  1: '其它',
  6: '以太网',
  23: 'PPP',
  24: '软件环回',
  28: 'SLIP',
  30: 'SLIP',
  32: '帧中继',
  33: 'RS232',
  53: 'VLAN',
  71: '无线',
  117: '千兆以太网',
  131: '隧道',
  135: '二层 VLAN',
  136: '三层 VLAN',
  161: '链路聚合'
};

/** dot3StatsDuplexStatus → 中文 */
const DUPLEX_LABEL = {
  1: '半双工',
  2: '全双工',
  3: '未知'
};

/** hwEntityFanState → 中文 */
const FAN_STATE_LABEL = {
  0: '未知',
  1: '正常',
  2: '告警',
  3: '严重'
};

/** system.cpu.load 的语义参数 → 中文 */
const LOAD_LABEL = {
  all: '1 分钟平均负载',
  avg1: '1 分钟平均负载',
  avg5: '5 分钟平均负载',
  avg15: '15 分钟平均负载',
  '1': '1 分钟平均负载',
  '5': '5 分钟平均负载',
  '15': '15 分钟平均负载'
};

/**
 * 判断 key 参数是不是 SNMP 风格（形如 ifOperStatus.19）。
 *
 * 这是区分「SNMP 原始 ifOperStatus」与「Agent 的 0/1 状态」的唯一可靠依据：
 * SNMP 侧参数是 OID 序号，Agent 侧是接口名（可能带点，但后面不跟纯数字）。
 */
function isSnmpStyleArg(arg) {
  return /^[A-Za-z][A-Za-z0-9_]*\.\d+$/.test(String(arg == null ? '' : arg));
}

/**
 * 从 item 的 name 里解析接口名。
 *
 * @param {string} name item 名称
 * @param {string} fallback 解析不到时使用的兜底值（key 参数）
 * @returns {string}
 */
function parseInterfaceName(name, fallback) {
  const text = String(name == null ? '' : name).trim();
  // SNMP 模板：Interface <ifName>(<描述>): <指标>
  const snmp = text.match(/^Interface\s+(.+?)\s*\(/);
  if (snmp) return snmp[1].trim();
  // Agent 模板：Interface <ifName>: <指标>
  const agent = text.match(/^Interface\s+(.+?)\s*:/);
  if (agent) return agent[1].trim();
  if (text) return text;
  return String(fallback == null ? '' : fallback);
}

/**
 * 判断一个 key base + 参数组合代表接口的哪个字段。
 *
 * Agent 侧把错包/丢包塞在 net.if.in 的第二个参数里
 * （net.if.in["enp4s0",errors] / net.if.in["enp4s0",dropped]），
 * SNMP 侧则是独立的 key（net.if.in.errors[ifInErrors.N]），
 * 所以这里要按参数再分一次。
 *
 * ⚠️ Agent 侧丢包参数叫 **dropped**（不是 discarded），实测两种拼写都要认，
 *    否则会把丢包数当成吞吐率把真实流量覆盖掉。
 *
 * @returns {string|null} 字段名，null 表示不是接口类监控项
 */
function interfaceField(base, args) {
  switch (base) {
    case 'net.if.in':
      if (args.length >= 2) {
        const kind = String(args[1] || '').toLowerCase();
        if (kind === 'errors') return 'inErrors';
        if (kind === 'dropped' || kind === 'discarded' || kind === 'discards') return 'inDiscards';
      }
      return 'inBps';
    case 'net.if.out':
      if (args.length >= 2) {
        const kind = String(args[1] || '').toLowerCase();
        if (kind === 'errors') return 'outErrors';
        if (kind === 'dropped' || kind === 'discarded' || kind === 'discards') return 'outDiscards';
      }
      return 'outBps';
    case 'net.if.status': return 'status';
    case 'net.if.speed': return 'speedBps';
    case 'net.if.type': return 'ifType';
    case 'net.if.in.errors': return 'inErrors';
    case 'net.if.out.errors': return 'outErrors';
    case 'net.if.in.discards': return 'inDiscards';
    case 'net.if.out.discards': return 'outDiscards';
    case 'net.if.duplex': return 'duplex';
    default: return null;
  }
}

/**
 * 解析接口状态。
 *
 * ⚠️ SNMP 与 Agent 语义**相反**，见 AGENT_OPER_STATUS / SNMP_OPER_STATUS 注释。
 */
function decodeStatus(value, snmpStyle) {
  const num = toNumber(value);
  if (num === null) return { code: null, state: 'unknown', label: '未知' };
  if (snmpStyle) {
    // SNMP 模板：原始 ifOperStatus（1=正常 2=断开）
    const hit = SNMP_OPER_STATUS[num];
    if (hit) return { code: num, state: hit.state, label: hit.label };
    return { code: num, state: 'unknown', label: '未知' };
  }
  // Agent 模板：Zabbix 官方 net.if.status（2=正常 1=不可用 0=不存在）
  const hit = AGENT_OPER_STATUS[num];
  if (hit) return { code: num, state: hit.state, label: hit.label };
  return { code: num, state: 'unknown', label: '未知' };
}

/**
 * 抽取一台主机的全部网络接口。
 *
 * @param {Array} items 形如 { key_, name, lastvalue, units, lastclock, type } 的监控项
 * @returns {Array} 接口数组，按「吞吐率之和」降序
 */
function extractInterfaces(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();

  for (const item of list) {
    if (!item) continue;
    const { base, args } = parseKey(item.key_);
    const field = interfaceField(base, args);
    if (!field) continue;

    const value = toNumber(item.lastvalue);
    const clock = Number(item.lastclock || 0) * 1000;
    const name = parseInterfaceName(item.name, args[0]);
    if (!name) continue;

    let entry = map.get(name);
    if (!entry) {
      entry = {
        name,
        description: '',
        status: null,
        inBps: null,
        outBps: null,
        speedBps: null,
        ifType: null,
        duplex: null,
        inErrors: null,
        outErrors: null,
        inDiscards: null,
        outDiscards: null,
        inItemId: null,
        outItemId: null,
        clock: 0,
        sources: []
      };
      map.set(name, entry);
    }

    // 接口描述（SNMP 模板 name 括号里的那段），用来补充展示
    const descMatch = String(item.name || '').match(/^Interface\s+.+?\((.*?)\)/);
    if (descMatch && descMatch[1] && !entry.description) entry.description = descMatch[1].trim();

    // 从未采集成功（lastclock=0）的项不参与统计，避免把「没采到」当成 0
    if (value === null || !clock) continue;

    if (field === 'status') {
      const decoded = decodeStatus(value, isSnmpStyleArg(args[0]));
      // 同名接口可能既有 SNMP 也有 Agent 的状态项，保留更「确定」的一个
      if (!entry.status || decoded.state !== 'unknown') entry.status = decoded;
    } else if (field === 'ifType') {
      entry.ifType = { code: value, label: IF_TYPE_LABEL[value] || `类型${value}` };
    } else if (field === 'duplex') {
      entry.duplex = { code: value, label: DUPLEX_LABEL[value] || '未知' };
    } else {
      entry[field] = value;
      // 记住流量监控项 ID：查历史曲线时直接复用，不必再按名称反查
      if (field === 'inBps' && item.itemid) entry.inItemId = String(item.itemid);
      if (field === 'outBps' && item.itemid) entry.outItemId = String(item.itemid);
    }
    if (clock > entry.clock) entry.clock = clock;
    entry.sources.push(item.key_);
  }

  const result = [...map.values()];
  for (const entry of result) {
    // 吞吐率合计（bps），用于排序；两个方向都没有数据时按接口名排
    entry.totalBps = (entry.inBps || 0) + (entry.outBps || 0);
    // 链路利用率：取进出较大的一个方向；分方向占比供表格分别展示
    const speed = entry.speedBps && entry.speedBps > 0 ? entry.speedBps : 0;
    const utilOf = (value) => (speed && value !== null && value !== undefined
      ? Math.round((value / speed) * 1000) / 10
      : null);
    entry.inUtilization = utilOf(entry.inBps);
    entry.outUtilization = utilOf(entry.outBps);
    entry.utilization = speed ? Math.round((Math.max(entry.inBps || 0, entry.outBps || 0) / speed) * 1000) / 10 : null;
    // 错包 + 丢包
    entry.errorTotal = (entry.inErrors || 0) + (entry.outErrors || 0)
      + (entry.inDiscards || 0) + (entry.outDiscards || 0);
    entry.state = entry.status ? entry.status.state : 'unknown';
    entry.statusLabel = entry.status ? entry.status.label : '未知';
    // 双工：部分设备（尤其光口/老型号）在 dot3StatsDuplexStatus 上返回 3=unknown，
    // 如实显示「未知」，不要臆测成全双工
    entry.duplexLabel = entry.duplex ? entry.duplex.label : '未知';
    entry.duplexKnown = Boolean(entry.duplex && (entry.duplex.code === 1 || entry.duplex.code === 2));
    entry.sources = [...new Set(entry.sources)];
  }

  result.sort((a, b) => {
    // 有流量/有链路的排前面；同组内按吞吐率降序
    const aActive = a.totalBps > 0 || a.speedBps ? 1 : 0;
    const bActive = b.totalBps > 0 || b.speedBps ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    if (b.totalBps !== a.totalBps) return b.totalBps - a.totalBps;
    return a.name.localeCompare(b.name);
  });
  return result;
}

/* ---------------------------------------------------------------------------
 * 传感器：温度 / 风扇 / 功率 / 电压
 * ------------------------------------------------------------------------ */

/**
 * 解析传感器标题：name 形如 "MPU Board 0: Temperature" → "MPU Board 0"。
 */
function sensorLabel(name, fallback) {
  const text = String(name == null ? '' : name).trim();
  if (!text) return String(fallback == null ? '' : fallback);
  const colon = text.indexOf(':');
  if (colon > 0) return text.slice(0, colon).trim();
  return text;
}

/**
 * 风扇标签：Zabbix 模板里多个风扇的监控项名称可能完全相同（如 "#1: Fan status"），
 * 只按名称去重会把同一台设备的多个物理风扇合并成一个。
 * 用 OID 参数（hwEntityFanState.<槽位>.<序号>）生成唯一标签，例如：
 *   hwEntityFanState.1.1 → 风扇 1-1
 *   hwEntityFanState.12.5 → 风扇 12-5
 *   hwEntityFanState.0.0 → 风扇 0
 */
function fanLabelOf(oidArg, name) {
  const parts = String(oidArg || '').split('.');
  const nums = parts.filter((p) => /^\d+$/.test(p));
  if (nums.length >= 2) {
    return nums[0] === '0' ? `风扇 ${nums[1]}` : `风扇 ${nums[0]}-${nums[1]}`;
  }
  if (nums.length === 1) return `风扇 ${nums[0]}`;
  return sensorLabel(name, oidArg);
}

/**
 * 抽取硬件传感器（温度 / 风扇 / 功率 / 电压 / 转速）。
 *
 * 覆盖三类来源：
 *   1. 网络设备 SNMP 温度：sensor.temp.value[hwEntityTemperature.OID]
 *   2. 网络设备通用温度：system.temp[rcTEMP.0]
 *   3. 带外 IPMI：ipmi.value[传感器名] / ipmi.state_text[传感器名]
 *
 * @param {Array} items
 * @returns {{temperature:Array, fan:Array, power:Array, voltage:Array, speed:Array}}
 */
function extractSensors(items) {
  const list = Array.isArray(items) ? items : [];
  const buckets = { temperature: [], fan: [], power: [], voltage: [], speed: [] };

  for (const item of list) {
    if (!item) continue;
    const key = String(item.key_ || '');
    const raw = item.lastvalue;
    if (raw === null || raw === undefined || raw === '') continue;
    const clock = Number(item.lastclock || 0) * 1000;
    if (!clock) continue;   // 从未采集成功
    const { base, args } = parseKey(key);
    const name = String(item.name || '');

    // ---- SNMP 温度 ----
    if (base === 'sensor.temp.value' || base === 'system.temp') {
      const value = toNumber(raw);
      // 设备 SNMP 实体传感器 MIB 在槽位空置/无温度芯片时普遍上报 0℃；
      // 机房环境温度不可能 ≤0℃，过滤这类假读数，避免「最高温度 0℃」误导。
      if (value === null || value <= 0 || value > 120) continue;
      buckets.temperature.push({
        label: sensorLabel(name, args[0]),
        value,
        unit: item.units || '℃',
        clock,
        source: key
      });
      continue;
    }

    // ---- SNMP 风扇 ----
    if (base === 'sensor.fan.status') {
      const code = toNumber(raw);
      buckets.fan.push({
        label: fanLabelOf(args[0], name),
        value: code === null ? String(raw) : code,
        text: FAN_STATE_LABEL[code] || String(raw),
        state: code === 1 ? 'normal' : code === 2 || code === 3 ? 'alarm' : 'unknown',
        clock,
        source: key
      });
      continue;
    }

    // ---- IPMI 带外 ----
    if (base === 'ipmi.value') {
      const parsed = parseIpmiSensorName(name);
      if (!parsed) continue;
      const value = toNumber(raw);
      if (value === null) continue;
      const bucket = buckets[parsed.kind] || buckets.speed;
      bucket.push({
        label: parsed.sensor,
        value,
        unit: parsed.unit,
        clock,
        source: key
      });
      continue;
    }
    if (base === 'ipmi.state_text') {
      const sensor = args[0] || sensorLabel(name, args[0]);
      if (/fan/i.test(sensor)) {
        buckets.fan.push({
          label: sensor,
          value: String(raw),
          text: String(raw),
          state: /presence|present|ok|normal|on/i.test(String(raw)) ? 'normal' : 'alarm',
          clock,
          source: key
        });
      }
      continue;
    }
  }

  // 同一类传感器按名称去重（LLD 可能对同一传感器建多个项），取最新的一条
  for (const key of Object.keys(buckets)) {
    const seen = new Map();
    for (const entry of buckets[key]) {
      const prev = seen.get(entry.label);
      if (!prev || entry.clock > prev.clock) seen.set(entry.label, entry);
    }
    buckets[key] = [...seen.values()];
  }

  // 温度按值降序（最热的排前面），其余按名称
  buckets.temperature.sort((a, b) => b.value - a.value);
  buckets.fan.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  return buckets;
}

/* ---------------------------------------------------------------------------
 * 存储分区
 * ------------------------------------------------------------------------ */

/**
 * 抽取各文件系统的使用率。
 *
 * 覆盖：vfs.fs.dependent.size[/,pused]、vfs.fs.size[/,pused]、
 *      vfs.fs.dependent[{#FSNAME},data]（JSON）、vfs.fs.get（JSON）。
 */
function extractFilesystems(items) {
  const list = Array.isArray(items) ? items : [];
  const map = new Map();

  const ensure = (fsname) => {
    const key = fsname || '未知分区';
    if (!map.has(key)) {
      map.set(key, { name: key, pused: null, used: null, total: null, free: null, clock: 0 });
    }
    return map.get(key);
  };

  for (const item of list) {
    if (!item) continue;
    const { base, args } = parseKey(item.key_);
    const clock = Number(item.lastclock || 0) * 1000;
    if (!clock) continue;
    const value = toNumber(item.lastvalue);

    if (base === 'vfs.fs.dependent.size' || base === 'vfs.fs.size') {
      const param = args.length ? args[args.length - 1] : '';
      const scope = args.length > 1 ? args.slice(0, -1).join(',') : (args.length === 1 && param !== 'pused' ? args[0] : '');
      const entry = ensure(scope);
      if (param === 'pused' && value !== null) entry.pused = value;
      else if (param === 'used' && value !== null) entry.used = value;
      else if (param === 'total' && value !== null) entry.total = value;
      else if (param === 'free' && value !== null) entry.free = value;
      else if (param === 'pfree' && value !== null) entry.pused = 100 - value;
      if (clock > entry.clock) entry.clock = clock;
      continue;
    }

    if ((base === 'vfs.fs.dependent' && args[1] === 'data') || base === 'vfs.fs.get') {
      for (const fs of hostMetrics.extractFsGetPused(item.lastvalue)) {
        const entry = ensure(fs.fsname || args[0]);
        if (fs.pused !== null && fs.pused !== undefined) entry.pused = fs.pused;
        if (clock > entry.clock) entry.clock = clock;
      }
    }
  }

  const result = [...map.values()];
  for (const entry of result) {
    // 没有 pused 但有 used/total 时自行换算
    if (entry.pused === null && entry.used !== null && entry.total) {
      entry.pused = Math.round((entry.used / entry.total) * 10000) / 100;
    }
  }
  result.sort((a, b) => (b.pused || 0) - (a.pused || 0));
  return result;
}

/* ---------------------------------------------------------------------------
 * 设备信息（型号 / 系统 / 运行时间 / 负载）
 * ------------------------------------------------------------------------ */

/** 抽取设备基础信息类监控项 */
function extractSystemInfo(items) {
  const list = Array.isArray(items) ? items : [];
  const info = {};
  const load = [];

  for (const item of list) {
    if (!item) continue;
    const { base, args } = parseKey(item.key_);
    const clock = Number(item.lastclock || 0) * 1000;
    if (!clock) continue;
    const raw = item.lastvalue;

    if (base === 'system.hw.model' && !info.model) info.model = String(raw);
    else if (base === 'system.hw.serialnumber' && !info.serial) info.serial = String(raw);
    else if (base === 'system.sw.os' && !info.os) info.os = String(raw);
    else if (base === 'system.name' && !info.systemName) info.systemName = String(raw);
    // 运行时长：部分设备的 hrSystemUptime 会返回 0，0 不代表「刚重启」，
    // 而是「没取到有效值」，按无数据处理更诚实
    else if ((base === 'system.hw.uptime' || base === 'system.uptime') && info.uptime === undefined) {
      const seconds = toNumber(raw);
      info.uptime = seconds && seconds > 0 ? seconds : null;
    } else if (base === 'system.net.uptime' && info.netUptime === undefined) {
      const seconds = toNumber(raw);
      info.netUptime = seconds && seconds > 0 ? seconds : null;
    } else if (base === 'system.cpu.load') {
      const value = toNumber(raw);
      // key 形如 system.cpu.load[all,avg1] / [all,avg5] / [all,avg15]，
      // 语义参数在**最后一个**，第一个只是作用域（all）
      if (value !== null) {
        const scope = args[args.length - 1] || '1';
        load.push({ label: LOAD_LABEL[String(scope).toLowerCase()] || scope, value, clock });
      }
    }
  }

  if (load.length) {
    load.sort((a, b) => String(a.label).localeCompare(String(b.label)));
    info.load = load;
  }
  return info;
}

/* ---------------------------------------------------------------------------
 * 组装详情
 * ------------------------------------------------------------------------ */

/**
 * 把抽取结果整理成接口返回的形状。
 *
 * @param {Object} params
 * @param {Object} params.host 归一化后的主机信息
 * @param {Array}  params.items 该主机的全部监控项
 * @param {Object} params.metrics 资源指标（cpu/memory/disk/process/hardware）
 * @param {Array}  params.alerts 当前告警
 * @param {number} params.now
 */
function buildDetail({ host, items, metrics, alerts, now }) {
  const stamp = now || Date.now();
  const list = Array.isArray(items) ? items : [];
  const sensors = extractSensors(list);
  const interfaces = extractInterfaces(list);
  const filesystems = extractFilesystems(list);
  const info = extractSystemInfo(list);

  // 带外硬件指标（IPMI）与传感器合并，避免同一份温度显示两遍
  const hardware = metrics && metrics.hardware ? metrics.hardware : null;

  const upCount = interfaces.filter((i) => i.state === 'up').length;
  const downCount = interfaces.filter((i) => i.state === 'down').length;

  return {
    host: host || null,
    metrics: metrics || null,
    info,
    sensors,
    hardware,
    interfaces,
    filesystems,
    alerts: Array.isArray(alerts) ? alerts : [],
    summary: {
      interfaceTotal: interfaces.length,
      interfaceUp: upCount,
      interfaceDown: downCount,
      temperatureMax: sensors.temperature.length ? sensors.temperature[0].value : null,
      temperatureMaxLabel: sensors.temperature.length ? sensors.temperature[0].label : '',
      throughputIn: interfaces.reduce((sum, i) => sum + (i.inBps || 0), 0),
      throughputOut: interfaces.reduce((sum, i) => sum + (i.outBps || 0), 0),
      filesystemMax: filesystems.length ? (filesystems[0].pused || 0) : null
    },
    updatedAt: stamp
  };
}

/* ---------------------------------------------------------------------------
 * 取数
 * ------------------------------------------------------------------------ */

/** 设备详情相关的监控项搜索词 */
const DETAIL_SEARCH_TERMS = [
  'net.if.in',
  'net.if.out',
  'net.if.status',
  'net.if.speed',
  'net.if.type',
  'net.if.duplex',
  'net.if.errors',
  'net.if.discards',
  'sensor.temp',
  'sensor.fan',
  'system.temp',
  'ipmi.value',
  'ipmi.state_text',
  'vfs.fs',
  'system.hw.model',
  'system.hw.serialnumber',
  'system.hw.uptime',
  'system.uptime',
  'system.net.uptime',
  'system.sw.os',
  'system.name',
  'system.cpu.load'
];

/**
 * 拉取单台设备的详情。
 *
 * @param {string} hostId
 * @param {boolean} force 忽略缓存
 */
async function fetchHostDetail(hostId, force) {
  const zabbix = require('./zabbix');
  const id = String(hostId == null ? '' : hostId).trim();
  if (!/^\d+$/.test(id)) throw new Error('缺少或非法的 hostid');

  const config = zabbix.loadConfig();
  const ttl = (Number(config.cacheTtl) || 30) * 1000;
  const cache = fetchHostDetail.cache || (fetchHostDetail.cache = new Map());
  const hit = cache.get(id);
  if (!force && hit && Date.now() < hit.expires) return hit.value;

  const [hosts, metricsResult, items, alerts] = await Promise.all([
    zabbix.fetchHosts(),
    hostMetrics.fetchHostMetrics([id], force),
    zabbix.call('item.get', {
      hostids: [id],
      search: { key_: DETAIL_SEARCH_TERMS },
      searchByAny: true,
      output: ['itemid', 'hostid', 'key_', 'name', 'lastvalue', 'units', 'lastclock', 'type', 'status'],
      filter: { status: 0 },
      limit: 5000
    }, { timeout: 60000 }),
    fetchHostAlerts(id)
  ]);

  const host = hosts.find((h) => String(h.id) === id) || null;
  const metrics = (metricsResult && metricsResult.metrics && metricsResult.metrics[id]) || null;
  const detail = buildDetail({
    host,
    items: items || [],
    metrics,
    alerts,
    now: Date.now()
  });
  cache.set(id, { value: detail, expires: Date.now() + ttl });
  return detail;
}

/**
 * 取某台设备当前未恢复的问题。
 *
 * problem.get 默认只返回未恢复的问题，正好是「设备详情」要展示的。
 */
async function fetchHostAlerts(hostId) {
  const zabbix = require('./zabbix');
  try {
    const raw = await zabbix.call('problem.get', {
      hostids: [String(hostId)],
      output: 'extend',
      selectAcknowledges: ['clock', 'message', 'userid'],
      selectHosts: ['hostid', 'name'],
      sortfield: ['eventid'],
      sortorder: 'DESC'
    });
    const list = Array.isArray(raw) ? raw : Object.values(raw || {});
    return list.map((item) => zabbix.normalizeProblem(item));
  } catch (err) {
    // 告警拿不到不影响设备参数展示
    return [];
  }
}

/** 清空设备详情缓存 */
function clearCache() {
  if (fetchHostDetail.cache) fetchHostDetail.cache.clear();
  itemMapCache.clear();
  historyCache.clear();
}

/* ---------------------------------------------------------------------------
 * 接口流量曲线
 *
 * 数据来源分两段（与 Zabbix 自身保留策略一致）：
 *   - 1h / 6h / 24h / 7d：history.get 取原始采样（生产采集间隔 3m，7d 约 3360 点）
 *   - 30d：history 已超保留期，改用 trend.get 的小时趋势（value_avg）
 * 返回前统一按时间桶降采样到 ≤240 点，既保留曲线形状，又不让前端 SVG 过重。
 * ------------------------------------------------------------------------ */

/** 支持的时间范围（白名单，避免把任意参数透传给 Zabbix） */
const INTERFACE_RANGES = {
  '1h': { label: '1 小时', seconds: 3600, source: 'history', buckets: 0 },
  '6h': { label: '6 小时', seconds: 21600, source: 'history', buckets: 0 },
  '24h': { label: '24 小时', seconds: 86400, source: 'history', buckets: 144 },
  '7d': { label: '7 天', seconds: 604800, source: 'history', buckets: 168 },
  '30d': { label: '30 天', seconds: 2592000, source: 'trend', buckets: 240 }
};

const itemMapCache = new Map();
const historyCache = new Map();

/**
 * 解析某台主机的接口 → 流量监控项映射（带 60s 缓存）。
 *
 * @returns {Promise<Map<string, {in:Object|null, out:Object|null, speedBps:number|null}>>}
 */
async function resolveInterfaceItems(hostId) {
  const cached = itemMapCache.get(hostId);
  if (cached && Date.now() < cached.expires) return cached.map;

  const zabbix = require('./zabbix');
  const raw = await zabbix.call('item.get', {
    hostids: [hostId],
    search: { key_: 'net.if.' },
    filter: { status: 0 },
    output: ['itemid', 'key_', 'name', 'value_type', 'lastvalue', 'units'],
    limit: 10000
  }, { timeout: 60000 });

  const map = new Map();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item) continue;
    const { base, args } = parseKey(item.key_);
    // 只看吞吐率与速率；errors / discards 以及带第二参数的 Agent 子项跳过
    if (base !== 'net.if.in' && base !== 'net.if.out' && base !== 'net.if.speed') continue;
    if (base !== 'net.if.speed' && args.length >= 2) continue;
    const name = parseInterfaceName(item.name, args[0]);
    if (!name) continue;
    let entry = map.get(name);
    if (!entry) {
      entry = { in: null, out: null, speedBps: null };
      map.set(name, entry);
    }
    if (base === 'net.if.in') {
      entry.in = { id: String(item.itemid), valueType: Number(item.value_type) || 0 };
    } else if (base === 'net.if.out') {
      entry.out = { id: String(item.itemid), valueType: Number(item.value_type) || 0 };
    } else if (base === 'net.if.speed') {
      const speed = toNumber(item.lastvalue);
      if (speed !== null && speed > 0) entry.speedBps = speed;
    }
  }
  itemMapCache.set(hostId, { map, expires: Date.now() + 60 * 1000 });
  return map;
}

/** 取单个监控项的历史序列（[{t: 秒, v: 数值}]） */
async function fetchItemSeries(item, spec, from, to) {
  if (!item) return [];
  const zabbix = require('./zabbix');
  if (spec.source === 'trend') {
    const raw = await zabbix.call('trend.get', {
      itemids: [item.id],
      time_from: from,
      time_till: to,
      output: ['clock', 'value_avg'],
      limit: 5000
    }, { timeout: 60000 });
    return (Array.isArray(raw) ? raw : [])
      .map((row) => ({ t: Number(row.clock), v: toNumber(row.value_avg) }))
      .filter((p) => Number.isFinite(p.t) && p.t > 0 && p.v !== null);
  }
  const raw = await zabbix.call('history.get', {
    itemids: [item.id],
    history: item.valueType === 3 ? 3 : 0,
    time_from: from,
    time_till: to,
    output: ['clock', 'value'],
    sortfield: 'clock',
    sortorder: 'ASC',
    limit: 10000
  }, { timeout: 60000 });
  return (Array.isArray(raw) ? raw : [])
    .map((row) => ({ t: Number(row.clock), v: toNumber(row.value) }))
    .filter((p) => Number.isFinite(p.t) && p.t > 0 && p.v !== null);
}

/** 把一条序列按时间桶求平均，返回 Map<桶序号, {t, sum, n}> */
function bucketize(series, from, to, buckets) {
  const width = Math.max(1, (to - from) / buckets);
  const map = new Map();
  for (const p of series || []) {
    if (!p || p.v === null || p.v === undefined) continue;
    const idx = Math.max(0, Math.min(buckets - 1, Math.floor((p.t - from) / width)));
    let b = map.get(idx);
    if (!b) { b = { t: 0, sum: 0, n: 0 }; map.set(idx, b); }
    b.t += p.t;
    b.sum += p.v;
    b.n += 1;
  }
  return map;
}

/** 合并两个方向的桶，输出对齐后的点列（缺失方向为 null，曲线断开而不是补 0） */
function mergeBuckets(inMap, outMap) {
  const idxs = [...new Set([...inMap.keys(), ...outMap.keys()])].sort((a, b) => a - b);
  return idxs.map((idx) => {
    const a = inMap.get(idx);
    const b = outMap.get(idx);
    const count = (a ? a.n : 0) + (b ? b.n : 0);
    const tSum = (a ? a.t : 0) + (b ? b.t : 0);
    return {
      t: Math.round(tSum / Math.max(1, count)),
      in: a ? a.sum / a.n : null,
      out: b ? b.sum / b.n : null
    };
  });
}

/** 合并两个方向的原始采样：以点数多的一条为基准，另一条按最近时间（±tolerance 秒）对齐 */
function mergeRaw(inSeries, outSeries, tolerance = 120) {
  const a = Array.isArray(inSeries) ? inSeries : [];
  const b = Array.isArray(outSeries) ? outSeries : [];
  if (!a.length && !b.length) return [];
  const baseIsIn = a.length >= b.length;
  const base = baseIsIn ? a : b;
  const other = baseIsIn ? b : a;

  const nearest = (series, t) => {
    let lo = 0;
    let hi = series.length - 1;
    let pos = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].t === t) return series[mid].v;
      if (series[mid].t < t) { pos = mid; lo = mid + 1; } else {
        hi = mid - 1;
      }
    }
    let bestDist = Infinity;
    let bestVal = null;
    for (const i of [pos, pos + 1]) {
      if (i < 0 || i >= series.length) continue;
      const d = Math.abs(series[i].t - t);
      if (d <= tolerance && d < bestDist) { bestDist = d; bestVal = series[i].v; }
    }
    return bestVal;
  };

  return base.map((p) => {
    const otherVal = other.length ? nearest(other, p.t) : null;
    return baseIsIn
      ? { t: p.t, in: p.v, out: otherVal }
      : { t: p.t, in: otherVal, out: p.v };
  });
}

/** 原始点过多时按时间桶降采样（每桶取平均），保持时间轴均匀 */
function downsampleMerged(points, from, to, target) {
  if (!points.length || points.length <= target) return points;
  const width = Math.max(1, (to - from) / target);
  const map = new Map();
  for (const p of points) {
    const idx = Math.max(0, Math.min(target - 1, Math.floor((p.t - from) / width)));
    let b = map.get(idx);
    if (!b) { b = { t: 0, n: 0, inSum: 0, inN: 0, outSum: 0, outN: 0 }; map.set(idx, b); }
    b.t += p.t; b.n += 1;
    if (p.in !== null && p.in !== undefined) { b.inSum += p.in; b.inN += 1; }
    if (p.out !== null && p.out !== undefined) { b.outSum += p.out; b.outN += 1; }
  }
  return [...map.entries()].sort((x, y) => x[0] - y[0]).map(([, b]) => ({
    t: Math.round(b.t / b.n),
    in: b.inN ? b.inSum / b.inN : null,
    out: b.outN ? b.outSum / b.outN : null
  }));
}

/** 汇总统计（当前 / 峰值 / 平均 / 峰值带宽占比） */
function summarizeSeries(points, speedBps) {
  const inVals = points.map((p) => p.in).filter((v) => typeof v === 'number');
  const outVals = points.map((p) => p.out).filter((v) => typeof v === 'number');
  const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
  const max = (arr) => (arr.length ? arr.reduce((m, v) => (v > m ? v : m), arr[0]) : null);
  const pct = (v) => (speedBps && v !== null && v !== undefined
    ? Math.round((v / speedBps) * 1000) / 10
    : null);
  const inMax = max(inVals);
  const outMax = max(outVals);
  return {
    inNow: inVals.length ? inVals[inVals.length - 1] : null,
    outNow: outVals.length ? outVals[outVals.length - 1] : null,
    inMax,
    outMax,
    inAvg: avg(inVals),
    outAvg: avg(outVals),
    inUtilMax: pct(inMax),
    outUtilMax: pct(outMax)
  };
}

/**
 * 查询单个接口的流量曲线。
 *
 * @param {string} hostId
 * @param {string} ifname 接口名（与设备详情 interfaces[].name 一致）
 * @param {string} range 1h / 6h / 24h / 7d / 30d
 */
async function fetchInterfaceHistory(hostId, ifname, range) {
  const id = String(hostId == null ? '' : hostId).trim();
  if (!/^\d+$/.test(id)) throw new Error('缺少或非法的 hostid');
  const name = String(ifname == null ? '' : ifname).trim();
  if (!name) throw new Error('缺少接口名称');
  const rangeKey = String(range == null || range === '' ? '24h' : range).trim();
  const spec = INTERFACE_RANGES[rangeKey];
  if (!spec) throw new Error(`未知的时间范围：${rangeKey}`);

  const zabbix = require('./zabbix');
  const config = zabbix.loadConfig();
  const ttl = (Number(config.cacheTtl) || 30) * 1000;
  const cacheKey = `${id}|${name}|${rangeKey}`;
  const hit = historyCache.get(cacheKey);
  if (hit && Date.now() < hit.expires) return hit.value;

  const items = await resolveInterfaceItems(id);
  const entry = items.get(name);
  if (!entry || (!entry.in && !entry.out)) {
    throw new Error('该接口没有可查询的流量监控项');
  }

  const to = Math.floor(Date.now() / 1000);
  const from = to - spec.seconds;
  const [inSeries, outSeries] = await Promise.all([
    fetchItemSeries(entry.in, spec, from, to),
    fetchItemSeries(entry.out, spec, from, to)
  ]);

  let points;
  if (spec.buckets) {
    const inMap = bucketize(inSeries, from, to, spec.buckets);
    const outMap = bucketize(outSeries, from, to, spec.buckets);
    points = mergeBuckets(inMap, outMap);
  } else {
    points = mergeRaw(inSeries, outSeries, 120);
    points = downsampleMerged(points, from, to, 180);
  }

  const speedBps = entry.speedBps || null;
  const result = {
    hostid: id,
    name,
    range: rangeKey,
    label: spec.label,
    source: spec.source,
    from,
    to,
    speedBps,
    points,
    stats: summarizeSeries(points, speedBps),
    updatedAt: Date.now()
  };
  historyCache.set(cacheKey, { value: result, expires: Date.now() + ttl });
  return result;
}

module.exports = {
  DETAIL_SEARCH_TERMS,
  SNMP_OPER_STATUS,
  AGENT_OPER_STATUS,
  IF_TYPE_LABEL,
  DUPLEX_LABEL,
  FAN_STATE_LABEL,
  LOAD_LABEL,
  INTERFACE_RANGES,
  isSnmpStyleArg,
  parseInterfaceName,
  interfaceField,
  decodeStatus,
  extractInterfaces,
  extractSensors,
  extractFilesystems,
  extractSystemInfo,
  buildDetail,
  fetchHostDetail,
  fetchHostAlerts,
  resolveInterfaceItems,
  fetchInterfaceHistory,
  summarizeSeries,
  mergeRaw,
  bucketize,
  mergeBuckets,
  downsampleMerged,
  clearCache
};
