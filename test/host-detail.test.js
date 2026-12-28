'use strict';
/**
 * 设备详情抽取的回归测试。
 *
 * 覆盖 Zabbix 8.0 现场真实出现过的 key 形态（2026-12-09 实测 69 台主机核对）：
 *   - SNMP 接口：net.if.in[ifHCInOctets.N] / net.if.out / net.if.status[ifOperStatus.N]
 *                 net.if.speed[ifHighSpeed.N] / net.if.type / net.if.duplex
 *                 net.if.in.errors / net.if.out.errors / discards
 *   - Agent 接口：net.if.in["enp4s0"] / net.if.in["enp4s0",errors] / net.if.in["enp4s0",dropped]
 *   - 温度：sensor.temp.value[hwEntityTemperature.OID] / system.temp[rcTEMP.0] / ipmi.value
 *   - 风扇：sensor.fan.status[hwEntityFanState.N.M] / ipmi.state_text[FANn Status]
 *   - 存储：vfs.fs.dependent.size[/,pused|used|total|free]
 *   - 负载：system.cpu.load[all,avg1|avg5|avg15]
 *
 * 运行：node test/host-detail.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

// lib/host-detail.js 顶层只 require host-metrics（纯函数，不读配置），
// 但 fetchHostDetail 里才 require zabbix，这里仍替换 fs 以免测试依赖本机配置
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

const hd = require('../lib/host-detail');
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

/** 构造监控项 */
function item(key, lastvalue, extra) {
  return Object.assign({
    key_: key,
    name: '',
    lastvalue,
    units: '',
    lastclock: 1796777000,
    type: 20
  }, extra || {});
}

/* ------------------------------------------------------------------ */
/* 接口名解析                                                          */
/* ------------------------------------------------------------------ */

check('SNMP 模板的接口名从 name 的括号前取', () => {
  return hd.parseInterfaceName('Interface GigabitEthernet0/0/1(to-GYDS-SW2): Operational status', 'ifOperStatus.1')
    === 'GigabitEthernet0/0/1';
});
check('SNMP 模板接口名没有描述时也正确', () => {
  return hd.parseInterfaceName('Interface InLoopBack0(): Operational status', 'ifOperStatus.1')
    === 'InLoopBack0';
});
check('Agent 模板的接口名从冒号前取', () => {
  return hd.parseInterfaceName('Interface enp4s0: Bits received', 'enp4s0') === 'enp4s0';
});
check('接口名取不到时回退到 key 参数', () => {
  return hd.parseInterfaceName('', 'ifOperStatus.7') === 'ifOperStatus.7';
});

/* ------------------------------------------------------------------ */
/* SNMP / Agent 状态语义区分                                           */
/* ------------------------------------------------------------------ */

check('SNMP 风格的 key 参数能识别出来', () => {
  return hd.isSnmpStyleArg('ifOperStatus.19') === true
    && hd.isSnmpStyleArg('ifHCInOctets.39') === true;
});
check('Agent 风格的 key 参数不会被误判成 SNMP', () => {
  return hd.isSnmpStyleArg('enp4s0') === false
    && hd.isSnmpStyleArg('Realtek PCIe GBE Family Controller') === false;
});
check('SNMP 原始 ifOperStatus：1=正常 2=断开', () => {
  return hd.decodeStatus(1, true).state === 'up'
    && hd.decodeStatus(2, true).state === 'down'
    && hd.decodeStatus(0, true).state === 'unknown';
});
check('Agent 状态：2=正常 1=不可用（与 SNMP 正好相反）', () => {
  return hd.decodeStatus(2, false).state === 'up'
    && hd.decodeStatus(1, false).state === 'down'
    && hd.decodeStatus(0, false).state === 'unknown';
});

/* ------------------------------------------------------------------ */
/* 字段映射                                                            */
/* ------------------------------------------------------------------ */

check('net.if.in 只有一个参数时是吞吐率', () => {
  return hd.interfaceField('net.if.in', ['enp4s0']) === 'inBps';
});
check('Agent 侧丢包参数叫 dropped，不能当成吞吐率', () => {
  return hd.interfaceField('net.if.in', ['enp4s0', 'dropped']) === 'inDiscards'
    && hd.interfaceField('net.if.out', ['enp4s0', 'dropped']) === 'outDiscards';
});
check('Agent 侧错包参数叫 errors', () => {
  return hd.interfaceField('net.if.in', ['enp4s0', 'errors']) === 'inErrors'
    && hd.interfaceField('net.if.out', ['enp4s0', 'errors']) === 'outErrors';
});
check('SNMP 侧错包/丢包是独立 key', () => {
  return hd.interfaceField('net.if.in.errors', ['ifInErrors.6']) === 'inErrors'
    && hd.interfaceField('net.if.out.discards', ['ifOutDiscards.6']) === 'outDiscards';
});

/* ------------------------------------------------------------------ */
/* 接口抽取                                                            */
/* ------------------------------------------------------------------ */

const snmpItems = [
  item('net.if.in[ifHCInOctets.38]', 10118096, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Bits received', units: 'bps' }),
  item('net.if.out[ifHCOutOctets.38]', 324024, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Bits sent', units: 'bps' }),
  item('net.if.status[ifOperStatus.38]', 1, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Operational status' }),
  item('net.if.speed[ifHighSpeed.38]', 1000000000, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Speed', units: 'bps' }),
  item('net.if.type[ifType.38]', 6, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Interface type' }),
  item('net.if.in.errors[ifInErrors.38]', 0, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Inbound packets with errors' }),
  item('net.if.out.errors[ifOutErrors.38]', 3, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Outbound packets with errors' }),
  item('net.if.in.discards[ifInDiscards.38]', 1, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Inbound packets discarded' }),
  item('net.if.duplex[dot3StatsDuplexStatus.38]', 2, { name: 'Interface GigabitEthernet0/0/33(to_9624x-12/5_FSHJ): Duplex status' })
];

check('SNMP 接口按名称归并成一条', () => {
  const list = hd.extractInterfaces(snmpItems);
  return list.length === 1;
});
check('SNMP 接口的吞吐率 / 速率 / 利用率正确', () => {
  const i = hd.extractInterfaces(snmpItems)[0];
  return i.name === 'GigabitEthernet0/0/33'
    && i.description === 'to_9624x-12/5_FSHJ'
    && i.inBps === 10118096
    && i.outBps === 324024
    && i.speedBps === 1000000000
    && i.totalBps === 10442120
    && i.utilization === 1;
});
check('SNMP 接口状态 1 读成正常', () => {
  const i = hd.extractInterfaces(snmpItems)[0];
  return i.state === 'up' && i.statusLabel === '正常';
});
check('SNMP 接口的错包与丢包正确累加', () => {
  const i = hd.extractInterfaces(snmpItems)[0];
  return i.inErrors === 0 && i.outErrors === 3 && i.inDiscards === 1 && i.errorTotal === 4;
});
check('接口类型与双工有中文标签', () => {
  const i = hd.extractInterfaces(snmpItems)[0];
  return i.ifType.label === '以太网' && i.duplex.label === '全双工';
});
check('SNMP 状态 2 读成断开', () => {
  const list = hd.extractInterfaces([
    item('net.if.status[ifOperStatus.9]', 2, { name: 'Interface GigabitEthernet0/0/8(): Operational status' }),
    item('net.if.in[ifHCInOctets.9]', 0, { name: 'Interface GigabitEthernet0/0/8(): Bits received' })
  ]);
  return list[0].state === 'down' && list[0].statusLabel === '断开';
});

const agentItems = [
  item('net.if.in["enp4s0"]', 705872, { name: 'Interface enp4s0: Bits received', units: 'bps', type: 0 }),
  item('net.if.out["enp4s0"]', 910088, { name: 'Interface enp4s0: Bits sent', units: 'bps', type: 0 }),
  item('net.if.in["enp4s0",dropped]', 0, { name: 'Interface enp4s0: Inbound packets discarded', type: 0 }),
  item('net.if.in["enp4s0",errors]', 2, { name: 'Interface enp4s0: Inbound packets with errors', type: 0 }),
  item('net.if.out["enp4s0",dropped]', 1, { name: 'Interface enp4s0: Outbound packets discarded', type: 0 }),
  item('net.if.out["enp4s0",errors]', 0, { name: 'Interface enp4s0: Outbound packets with errors', type: 0 })
];

check('Agent 接口的丢包项不会覆盖吞吐率', () => {
  const i = hd.extractInterfaces(agentItems)[0];
  return i.inBps === 705872 && i.outBps === 910088;
});
check('Agent 接口的错包与丢包分别落到正确字段', () => {
  const i = hd.extractInterfaces(agentItems)[0];
  return i.inDiscards === 0 && i.inErrors === 2 && i.outDiscards === 1 && i.outErrors === 0 && i.errorTotal === 3;
});
check('Agent 主机没有 status 项时状态为未知', () => {
  const i = hd.extractInterfaces(agentItems)[0];
  return i.state === 'unknown' && i.statusLabel === '未知';
});
check('Windows 主机的 net.if.status=2 读成正常（生产实测）', () => {
  const list = hd.extractInterfaces([
    item('net.if.status["{4975EC36-CD9D-43D4-82F7-490961D6C64E}"]', 2, {
      name: 'Interface Realtek PCIe GBE Family Controller: Status', type: 18
    }),
    item('net.if.speed["{4975EC36-CD9D-43D4-82F7-490961D6C64E}"]', 1000000000, {
      name: 'Interface Realtek PCIe GBE Family Controller: Speed', type: 18
    })
  ]);
  return list[0].state === 'up' && list[0].statusLabel === '正常' && list[0].speedBps === 1000000000;
});
check('Agent 的 net.if.type=0 显示为未知', () => {
  const list = hd.extractInterfaces([
    item('net.if.type["{4975EC36-CD9D-43D4-82F7-490961D6C64E}"]', 0, {
      name: 'Interface Realtek PCIe GBE Family Controller: Type', type: 18
    })
  ]);
  return list[0].ifType.label === '未知';
});
check('有流量与速率的接口排在没有数据的前面', () => {
  const list = hd.extractInterfaces(agentItems.concat([
    item('net.if.in["eth1"]', 0, { name: 'Interface eth1: Bits received', units: 'bps', type: 0 })
  ]));
  return list[0].name === 'enp4s0' && list[1].name === 'eth1';
});
check('从未采集成功的项（lastclock=0）不参与统计', () => {
  const list = hd.extractInterfaces([
    item('net.if.in[ifHCInOctets.9]', 0, { name: 'Interface Vlanif200(): Bits received', lastclock: 0 })
  ]);
  return list[0].inBps === null;
});

/* ------------------------------------------------------------------ */
/* 传感器                                                              */
/* ------------------------------------------------------------------ */

check('SNMP 温度按标签取出', () => {
  const s = hd.extractSensors([
    item('sensor.temp.value[hwEntityTemperature.67108873]', 51, { name: 'MPU Board 0: Temperature', units: '°C' })
  ]);
  return s.temperature.length === 1 && s.temperature[0].label === 'MPU Board 0' && s.temperature[0].value === 51;
});
check('system.temp 也算温度', () => {
  const s = hd.extractSensors([
    item('system.temp[rcTEMP.0]', 26, { name: '设备温度', units: '°C' })
  ]);
  return s.temperature.length === 1 && s.temperature[0].label === '设备温度';
});
check('温度按数值降序（最热的排前面）', () => {
  const s = hd.extractSensors([
    item('sensor.temp.value[hwEntityTemperature.1]', 40, { name: 'Board A: Temperature', units: '°C' }),
    item('sensor.temp.value[hwEntityTemperature.2]', 62, { name: 'Board B: Temperature', units: '°C' })
  ]);
  return s.temperature[0].label === 'Board B' && s.temperature[0].value === 62;
});
check('风扇状态转成中文', () => {
  const s = hd.extractSensors([
    item('sensor.fan.status[hwEntityFanState.0.0]', 1, { name: '#0: Fan status' })
  ]);
  return s.fan.length === 1 && s.fan[0].text === '正常' && s.fan[0].state === 'normal';
});
check('IPMI 功率按 name 后缀取单位', () => {
  const s = hd.extractSensors([
    item('ipmi.value[CPU Power]', 96, { name: 'CPU Power, watts' })
  ]);
  return s.power.length === 1 && s.power[0].value === 96 && s.power[0].unit === 'W' && s.power[0].label === 'CPU Power';
});
check('IPMI 电压归到电压桶', () => {
  const s = hd.extractSensors([
    item('ipmi.value[CPU1 VDDAVS]', 1.2, { name: 'CPU1 VDDAVS, volts' })
  ]);
  return s.voltage.length === 1 && s.voltage[0].unit === 'V';
});
check('IPMI 风扇状态归到风扇桶', () => {
  const s = hd.extractSensors([
    item('ipmi.state_text[FAN1 Status]', 'presence detected', { name: 'FAN1 Status' })
  ]);
  return s.fan.length === 1 && s.fan[0].state === 'normal';
});
check('从未采集成功的传感器不展示', () => {
  const s = hd.extractSensors([
    item('sensor.temp.value[hwEntityTemperature.1]', 0, { name: 'Board A: Temperature', units: '°C', lastclock: 0 })
  ]);
  return s.temperature.length === 0;
});
check('空槽位上报的 0℃ 温度被过滤', () => {
  const s = hd.extractSensors([
    item('sensor.temp.value[hwEntityTemperature.16842752]', 0, { name: 'MPU slot 1: Temperature', units: '°C' }),
    item('sensor.temp.value[hwEntityTemperature.16908288]', 0, { name: 'MPU slot 2: Temperature', units: '°C' })
  ]);
  return s.temperature.length === 0;
});
check('同名风扇按 OID 区分，多台物理风扇不再合并', () => {
  const s = hd.extractSensors([
    item('sensor.fan.status[hwEntityFanState.12.1]', 1, { name: '#12: Fan status' }),
    item('sensor.fan.status[hwEntityFanState.12.2]', 1, { name: '#12: Fan status' }),
    item('sensor.fan.status[hwEntityFanState.12.3]', 2, { name: '#12: Fan status' })
  ]);
  return s.fan.length === 3
    && s.fan[0].label === '风扇 12-1'
    && s.fan[1].label === '风扇 12-2'
    && s.fan[2].label === '风扇 12-3'
    && s.fan[2].state === 'alarm';
});

/* ------------------------------------------------------------------ */
/* 存储分区                                                            */
/* ------------------------------------------------------------------ */

check('分区使用率与容量正确', () => {
  const list = hd.extractFilesystems([
    item('vfs.fs.dependent.size[/,pused]', 57.6, { name: 'FS [/]: Space: Used, in %', units: '%' }),
    item('vfs.fs.dependent.size[/,used]', 55671455744, { name: 'FS [/]: Space: Used', units: 'B' }),
    item('vfs.fs.dependent.size[/,total]', 101859844096, { name: 'FS [/]: Space: Total', units: 'B' }),
    item('vfs.fs.dependent.size[/,free]', 40966901760, { name: 'FS [/]: Space: Available', units: 'B' })
  ]);
  return list.length === 1 && list[0].name === '/'
    && Math.round(list[0].pused) === 58
    && list[0].used === 55671455744
    && list[0].total === 101859844096;
});
check('多个分区按使用率降序', () => {
  const list = hd.extractFilesystems([
    item('vfs.fs.dependent.size[/,pused]', 20, { name: 'FS [/]: Space: Used, in %', units: '%' }),
    item('vfs.fs.dependent.size[/data,pused]', 80, { name: 'FS [/data]: Space: Used, in %', units: '%' })
  ]);
  return list.length === 2 && list[0].name === '/data';
});
check('没有 pused 时用 used/total 换算', () => {
  const list = hd.extractFilesystems([
    item('vfs.fs.size[/,used]', 50, { name: 'Space: Used', units: 'B' }),
    item('vfs.fs.size[/,total]', 200, { name: 'Space: Total', units: 'B' })
  ]);
  return list[0].pused === 25;
});

/* ------------------------------------------------------------------ */
/* 设备信息                                                            */
/* ------------------------------------------------------------------ */

check('型号 / 系统 / 序列号 / 负载都取到', () => {
  const info = hd.extractSystemInfo([
    item('system.hw.model', 'HUAWEI S5720 Routing Switch', { name: 'Hardware model' }),
    item('system.hw.serialnumber', '2102350DLUDMJ9002655', { name: 'Serial number' }),
    item('system.sw.os', 'Version 5.170 V200R010C00SPC600', { name: 'System OS' }),
    item('system.cpu.load[all,avg1]', 1.83, { name: 'Load average (1m avg)' }),
    item('system.cpu.load[all,avg5]', 2.37, { name: 'Load average (5m avg)' })
  ]);
  return info.model === 'HUAWEI S5720 Routing Switch'
    && info.serial === '2102350DLUDMJ9002655'
    && info.os === 'Version 5.170 V200R010C00SPC600'
    && info.load.length === 2
    && info.load[0].label === '1 分钟平均负载';
});
check('运行时间为 0 时按无数据处理（不显示 0 秒）', () => {
  const info = hd.extractSystemInfo([
    item('system.hw.uptime[hrSystemUptime.0]', 0, { name: 'Uptime (hardware)' })
  ]);
  return info.uptime === null;
});
check('运行时间正常时保留秒数', () => {
  const info = hd.extractSystemInfo([
    item('system.hw.uptime[hrSystemUptime.0]', 1032546, { name: 'Uptime (hardware)' })
  ]);
  return info.uptime === 1032546;
});

/* ------------------------------------------------------------------ */
/* 详情组装                                                            */
/* ------------------------------------------------------------------ */

check('buildDetail 输出完整结构', () => {
  const detail = hd.buildDetail({
    host: { id: '10818', name: '河口压气站', ip: '171.12.38.254' },
    items: snmpItems,
    metrics: { cpu: { value: 22 }, memory: null, disk: null, process: null, hardware: null },
    alerts: [],
    now: 1796777000000
  });
  return detail.host.name === '河口压气站'
    && detail.interfaces.length === 1
    && detail.summary.interfaceUp === 1
    && detail.summary.interfaceDown === 0
    && detail.summary.temperatureMax === null
    && detail.summary.throughputIn === 10118096
    && detail.updatedAt === 1796777000000;
});
check('buildDetail 对空输入不报错', () => {
  const detail = hd.buildDetail({});
  return detail && detail.interfaces.length === 0 && detail.alerts.length === 0 && detail.summary.interfaceTotal === 0;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
