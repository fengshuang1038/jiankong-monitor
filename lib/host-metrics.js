'use strict';

/**
 * 主机资源指标：CPU 使用率、内存使用率、硬盘使用率、进程数。
 *
 * 【为什么要单独写一套抽取规则】
 *
 * Zabbix 里没有「主机 CPU 使用率」这种单一对象，指标分散在不同 key 上，
 * 且不同模板（Agent / SNMP / IPMI）的 key 形态完全不同：
 *
 *   CPU
 *     system.cpu.util                          Agent 整机占用率（%）
 *     system.cpu.util[,idle]                   Agent 空闲率（%），需 100 - x 反推
 *     system.cpu.util[hwEntityCpuUsage.XXX]    华为 SNMP 各实体（板卡）CPU 占用率
 *     system.cpu.util[rcCPUutil.0]             通用网络设备模板 CPU 占用率
 *   内存
 *     vm.memory.util                           Agent 内存占用率（%）
 *     vm.memory.size[pavailable]               可用百分比（%），需 100 - x 反推
 *     vm.memory.size[used] / [total]           字节数，需自行相除
 *     vm.memory.util[hwEntityMemUsage.XXX]     华为 SNMP 各实体内存占用率
 *     system.mem.util[rcMEMutil.0]             通用网络设备模板内存占用率
 *   硬盘
 *     vfs.fs.size[/,pused]                     经典文件系统使用率（%）
 *     vfs.fs.dependent.size[/xxx,pused]        Zabbix 8.0 「active」模板的新写法
 *     vfs.fs.get                               Agent2 返回的 JSON，含各分区 pused
 *   进程数
 *     proc.num                                 Linux 总进程数
 *     proc.num[]                               Windows 总进程数
 *
 * 所以这里按「key 语义 + 优先级」抽取，而不是简单按 key 前缀匹配：
 *   - 同一台设备可能有多个 SNMP 实体（多板卡），取**最大值**作为整机占用率；
 *   - 有直接百分比就用直接的，没有才从「空闲率 / 已用+总量」反推；
 *   - 一个 key 家族缺失时自动降级到下一个。
 *
 * 抽取逻辑（extractMetrics）是纯函数，不依赖网络，便于单元测试。
 */

/** 一次性向 Zabbix 拉取所有候选监控项时使用的 key 搜索词 */
const METRIC_SEARCH_TERMS = [
  'system.cpu.util',
  'vm.memory.util',
  'vm.memory.size',
  'vm.memory.used',
  'vm.memory.total',
  'vm.memory.available',
  'system.mem.util',
  'vfs.fs.size',
  'vfs.fs.dependent',
  'vfs.fs.get',
  'vfs.fs.pfree',
  'vfs.fs.free',
  'vfs.fs.used',
  'vfs.fs.total',
  'proc.num',
  // 带外（IPMI/BMC）硬件传感器。IPMI 协议层面**拿不到**操作系统层的
  // CPU/内存/硬盘使用率与进程数，只能给出温度、功耗、电源与风扇等硬件状态。
  'ipmi.value',
  'ipmi.state_text'
];

/** 指标优先级：数字越小越优先（同一个优先级取最大值） */
const PRIORITY = {
  cpuDirect: 1,      // system.cpu.util
  cpuEntity: 2,      // system.cpu.util[oid]
  cpuIdle: 3,        // system.cpu.util[,idle] 反推
  memDirect: 1,      // vm.memory.util
  memEntity: 2,      // vm.memory.util[oid] / system.mem.util[oid]
  memPavailable: 3,  // vm.memory.size[pavailable] 反推
  memRatio: 4,       // used / total
  diskPused: 1,      // vfs.fs.size[fs,pused]
  diskRatio: 2,      // used / total
  diskJson: 3,       // vfs.fs.get 里的 pused
  diskPfree: 4,      // 100 - pfree
  procTotal: 1,      // proc.num / proc.num[]
  procRunnable: 2    // proc.num[,,run]
};

/** 超过这个时间没有更新就认为数据陈旧（毫秒） */
const STALE_AFTER = 10 * 60 * 1000;

/* ---------------------------------------------------------------------------
 * 带外（IPMI / BMC）硬件传感器
 *
 * 【为什么需要单独一套规则】
 *
 * 带外接口只暴露硬件传感器，**看不到操作系统**，因此拿不到 CPU/内存/硬盘使用率与进程数
 * ——进程数更是纯操作系统概念，IPMI 协议里根本没有。
 * 但它能给出运维同样关心的硬件状态：CPU 核心温度、CPU 功耗、机箱进出风温度、
 * 磁盘温度、电源在位、风扇状态等。
 *
 * Zabbix 的 IPMI 采集由 LLD 自动生成两类监控项：
 *   ipmi.value[<传感器名>]       数值型（温度℃ / 功耗W / 电压V / 转速RPM）
 *   ipmi.state_text[<传感器名>]  离散型（presence detected / drive presence …）
 *
 * 关键坑：**单位不在 key 里，而在 name 的后缀**。
 *   key_ = ipmi.value[1711 Core Temp]      name = "1711 Core Temp, C"
 *   key_ = ipmi.value[CPU Power]            name = "CPU Power, watts"
 * key 本身不含逗号（Zabbix 不会把传感器名里的逗号带进 key），
 * 所以单位只能从 name 解析。
 */

/** IPMI 数值型传感器的单位后缀 → 单位与类别 */
const IPMI_VALUE_UNITS = [
  { re: /,\s*C$/i, kind: 'temp', unit: '℃' },
  { re: /,\s*watts$/i, kind: 'power', unit: 'W' },
  { re: /,\s*volts$/i, kind: 'voltage', unit: 'V' },
  { re: /,\s*RPM$/i, kind: 'speed', unit: 'RPM' }
];

/**
 * 解析 IPMI 数值型传感器的 name：拆出类别、单位与纯传感器名。
 *
 * @param {string} name 形如 "1711 Core Temp, C" / "CPU Power, watts"
 * @returns {{kind:string, unit:string, sensor:string, raw:string}|null}
 */
function parseIpmiSensorName(name) {
  const text = String(name == null ? '' : name).trim();
  if (!text) return null;
  const hit = IPMI_VALUE_UNITS.find((u) => u.re.test(text));
  if (!hit) return null;
  const sensor = text.replace(/,\s*[A-Za-z/]+$/, '').trim();
  if (!sensor) return null;
  return { kind: hit.kind, unit: hit.unit, sensor, raw: text };
}

/**
 * 把传感器名归类到「带外指标」里的具体条目。
 *
 * 归类顺序有讲究：先判更具体的名字，再落到通用类别，
 * 避免 "Inlet Temp" 被 "PS1 Inlet Temp" 抢先匹配。
 *
 * @param {string} sensor 去掉单位后的传感器名
 * @param {string} kind   temp / power / voltage / speed
 * @returns {string|null} 归类名，null 表示不展示
 */
function classifyIpmiSensor(sensor, kind) {
  const s = String(sensor || '').trim();
  if (kind === 'temp') {
    // CPU 核心温度，如 "1711 Core Temp"
    if (/^(\d+\s+)?Core Temp$/i.test(s)) return 'cpuTemp';
    // CPU 供电 / 内存温度，如 "CPU1 VRD Temp"、"CPU2 MEM Temp"
    if (/^CPU\d+\s+(MEM|VDDQ|VRD)\s+Temp$/i.test(s)) return 'cpuAuxTemp';
    // 机箱进风 / 出风
    if (/^Inlet Temp$/i.test(s)) return 'inletTemp';
    if (/^Outlet Temp$/i.test(s)) return 'outletTemp';
    // 磁盘温度：SSD / HDD / RearDisk / Disks
    if (/^(SSD|HDD|RearDisk|Disks)\b/i.test(s)) return 'diskTemp';
    // 电源模块温度
    if (/^PS\d+/i.test(s)) return 'psTemp';
    return null;
  }
  if (kind === 'power') {
    if (/^CPU Power$/i.test(s)) return 'cpuPower';
    return null;
  }
  return null;
}

/** 带外指标的展示名（前端直接用，避免前端再翻译一遍） */
const IPMI_METRIC_LABELS = {
  cpuTemp: 'CPU 核心温度',
  cpuAuxTemp: 'CPU 供电温度',
  cpuPower: 'CPU 功耗',
  inletTemp: '机箱进风',
  outletTemp: '机箱出风',
  diskTemp: '磁盘最高温度',
  psTemp: '电源模块温度'
};

/**
 * 拆分 Zabbix 的 key：system.cpu.util[hwEntityCpuUsage.1] → base + args
 * 注意 proc.num 与 proc.num[] 必须区分：
 *   proc.num      → args = []      （Linux 总进程数）
 *   proc.num[]    → args = ['']    （Windows 总进程数）
 */
function parseKey(key) {
  const raw = String(key == null ? '' : key).trim();
  const open = raw.indexOf('[');
  if (open < 0 || !raw.endsWith(']')) return { base: raw, args: [], raw };
  const base = raw.slice(0, open);
  const inner = raw.slice(open + 1, -1);
  // 只按顶层逗号切分，参数内部（如 jmx["a,b"]）不拆
  const args = [];
  let depth = 0;
  let quote = false;
  let current = '';
  for (const ch of inner) {
    if (ch === '"') quote = !quote;
    if (!quote) {
      if (ch === '[') depth++;
      else if (ch === ']') depth--;
    }
    if (ch === ',' && depth === 0 && !quote) {
      args.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  args.push(current);
  // 去掉参数外层的双引号：jmx["a","b"] → ['a','b']
  return {
    base,
    args: args.map((arg) => {
      const text = arg.trim();
      return text.length > 1 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : arg;
    }),
    raw
  };
}

/** 安全转数字：空串 / 非数字 / null 一律返回 null */
function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** 安全解析 JSON，失败返回 null */
function parseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** 把候选指标合并进结果：优先级更高者覆盖，同级取最大值 */
function offer(bucket, candidate) {
  if (!candidate || candidate.value === null || candidate.value === undefined) return;
  const current = bucket.get(candidate.metric);
  if (!current || candidate.priority < current.priority) {
    bucket.set(candidate.metric, candidate);
    return;
  }
  if (candidate.priority === current.priority && candidate.value > current.value) {
    // 同级取最大值：多板卡设备里最忙的那块更能代表整机压力，
    // 因此保留新候选自身的 source / detail（它就是当前最忙的那个）
    bucket.set(candidate.metric, candidate);
  }
}

function candidate(metric, priority, value, source, clock, detail, unit) {
  return {
    metric,
    priority,
    value: Math.round(value * 100) / 100,
    unit: unit || (metric === 'process' ? '个' : '%'),
    percent: metric !== 'process',
    source,
    clock: clock || 0,
    detail: detail || ''
  };
}

/** 从 vfs.fs.get 的 JSON 中提取各分区的使用率 */
function extractFsGetPused(text) {
  const data = parseJson(text);
  if (!data) return [];
  const entries = [];
  const push = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const bytes = entry.bytes && typeof entry.bytes === 'object' ? entry.bytes : entry;
    const pused = toNumber(bytes.pused);
    if (pused !== null) {
      entries.push({ pused, fsname: entry.fsname || '' });
      return;
    }
    const used = toNumber(bytes.used);
    const total = toNumber(bytes.total);
    if (used !== null && total !== null && total > 0) {
      entries.push({ pused: (used / total) * 100, fsname: entry.fsname || '' });
    }
  };
  if (Array.isArray(data)) data.forEach(push);
  else if (data.fsname !== undefined) push(data);
  else Object.values(data).forEach(push);
  return entries;
}

/**
 * 抽取单台主机（一个 hostid 下）的四项资源指标。
 *
 * @param {Array} items 形如 { key_, lastvalue, units, lastclock } 的监控项
 * @returns {{cpu:Object|null, memory:Object|null, disk:Object|null, process:Object|null}}
 */
function extractHostMetrics(items) {
  const bucket = new Map();
  const list = Array.isArray(items) ? items : [];

  // 需要配对（used/total/free）的原始值，按 base 归类
  const memParts = { used: [], total: [], available: [] };
  const fsParts = { used: [], total: [], free: [] };

  /** 最后一个参数是语义参数（pused/used/total...），前面的是作用域（分区名/实体名） */
  const splitScope = (args) => ({
    param: args.length ? args[args.length - 1] : '',
    scope: args.length > 1 ? args.slice(0, -1).join(',') : ''
  });

  // ---- 第一遍：解析每个 item，产出候选 ----
  for (const item of list) {
    if (!item) continue;
    const { base, args, raw } = parseKey(item.key_);
    const value = toNumber(item.lastvalue);
    const clock = Number(item.lastclock || 0) * 1000;
    const arg0 = args[0] === undefined ? '' : args[0];

    // ---- CPU ----
    if (base === 'system.cpu.util') {
      if (args.length === 0) {
        // system.cpu.util —— Agent 整机占用率
        if (value !== null) offer(bucket, candidate('cpu', PRIORITY.cpuDirect, value, raw, clock));
      } else if (arg0 !== '') {
        // system.cpu.util[hwEntityCpuUsage.XXX] —— SNMP 各实体（板卡）占用率
        if (value !== null) offer(bucket, candidate('cpu', PRIORITY.cpuEntity, value, raw, clock, arg0));
      } else if (args[1] === 'idle') {
        // system.cpu.util[,idle] —— 空闲率反推占用率
        // 注意 [,user] / [,system] 这类是分项占用率，不能当作整机占用率
        if (value !== null) offer(bucket, candidate('cpu', PRIORITY.cpuIdle, 100 - value, raw, clock));
      }
      continue;
    }

    // ---- 内存 ----
    if (base === 'vm.memory.util' || base === 'system.mem.util') {
      if (args.length === 0) {
        // vm.memory.util —— Agent 内存占用率
        if (value !== null) offer(bucket, candidate('memory', PRIORITY.memDirect, value, raw, clock));
      } else if (value !== null) {
        // vm.memory.util[hwEntityMemUsage.XXX] —— SNMP 各实体内存占用率
        offer(bucket, candidate('memory', PRIORITY.memEntity, value, raw, clock, arg0));
      }
      continue;
    }
    if (base === 'vm.memory.size') {
      // 单参形式 vm.memory.size[pavailable] 与双参形式 vm.memory.size[/,pused] 都要处理
      const { param, scope } = splitScope(args);
      if (param === 'pavailable') {
        if (value !== null) offer(bucket, candidate('memory', PRIORITY.memPavailable, 100 - value, raw, clock));
      } else if (param === 'used' || param === 'total' || param === 'available') {
        if (value !== null) memParts[param].push({ value, raw, clock, scope });
      }
      continue;
    }
    if (base === 'vm.memory.used' || base === 'vm.memory.total' || base === 'vm.memory.available') {
      const kind = base === 'vm.memory.used' ? 'used' : base === 'vm.memory.total' ? 'total' : 'available';
      if (value !== null) memParts[kind].push({ value, raw, clock, scope: arg0 });
      continue;
    }

    // ---- 硬盘 ----
    if (base === 'vfs.fs.size' || base === 'vfs.fs.dependent.size') {
      const { param, scope } = splitScope(args);
      if (param === 'pused') {
        // vfs.fs.size[/,pused] / vfs.fs.dependent.size[/etc/hosts,pused]
        if (value !== null) offer(bucket, candidate('disk', PRIORITY.diskPused, value, raw, clock, scope));
      } else if (param === 'used' || param === 'total' || param === 'free') {
        if (value !== null) fsParts[param].push({ value, raw, clock, scope });
      }
      continue;
    }
    if (base === 'vfs.fs.dependent') {
      // vfs.fs.dependent[{#FSNAME},data] 返回整段 JSON，里面含 bytes.pused
      if (args[1] === 'data') {
        for (const entry of extractFsGetPused(item.lastvalue)) {
          offer(bucket, candidate('disk', PRIORITY.diskJson, entry.pused, raw, clock, entry.fsname || arg0));
        }
      }
      continue;
    }
    if (base === 'vfs.fs.used' || base === 'vfs.fs.total' || base === 'vfs.fs.free') {
      const kind = base === 'vfs.fs.used' ? 'used' : base === 'vfs.fs.total' ? 'total' : 'free';
      if (value !== null) fsParts[kind].push({ value, raw, clock, scope: arg0 });
      continue;
    }
    if (base === 'vfs.fs.pfree') {
      if (value !== null) offer(bucket, candidate('disk', PRIORITY.diskPfree, 100 - value, raw, clock));
      continue;
    }
    if (base === 'vfs.fs.get' && args.length === 0) {
      for (const entry of extractFsGetPused(item.lastvalue)) {
        offer(bucket, candidate('disk', PRIORITY.diskJson, entry.pused, raw, clock, entry.fsname));
      }
      continue;
    }

    // ---- 进程数 ----
    if (base === 'proc.num') {
      if (value === null) continue;
      if (args.length === 0) {
        // proc.num —— Linux 总进程数
        offer(bucket, candidate('process', PRIORITY.procTotal, value, raw, clock, '', '个'));
      } else if (args.length === 1 && args[0] === '') {
        // proc.num[] —— Windows 总进程数
        offer(bucket, candidate('process', PRIORITY.procTotal, value, raw, clock, '', '个'));
      } else if (args.length === 3 && args[2] === 'run') {
        // proc.num[,,run] —— 可运行进程数（次选）
        offer(bucket, candidate('process', PRIORITY.procRunnable, value, raw, clock, '', '个'));
      }
      continue;
    }
  }

  // ---- 第二遍：处理需要配对的 used/total ----
  // 先按作用域配对；作用域对不上时，若只有一组值就按唯一值配对
  // （SNMP 的 vm.memory.used[hrStorageUsed.Memory] 与 vm.memory.total[hrStorageSize.Memory] 作用域名不同）
  const pairRatio = (parts, metric, priority, prefix) => {
    const { used, total } = parts;
    const matched = new Set();
    for (const u of used) {
      const t = total.find((item) => item.scope === u.scope && !matched.has(item));
      if (!t || !(t.value > 0)) continue;
      matched.add(t);
      offer(bucket, candidate(metric, priority, (u.value / t.value) * 100, u.raw, u.clock, u.scope, prefix));
    }
    if (used.length === 1 && total.length === 1 && total[0].value > 0 && !matched.has(total[0])) {
      offer(bucket, candidate(metric, priority, (used[0].value / total[0].value) * 100, used[0].raw, used[0].clock, used[0].scope, prefix));
    }
  };
  pairRatio(memParts, 'memory', PRIORITY.memRatio, '%');

  // 内存：可用量反推（没有 used 时才用）
  if (!memParts.used.length && memParts.total.length && memParts.available.length) {
    const total = memParts.total[0];
    const avail = memParts.available.find((item) => item.scope === total.scope) || memParts.available[0];
    if (total.value > 0) {
      offer(bucket, candidate('memory', PRIORITY.memRatio, (1 - avail.value / total.value) * 100, avail.raw, avail.clock, '', '%'));
    }
  }

  pairRatio(fsParts, 'disk', PRIORITY.diskRatio, '%');
  // 硬盘：空闲量反推
  if (!fsParts.used.length && fsParts.total.length && fsParts.free.length) {
    const total = fsParts.total[0];
    const free = fsParts.free.find((item) => item.scope === total.scope) || fsParts.free[0];
    if (total.value > 0) {
      offer(bucket, candidate('disk', PRIORITY.diskRatio, (1 - free.value / total.value) * 100, free.raw, free.clock, free.scope, '%'));
    }
  }

  const pick = (metric) => bucket.get(metric) || null;
  return {
    cpu: pick('cpu'),
    memory: pick('memory'),
    disk: pick('disk'),
    process: pick('process'),
    hardware: extractHardwareMetrics(list)
  };
}

/**
 * 抽取单台主机的**带外硬件指标**（IPMI / BMC）。
 *
 * 只在「该设备没有操作系统层资源指标、但有 IPMI 采集项」时才有内容。
 * 同类传感器（多个磁盘温度、多个 CPU 供电温度）取**最大值**——运维最关心最热的那一处。
 *
 * @param {Array} items 形如 { key_, name, lastvalue, lastclock } 的监控项
 * @returns {Object|null} 带外指标集合，全都没有时返回 null
 */
function extractHardwareMetrics(items) {
  const list = Array.isArray(items) ? items : [];
  const bucket = new Map();
  const states = [];
  let sensorCount = 0;

  for (const item of list) {
    const key = String(item.key_ || '');
    if (!key.startsWith('ipmi.')) continue;
    const raw = item.lastvalue;
    if (raw === null || raw === undefined || raw === '') continue;
    const clock = Number(item.lastclock || 0) * 1000;
    if (!clock) continue; // 从未采集成功
    sensorCount++;

    if (key.startsWith('ipmi.value[')) {
      const parsed = parseIpmiSensorName(item.name);
      if (!parsed) continue;
      const group = classifyIpmiSensor(parsed.sensor, parsed.kind);
      if (!group) continue;
      const num = toNumber(raw);
      if (num === null) continue;
      offer(bucket, {
        metric: group,
        priority: 1,
        value: num,
        unit: parsed.unit,
        percent: false,
        source: key,
        clock,
        detail: parsed.sensor,
        label: IPMI_METRIC_LABELS[group] || parsed.sensor
      });
    } else if (key.startsWith('ipmi.state_text[')) {
      const sensor = parseKey(key).args[0] || '';
      if (!sensor) continue;
      states.push({ name: sensor, value: String(raw), clock });
    }
  }

  const hardware = { sensors: sensorCount };
  for (const [group, item] of bucket.entries()) {
    hardware[group] = {
      metric: group,
      value: item.value,
      unit: item.unit,
      percent: false,
      source: item.source,
      detail: item.detail,
      label: item.label,
      clock: item.clock
    };
  }

  // 电源在位状态：PS1 / PS2 Status
  const psStates = states.filter((s) => /^PS\d+\s+Status$/i.test(s.name));
  if (psStates.length) {
    const on = psStates.filter((s) => /presence|present|ok|normal/i.test(s.value)).length;
    hardware.power = {
      metric: 'power',
      value: `${on}/${psStates.length} 路电源在位`,
      unit: '',
      percent: false,
      source: psStates.map((s) => s.name).join(', '),
      detail: psStates.map((s) => `${s.name}=${s.value}`).join('; '),
      label: '电源状态',
      clock: Math.max(...psStates.map((s) => s.clock))
    };
  }

  // 风扇状态（FANn Status / Presence）
  const fanStates = states.filter((s) => /^FAN\d+\s+(Status|Presence)$/i.test(s.name));
  if (fanStates.length) {
    const on = fanStates.filter((s) => /presence|present|ok|normal|on/i.test(s.value)).length;
    hardware.fan = {
      metric: 'fan',
      value: `${on}/${fanStates.length} 个风扇正常`,
      unit: '',
      percent: false,
      source: fanStates.map((s) => s.name).join(', '),
      detail: fanStates.map((s) => `${s.name}=${s.value}`).join('; '),
      label: '风扇状态',
      clock: Math.max(...fanStates.map((s) => s.clock))
    };
  }

  // 磁盘在位状态（DISK44 / DISK45 …）
  const diskStates = states.filter((s) => /^DISK\d+$/i.test(s.name));
  if (diskStates.length) {
    const on = diskStates.filter((s) => /presence|present|ok|normal/i.test(s.value)).length;
    hardware.diskPresence = {
      metric: 'diskPresence',
      value: `${on}/${diskStates.length} 块磁盘在位`,
      unit: '',
      percent: false,
      source: diskStates.map((s) => s.name).join(', '),
      detail: diskStates.map((s) => `${s.name}=${s.value}`).join('; '),
      label: '磁盘在位',
      clock: Math.max(...diskStates.map((s) => s.clock))
    };
  }

  // 内存条在位状态（DIMM000 / DIMM001 …）
  const dimmStates = states.filter((s) => /^DIMM\d+/i.test(s.name));
  if (dimmStates.length) {
    const on = dimmStates.filter((s) => /presence|present|ok|normal/i.test(s.value)).length;
    hardware.dimmPresence = {
      metric: 'dimmPresence',
      value: `${on}/${dimmStates.length} 条内存在位`,
      unit: '',
      percent: false,
      source: dimmStates.map((s) => s.name).join(', '),
      detail: dimmStates.map((s) => `${s.name}=${s.value}`).join('; '),
      label: '内存条在位',
      clock: Math.max(...dimmStates.map((s) => s.clock))
    };
  }

  if (!Object.keys(hardware).some((k) => k !== 'sensors')) return null;
  hardware.states = states;
  return hardware;
}

/**
 * 从一批监控项里按主机分组抽取指标。
 *
 * @param {Array} items 形如 { hostid, key_, lastvalue, units, lastclock } 的监控项
 * @returns {Object} { [hostid]: { cpu, memory, disk, process } }
 */
function extractMetrics(items) {
  const grouped = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.hostid === undefined || item.hostid === null) continue;
    const id = String(item.hostid);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(item);
  }
  const result = {};
  for (const [hostid, list] of grouped.entries()) {
    result[hostid] = extractHostMetrics(list);
  }
  return result;
}

/** 判断指标是否已经陈旧（长时间没有更新） */
function isStale(metric, now) {
  if (!metric || !metric.clock) return true;
  return (now || Date.now()) - metric.clock > STALE_AFTER;
}

/** 把抽取结果整理成前端要的形状 */
function shapeMetrics(metrics, now) {
  const stamp = now || Date.now();
  const out = {};
  for (const [hostid, item] of Object.entries(metrics || {})) {
    out[hostid] = {};
    for (const key of ['cpu', 'memory', 'disk', 'process']) {
      const m = item[key];
      if (!m) {
        out[hostid][key] = null;
        continue;
      }
      out[hostid][key] = { ...m, stale: isStale(m, stamp) };
    }
    // 带外硬件指标：逐项补 stale，states 与 sensors 是汇总信息直接透传
    const hw = item.hardware;
    if (!hw) {
      out[hostid].hardware = null;
      continue;
    }
    const shaped = { sensors: hw.sensors || 0, states: hw.states || [] };
    for (const [key, m] of Object.entries(hw)) {
      if (key === 'sensors' || key === 'states') continue;
      shaped[key] = { ...m, stale: isStale(m, stamp) };
    }
    out[hostid].hardware = shaped;
  }
  return out;
}

/**
 * 按主机级宏回落「命令行采集」的默认值。
 *
 * 【为什么需要】
 *
 * Zabbix 8.0 的 preprocessing **没有 error_msg 字段**，item 也**没有 defaults 字段**
 * （实测 API 拒绝），error_handler 只能取整数、不能用宏。
 * → 「解析失败时回落到某个数值」这件事只能在**平台侧**落地。
 *
 * 契约里已经约定了宏：
 *   {$CLI.CPU.DEFAULT} / {$CLI.MEM.DEFAULT}
 *
 * 语义：
 *   · 指标**已有值** → 不动（哪怕陈旧）
 *   · 指标**无值**且主机没配默认宏 → 保持 null（界面显示「—」）
 *   · 指标**无值**且主机配了默认宏 → 回落到该数值，并标记 defaulted
 *
 * 只对「命令行采集」的主机生效（由 macroByHost 里有没有 CLI 宏决定），
 * SNMP / Agent 采集的主机不受影响。
 *
 * @param {Object} metrics        shapeMetrics 之前的 extractMetrics 结果
 * @param {Map<string,Object>|Object} macroByHost 主机 id → 主机级宏表
 * @returns {Object} 新对象（不改入参）
 */
function applyCliDefaults(metrics, macroByHost) {
  if (!metrics || !macroByHost) return metrics;
  const get = (hostid) => {
    if (macroByHost instanceof Map) return macroByHost.get(String(hostid)) || null;
    return macroByHost[String(hostid)] || null;
  };

  const out = {};
  for (const [hostid, item] of Object.entries(metrics)) {
    const macros = get(hostid);
    const isCli = macros && Object.keys(macros).some((k) => String(k).startsWith('{$CLI.'));
    if (!isCli) {
      out[hostid] = item;
      continue;
    }
    const next = { ...item };
    for (const [key, macroName] of [['cpu', '{$CLI.CPU.DEFAULT}'], ['memory', '{$CLI.MEM.DEFAULT}']]) {
      if (next[key]) continue;                       // 已有值 → 不动
      const raw = macros[macroName];
      if (raw === undefined || raw === null || String(raw).trim() === '') continue;
      const num = Number(raw);
      if (!Number.isFinite(num)) continue;
      next[key] = {
        value: num,
        units: '%',
        lastclock: 0,
        // defaulted：平台侧回落，与真实采集值区分（界面可提示「回落值」）
        defaulted: true,
        source: 'default'
      };
    }
    out[hostid] = next;
  }
  return out;
}

/** 把 hostids 参数整理成去重后的数组 */
function normalizeHostIds(value) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
  return [...new Set(list.map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id)))];
}

// ---- 缓存 ----
const cache = new Map();

/** 缓存键：指定主机用 hostid 列表，否则用 all */
function cacheKey(hostIds) {
  return hostIds.length ? hostIds.slice().sort().join(',') : 'all';
}

/**
 * 拉取主机资源指标。
 *
 * @param {string[]|string} hostIds 为空表示全部主机
 * @param {boolean} force 忽略缓存
 */
async function fetchHostMetrics(hostIds, force) {
  // 延迟 require：让纯函数部分（extractMetrics）可以在无网络、无配置文件时直接测试
  const zabbix = require('./zabbix');
  const ids = normalizeHostIds(hostIds);
  const key = cacheKey(ids);
  const ttl = (Number(zabbix.loadConfig().cacheTtl) || 30) * 1000;
  const hit = cache.get(key);
  if (!force && hit && Date.now() < hit.expires) return hit.value;

  // 必须显式给出 hostids：
  // item.get 不带 hostids 时会连**模板的监控项**一起返回，
  // 导致结果里混入上百个模板主机（实测 131 个 vs 实际 69 台）。
  const allHosts = ids.length
    ? ids
    : (await zabbix.fetchHosts()).map((h) => String(h.id));
  if (!allHosts.length) {
    const empty = { metrics: {}, updatedAt: Date.now() };
    cache.set(key, { value: empty, expires: Date.now() + ttl });
    return empty;
  }

  const raw = await zabbix.call('item.get', {
    hostids: allHosts,
    search: { key_: METRIC_SEARCH_TERMS },
    // 数组 search 默认是「与」语义，必须显式声明「任一命中」
    searchByAny: true,
    output: ['itemid', 'hostid', 'key_', 'name', 'lastvalue', 'units', 'lastclock', 'status'],
    filter: { status: 0 },
    limit: 30000
  }, { timeout: 60000 });

  let extracted = extractMetrics(raw || []);

  // 「异常处理 / 默认值」的平台侧落地：
  // Zabbix 8.0 没有原生 error_msg / defaults → 采集失败时按主机级宏回落
  extracted = await applyCliDefaultsAsync(extracted, allHosts);

  const metrics = shapeMetrics(extracted);
  const value = { metrics, updatedAt: Date.now() };
  cache.set(key, { value, expires: Date.now() + ttl });
  return value;
}

/**
 * 取主机级 CLI 宏并应用默认值回落。
 *
 * 取不到宏时不阻断主流程（回落是锦上添花，不能因为它让整个指标接口挂掉）。
 */
async function applyCliDefaultsAsync(metrics, hostIds) {
  try {
    const zabbix = require('./zabbix');
    const hosts = await zabbix.call('host.get', {
      hostids: hostIds,
      output: ['hostid'],
      selectMacros: ['macro', 'value']
    }, { timeout: 60000 });
    const macroByHost = new Map();
    for (const h of hosts || []) {
      const map = {};
      for (const m of h.macros || []) {
        if (String(m.macro || '').startsWith('{$CLI.')) map[m.macro] = m.value;
      }
      if (Object.keys(map).length) macroByHost.set(String(h.hostid), map);
    }
    if (!macroByHost.size) return metrics;
    return applyCliDefaults(metrics, macroByHost);
  } catch (err) {
    console.error('[host-metrics] 读取 CLI 默认值宏失败:', err.message);
    return metrics;
  }
}

/** 清空指标缓存（数据变更或改配置后调用） */
function clearCache() {
  cache.clear();
}

module.exports = {
  METRIC_SEARCH_TERMS,
  PRIORITY,
  STALE_AFTER,
  IPMI_METRIC_LABELS,
  parseKey,
  toNumber,
  parseJson,
  parseIpmiSensorName,
  classifyIpmiSensor,
  extractFsGetPused,
  extractHostMetrics,
  extractHardwareMetrics,
  extractMetrics,
  applyCliDefaults,
  shapeMetrics,
  isStale,
  normalizeHostIds,
  fetchHostMetrics,
  clearCache
};
