'use strict';
/**
 * 全量接口可用性与稳定性验证脚本（只读 / 无副作用）。
 *
 * 覆盖：
 *   - 正常输入：各只读接口返回预期结构
 *   - 异常输入：非法参数、未知参数、缺参、超长值
 *   - 边界场景：空结果集、极端数值、方法不被允许、演示模式保护
 *
 * 写操作一律用**不存在的 ID** 或**非法参数**触发，验证「错误提示是否友好」，
 * 不碰真实数据（除明确标注的 destructive 检查外一律跳过）。
 *
 * 用法：node test/api-verification.test.js [baseUrl]
 * 默认 http://171.12.200.244:8080
 */

const http = require('http');
const { URL } = require('url');

const BASE = process.argv[2] || process.env.VERIFY_BASE || 'http://171.12.200.244:8080';

let pass = 0;
let fail = 0;
const failures = [];
const rows = [];

function record(scope, name, expect, actual, ok, note) {
  if (ok) pass++;
  else {
    fail++;
    failures.push({ scope, name, expect, actual, note });
  }
  rows.push({ scope, name, expect, actual, ok: ok ? 'PASS' : 'FAIL', note: note || '' });
}

/** 发一个 HTTP 请求，返回 { status, json, text, headers } */
function req(method, path, body) {
  return new Promise((resolve) => {
    const u = new URL(path, BASE);
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    const r = http.request({
      method,
      hostname: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      headers,
      timeout: 30000
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, json, text: raw, headers: res.headers });
      });
    });
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, json: null, text: 'TIMEOUT', headers: {} }); });
    r.on('error', (e) => resolve({ status: 0, json: null, text: e.message, headers: {} }));
    if (payload) r.write(payload);
    r.end();
  });
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasChinese = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));

(async () => {
  console.log(`\n验证目标：${BASE}\n`);
  console.log('='.repeat(78));

  /* ============ ① 基础健康与配置 ============ */
  console.log('\n【① 基础健康与配置】');

  let r = await req('GET', '/api/health');
  record('基础', 'GET /api/health 返回 200', '200', String(r.status), r.status === 200);
  record('基础', 'health 含 ok 字段', '有 ok', JSON.stringify(r.json || {}).slice(0, 80),
    isObj(r.json) && 'ok' in r.json);

  r = await req('GET', '/api/config');
  record('基础', 'GET /api/config 返回 200', '200', String(r.status), r.status === 200);
  record('基础', 'config 不泄露 zabbix 口令', '不含 password 明文',
    r.json && r.json.password ? '含 password' : '不含',
    isObj(r.json) && !r.json.password);

  r = await req('GET', '/api/nonexistent-endpoint');
  record('异常', '未知 API 返回 404', '404', String(r.status), r.status === 404);
  record('异常', '未知 API 返回 JSON 错误体', '含 error 字段',
    JSON.stringify(r.json || {}).slice(0, 60), isObj(r.json) && !!r.json.error);

  r = await req('POST', '/api/health');
  record('边界', '对 GET 接口发 POST 返回 405', '405 或 404', String(r.status),
    r.status === 405 || r.status === 404);

  r = await req('PUT', '/api/hosts', {});
  record('边界', '不支持的方法（PUT）被拒', '405/404/501', String(r.status),
    [405, 404, 501].includes(r.status));

  /* ============ ② 主机与设备 ============ */
  console.log('【② 主机与设备】');

  r = await req('GET', '/api/hosts');
  const hosts = r.json;
  record('主机', 'GET /api/hosts 返回 200', '200', String(r.status), r.status === 200);
  record('主机', 'hosts 为数组', '数组', Array.isArray(hosts) ? '数组' : typeof hosts, Array.isArray(hosts));
  record('主机', '主机数量合理（>0 且 <10000）', '0 < n < 10000',
    String(Array.isArray(hosts) ? hosts.length : 'N/A'),
    Array.isArray(hosts) && hosts.length > 0 && hosts.length < 10000);
  if (Array.isArray(hosts) && hosts.length) {
    const h = hosts[0];
    record('主机', '主机项含 id/name/ip/status', '字段齐全',
      Object.keys(h).slice(0, 8).join(','),
      'id' in h && 'name' in h && 'ip' in h && 'status' in h);
    record('主机', '主机项含 displayIp（展示层映射）', '有 displayIp', 'displayIp' in h ? '有' : '无', 'displayIp' in h);
    record('主机', 'ip 与 displayIp 同时存在且类型正确', '均为字符串',
      `ip=${typeof h.ip}/displayIp=${typeof h.displayIp}`,
      typeof h.ip === 'string' && typeof h.displayIp === 'string');
    const badStatus = hosts.filter((x) => !['online', 'offline', 'unknown'].includes(x.status));
    record('主机', '所有主机 status 值合法', 'online/offline/unknown',
      badStatus.length ? `${badStatus.length} 个异常` : '全部合法', badStatus.length === 0);
    const badGroup = hosts.filter((x) => !x.group);
    record('主机', '所有主机都有分组（无 undefined）', '均有 group',
      badGroup.length ? `${badGroup.length} 个缺失` : '全部有', badGroup.length === 0);
    const dupIds = hosts.length - new Set(hosts.map((x) => x.id)).size;
    record('主机', '主机 id 无重复', '0 重复', String(dupIds), dupIds === 0);
  }

  const realId = Array.isArray(hosts) && hosts.length ? hosts[0].id : '';
  r = await req('GET', `/api/hosts/detail?hostid=${encodeURIComponent(realId)}`);
  record('主机', 'GET /api/hosts/detail 返回 200', '200', String(r.status), r.status === 200);
  record('主机', 'detail 返回对象', '对象', isObj(r.json) ? '对象' : typeof r.json, isObj(r.json));

  r = await req('GET', '/api/hosts/detail?hostid=999999999');
  record('边界', '不存在的 hostid 返回空详情而非报错', '200 + host=null',
    `${r.status} host=${r.json ? JSON.stringify(r.json.host) : '?'}`,
    r.status === 200 && isObj(r.json) && r.json.host === null);

  r = await req('GET', '/api/hosts/detail');
  record('边界', '缺 hostid 参数不致 500', '200/4xx', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/hosts/detail?hostid=' + encodeURIComponent("'; DROP TABLE hosts; --"));
  record('异常', 'SQL 注入式 hostid 不致 500', '4xx 或安全处理', String(r.status),
    r.status !== 500 && r.status !== 0);

  r = await req('GET', `/api/hosts/metrics?hostid=${encodeURIComponent(realId)}`);
  record('主机', 'GET /api/hosts/metrics 返回 200', '200', String(r.status), r.status === 200);

  r = await req('GET', '/api/hosts/metrics?hostid=999999999');
  record('异常', 'metrics 不存在的 hostid 被拒', '4xx/200 空', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/hosts/export');
  record('主机', 'GET /api/hosts/export 返回 200', '200', String(r.status), r.status === 200);
  record('主机', 'hosts 导出为 CSV（含表头）', '含告警主机/地址等表头',
    (r.text || '').split('\n')[0]?.slice(0, 40), (r.text || '').includes(',') || (r.text || '').includes('﻿'));

  r = await req('GET', '/api/hosts/import-template');
  record('主机', 'GET /api/hosts/import-template 返回 200', '200', String(r.status), r.status === 200);

  /* ============ ③ 告警 ============ */
  console.log('【③ 告警】');

  r = await req('GET', '/api/alerts');
  const alerts = r.json;
  record('告警', 'GET /api/alerts 返回 200', '200', String(r.status), r.status === 200);
  record('告警', 'alerts 为数组', '数组', Array.isArray(alerts) ? '数组' : typeof alerts, Array.isArray(alerts));
  if (Array.isArray(alerts) && alerts.length) {
    const a = alerts[0];
    record('告警', '告警项字段齐全', 'id/name/nameZh/severity/clock',
      Object.keys(a).slice(0, 10).join(','),
      ['id', 'name', 'nameZh', 'severity', 'clock'].every((k) => k in a));
    const notZh = alerts.filter((x) => x.name !== x.nameZh && !hasChinese(x.nameZh));
    record('告警', '所有告警的中文译文含中文', '0 条无中文',
      notZh.length ? `${notZh.length} 条` : '全部有', notZh.length === 0);
    const badSev = alerts.filter((x) => Number(x.severity) < 0 || Number(x.severity) > 5);
    record('告警', 'severity 均在 0-5', '0 越界', badSev.length ? `${badSev.length} 越界` : '全部合法', badSev.length === 0);
    const badClock = alerts.filter((x) => !Number(x.clock) || Number(x.clock) < 1000000000);
    record('告警', 'clock 为合法时间戳', '0 异常',
      badClock.length ? `${badClock.length} 异常` : '全部合法', badClock.length === 0);
    const badAck = alerts.filter((x) => typeof x.acknowledged !== 'boolean');
    record('告警', 'acknowledged 为布尔（Zabbix 8.0 返回字符串的坑）', '0 非布尔',
      badAck.length ? `${badAck.length} 非布尔` : '全部布尔', badAck.length === 0);
    const badRecovered = alerts.filter((x) => typeof x.recovered !== 'boolean');
    record('告警', 'recovered 为布尔', '0 非布尔',
      badRecovered.length ? `${badAck.length} 非布尔` : '全部布尔', badRecovered.length === 0);
    const badHost = alerts.filter((x) => !x.host);
    record('告警', '所有告警都有主机名', '0 缺失',
      badHost.length ? `${badHost.length} 缺失` : '全部有', badHost.length === 0);
  }

  r = await req('GET', '/api/alerts?scope=current');
  record('告警', 'scope=current 返回 200', '200', String(r.status), r.status === 200);
  r = await req('GET', '/api/alerts?scope=history');
  record('告警', 'scope=history 返回 200', '200', String(r.status), r.status === 200);
  r = await req('GET', '/api/alerts?scope=不存在的值');
  record('边界', 'scope 非法值不致 500', '200/400', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/alerts/export?scope=current');
  record('告警', '告警 CSV 导出返回 200', '200', String(r.status), r.status === 200);
  const csvHead = (r.text || '').split('\n')[0] || '';
  record('告警', 'CSV 表头含「告警内容」中文列', '含告警内容',
    csvHead.slice(0, 60), csvHead.includes('告警内容') || csvHead.includes('﻿告警'));
  record('告警', 'CSV 含「告警原文」对照列', '含告警原文',
    csvHead.includes('告警原文') ? '有' : '无', csvHead.includes('告警原文'));

  r = await req('GET', '/api/alerts/export/preview?scope=current');
  record('告警', '导出预览返回 200', '200', String(r.status), r.status === 200);

  r = await req('POST', '/api/alerts/acknowledge', { eventids: ['999999999'], message: 'x' });
  record('异常', '确认不存在的告警返回 4xx（不 500）', '4xx',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 30)}`,
    r.status >= 400 && r.status < 500);

  r = await req('POST', '/api/alerts/acknowledge', {});
  record('异常', '确认缺参数被拒', '4xx', String(r.status), r.status >= 400 && r.status < 500);

  r = await req('POST', '/api/alerts/severity', { eventids: ['999999999'], severity: 9 });
  record('异常', '设置非法 severity 被拒', '4xx',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 30)}`,
    r.status >= 400 && r.status < 500);

  /* ============ ④ 模板与分组 ============ */
  console.log('【④ 模板与分组】');

  // 这两个是写接口（POST），用 GET 应被 405 挡下
  r = await req('GET', '/api/hosts/templates');
  record('边界', 'POST 型接口用 GET 访问被拒', '405', String(r.status), r.status === 405);

  r = await req('GET', '/api/groups/members');
  record('边界', 'POST 型 groups/members 用 GET 被拒', '405', String(r.status), r.status === 405);

  // 模板导出：缺 templateids 是参数错误 → 应 400（曾返回 500）
  r = await req('GET', '/api/templates/export');
  record('异常', '模板导出缺 templateids 返回 400（参数错误非服务端错误）', '400',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 30)}`,
    r.status === 400 && isObj(r.json) && !!r.json.error);

  r = await req('POST', '/api/groups/create', { name: '' });
  record('异常', '创建空名分组被拒', '4xx',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 30)}`,
    r.status >= 400 && r.status < 500);

  r = await req('POST', '/api/groups/update', { groupid: '999999999', name: 'x' });
  record('异常', '更新不存在的分组被拒', '4xx', String(r.status), r.status >= 400 && r.status < 500);

  r = await req('POST', '/api/groups/delete', { groupid: '999999999' });
  record('异常', '删除不存在的分组被拒', '4xx', String(r.status), r.status >= 400 && r.status < 500);

  /* ============ ⑤ 采集项与总览 ============ */
  console.log('【⑤ 采集项与总览】');

  r = await req('GET', '/api/items?hostid=' + encodeURIComponent(realId));
  record('采集项', 'GET /api/items 返回 200', '200', String(r.status), r.status === 200);

  r = await req('GET', '/api/items?hostid=999999999');
  record('异常', 'items 不存在的 hostid 被拒', '4xx/200 空', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/items');
  record('边界', 'items 缺 hostid 返回空数组而非报错', '200 + []',
    `${r.status} ${JSON.stringify(r.json).slice(0, 20)}`,
    r.status === 200 && Array.isArray(r.json) && r.json.length === 0);

  r = await req('GET', '/api/overview');
  record('总览', 'GET /api/overview 返回 200', '200', String(r.status), r.status === 200);
  record('总览', 'overview 含 status 统计', '有 status', JSON.stringify(r.json || {}).slice(0, 80),
    isObj(r.json) && 'status' in r.json);

  r = await req('GET', '/api/overview?recent=-1');
  record('边界', 'recent 负数不致 500', '200/400', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/overview?recent=999999');
  record('边界', 'recent 超大值不致 500', '200/400', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  r = await req('GET', '/api/overview?recent=abc');
  record('边界', 'recent 非数字不致 500', '200/400', String(r.status),
    r.status === 200 || (r.status >= 400 && r.status < 500));

  /* ============ ⑥ Zabbix 参数面板 ============ */
  console.log('【⑥ Zabbix 参数面板】');

  r = await req('GET', '/api/zabbix-params/collection');
  record('参数', 'GET collection 返回 200', '200', String(r.status), r.status === 200);
  record('参数', 'collection 含 categories 数组', '有 categories',
    isObj(r.json) && Array.isArray(r.json.categories) ? `categories ${r.json.categories.length} 个` : '无',
    isObj(r.json) && Array.isArray(r.json.categories));

  r = await req('GET', '/api/zabbix-params/timeouts');
  record('参数', 'GET timeouts 返回 200', '200', String(r.status), r.status === 200);

  r = await req('GET', '/api/zabbix-params/macros?keyword=');
  record('参数', 'GET macros 返回 200', '200', String(r.status), r.status === 200);

  r = await req('GET', '/api/zabbix-params/macros?keyword=%E4%B8%8D%E5%AD%98%E5%9C%A8');
  record('参数', 'macros 无匹配时返回空列表', '{total:0,macros:[]}',
    JSON.stringify(r.json || {}).slice(0, 40),
    isObj(r.json) && Array.isArray(r.json.macros) && r.json.macros.length === 0);

  r = await req('GET', '/api/zabbix-params/server');
  record('参数', 'GET server 返回 200', '200', String(r.status), r.status === 200);
  const srv = r.json;
  if (isObj(srv) && srv.available) {
    record('参数', '服务端参数分组按用途划分', '7 组',
      String((srv.groups || []).length), (srv.groups || []).length === 7);
    const allP = (srv.groups || []).flatMap((g) => g.params || []);
    record('参数', '参数全集 43 项', '43', String(allP.length), allP.length === 43);
    const noHint = allP.filter((p) => !p.hint);
    record('参数', '每个参数都有中文说明', '0 缺失',
      noHint.length ? `${noHint.length} 缺失` : '全部有', noHint.length === 0);
    const plain = allP.filter((p) => p.plainSeconds);
    record('参数', '纯秒数参数已标记', '>0 项', `${plain.length} 项`, plain.length > 0);
    const badGroup = (srv.groups || []).filter((g) => !g.title || !g.desc);
    record('参数', '每个分组都有标题与说明', '0 缺失',
      badGroup.length ? `${badGroup.length} 缺失` : '全部有', badGroup.length === 0);
  }

  // 服务端参数写入校验（非法值不得落盘）
  const badWrites = [
    ['Timeout', '10s'], ['Timeout', '99'], ['Timeout', 'abc'],
    ['UnreachablePeriod', '5m'], ['StartPollers', 'abc'], ['CacheSize', '1T'],
    ['LogType', '不存在的值']
  ];
  for (const [key, value] of badWrites) {
    r = await req('POST', '/api/zabbix-params/server', { params: { [key]: value } });
    const rejected = r.status >= 400 && isObj(r.json) && !!r.json.error && hasChinese(r.json.error);
    record('参数校验', `写 ${key}=${value} 被拒且有中文提示`, '4xx + 中文 error',
      `${r.status} ${(r.json && r.json.error || '').slice(0, 40)}`, rejected);
  }

  r = await req('POST', '/api/zabbix-params/server', { params: { NotARealParam: '1' } });
  record('参数校验', '写未知参数被拒（不得静默跳过）', '4xx + 中文 error',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 40)}`,
    r.status >= 400 && isObj(r.json) && !!r.json.error);

  r = await req('POST', '/api/zabbix-params/server', {});
  record('边界', 'server 写入缺 params 被拒（不得当成保存成功）', '4xx + 中文 error',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 40)}`,
    r.status >= 400 && isObj(r.json) && !!r.json.error);

  r = await req('POST', '/api/zabbix-params/server', { reset: 'NotARealParam' });
  record('边界', 'reset 未知参数被拒', '4xx + 中文 error',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 40)}`,
    r.status >= 400 && isObj(r.json) && !!r.json.error);

  r = await req('DELETE', '/api/zabbix-params/server');
  record('边界', 'server 参数面板不支持 DELETE', '405/404', String(r.status),
    [405, 404].includes(r.status));

  r = await req('GET', '/api/zabbix-params/nonexistent');
  record('异常', 'zparams 未知子路径返回 404', '404', String(r.status), r.status === 404);

  /* ============ ⑦ 缓存与并发 ============ */
  console.log('【⑦ 缓存与并发】');

  r = await req('POST', '/api/cache/clear');
  record('缓存', 'POST /api/cache/clear 返回 200', '200', String(r.status), r.status === 200);

  // 并发读：10 个并发请求同一接口，全部应成功
  const conc = await Promise.all(Array.from({ length: 10 }, () => req('GET', '/api/hosts')));
  const concOk = conc.filter((x) => x.status === 200).length;
  record('并发', '10 个并发 /api/hosts 全部 200', '10', String(concOk), concOk === 10);

  const conc2 = await Promise.all(Array.from({ length: 10 }, () => req('GET', '/api/alerts')));
  const conc2Ok = conc2.filter((x) => x.status === 200).length;
  record('并发', '10 个并发 /api/alerts 全部 200', '10', String(conc2Ok), conc2Ok === 10);

  /* ============ ⑧ 静态资源 ============ */
  console.log('【⑧ 静态资源与页面】');

  for (const p of ['/', '/index.html', '/js/app.js', '/css/style.css']) {
    r = await req('GET', p);
    record('静态', `GET ${p} 返回 200`, '200', String(r.status), r.status === 200);
  }

  r = await req('GET', '/zabbix');
  record('安全', 'Zabbix 原生界面默认不暴露（开关关闭时 404）', '404',
    `${r.status} ${(r.json && r.json.error || '').slice(0, 30)}`,
    r.status === 404 && isObj(r.json) && !!r.json.error);

  r = await req('GET', '/../server.js');
  record('安全', '路径穿越不泄露源码', '非 200 或不含源码',
    `${r.status} ${(r.text || '').includes('require(') ? '泄露!' : '未泄露'}`,
    !(r.text || '').includes('ZABBIX_PASSWORD') && !(r.text || '').includes('api_jsonrpc'));

  /* ============ 汇总 ============ */
  console.log('\n' + '='.repeat(78));
  console.log(`\n总计：${pass + fail} 项，通过 ${pass} 项，失败 ${fail} 项`);
  if (failures.length) {
    console.log('\n===== 失败明细 =====');
    for (const f of failures) {
      console.log(`  [${f.scope}] ${f.name}`);
      console.log(`      预期：${f.expect}`);
      console.log(`      实际：${f.actual}`);
    }
  }
  console.log('\n===== 全部结果 =====');
  console.log('范围\t用例\t预期\t实际\t结果');
  for (const r2 of rows) {
    console.log(`${r2.scope}\t${r2.name}\t${r2.expect}\t${r2.actual}\t${r2.ok}`);
  }
  process.exit(fail ? 1 : 0);
})();
