'use strict';
/**
 * 主机资源指标抽取的回归测试。
 *
 * 覆盖真实环境里出现过的各种 key 形态：
 *   - Agent：system.cpu.util / vm.memory.util / proc.num / proc.num[]
 *   - SNMP ：system.cpu.util[hwEntityCpuUsage.X] / vm.memory.util[hwEntityMemUsage.X]
 *   - Zabbix 8.0「active」模板：vfs.fs.dependent.size[/etc/hosts,pused]
 *   - 反推：system.cpu.util[,idle] / vm.memory.size[pavailable]
 *
 * 运行：node test/host-metrics.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

// lib/host-metrics.js 顶层不读配置（fetchHostMetrics 里才 require zabbix），
// 但为保险起见仍替换 fs，避免测试依赖本机配置文件
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename === zabbixPath && request === 'fs') {
    return {
      readFileSync() {
        return JSON.stringify({ zabbixUrl: 'http://x/api_jsonrpc.php', username: 'Admin', password: 'p', cacheTtl: 0 });
      },
      existsSync() { return true; }
    };
  }
  return originalLoad.apply(this, arguments);
};

const hm = require('../lib/host-metrics');
Module._load = originalLoad;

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

/** 构造一个监控项 */
function item(hostid, key, lastvalue, lastclock) {
  return {
    hostid: String(hostid),
    key_: key,
    lastvalue,
    lastclock: lastclock === undefined ? 1796629601 : lastclock
  };
}

/** 构造一个 IPMI 数值型监控项（key 里没有逗号，单位在 name 后缀） */
function ipmiItem(hostid, sensor, value, clock, unit) {
  return {
    hostid: String(hostid),
    key_: 'ipmi.value[' + sensor + ']',
    name: sensor + ', ' + (unit || 'C'),
    lastvalue: value,
    lastclock: clock === undefined ? 1796629601 : clock
  };
}

/** 构造一个 IPMI 离散状态监控项 */
function ipmiState(hostid, sensor, value, clock) {
  return {
    hostid: String(hostid),
    key_: 'ipmi.state_text[' + sensor + ']',
    name: sensor,
    lastvalue: value,
    lastclock: clock === undefined ? 1796629601 : clock
  };
}

console.log('=== key 解析 ===');

check('无参数 key', () => {
  const p = hm.parseKey('system.cpu.util');
  return p.base === 'system.cpu.util' && p.args.length === 0;
});
check('单参数 key', () => {
  const p = hm.parseKey('vm.memory.size[pavailable]');
  return p.base === 'vm.memory.size' && p.args.length === 1 && p.args[0] === 'pavailable';
});
check('双参数 key（根分区）', () => {
  const p = hm.parseKey('vfs.fs.size[/,pused]');
  return p.base === 'vfs.fs.size' && p.args.length === 2 && p.args[0] === '/' && p.args[1] === 'pused';
});
check('双参数 key（分区名不为空）', () => {
  const p = hm.parseKey('vfs.fs.dependent.size[/etc/hosts,pused]');
  return p.args.length === 2 && p.args[0] === '/etc/hosts' && p.args[1] === 'pused';
});
check('proc.num 与 proc.num[] 必须区分', () => {
  const a = hm.parseKey('proc.num');
  const b = hm.parseKey('proc.num[]');
  return a.args.length === 0 && b.args.length === 1 && b.args[0] === '';
});
check('带逗号的参数不被拆散', () => {
  const p = hm.parseKey('proc.num[,,run]');
  return p.args.length === 3 && p.args[2] === 'run';
});
check('jmx 参数内的引号与逗号不拆散', () => {
  const p = hm.parseKey('jmx["java.lang:type=Memory","HeapMemoryUsage.used"]');
  return p.args.length === 2 && p.args[1] === 'HeapMemoryUsage.used';
});
console.log('\n=== 数值与 JSON 解析 ===');

check('空串转成 null（不是 0）', () => {
  return hm.toNumber('') === null && hm.toNumber(null) === null && hm.toNumber(undefined) === null;
});
check('正常数字', () => {
  return hm.toNumber('23.5') === 23.5 && hm.toNumber(0) === 0;
});
check('非数字转成 null', () => {
  return hm.toNumber('abc') === null;
});
check('非法 JSON 返回 null', () => {
  return hm.parseJson('{bad') === null;
});

console.log('\n=== CPU 抽取 ===');

check('Agent：system.cpu.util 直接取值', () => {
  const r = hm.extractHostMetrics([item('1', 'system.cpu.util', '42.5')]);
  if (!r.cpu) throw new Error('cpu 为空');
  if (r.cpu.value !== 42.5) throw new Error('value=' + r.cpu.value);
  return r.cpu.unit === '%';
});
check('Agent：system.cpu.util[,idle] 反推占用率', () => {
  const r = hm.extractHostMetrics([item('1', 'system.cpu.util[,idle]', '75')]);
  if (!r.cpu) throw new Error('cpu 为空');
  if (Math.abs(r.cpu.value - 25) > 0.01) throw new Error('value=' + r.cpu.value);
  return true;
});
check('分项占用率 [,user] 不能当成整机占用率', () => {
  const r = hm.extractHostMetrics([item('1', 'system.cpu.util[,user]', '80')]);
  return r.cpu === null;
});
check('SNMP：多实体取最大值', () => {
  const r = hm.extractHostMetrics([
    item('1', 'system.cpu.util[hwEntityCpuUsage.1]', '8'),
    item('1', 'system.cpu.util[hwEntityCpuUsage.2]', '19'),
    item('1', 'system.cpu.util[hwEntityCpuUsage.3]', '12')
  ]);
  if (!r.cpu) throw new Error('cpu 为空');
  return r.cpu.value === 19;
});
check('直接值优先于实体值', () => {
  const r = hm.extractHostMetrics([
    item('1', 'system.cpu.util', '30'),
    item('1', 'system.cpu.util[hwEntityCpuUsage.1]', '80')
  ]);
  return r.cpu && r.cpu.value === 30;
});
check('无值时 cpu 为 null', () => {
  const r = hm.extractHostMetrics([item('1', 'system.cpu.util', '')]);
  return r.cpu === null;
});

console.log('\n=== 内存抽取 ===');

check('Agent：vm.memory.util 直接取值', () => {
  const r = hm.extractHostMetrics([item('1', 'vm.memory.util', '23.6')]);
  return r.memory && r.memory.value === 23.6;
});
check('vm.memory.size[pavailable] 反推（单参形式）', () => {
  const r = hm.extractHostMetrics([item('1', 'vm.memory.size[pavailable]', '76.39')]);
  if (!r.memory) throw new Error('memory 为空');
  return Math.abs(r.memory.value - 23.61) < 0.01;
});
check('vm.memory.size[used]/[total] 相除（单参形式）', () => {
  const r = hm.extractHostMetrics([
    item('1', 'vm.memory.size[used]', '2000'),
    item('1', 'vm.memory.size[total]', '8000')
  ]);
  if (!r.memory) throw new Error('memory 为空');
  return Math.abs(r.memory.value - 25) < 0.01;
});
check('SNMP：vm.memory.util[hwEntityMemUsage.X] 取最大值', () => {
  const r = hm.extractHostMetrics([
    item('1', 'vm.memory.util[hwEntityMemUsage.1]', '27'),
    item('1', 'vm.memory.util[hwEntityMemUsage.2]', '43')
  ]);
  return r.memory && r.memory.value === 43;
});
check('system.mem.util[rcMEMutil.0] 也能识别', () => {
  const r = hm.extractHostMetrics([item('1', 'system.mem.util[rcMEMutil.0]', '60')]);
  return r.memory && r.memory.value === 60;
});
check('used/total 作用域不同时也能配对（SNMP 命名不同）', () => {
  const r = hm.extractHostMetrics([
    item('1', 'vm.memory.used[hrStorageUsed.Memory]', '4000'),
    item('1', 'vm.memory.total[hrStorageSize.Memory]', '10000')
  ]);
  if (!r.memory) throw new Error('memory 为空');
  return Math.abs(r.memory.value - 40) < 0.01;
});

console.log('\n=== 硬盘抽取 ===');

check('vfs.fs.size[/,pused] 直接取值', () => {
  const r = hm.extractHostMetrics([item('1', 'vfs.fs.size[/,pused]', '55.5')]);
  if (!r.disk) throw new Error('disk 为空');
  return r.disk.value === 55.5;
});
check('vfs.fs.dependent.size[/etc/hosts,pused]（Zabbix 8.0 写法）', () => {
  const r = hm.extractHostMetrics([item('1', 'vfs.fs.dependent.size[/etc/hosts,pused]', '38.9')]);
  if (!r.disk) throw new Error('disk 为空');
  return r.disk.value === 38.9 && r.disk.detail === '/etc/hosts';
});
check('vfs.fs.size[/,used]+[/,total] 相除', () => {
  const r = hm.extractHostMetrics([
    item('1', 'vfs.fs.size[/,used]', '2500'),
    item('1', 'vfs.fs.size[/,total]', '10000')
  ]);
  if (!r.disk) throw new Error('disk 为空');
  return Math.abs(r.disk.value - 25) < 0.01;
});
check('vfs.fs.get 的 JSON 能解析出 pused', () => {
  const json = JSON.stringify({ '/': { fsname: '/', bytes: { used: 3000, free: 7000, total: 10000, pused: 30 } } });
  const r = hm.extractHostMetrics([item('1', 'vfs.fs.get', json)]);
  if (!r.disk) throw new Error('disk 为空');
  return r.disk.value === 30;
});
check('vfs.fs.pfree 反推', () => {
  const r = hm.extractHostMetrics([item('1', 'vfs.fs.pfree', '80')]);
  if (!r.disk) throw new Error('disk 为空');
  return Math.abs(r.disk.value - 20) < 0.01;
});
check('vfs.fs.get 的空串不产生指标', () => {
  const r = hm.extractHostMetrics([item('1', 'vfs.fs.get', '')]);
  return r.disk === null;
});

console.log('\n=== 进程数抽取 ===');

check('Linux：proc.num', () => {
  const r = hm.extractHostMetrics([item('1', 'proc.num', '312')]);
  if (!r.process) throw new Error('process 为空');
  return r.process.value === 312 && r.process.unit === '个';
});
check('Windows：proc.num[]', () => {
  const r = hm.extractHostMetrics([item('1', 'proc.num[]', '150')]);
  if (!r.process) throw new Error('process 为空');
  return r.process.value === 150;
});
check('proc.num[,,run] 作为次选', () => {
  const r = hm.extractHostMetrics([item('1', 'proc.num[,,run]', '4')]);
  return r.process && r.process.value === 4;
});
check('proc.num 优先于 proc.num[,,run]', () => {
  const r = hm.extractHostMetrics([
    item('1', 'proc.num', '100'),
    item('1', 'proc.num[,,run]', '4')
  ]);
  return r.process && r.process.value === 100;
});

console.log('\n=== 多主机分组 ===');

check('按 hostid 分组，互不串扰', () => {
  const out = hm.extractMetrics([
    item('1', 'system.cpu.util', '10'),
    item('2', 'system.cpu.util', '90')
  ]);
  if (!out['1'] || !out['2']) throw new Error('分组缺失');
  return out['1'].cpu.value === 10 && out['2'].cpu.value === 90;
});
check('没有监控项的主机不出现在结果里', () => {
  const out = hm.extractMetrics([item('1', 'system.cpu.util', '10')]);
  return Object.keys(out).length === 1;
});

console.log('\n=== 陈旧判定 ===');

check('超过 10 分钟未更新视为陈旧', () => {
  const now = Date.now();
  const old = { clock: now - 11 * 60 * 1000 };
  const fresh = { clock: now - 60 * 1000 };
  return hm.isStale(old, now) === true && hm.isStale(fresh, now) === false;
});
check('没有时间戳视为陈旧', () => {
  return hm.isStale({ clock: 0 }, Date.now()) === true;
});

console.log('\n=== hostids 参数处理 ===');

check('逗号分隔去重', () => {
  const ids = hm.normalizeHostIds('10084, 10085 ,10084');
  return ids.length === 2 && ids[0] === '10084';
});
check('空串被剔除（不是 0）', () => {
  return hm.normalizeHostIds('').length === 0 && hm.normalizeHostIds(',,').length === 0;
});
check('非数字被剔除', () => {
  return hm.normalizeHostIds('abc,10084').length === 1;
});

console.log('\n=== 带外（IPMI）硬件传感器 ===');

check('传感器名后缀解析出单位与类别', () => {
  const t = hm.parseIpmiSensorName('1711 Core Temp, C');
  const w = hm.parseIpmiSensorName('CPU Power, watts');
  const v = hm.parseIpmiSensorName('CPU1 VDDAVS, volts');
  return t.kind === 'temp' && t.unit === '℃' && t.sensor === '1711 Core Temp'
    && w.kind === 'power' && w.unit === 'W' && w.sensor === 'CPU Power'
    && v.kind === 'voltage' && v.unit === 'V';
});
check('没有单位后缀的 name 不算数值型传感器', () => {
  return hm.parseIpmiSensorName('ACPI State') === null;
});
check('传感器归类：CPU 核心温度 / 功耗 / 进风 / 磁盘', () => {
  return hm.classifyIpmiSensor('1711 Core Temp', 'temp') === 'cpuTemp'
    && hm.classifyIpmiSensor('CPU Power', 'power') === 'cpuPower'
    && hm.classifyIpmiSensor('Inlet Temp', 'temp') === 'inletTemp'
    && hm.classifyIpmiSensor('SSD Disk44 Temp', 'temp') === 'diskTemp';
});
check('传感器归类：PS1 Inlet Temp 不与 Inlet Temp 混淆', () => {
  return hm.classifyIpmiSensor('PS1 Inlet Temp', 'temp') === 'psTemp'
    && hm.classifyIpmiSensor('Inlet Temp', 'temp') === 'inletTemp';
});
check('CPU 核心温度与 CPU 供电温度分开归类', () => {
  return hm.classifyIpmiSensor('1711 Core Temp', 'temp') === 'cpuTemp'
    && hm.classifyIpmiSensor('CPU2 VRD Temp', 'temp') === 'cpuAuxTemp';
});
check('CPU1 Core Rem 不当作核心温度', () => {
  return hm.classifyIpmiSensor('CPU1 Core Rem', 'temp') === null;
});
check('抽取 CPU 核心温度与功耗', () => {
  const hw = hm.extractHardwareMetrics([
    ipmiItem('10861', '1711 Core Temp', '45', undefined, 'C'),
    ipmiItem('10861', 'CPU Power', '104', undefined, 'watts')
  ]);
  return hw.cpuTemp.value === 45 && hw.cpuTemp.unit === '℃'
    && hw.cpuPower.value === 104 && hw.cpuPower.unit === 'W';
});
check('同类传感器取最大值（多块磁盘温度）', () => {
  const hw = hm.extractHardwareMetrics([
    ipmiItem('10861', 'SSD Disk44 Temp', '45'),
    ipmiItem('10861', 'SSD Disk45 Temp', '41'),
    ipmiItem('10861', 'SSD MAX Temp', '38')
  ]);
  return hw.diskTemp.value === 45;
});
check('电源与磁盘在位状态汇总', () => {
  const hw = hm.extractHardwareMetrics([
    ipmiState('10861', 'PS1 Status', 'presence detected'),
    ipmiState('10861', 'PS2 Status', 'presence detected'),
    ipmiState('10861', 'DISK44', 'drive presence'),
    ipmiState('10861', 'DISK45', 'drive presence')
  ]);
  return hw.power.value === '2/2 路电源在位' && hw.diskPresence.value === '2/2 块磁盘在位';
});
check('内存条在位状态可抽取', () => {
  const hw = hm.extractHardwareMetrics([
    ipmiState('10861', 'DIMM000', 'presence detected'),
    ipmiState('10861', 'DIMM001', 'presence detected')
  ]);
  return hw.dimmPresence.value === '2/2 条内存在位';
});
check('没有 IPMI 项时 hardware 为 null', () => {
  return hm.extractHardwareMetrics([item('10861', 'system.cpu.util', '12')]) === null;
});
check('从未采集成功的 IPMI 项（clock=0）被忽略', () => {
  const bad = ipmiItem('10861', '1711 Core Temp', '45', 0);
  return hm.extractHardwareMetrics([bad]) === null;
});
check('空值传感器被忽略', () => {
  const empty = ipmiItem('10861', '1711 Core Temp', '');
  return hm.extractHardwareMetrics([empty]) === null;
});
check('带外设备不会伪造操作系统层资源指标', () => {
  const m = hm.extractHostMetrics([
    ipmiItem('10861', '1711 Core Temp', '45'),
    ipmiState('10861', 'PS1 Status', 'presence detected')
  ]);
  return m.cpu === null && m.memory === null && m.disk === null && m.process === null
    && m.hardware && m.hardware.cpuTemp.value === 45;
});
check('shapeMetrics 给带外指标补 stale 标记', () => {
  const now = Date.now();
  const old = Date.now() - 11 * 60 * 1000;
  const shaped = hm.shapeMetrics({
    '10861': {
      cpu: null, memory: null, disk: null, process: null,
      hardware: { sensors: 1, cpuTemp: { value: 45, unit: '℃', clock: old }, states: [] }
    }
  }, now);
  return shaped['10861'].hardware.cpuTemp.stale === true
    && shaped['10861'].hardware.sensors === 1;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
