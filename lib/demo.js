'use strict';

const HOSTS = [
  { id: '10101', name: '核心交换机-CORE-01', host: 'SW-CORE-01', ip: '10.20.0.1', type: 'network', typeLabel: '网络设备', group: '网络设备/核心层', protocol: 'SNMP', status: 'online', statusLabel: '在线', problemCount: 1, description: '华为 S12700E，核心交换机' },
  { id: '10102', name: '汇聚交换机-AGG-02', host: 'SW-AGG-02', ip: '10.20.0.2', type: 'network', typeLabel: '网络设备', group: '网络设备/汇聚层', protocol: 'SNMP', status: 'online', statusLabel: '在线', problemCount: 1, description: 'H3C S6520X，汇聚交换机' },
  { id: '10103', name: '接入交换机-ACC-03', host: 'SW-ACC-03', ip: '10.20.0.3', type: 'network', typeLabel: '网络设备', group: '网络设备/接入层', protocol: 'SNMP', status: 'offline', statusLabel: '离线', problemCount: 1, description: '锐捷 RG-S2910，接入交换机' },
  { id: '10104', name: '防火墙-FW-01', host: 'FW-EDGE-01', ip: '10.20.0.254', type: 'network', typeLabel: '网络设备', group: '网络设备/安全', protocol: 'SNMP', status: 'online', statusLabel: '在线', problemCount: 0, description: '边界防火墙' },
  { id: '10105', name: '出口路由器-AR-01', host: 'RT-AR-01', ip: '10.20.1.1', type: 'network', typeLabel: '网络设备', group: '网络设备/出口', protocol: 'SNMP', status: 'online', statusLabel: '在线', problemCount: 0, description: '华为 AR 系列路由器' },
  { id: '10201', name: 'Web服务器-01', host: 'WEB-01', ip: '10.20.2.11', type: 'server', typeLabel: '服务器', group: '服务器/Web集群', protocol: 'Zabbix Agent', status: 'online', statusLabel: '在线', problemCount: 1, description: 'Nginx 前端服务' },
  { id: '10202', name: 'Web服务器-02', host: 'WEB-02', ip: '10.20.2.12', type: 'server', typeLabel: '服务器', group: '服务器/Web集群', protocol: 'Zabbix Agent', status: 'online', statusLabel: '在线', problemCount: 1, description: 'Nginx 前端服务' },
  { id: '10203', name: '数据库服务器-01', host: 'DB-01', ip: '10.20.2.21', type: 'server', typeLabel: '服务器', group: '服务器/数据库', protocol: 'Zabbix Agent', status: 'online', statusLabel: '在线', problemCount: 1, description: 'MySQL 主库' },
  { id: '10204', name: '应用服务器-01', host: 'APP-01', ip: '10.20.2.31', type: 'server', typeLabel: '服务器', group: '服务器/应用', protocol: 'Zabbix Agent', status: 'offline', statusLabel: '离线', problemCount: 1, description: 'Java 业务应用' },
  { id: '10205', name: '文件服务器-01', host: 'FILE-01', ip: '10.20.2.41', type: 'server', typeLabel: '服务器', group: '服务器/存储', protocol: 'Zabbix Agent', status: 'unknown', statusLabel: '未知', problemCount: 1, description: '文件共享服务' },
  { id: '10301', name: 'VMware宿主机-01', host: 'ESXI-01', ip: '10.20.3.11', type: 'host', typeLabel: '虚拟主机', group: '虚拟化/宿主机', protocol: 'Zabbix Agent', status: 'online', statusLabel: '在线', problemCount: 0, description: 'VMware ESXi 宿主机' },
  { id: '10302', name: '备份存储-01', host: 'NAS-01', ip: '10.20.3.21', type: 'host', typeLabel: '虚拟主机', group: '虚拟化/存储', protocol: 'SNMP', status: 'online', statusLabel: '在线', problemCount: 0, description: '备份存储设备' },
  { id: '10401', name: '超融合服务器-01', host: 'HCI-01', ip: '10.20.4.11', type: 'host', typeLabel: '虚拟主机', group: '虚拟化/超融合', protocol: 'IPMI', status: 'online', statusLabel: '在线', problemCount: 0, description: '带外 BMC 采集（看不到操作系统层指标）' }
];

const PROBLEM_SEEDS = [
  { id: '99001', host: '接入交换机-ACC-03', hostId: '10103', name: '设备不可达（ICMP ping 失败）', severity: 5, minutesAgo: 3, acknowledged: false },
  { id: '99002', host: '核心交换机-CORE-01', hostId: '10101', name: 'CPU 使用率高于 85%', severity: 4, minutesAgo: 12, acknowledged: false },
  { id: '99003', host: 'Web服务器-01', hostId: '10201', name: '/ 分区磁盘空间不足（使用率 92%）', severity: 4, minutesAgo: 26, acknowledged: true },
  { id: '99004', host: '应用服务器-01', hostId: '10204', name: 'Zabbix agent 无响应', severity: 5, minutesAgo: 41, acknowledged: false },
  { id: '99005', host: '数据库服务器-01', hostId: '10203', name: 'MySQL 活跃连接数超过 300', severity: 3, minutesAgo: 58, acknowledged: true },
  { id: '99006', host: '汇聚交换机-AGG-02', hostId: '10102', name: '接口 GigabitEthernet1/0/12 链路 Down', severity: 3, minutesAgo: 95, acknowledged: false },
  { id: '99007', host: '文件服务器-01', hostId: '10205', name: '内存使用率高于 85%', severity: 3, minutesAgo: 140, acknowledged: false },
  { id: '99008', host: 'Web服务器-02', hostId: '10202', name: 'Nginx 进程数异常', severity: 2, minutesAgo: 190, acknowledged: true }
];

const SEVERITY = ['未分类', '信息', '警告', '一般严重', '严重', '灾难'];
const SEVERITY_KEY = ['info', 'info', 'warning', 'average', 'high', 'critical'];

function problems() {
  const now = Date.now();
  // nameZh：与真实数据保持同构 —— 真实数据由 lib/zabbix.js 的 translateAlertName 生成，
  // 演示数据若缺这个字段，前端在演示模式下会退化成显示英文原文。
  let translate = (s) => s;
  try {
    translate = require('./zabbix').translateAlertName;
  } catch (e) {
    translate = (s) => s;
  }
  return PROBLEM_SEEDS.map((item) => ({
    id: item.id,
    name: item.name,
    nameZh: translate(item.name),
    host: item.host,
    hostId: item.hostId,
    severity: item.severity,
    severityLabel: SEVERITY[item.severity],
    severityKey: SEVERITY_KEY[item.severity],
    clock: now - item.minutesAgo * 60 * 1000,
    acknowledged: item.acknowledged,
    ackClock: item.acknowledged ? now - Math.max(1, item.minutesAgo - 2) * 60 * 1000 : 0,
    ackUser: item.acknowledged ? 'admin' : '',
    recoveryClock: 0,
    recovered: false,
    objectId: item.id
  }));
}

function hosts() {
  return HOSTS.map((item) => ({ ...item }));
}

function overview(recentLimit = 5) {
  const limit = Math.max(1, Math.min(200, Number(recentLimit) || 5));
  const allHosts = hosts();
  const allProblems = problems();
  const byType = { network: 0, server: 0, host: 0, other: 0 };
  const status = { online: 0, offline: 0, unknown: 0, disabled: 0 };
  for (const host of allHosts) {
    byType[host.type] += 1;
    status[host.status] += 1;
  }
  const severity = [0, 0, 0, 0, 0, 0];
  for (const item of allProblems) severity[item.severity] += 1;
  return {
    mode: 'demo',
    version: '演示数据',
    total: allHosts.length,
    byType,
    status,
    severity,
    activeProblems: allProblems.length,
    recentProblems: allProblems.slice(0, limit)
  };
}

function meta() {
  return {
    groups: [
      { id: '1', name: '网络设备' },
      { id: '2', name: '服务器' },
      { id: '3', name: '虚拟化/宿主机' }
    ],
    templates: [
      { id: '10001', name: 'Template 华为 VRP SNMP' },
      { id: '10002', name: 'Template 新华三 Comware SNMP' },
      { id: '10003', name: 'Template 锐捷 RGOS SNMP' },
      { id: '10004', name: 'Linux by Zabbix agent' }
    ]
  };
}

function items() {
  const now = Date.now();
  return [
    { id: 'demo-i1', name: 'CPU 使用率', key: 'system.cpu.util', value: '23.5', unit: '%', clock: now - 30000, valueType: '0' },
    { id: 'demo-i2', name: '内存使用率', key: 'vm.memory.util', value: '61.2', unit: '%', clock: now - 30000, valueType: '0' },
    { id: 'demo-i3', name: '可用磁盘空间', key: 'vfs.fs.size[/,free]', value: '86.4', unit: 'GB', clock: now - 60000, valueType: '0' },
    { id: 'demo-i4', name: '接口入流量', key: 'net.if.in[eth0]', value: '1250000', unit: 'bps', clock: now - 10000, valueType: '3' }
  ];
}

/**
 * 演示模式的主机资源指标。
 * 网络设备没有进程数概念，硬盘使用率也用固定值模拟。
 */
function hostMetrics(hostIds) {
  const only = Array.isArray(hostIds) && hostIds.length
    ? hostIds.map(String)
    : HOSTS.map((h) => String(h.id));
  const now = Date.now();
  const metrics = {};
  for (const host of HOSTS) {
    if (!only.includes(String(host.id))) continue;
    const seed = host.id.charCodeAt(host.id.length - 1) + host.id.length;
    const isNetwork = host.type === 'network';
    // 带外（IPMI / BMC）采集看不到操作系统，资源指标全空，只给硬件传感器
    const isOutOfBand = host.protocol === 'IPMI';
    const cpu = 8 + (seed % 37);
    const memory = 25 + (seed % 55);
    const disk = 30 + (seed % 45);
    const base = {
      cpu: null,
      memory: null,
      disk: null,
      process: null,
      hardware: null
    };
    if (isOutOfBand) {
      metrics[String(host.id)] = {
        ...base,
        hardware: {
          sensors: 84,
          cpuTemp: { metric: 'cpuTemp', value: 43 + (seed % 6), unit: '℃', percent: false, source: 'ipmi.value[1711 Core Temp]', detail: '1711 Core Temp', label: 'CPU 核心温度', clock: now - 30000, stale: false },
          cpuPower: { metric: 'cpuPower', value: 90 + (seed % 30), unit: 'W', percent: false, source: 'ipmi.value[CPU Power]', detail: 'CPU Power', label: 'CPU 功耗', clock: now - 30000, stale: false },
          cpuAuxTemp: { metric: 'cpuAuxTemp', value: 38 + (seed % 8), unit: '℃', percent: false, source: 'ipmi.value[CPU2 MEM Temp]', detail: 'CPU2 MEM Temp', label: 'CPU 供电温度', clock: now - 30000, stale: false },
          inletTemp: { metric: 'inletTemp', value: 20 + (seed % 4), unit: '℃', percent: false, source: 'ipmi.value[Inlet Temp]', detail: 'Inlet Temp', label: '机箱进风', clock: now - 60000, stale: false },
          outletTemp: { metric: 'outletTemp', value: 33 + (seed % 5), unit: '℃', percent: false, source: 'ipmi.value[Outlet Temp]', detail: 'Outlet Temp', label: '机箱出风', clock: now - 60000, stale: false },
          diskTemp: { metric: 'diskTemp', value: 40 + (seed % 8), unit: '℃', percent: false, source: 'ipmi.value[SSD Disk44 Temp]', detail: 'SSD Disk44 Temp', label: '磁盘最高温度', clock: now - 60000, stale: false },
          psTemp: { metric: 'psTemp', value: 45 + (seed % 6), unit: '℃', percent: false, source: 'ipmi.value[PS1 Temp]', detail: 'PS1 Temp', label: '电源模块温度', clock: now - 60000, stale: false },
          power: { metric: 'power', value: '2/2 路电源在位', unit: '', percent: false, source: 'PS1 Status, PS2 Status', detail: 'PS1 Status=presence detected; PS2 Status=presence detected', label: '电源状态', clock: now - 60000, stale: false },
          dimmPresence: { metric: 'dimmPresence', value: '2/2 条内存在位', unit: '', percent: false, source: 'DIMM000, DIMM001', detail: 'DIMM000=presence detected; DIMM001=presence detected', label: '内存条在位', clock: now - 60000, stale: false },
          diskPresence: { metric: 'diskPresence', value: '8/8 块磁盘在位', unit: '', percent: false, source: 'DISK0, DISK1, DISK2, DISK3, DISK40, DISK41, DISK44, DISK45', detail: '', label: '磁盘在位', clock: now - 60000, stale: false },
          states: []
        }
      };
      continue;
    }
    metrics[String(host.id)] = {
      cpu: {
        metric: 'cpu', priority: 1, value: cpu, unit: '%', percent: true,
        source: 'system.cpu.util', clock: now - 30000, detail: '', stale: false
      },
      memory: {
        metric: 'memory', priority: 1, value: memory, unit: '%', percent: true,
        source: 'vm.memory.util', clock: now - 30000, detail: '', stale: false
      },
      disk: {
        metric: 'disk', priority: 1, value: disk, unit: '%', percent: true,
        source: 'vfs.fs.size[/,pused]', clock: now - 60000, detail: '/', stale: false
      },
      process: isNetwork ? null : {
        metric: 'process', priority: 1, value: 120 + (seed % 400), unit: '个', percent: false,
        source: 'proc.num', clock: now - 30000, detail: '', stale: false
      },
      hardware: null
    };
  }
  return { metrics, updatedAt: now };
}

/**
 * 演示模式的设备详情。
 * 结构与真实接口 /api/hosts/detail 完全一致，前端一套代码通吃。
 */
function hostDetail(hostId) {
  const now = Date.now();
  const id = String(hostId == null ? '' : hostId);
  const host = HOSTS.find((h) => String(h.id) === id) || HOSTS[0];
  const seed = host.id.charCodeAt(host.id.length - 1) + host.id.length;
  const metrics = hostMetrics([host.id]).metrics[String(host.id)];
  const isNetwork = host.type === 'network';
  const isOutOfBand = host.protocol === 'IPMI';

  const interfaces = isNetwork ? [
    { name: 'GigabitEthernet0/0/1', description: '上行核心', status: { code: 1, state: 'up', label: '正常' }, inBps: 812000000, outBps: 640000000, speedBps: 1000000000, ifType: { code: 6, label: '以太网' }, duplex: { code: 2, label: '全双工' }, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, clock: now - 20000, sources: ['net.if.in[ifHCInOctets.1]'], totalBps: 1452000000, utilization: 81.2, errorTotal: 0, state: 'up', statusLabel: '正常' },
    { name: 'GigabitEthernet0/0/2', description: '业务接入', status: { code: 1, state: 'up', label: '正常' }, inBps: 320000000, outBps: 155000000, speedBps: 1000000000, ifType: { code: 6, label: '以太网' }, duplex: { code: 2, label: '全双工' }, inErrors: 0, outErrors: 12, inDiscards: 3, outDiscards: 0, clock: now - 20000, sources: ['net.if.in[ifHCInOctets.2]'], totalBps: 475000000, utilization: 32, errorTotal: 15, state: 'up', statusLabel: '正常' },
    { name: 'GigabitEthernet0/0/8', description: '备用链路', status: { code: 2, state: 'down', label: '断开' }, inBps: 0, outBps: 0, speedBps: 1000000000, ifType: { code: 6, label: '以太网' }, duplex: { code: 2, label: '全双工' }, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, clock: now - 20000, sources: ['net.if.in[ifHCInOctets.8]'], totalBps: 0, utilization: 0, errorTotal: 0, state: 'down', statusLabel: '断开' },
    { name: 'Vlanif100', description: '', status: { code: 1, state: 'up', label: '正常' }, inBps: 120000000, outBps: 90000000, speedBps: 1000000000, ifType: { code: 53, label: 'VLAN' }, duplex: null, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, clock: now - 20000, sources: ['net.if.in[ifHCInOctets.100]'], totalBps: 210000000, utilization: 12, errorTotal: 0, state: 'up', statusLabel: '正常' }
  ] : [
    { name: 'eth0', description: '', status: { code: 1, state: 'up', label: '正常' }, inBps: 95000000, outBps: 42000000, speedBps: 1000000000, ifType: { code: 6, label: '以太网' }, duplex: { code: 2, label: '全双工' }, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, clock: now - 20000, sources: ['net.if.in["eth0"]'], totalBps: 137000000, utilization: 13.7, errorTotal: 0, state: 'up', statusLabel: '正常' }
  ];

  const sensors = {
    temperature: isNetwork
      ? [
        { label: 'MPU Board 0', value: 43 + (seed % 6), unit: '°C', clock: now - 30000, source: 'sensor.temp.value[hwEntityTemperature.67108873]' },
        { label: '设备温度', value: 26 + (seed % 5), unit: '°C', clock: now - 30000, source: 'system.temp[rcTEMP.0]' }
      ]
      : [{ label: 'CPU 核心温度', value: 52 + (seed % 8), unit: '℃', clock: now - 30000, source: 'ipmi.value[1711 Core Temp]' }],
    fan: isNetwork ? [] : [{ label: 'FAN1 Status', value: 1, text: '正常', state: 'normal', clock: now - 30000, source: 'ipmi.state_text[FAN1 Status]' }],
    power: isNetwork ? [] : [{ label: 'CPU Power', value: 96 + (seed % 20), unit: 'W', clock: now - 30000, source: 'ipmi.value[CPU Power]' }],
    voltage: [],
    speed: []
  };

  const filesystems = isNetwork ? [] : [
    { name: '/', pused: 57.6, used: 55671455744, total: 101859844096, free: 40966901760, clock: now - 60000 },
    { name: '/data', pused: 32.4, used: 10854745856, total: 33554432000, free: 22699686144, clock: now - 60000 }
  ];

  const alerts = problems().filter((p) => String(p.hostId) === String(host.id));

  return {
    host: { ...host },
    metrics,
    info: {
      model: isNetwork ? 'S12700E-4' : 'R6500',
      serial: 'SN2023' + seed,
      os: isNetwork ? 'VRP (V300R023)' : 'Ubuntu 24.04',
      systemName: host.host,
      uptime: 86400 * 30 + seed * 60,
      load: isNetwork ? [] : [{ label: '1', value: 0.42 + seed % 3 / 10, clock: now - 30000 }, { label: '5', value: 0.38, clock: now - 30000 }, { label: '15', value: 0.31, clock: now - 30000 }]
    },
    sensors,
    hardware: metrics ? metrics.hardware : null,
    interfaces,
    filesystems,
    alerts,
    summary: {
      interfaceTotal: interfaces.length,
      interfaceUp: interfaces.filter((i) => i.state === 'up').length,
      interfaceDown: interfaces.filter((i) => i.state === 'down').length,
      temperatureMax: sensors.temperature.length ? sensors.temperature[0].value : null,
      temperatureMaxLabel: sensors.temperature.length ? sensors.temperature[0].label : '',
      throughputIn: interfaces.reduce((sum, i) => sum + (i.inBps || 0), 0),
      throughputOut: interfaces.reduce((sum, i) => sum + (i.outBps || 0), 0),
      filesystemMax: filesystems.length ? (filesystems[0].pused || 0) : null
    },
    updatedAt: now
  };
}

/** 演示模式：接口流量曲线（按范围生成确定性波形，结构与真实接口一致） */
function interfaceHistory(hostId, ifname, range) {
  const key = String(range == null || range === '' ? '24h' : range);
  const specs = {
    '1h': { seconds: 3600, step: 60 },
    '6h': { seconds: 21600, step: 180 },
    '24h': { seconds: 86400, step: 600 },
    '7d': { seconds: 604800, step: 3600 },
    '30d': { seconds: 2592000, step: 10800 }
  };
  const spec = specs[key];
  if (!spec) throw new Error(`未知的时间范围：${key}`);
  const now = Math.floor(Date.now() / 1000);
  const from = now - spec.seconds;
  const name = String(ifname || 'GigabitEthernet0/0/1');
  const seed = name.split('').reduce((s, c) => s + c.charCodeAt(0), 0);
  const speedBps = 1000000000;
  const base = 120000000 + (seed % 7) * 30000000;
  const points = [];
  for (let t = from; t <= now; t += spec.step) {
    const phase = (t - from) / spec.seconds;
    const wave = 0.55 + 0.35 * Math.sin(phase * Math.PI * 2 * (1 + (seed % 3))) + 0.1 * Math.sin(phase * Math.PI * 14);
    const inBps = Math.max(0, Math.round(base * wave));
    const outBps = Math.max(0, Math.round(base * wave * 0.72 + 15000000 * Math.sin(phase * Math.PI * 9)));
    points.push({ t, in: inBps, out: outBps });
  }
  const stats = {
    inNow: points.length ? points[points.length - 1].in : null,
    outNow: points.length ? points[points.length - 1].out : null,
    inMax: points.reduce((m, p) => Math.max(m, p.in || 0), 0),
    outMax: points.reduce((m, p) => Math.max(m, p.out || 0), 0),
    inAvg: points.reduce((s, p) => s + (p.in || 0), 0) / (points.length || 1),
    outAvg: points.reduce((s, p) => s + (p.out || 0), 0) / (points.length || 1)
  };
  stats.inUtilMax = Math.round((stats.inMax / speedBps) * 1000) / 10;
  stats.outUtilMax = Math.round((stats.outMax / speedBps) * 1000) / 10;
  return {
    hostid: String(hostId || ''),
    name,
    range: key,
    label: key,
    source: 'demo',
    from,
    to: now,
    speedBps,
    points,
    stats,
    updatedAt: Date.now()
  };
}

module.exports = { hosts, problems, overview, meta, items, hostMetrics, hostDetail, interfaceHistory };
