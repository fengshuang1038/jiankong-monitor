'use strict';
/**
 * 设备更新（host.update）接口构造的回归测试。
 *
 * 覆盖一个真实踩过的坑：
 *   Zabbix 的 host.update 对 interfaces 的语义是「整体替换」——
 *   传入列表里没有的现有接口会被删除，而删除被监控项引用的接口会直接报错：
 *     Invalid params.：Interface is linked to item "ICMP loss" on "中心汇聚交换机".
 *   旧实现只传了一个不带 interfaceid 的接口，等于「删旧建新」，于是所有
 *   引用该接口的监控项（icmpping / icmppingloss / SNMP 项 …）全部踩雷。
 *
 * 这里 mock 掉 fetch，断言发往 Zabbix 的 host.update 参数形状。
 *
 * 运行：node test/host-update.test.js
 */

const path = require('path');
const Module = require('module');

const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

// lib/zabbix.js 顶层会读配置文件，替换 fs 让它拿到一个最小可用配置
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename === zabbixPath && request === 'fs') {
    return {
      readFileSync() {
        return JSON.stringify({ zabbixUrl: 'http://x/api_jsonrpc.php', token: 'tok', cacheTtl: 0 });
      },
      existsSync() { return true; }
    };
  }
  return originalLoad.apply(this, arguments);
};

const zabbix = require('../lib/zabbix');
Module._load = originalLoad;

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || '值不相等'}\n      期望: ${b}\n      实际: ${a}`);
}

/**
 * mock fetch，收集发往 Zabbix 的调用，并按 method 返回预置结果。
 *
 * @param {Array} hostInterfaces 主机现有接口
 * @param {Array} items          该主机的监控项（决定哪些接口「仍被引用」）
 */
function mockApi(hostInterfaces, items) {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    let body = {};
    try { body = JSON.parse(opts.body); } catch (e) { /* index.php 之类 */ }
    calls.push({ method: body.method, params: body.params, url: String(url) });
    let result = null;
    if (body.method === 'apiinfo.version') result = '8.0.0';
    else if (body.method === 'host.get') {
      result = [{ hostid: '10884', interfaces: hostInterfaces }];
    } else if (body.method === 'item.get') {
      result = items || [];
    } else if (body.method === 'host.update') {
      result = { hostid: '10884' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: '2.0', result, id: body.id })
    };
  };
  return {
    calls,
    restore() { global.fetch = originalFetch; },
    updateCall() {
      return calls.find((c) => c.method === 'host.update') || null;
    }
  };
}

const SNMP_IFACE = {
  interfaceid: '145', type: 2, main: 1, useip: 1,
  ip: '171.12.200.254', dns: '', port: '161',
  details: { version: '2', bulk: '0', community: '{$SNMP_COMMUNITY}', max_repetitions: '10', retries: '5' }
};
const AGENT_IFACE = {
  interfaceid: '146', type: 1, main: 1, useip: 1,
  ip: '10.0.0.9', dns: '', port: '10050', details: {}
};
const IPMI_IFACE = {
  interfaceid: '160', type: 3, main: 1, useip: 1,
  ip: '171.12.200.82', dns: '', port: '623', details: {}
};
/** 监控项引用了 SNMP 接口 145 */
const ITEM_REF_SNMP = [{ itemid: '1', interfaceid: '145' }];
/** 监控项没绑定任何接口（agent 被动检查等） */
const ITEM_REF_NONE = [{ itemid: '2', interfaceid: '0' }];

(async () => {
  console.log('设备更新 host.update 接口构造测试');

  // ---- 1. SNMP 主机：必须带 interfaceid 原地更新，且保留完整 details ----
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: '中心汇聚交换机', ip: '171.12.200.254',
        mode: 'snmp', port: '161', type: 'network'
      });
      const call = api.updateCall();
      check('SNMP 主机更新调用了 host.update', () => assert(call, '未调用 host.update'));
      check('interfaces 只有 1 个（未凭空新增）', () => {
        eq(call.params.interfaces.length, 1, '接口数量不符');
      });
      check('interface 带上 interfaceid（原地更新而非删旧建新）', () => {
        eq(call.params.interfaces[0].interfaceid, '145', 'interfaceid 缺失');
      });
      check('interface type 保持 SNMP(2)，未被改写', () => {
        eq(call.params.interfaces[0].type, 2, '接口类型被改');
      });
      check('SNMP details 完整保留（含团体名）', () => {
        const d = call.params.interfaces[0].details;
        assert(d && d.community === '{$SNMP_COMMUNITY}', '团体名丢失');
        assert(d.version !== undefined, 'version 丢失');
        assert(d.bulk !== undefined && d.retries !== undefined, 'v2 参数被清空');
      });
      check('IP 写入新值', () => {
        eq(call.params.interfaces[0].ip, '171.12.200.254', 'IP 未写入');
      });
    } finally { api.restore(); }
  }

  // ---- 2. 多接口主机：仍被引用的接口必须带回 ----
  {
    const api = mockApi([AGENT_IFACE, SNMP_IFACE], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: '中心汇聚交换机', ip: '10.0.0.9',
        mode: 'agent', port: '10050', type: 'network'
      });
      const call = api.updateCall();
      check('多接口主机：SNMP 接口仍被引用 → 保留', () => {
        const snmp = call.params.interfaces.find((i) => i.interfaceid === '145');
        assert(snmp, 'SNMP 接口被漏掉 → Zabbix 会删除它 → 监控项报错');
        eq(snmp.type, 2, 'SNMP 接口类型被改');
      });
      check('多接口主机：每个接口都带 interfaceid', () => {
        for (const i of call.params.interfaces) assert(i.interfaceid, '存在缺 interfaceid 的接口');
      });
      check('多接口主机：agent 接口 details 仍带上（不清空）', () => {
        const agent = call.params.interfaces.find((i) => i.interfaceid === '146');
        assert(agent.details !== undefined, 'agent 接口缺 details');
      });
    } finally { api.restore(); }
  }

  // ---- 3. 切换采集方式：旧接口若仍被引用则保留，并新增目标类型接口 ----
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: '中心汇聚交换机', ip: '10.0.0.9',
        mode: 'agent', port: '10050', type: 'network'
      });
      const call = api.updateCall();
      check('切换采集方式：仍被引用的原 SNMP 接口保留', () => {
        const snmp = call.params.interfaces.find((i) => i.interfaceid === '145');
        assert(snmp, '原接口丢失');
        eq(snmp.type, 2, '原接口 type 被改（Zabbix 会拒绝）');
      });
      check('切换采集方式：新增一个 agent 类型接口', () => {
        const agent = call.params.interfaces.find((i) => i.type === 1);
        assert(agent, '未新增 agent 接口');
        assert(!agent.interfaceid, '新增接口不应带 interfaceid');
      });
      check('切换采集方式：两种类型各有且仅有一个 main 接口', () => {
        const mains = { 1: 0, 2: 0 };
        for (const i of call.params.interfaces) if (i.main === 1) mains[i.type]++;
        eq(mains[1], 1, 'agent 类型 main 接口数量不对');
        eq(mains[2], 1, 'SNMP 类型 main 接口数量不对');
      });
    } finally { api.restore(); }
  }

  // ---- 4. 「以实际为准」：旧接口没人引用了就该删掉 ----
  {
    const api = mockApi([SNMP_IFACE, AGENT_IFACE], ITEM_REF_NONE);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: '中心汇聚交换机', ip: '10.0.0.9',
        mode: 'agent', port: '10050', type: 'network'
      });
      const call = api.updateCall();
      check('旧接口无人引用 → 被删除（实际状态与选择一致）', () => {
        const snmp = call.params.interfaces.find((i) => i.interfaceid === '145');
        assert(!snmp, '无人引用的旧 SNMP 接口仍被保留');
      });
      check('目标类型接口原地更新，未被删', () => {
        const agent = call.params.interfaces.find((i) => i.interfaceid === '146');
        assert(agent, '目标 agent 接口丢失');
        eq(agent.ip, '10.0.0.9', '目标接口 IP 未更新');
        eq(agent.main, 1, '目标接口未成为 main');
      });
      check('删除后只剩目标类型的接口', () => {
        eq(call.params.interfaces.length, 1, '接口数量不对');
      });
    } finally { api.restore(); }
  }

  // ---- 5. IPMI 设备：按实际采集方式处理，能改 IP，不造假 agent 接口 ----
  {
    const api = mockApi([IPMI_IFACE], ITEM_REF_NONE);
    try {
      await zabbix.updateHost({
        hostid: '10861', name: '超融合服务器1', ip: '171.12.200.82',
        mode: 'ipmi', port: '623', type: 'host'
      });
      const call = api.updateCall();
      check('IPMI 设备：接口数量不变（不新增假 agent 接口）', () => {
        eq(call.params.interfaces.length, 1, '接口数量变了');
      });
      check('IPMI 设备：接口 type 保持 3', () => {
        eq(call.params.interfaces[0].type, 3, 'IPMI 接口类型被改');
      });
      check('IPMI 设备：interfaceid 保持（原地更新）', () => {
        eq(call.params.interfaces[0].interfaceid, '160', 'interfaceid 丢失');
      });
      check('IPMI 设备：IP 可按实际修改', () => {
        eq(call.params.interfaces[0].ip, '171.12.200.82', 'IP 未写入');
      });
      check('IPMI 设备：端口保持实际值 623', () => {
        eq(call.params.interfaces[0].port, '623', '端口不对');
      });
    } finally { api.restore(); }
  }

  // ---- 6. IPMI 设备改采集方式为 Agent：新增 agent，IPMI 无人引用则删除 ----
  {
    const api = mockApi([IPMI_IFACE], ITEM_REF_NONE);
    try {
      await zabbix.updateHost({
        hostid: '10861', name: '超融合服务器1', ip: '10.0.0.5',
        mode: 'agent', port: '10050', type: 'host'
      });
      const call = api.updateCall();
      check('IPMI → Agent：无人引用的 IPMI 接口被删除', () => {
        const ipmi = call.params.interfaces.find((i) => i.interfaceid === '160');
        assert(!ipmi, '旧 IPMI 接口未删除');
      });
      check('IPMI → Agent：新增 agent 接口', () => {
        const agent = call.params.interfaces.find((i) => i.type === 1);
        assert(agent, '未新增 agent 接口');
        eq(agent.ip, '10.0.0.5', '新接口 IP 不对');
      });
    } finally { api.restore(); }
  }

  // ---- 7. SNMP 凭据合并：用户没填就沿用，填了就更新 ----
  {
    const api = mockApi([{ ...SNMP_IFACE, details: { version: '2', bulk: '1', community: 'realCommunity', max_repetitions: '10', retries: '5' } }], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: 'x', ip: '171.12.200.254',
        mode: 'snmp', port: '161', snmpVersion: '2', community: ''
      });
      const call = api.updateCall();
      check('SNMP 凭据未填 → 沿用原团体名（不被冲成宏）', () => {
        eq(call.params.interfaces[0].details.community, 'realCommunity', '团体名被覆盖');
      });
    } finally { api.restore(); }
  }
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: 'x', ip: '171.12.200.254',
        mode: 'snmp', port: '161', snmpVersion: '2', community: 'myCommunity'
      });
      const call = api.updateCall();
      check('SNMP 团体名填了 → 按输入更新', () => {
        eq(call.params.interfaces[0].details.community, 'myCommunity', '团体名未更新');
      });
    } finally { api.restore(); }
  }

  // ---- 8. 同类型多个接口：只保留一个 main ----
  {
    const api = mockApi([
      { ...SNMP_IFACE, interfaceid: '145', main: 1 },
      { ...SNMP_IFACE, interfaceid: '147', main: 0 }
    ], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: 'x', ip: '171.12.200.254', mode: 'snmp', port: '161'
      });
      const call = api.updateCall();
      check('同类型多接口：SNMP 类型只有一个 main', () => {
        const mains = call.params.interfaces.filter((i) => i.type === 2 && i.main === 1);
        eq(mains.length, 1, 'main 接口数量不对');
      });
      check('同类型多接口：两个接口都在列表里', () => {
        eq(call.params.interfaces.length, 2, '接口数量不符');
      });
    } finally { api.restore(); }
  }

  // ---- 9. 端口与采集方式：以实际为准，不被默认值覆盖 ----
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      await zabbix.updateHost({
        hostid: '10884', name: 'x', ip: '171.12.200.254',
        mode: 'snmp', port: '1161'
      });
      const call = api.updateCall();
      check('自定义端口被保留（不被 161 覆盖）', () => {
        eq(call.params.interfaces[0].port, '1161', '端口被覆盖');
      });
    } finally { api.restore(); }
  }
  {
    const api = mockApi([IPMI_IFACE], ITEM_REF_NONE);
    try {
      await zabbix.updateHost({
        hostid: '10861', name: 'x', ip: '171.12.200.82', mode: 'ipmi', port: ''
      });
      const call = api.updateCall();
      check('端口留空 → 按采集方式取默认（IPMI=623）', () => {
        eq(call.params.interfaces[0].port, '623', '默认端口不对');
      });
    } finally { api.restore(); }
  }

  // ---- 10. 参数校验仍然生效 ----
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      let msg = '';
      try {
        await zabbix.updateHost({ hostid: '10884', name: '', ip: '1.1.1.1', mode: 'snmp' });
      } catch (e) { msg = e.message; }
      check('空名称被拒绝', () => assert(msg.includes('显示名称'), '未校验名称'));
    } finally { api.restore(); }
  }
  {
    const api = mockApi([SNMP_IFACE], ITEM_REF_SNMP);
    try {
      let msg = '';
      try {
        await zabbix.updateHost({ hostid: '10884', name: 'x', ip: '999.1.1.1', mode: 'snmp' });
      } catch (e) { msg = e.message; }
      check('非法 IP 被拒绝', () => assert(msg.includes('IPv4'), '未校验 IP'));
    } finally { api.restore(); }
  }

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) process.exit(1);
})();
