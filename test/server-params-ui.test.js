'use strict';
/**
 * 「设置 → Zabbix 参数 → 服务端参数」的专项测试。
 *
 * 覆盖本轮优化的四个要点：
 *   1. 分组按用途重组（不再按配置文件划分），参数全集保持不变
 *   2. 纯秒数参数（Timeout / UnreachablePeriod…）的格式校验 —— 这是真实踩过的坑：
 *      写成 `Timeout=10s` 会让 zabbix-server 启动失败
 *   3. 输入控件按类型区分（数字 / 数字+单位 / 下拉）
 *   4. 当前值 / 生效值 / 默认值 三种来源在界面上区分清楚
 *
 * 运行：node test/server-params-ui.test.js
 */

const path = require('path');
const Module = require('module');

const serverConfPath = path.join(__dirname, '..', 'lib', 'server-conf.js');

// lib/server-conf.js 顶层会读配置文件，替换 fs 让它拿到一个最小可用配置
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename === serverConfPath && request === 'fs') {
    const files = {
      'zabbix_server_forks.conf': 'StartPollers=${ZBX_STARTPOLLERS}\nStartPingers=4\nStartPollersUnreachable=4\n',
      'zabbix_server_timeouts.conf': 'Timeout=10\nUnreachablePeriod=300\n'
    };
    return {
      readFileSync(p) {
        const name = String(p).split('/').pop();
        if (files[name] != null) return files[name];
        if (String(p).includes('.jiankong-pending.json')) throw new Error('not found');
        throw new Error('not found');
      },
      writeFileSync() {},
      existsSync(p) {
        const path = String(p);
        const name = path.split('/').pop();
        // CONF_DIR（目录）本身要存在，否则 confAvailable() 会返回 false
        if (name === 'etc' || path.endsWith('/etc/zabbix')) return true;
        if (path.includes('.jiankong-pending.json')) return false;
        return files[name] != null;
      },
      unlinkSync() {}
    };
  }
  return originalLoad.apply(this, arguments);
};

const serverConf = require(serverConfPath);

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

console.log('\n=== ① 分组按用途重组 ===');
check('分组按用途划分而非按配置文件', () => {
  const ids = serverConf.PARAM_GROUPS.map((g) => g.id);
  const expected = ['collect', 'reachability', 'timeout', 'internal', 'cache', 'housekeeping', 'logging'];
  if (ids.join(',') !== expected.join(',')) throw new Error('分组顺序/内容变了：' + ids.join(','));
  return true;
});
check('每个分组都有标题与说明', () => {
  for (const g of serverConf.PARAM_GROUPS) {
    if (!g.title || !g.desc) throw new Error(`${g.id} 缺 title/desc`);
  }
  return true;
});
check('分组 id 唯一', () => {
  const ids = serverConf.PARAM_GROUPS.map((g) => g.id);
  if (new Set(ids).size !== ids.length) throw new Error('有重复 id');
  return true;
});
check('参数全集覆盖所有 Start* 进程数与关键超时项', () => {
  const keys = serverConf.ALL_PARAMS.map((p) => p.key);
  const must = [
    'StartPollers', 'StartSNMPPollers', 'StartAgentPollers', 'StartPingers',
    'StartPollersUnreachable', 'StartPreprocessors', 'StartTrappers', 'StartHistoryPollers',
    'StartDBSyncers', 'StartAlerters', 'StartEscalators', 'StartTimers', 'StartDiscoverers',
    'StartLLDProcessors', 'StartODBCPollers', 'StartHTTPPollers', 'StartJavaPollers',
    'StartVMwareCollectors', 'StartBrowserPollers', 'StartSNMPTrapper', 'StartReportWriters',
    'StartConnectors', 'StartTelemetryQueryPollers', 'StartIPMIPollers',
    'StartHTTPAgentPollers',
    'Timeout', 'TrapperTimeout', 'UnreachablePeriod', 'UnavailableDelay', 'UnreachableDelay',
    'CacheSize', 'CacheUpdateFrequency', 'HistoryCacheSize', 'HistoryIndexCacheSize',
    'TrendCacheSize', 'TrendFunctionCacheSize', 'ValueCacheSize',
    'HousekeepingFrequency', 'MaxHousekeeperDelete', 'ProblemHousekeepingFrequency',
    'LogType', 'DebugLevel', 'LogSlowQueries'
  ];
  const missing = must.filter((k) => !keys.includes(k));
  if (missing.length) throw new Error('缺少参数：' + missing.join(','));
  return true;
});
check('每个参数都有中文标题与说明（hint）', () => {
  for (const p of serverConf.ALL_PARAMS) {
    if (!p.title) throw new Error(`${p.key} 缺 title`);
    if (!p.hint) throw new Error(`${p.key} 缺 hint`);
  }
  return true;
});
check('「可达性判定」组收录了本次排障的关键参数', () => {
  const g = serverConf.PARAM_GROUPS.find((x) => x.id === 'reachability');
  const keys = g.params.map((p) => p.key);
  for (const k of ['StartPollersUnreachable', 'StartPingers', 'UnreachablePeriod', 'UnreachableDelay', 'UnavailableDelay']) {
    if (!keys.includes(k)) throw new Error('缺 ' + k);
  }
  return true;
});

console.log('\n=== ② 纯秒数参数：格式校验（真实踩坑）===');
check('Timeout 标记为 plainSeconds', () =>
  serverConf.PARAM_MAP.get('Timeout').plainSeconds === true);
check('UnreachablePeriod / UnreachableDelay / UnavailableDelay 标记为 plainSeconds', () => {
  for (const k of ['UnreachablePeriod', 'UnreachableDelay', 'UnavailableDelay']) {
    if (!serverConf.PARAM_MAP.get(k).plainSeconds) throw new Error(k + ' 未标记');
  }
  return true;
});
check('Timeout 接受纯秒数 "10" → "10"', () =>
  serverConf.normalizeParam('Timeout', '10').value === '10');
check('Timeout 拒绝 "10s" 并给出中文提示', () => {
  try {
    serverConf.normalizeParam('Timeout', '10s');
  } catch (err) {
    if (!/纯秒数/.test(err.message)) throw new Error('提示不明确：' + err.message);
    return true;
  }
  throw new Error('未拦截带单位的值');
});
check('Timeout 拒绝 "5m"', () => {
  try {
    serverConf.normalizeParam('Timeout', '5m');
  } catch (err) { return /纯秒数/.test(err.message); }
  throw new Error('未拦截');
});
check('Timeout 拒绝小数 "1.5"', () => {
  try {
    serverConf.normalizeParam('Timeout', '1.5');
  } catch (err) { return /整数/.test(err.message); }
  throw new Error('未拦截');
});
check('Timeout 越界时报出范围', () => {
  try {
    serverConf.normalizeParam('Timeout', '99');
  } catch (err) {
    if (!/1 到 30/.test(err.message)) throw new Error('提示不明确：' + err.message);
    return true;
  }
  throw new Error('未拦截越界');
});
check('UnreachablePeriod 接受 300（秒）', () =>
  serverConf.normalizeParam('UnreachablePeriod', '300').value === '300');
check('UnreachablePeriod 拒绝 "5m"', () => {
  try {
    serverConf.normalizeParam('UnreachablePeriod', '5m');
  } catch (err) { return /纯秒数/.test(err.message); }
  throw new Error('未拦截');
});
check('进程数参数仍按整数处理（不误判成纯秒数）', () => {
  const p = serverConf.PARAM_MAP.get('StartPollers');
  if (p.plainSeconds) throw new Error('StartPollers 不该是 plainSeconds');
  if (serverConf.normalizeParam('StartPollers', '8').value !== '8') throw new Error('整数写入失败');
  return true;
});
check('容量参数仍接受 128M / 2G', () => {
  if (serverConf.normalizeParam('CacheSize', '256M').value !== '256M') throw new Error('256M 失败');
  if (serverConf.normalizeParam('CacheSize', '2G').value !== '2G') throw new Error('2G 失败');
  return true;
});
check('枚举参数校验有效值', () => {
  if (serverConf.normalizeParam('LogType', 'file').value !== 'file') throw new Error('file 失败');
  try {
    serverConf.normalizeParam('LogType', '不存在的值');
  } catch (err) { return /只能是/.test(err.message); }
  throw new Error('未拦截非法枚举值');
});

console.log('\n=== ③ listServerParams 输出的元数据 ===');
check('返回 plainSeconds / unit 供前端用', () => {
  const list = serverConf.listServerParams({ ZBX_STARTPOLLERS: '5' });
  const timeout = list.groups.flatMap((g) => g.params).find((p) => p.key === 'Timeout');
  if (!timeout.plainSeconds) throw new Error('plainSeconds 未透出');
  if (timeout.unit !== 's') throw new Error('unit 未透出');
  return true;
});
check('能读出配置文件里的字面值作为「当前值」', () => {
  const list = serverConf.listServerParams({});
  const all = list.groups.flatMap((g) => g.params);
  const pingers = all.find((p) => p.key === 'StartPingers');
  const timeout = all.find((p) => p.key === 'Timeout');
  if (pingers.current !== '4') throw new Error('StartPingers current=' + pingers.current);
  if (timeout.current !== '10') throw new Error('Timeout current=' + timeout.current);
  return true;
});
check('占位符参数能算出生效值', () => {
  const list = serverConf.listServerParams({ ZBX_STARTPOLLERS: '7' });
  const pollers = list.groups.flatMap((g) => g.params).find((p) => p.key === 'StartPollers');
  if (pollers.effective !== '7') throw new Error('effective=' + pollers.effective);
  return true;
});
check('分组信息完整透出（id/title/desc/params）', () => {
  const list = serverConf.listServerParams({});
  for (const g of list.groups) {
    if (!g.id || !g.title || !g.desc || !Array.isArray(g.params)) throw new Error(`${g.id} 结构不全`);
  }
  return true;
});

console.log('\n=== ④ 兼容性：原有对外接口不变 ===');
check('module.exports 保留原有导出项', () => {
  const need = ['PARAM_GROUPS', 'ALL_PARAMS', 'normalizeParam', 'parseSize', 'formatSize',
    'parseDuration', 'formatDuration', 'confAvailable', 'listServerParams',
    'updateServerParams', 'resetServerParam', 'readPending', 'markApplied', 'CONF_DIR'];
  for (const k of need) {
    if (serverConf[k] === undefined) throw new Error('缺导出：' + k);
  }
  return true;
});
check('normalizeParam 对非 plainSeconds 的 duration 仍支持单位后缀', () => {
  // 语义等价、但不带 plainSeconds 标记的参数（用 TrapperTimeout 走 duration 分支已改纯秒数，
  // 这里改用 parseDuration/formatDuration 直接验证底层能力未丢）
  if (serverConf.parseDuration('5m') !== 300) throw new Error('parseDuration 失效');
  if (serverConf.formatDuration(300) !== '5m') throw new Error('formatDuration 失效');
  return true;
});
check('plainSeconds 参数是「更严格」而非「换语义」：同样秒数被接受', () => {
  if (serverConf.normalizeParam('Timeout', '10').value !== '10') throw new Error('纯秒数写入失败');
  return true;
});
check('未知参数仍抛出中文错误', () => {
  try {
    serverConf.normalizeParam('NotAParam', '1');
  } catch (err) { return /未知的 Zabbix Server 参数/.test(err.message); }
  throw new Error('未拦截');
});

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
