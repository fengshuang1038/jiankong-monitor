'use strict';
/**
 * 接口流量曲线与带宽占比的回归测试。
 *
 * 覆盖：
 *   - 接口抽取补充分方向带宽占比（inUtilization / outUtilization）与流量监控项 ID
 *   - 双工「未知」语义（设备上报 3=unknown 时不臆测为全双工）
 *   - 历史数据合并 / 分桶降采样 / 统计汇总
 *   - fetchInterfaceHistory 的取数流程（item.get → history.get / trend.get）与参数校验
 *
 * 运行：node test/interface-history.test.js
 */

const path = require('path');
const hd = require('../lib/host-detail');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言为 false');
    pass++;
    console.log('  ✓ ' + name);
  } catch (err) {
    fail++;
    console.log('  ✗ ' + name + ' → ' + err.message);
  }
}

function item(key, lastvalue, extra) {
  return Object.assign({
    key_: key,
    name: '',
    lastvalue,
    units: '',
    lastclock: 1796777000,
    itemid: 0,
    type: 20
  }, extra || {});
}

/* ------------------------------------------------------------------ */
/* 抽取：带宽占比 / 监控项 ID / 双工语义                               */
/* ------------------------------------------------------------------ */

const items = [
  item('net.if.in[ifHCInOctets.38]', 250000000, {
    itemid: 101, name: 'Interface GigabitEthernet0/0/33(to-core): Bits received', units: 'bps'
  }),
  item('net.if.out[ifHCOutOctets.38]', 750000000, {
    itemid: 102, name: 'Interface GigabitEthernet0/0/33(to-core): Bits sent', units: 'bps'
  }),
  item('net.if.speed[ifHighSpeed.38]', 1000000000, {
    itemid: 103, name: 'Interface GigabitEthernet0/0/33(to-core): Speed', units: 'bps'
  }),
  item('net.if.status[ifOperStatus.38]', 1, {
    itemid: 104, name: 'Interface GigabitEthernet0/0/33(to-core): Operational status'
  }),
  item('net.if.duplex[dot3StatsDuplexStatus.38]', 3, {
    itemid: 105, name: 'Interface GigabitEthernet0/0/33(to-core): Duplex status'
  })
];

check('分方向带宽占比按链路速率计算', () => {
  const i = hd.extractInterfaces(items)[0];
  return i.inUtilization === 25 && i.outUtilization === 75 && i.utilization === 75;
});
check('接口记录流量监控项 ID，供历史曲线复用', () => {
  const i = hd.extractInterfaces(items)[0];
  return i.inItemId === '101' && i.outItemId === '102';
});
check('设备上报 3=unknown 时双工显示未知且标记为未知', () => {
  const i = hd.extractInterfaces(items)[0];
  return i.duplexLabel === '未知' && i.duplexKnown === false;
});
check('上报 2 时是全双工，1 时是半双工', () => {
  const full = hd.extractInterfaces([
    item('net.if.duplex[dot3StatsDuplexStatus.1]', 2, { name: 'Interface GE0/0/1(): Duplex status' })
  ])[0];
  const half = hd.extractInterfaces([
    item('net.if.duplex[dot3StatsDuplexStatus.2]', 1, { name: 'Interface GE0/0/2(): Duplex status' })
  ])[0];
  return full.duplexLabel === '全双工' && full.duplexKnown === true
    && half.duplexLabel === '半双工' && half.duplexKnown === true;
});
check('没有速率时占比为 null（不显示 0%）', () => {
  const i = hd.extractInterfaces([
    item('net.if.in[ifHCInOctets.1]', 123456, { itemid: 1, name: 'Interface GE0/0/1(): Bits received', units: 'bps' })
  ])[0];
  return i.inUtilization === null && i.utilization === null;
});

/* ------------------------------------------------------------------ */
/* 合并 / 降采样 / 统计                                                */
/* ------------------------------------------------------------------ */

check('mergeRaw 按最近时间对齐两个方向', () => {
  const pts = hd.mergeRaw(
    [{ t: 1000, v: 10 }, { t: 1180, v: 20 }],
    [{ t: 1001, v: 5 }, { t: 1181, v: 8 }],
    120
  );
  return pts.length === 2 && pts[0].in === 10 && pts[0].out === 5 && pts[1].out === 8;
});
check('mergeRaw 一侧为空时另一侧照常输出', () => {
  const pts = hd.mergeRaw([], [{ t: 1000, v: 7 }], 120);
  return pts.length === 1 && pts[0].in === null && pts[0].out === 7;
});
check('mergeBuckets 按时间桶对齐并保留缺失方向为 null', () => {
  const a = hd.bucketize([{ t: 1010, v: 10 }, { t: 1020, v: 20 }], 1000, 1100, 2);
  const b = hd.bucketize([{ t: 1060, v: 30 }], 1000, 1100, 2);
  const pts = hd.mergeBuckets(a, b);
  return pts.length === 2 && pts[0].in === 15 && pts[0].out === null && pts[1].out === 30;
});
check('downsampleMerged 把 480 个点压到 144 个桶以内', () => {
  const pts = [];
  for (let i = 0; i < 480; i++) pts.push({ t: 1000 + i * 180, in: i, out: i * 2 });
  const out = hd.downsampleMerged(pts, 1000, 1000 + 480 * 180, 144);
  return out.length <= 144 && out[0].in === 1.5;
});
check('summarizeSeries 给出当前 / 峰值 / 平均 / 峰值占比', () => {
  const s = hd.summarizeSeries([
    { t: 1, in: 100, out: 50 },
    { t: 2, in: 300, out: 100 },
    { t: 3, in: null, out: 200 }
  ], 1000);
  return s.inNow === 300 && s.outNow === 200 && s.inMax === 300 && s.inAvg === 200
    && s.inUtilMax === 30 && s.outUtilMax === 20;
});

/* ------------------------------------------------------------------ */
/* fetchInterfaceHistory（替换 zabbix 模块为桩）                       */
/* ------------------------------------------------------------------ */

const zabbixPath = require.resolve('../lib/zabbix.js');
const calls = [];
const stub = {
  loadConfig() { return { cacheTtl: 0 }; },
  async call(method, params) {
    calls.push({ method, params });
    if (method === 'item.get') {
      return [
        { itemid: '201', key_: 'net.if.in[ifHCInOctets.5]', name: 'Interface GigabitEthernet0/0/5(to-core): Bits received', value_type: 3, lastvalue: '0', units: 'bps' },
        { itemid: '202', key_: 'net.if.out[ifHCOutOctets.5]', name: 'Interface GigabitEthernet0/0/5(to-core): Bits sent', value_type: 3, lastvalue: '0', units: 'bps' },
        { itemid: '203', key_: 'net.if.speed[ifHighSpeed.5]', name: 'Interface GigabitEthernet0/0/5(to-core): Speed', value_type: 3, lastvalue: '1000000000', units: 'bps' }
      ];
    }
    if (method === 'history.get') {
      const isIn = params.itemids[0] === '201';
      return isIn
        ? [{ clock: '1000', value: '100000000' }, { clock: '1180', value: '200000000' }]
        : [{ clock: '1001', value: '50000000' }, { clock: '1181', value: '90000000' }];
    }
    if (method === 'trend.get') {
      return [{ clock: '1000', value_avg: '150000000' }];
    }
    return [];
  }
};
require.cache[zabbixPath] = { id: zabbixPath, filename: zabbixPath, loaded: true, exports: stub };

async function runAsync() {
  console.log('\n=== fetchInterfaceHistory ===');
  const checkAsync = async (name, fn) => {
    try {
      const r = await fn();
      if (r === false) throw new Error('断言为 false');
      pass++;
      console.log('  ✓ ' + name);
    } catch (err) {
      fail++;
      console.log('  ✗ ' + name + ' → ' + err.message);
    }
  };
  hd.clearCache();
  calls.length = 0;
  const res = await hd.fetchInterfaceHistory('10809', 'GigabitEthernet0/0/5', '1h');
  await checkAsync('返回接口名、范围、速率与点列', () => res.name === 'GigabitEthernet0/0/5'
    && res.range === '1h' && res.speedBps === 1000000000
    && res.points.length === 2
    && res.points[0].in === 100000000 && res.points[0].out === 50000000);
  await checkAsync('统计当前值与峰值带宽占比', () => res.stats.inNow === 200000000
    && res.stats.outNow === 90000000
    && res.stats.inUtilMax === 20);
  await checkAsync('按名称匹配监控项并取历史数据', () => calls.some((c) => c.method === 'history.get')
    && calls.filter((c) => c.method === 'history.get').every((c) => c.params.history === 3));

  calls.length = 0;
  const trendRes = await hd.fetchInterfaceHistory('10809', 'GigabitEthernet0/0/5', '30d');
  await checkAsync('30d 走 trend.get 的小时趋势', () => trendRes.source === 'trend'
    && trendRes.points.length === 1 && trendRes.points[0].in === 150000000
    && calls.some((c) => c.method === 'trend.get'));

  let badRange = '';
  try { await hd.fetchInterfaceHistory('10809', 'GigabitEthernet0/0/5', '99d'); } catch (e) { badRange = e.message; }
  await checkAsync('非法时间范围报输入错误', () => /未知的时间范围/.test(badRange));

  let badName = '';
  try { await hd.fetchInterfaceHistory('10809', 'NotExist0/0/1', '24h'); } catch (e) { badName = e.message; }
  await checkAsync('不存在的接口给出明确错误', () => /没有可查询的流量监控项/.test(badName));

  let badId = '';
  try { await hd.fetchInterfaceHistory('abc', 'x', '24h'); } catch (e) { badId = e.message; }
  await checkAsync('非法 hostid 被拒绝', () => /hostid/.test(badId));

  console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) process.exit(1);
}

runAsync().catch((e) => { console.error(e); process.exit(1); });
