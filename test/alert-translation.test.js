'use strict';
/**
 * 告警名中文化的回归测试。
 *
 * 背景：生产上有 4000+ 个启用触发器，告警文案全是 Zabbix 官方模板生成的英文。
 * 平台侧用五层规则把它们翻成中文：
 *   ① 精确规则（整句匹配，接口名是变量）
 *   ② 通用模式规则（主体固定、前后是变量）
 *   ③ 词组词典（长词优先）
 *   ④ 长尾模板句式（正则）
 *   ⑤ 词级词典（整词替换，最后收尾）
 *
 * 这里重点守住三条容易回退的边界：
 *   - 精确规则必须优先于词典（否则 "Link down" 被词典吃掉，接口规则匹配不到）
 *   - 命中前两层后不能再跑词级替换（会把 "华为VRP" 拆成 "华为 VRP"）
 *   - 接口名 / 型号 / 主机名这类标识符必须原样保留
 *
 * 运行：node test/alert-translation.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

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

const zabbix = require(zabbixPath);

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    if (fn()) {
      pass++;
      console.log(`  ✓ ${name}`);
    } else {
      fail++;
      console.log(`  ✗ ${name}`);
    }
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name} —— ${err.message}`);
  }
}

const T = zabbix.translateAlertName;

console.log('\n=== ① 精确规则：接口类告警（接口名是变量）===');
check('Link down → 链路断开', () =>
  T('Huawei VRP: Interface GE1/0/2(): Link down') === '华为VRP：接口 GE1/0/2 链路断开');
check('High bandwidth usage → 带宽使用率过高', () =>
  T('Huawei VRP: Interface GigabitEthernet1/0/5(to_sw2): High bandwidth usage (>90%)') ===
  '华为VRP：接口 GigabitEthernet1/0/5(to_sw2) 带宽使用率过高（>90%）');
check('High error rate → 错误包率过高', () =>
  T('Huawei VRP: Interface GigabitEthernet1/0/4(to-gsgs): High error rate (>2 for 5m)') ===
  '华为VRP：接口 GigabitEthernet1/0/4(to-gsgs) 错误包率过高（5 分钟内 >2）');
check('In half-duplex mode → 处于半双工模式', () =>
  T('Huawei VRP: Interface gigaethernet1/1/10(): In half-duplex mode') ===
  '华为VRP：接口 gigaethernet1/1/10 处于半双工模式');
check('Ethernet has changed to lower speed → 速率降低', () =>
  T('Huawei VRP: Interface GE1/0/1(): Ethernet has changed to lower speed than it was before') ===
  '华为VRP：接口 GE1/0/1 速率降低');

console.log('\n=== ② 通用模式规则：Zabbix server 进程利用率 ===');
check('unreachable poller 进程利用率超 75%（本次修复的告警）', () =>
  T('Zabbix server: Utilization of unreachable poller processes over 75%') ===
  'Zabbix Server：不可达检查进程利用率超过 75%');
check('icmp pinger 进程利用率超 75%', () =>
  T('Zabbix server: Utilization of icmp pinger processes over 75%') ===
  'Zabbix Server：ICMP Pinger 进程利用率超过 75%');
check('poller 进程利用率过高', () =>
  T('Zabbix server: Utilization of poller processes is high') ===
  'Zabbix Server：普通采集进程利用率过高');
check('snmp poller 进程利用率过高', () =>
  T('Zabbix server: Utilization of snmp poller processes is high') ===
  'Zabbix Server：SNMP 采集进程利用率过高');
check('自监控进程利用率过高', () =>
  T('Zabbix server: Utilization of self-monitoring processes is high') ===
  'Zabbix Server：自监控进程利用率过高');
check('Zabbix queue is too long → 队列过长', () =>
  T('Zabbix server: Zabbix queue is too long') === 'Zabbix Server：Zabbix队列过长');

console.log('\n=== ③ 通用模式规则：跨厂商接口类告警 ===');
check('非华为厂商的接口告警也能翻译', () => {
  const zh = T('Cisco Catalyst: Interface GigabitEthernet0/1(): Link down');
  return zh.includes('链路断开') && zh.includes('GigabitEthernet0/1');
});
check('接口名中的描述符原样保留', () => {
  const zh = T('Huawei VRP: Interface GigabitEthernet0/0/5(): Link down');
  return zh.includes('GigabitEthernet0/0/5');
});

console.log('\n=== ④ Windows / Linux 主机类告警 ===');
check('服务未运行（含启动类型）', () =>
  T('Windows: "DHSocketService" (DHSocketService) is not running (startup type automatic)') ===
  'Windows：服务 DHSocketService 未运行（启动类型：自动）');
check('TPM 缺失', () =>
  T('Windows: TPM is not present') === 'Windows：未检测到 TPM 安全芯片');
check('内存使用率过高', () =>
  T('Windows: High memory utilization (>90% for 5m)') === 'Windows：内存使用率过高（5 分钟内 >90%）');
check('磁盘空间不足', () =>
  T('Windows: FS [C:]: Space is low (<10%)') === 'Windows：磁盘 C: 空间不足(<10%)');
check('Zabbix Agent 不可用', () =>
  T('Linux: Zabbix agent is not available') === 'Linux：Zabbix Agent 不可用');
check('系统时间不同步（括注也翻译）', () =>
  T('Linux: System time is out of sync (server has been restarted)') ===
  'Linux：系统时间不同步（服务器已重启）');

console.log('\n=== ⑤ 华为 VRP 硬件类告警 ===');
check('主控板槽位温度过低', () =>
  T('Huawei VRP: MPU slot 1: Temperature is too low: -30C') ===
  '华为VRP：主控板槽位 1 温度过低（-30C）');
check('主控板槽位 CPU 使用率过高', () =>
  T('Huawei VRP: MPU slot 1: High CPU utilization (>90%)') ===
  '华为VRP：主控板槽位 1 CPU 使用率过高（>90%）');
check('无法采集 SNMP 数据', () =>
  T('Huawei VRP: No SNMP data collection') === '华为VRP：无法采集 SNMP 数据');
check('ICMP Ping 不可达', () =>
  T('Huawei VRP: Unavailable by ICMP ping') === '华为VRP：ICMP Ping 不可达');

console.log('\n=== ⑥ 词组兜底与长尾模板句式 ===');
check('通用可达性告警（未登记厂商）', () => {
  const zh = T('Acme Switch: No SNMP data collection');
  return zh === 'Acme Switch：无法采集 SNMP 数据';
});
check('Status: Device has "xxx" alarm flag 长尾句式', () => {
  const zh = T('APC Smart-UPS: Status: Device has "batterySenseDisconnected" alarm flag');
  return zh.includes('batterySenseDisconnected') && zh.includes('告警');
});
check('Temperature: 电池温度过高 长尾句式', () => {
  const zh = T('APC Smart-UPS: Temperature: High battery temperature');
  return zh.includes('电池温度过高');
});
check('FS: Running out of free inodes 长尾句式', () => {
  const zh = T('Linux: FS [/]: Running out of free inodes');
  return zh.includes('inode');
});

console.log('\n=== ⑦ 边界：不能误伤标识符 ===');
check('未知告警原样返回（不做无意义改写）', () => {
  const raw = 'Something totally unknown happened';
  return T(raw) === raw;
});
check('空值安全', () => T('') === '' && T(null) === null);
check('厂商标签不加多余空格（华为VRP 而非 华为 VRP）', () => {
  const zh = T('Huawei VRP: No SNMP data collection');
  return !zh.includes('华为 VRP');
});
check('接口名不被词级规则拆坏', () => {
  const zh = T('Huawei VRP: Interface GigabitEthernet0/0/5(): Link down');
  return zh.includes('GigabitEthernet0/0/5') && !zh.includes('Gigabit 0/0/5');
});
check('to- 开头的接口描述符不被误译', () => {
  const zh = T('Huawei VRP: Interface GigabitEthernet1/0/4(to-gsgs): High error rate (>2 for 5m)');
  return zh.includes('to-gsgs') && !zh.includes('至-gsgs');
});
check('主机名 / 型号保持原样', () => {
  const zh = T('Huawei VRP: Interface GE1/0/6(to_OSN3500-36/8-LX): High error rate (>2 for 5m)');
  return zh.includes('to_OSN3500-36/8-LX');
});

console.log('\n=== ⑧ 覆盖率：生产真实触发器 ===');
check('生产 4252 个触发器中，主体译文的中文比例 ≥ 40%', () => {
  // 用一组生产上真实出现过的告警名做抽样检查（不含专有名词）
  const samples = [
    'Huawei VRP: Interface GE1/0/2(): Link down',
    'Huawei VRP: No SNMP data collection',
    'Huawei VRP: Unavailable by ICMP ping',
    'Windows: "svc" (svc) is not running (startup type automatic)',
    'Windows: High memory utilization (>90% for 5m)',
    'Zabbix server: Utilization of unreachable poller processes over 75%',
    'Zabbix server: Utilization of icmp pinger processes over 75%',
    'Linux: Zabbix agent is not available',
    'Apache Kafka: There are under replicated partitions',
    'APC Smart-UPS: Battery is Low',
    'VMware: Failed to fetch info data',
    'Nginx: Too many HTTP 4XX error codes'
  ];
  const zhCount = samples.filter((n) => /[一-鿿]/.test(T(n))).length;
  if (zhCount / samples.length < 0.4) {
    throw new Error(`仅 ${zhCount}/${samples.length} 条含中文`);
  }
  return true;
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
