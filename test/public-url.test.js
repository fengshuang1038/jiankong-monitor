'use strict';
/**
 * 「对外实际地址」推导测试。
 *
 * 背景：生产 Zabbix 只在 docker 网络内可达，会出现两类「内部值」——
 *   1. Zabbix Web 的 API 地址是容器名 http://zabbix-web:8080/api_jsonrpc.php
 *      —— 用户复制出去没法用；
 *   2. Zabbix 自监控主机（hostid 10084）的 Agent 接口是 127.0.0.1:10050
 *      —— Agent 与 Server 共享网络命名空间，外部连不上。
 *
 * 这两处都要按「实际可用地址」展示，但绝不能改 Zabbix 的真实配置
 * （改了自监控会断）。所以本模块只做展示层映射：
 *   - ip        = Zabbix 真实值（编辑回填、CSV 导出依赖它，永不改写）
 *   - displayIp = 对外显示地址
 *   - rawIp     = 真实值副本（供界面 tooltip 展示）
 *
 * 运行：node test/public-url.test.js
 */

const publicUrl = require('../lib/public-url');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    const r = fn();
    if (r === false) throw new Error('断言为 false');
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || '值不相等'}\n      期望: ${b}\n      实际: ${a}`);
}

/** 在指定请求上下文里执行 */
function withCtx(ctx, fn) {
  return publicUrl.runWithRequestContext(ctx, fn);
}

console.log('=== 回环地址识别 ===');

check('127.0.0.0/8 都算回环', () => {
  return publicUrl.isLoopbackIp('127.0.0.1')
    && publicUrl.isLoopbackIp('127.1.2.3')
    && publicUrl.isLoopbackIp('127.0.0.1'.padEnd(9, '0'));
});
check('::1 算回环，::ffff:127.0.0.1 也算', () => {
  return publicUrl.isLoopbackIp('::1')
    && publicUrl.isLoopbackIp('0:0:0:0:0:0:0:1')
    && publicUrl.isLoopbackIp('::ffff:127.0.0.1');
});
check('正常 IP 不算回环', () => {
  return !publicUrl.isLoopbackIp('171.12.200.244')
    && !publicUrl.isLoopbackIp('10.0.0.1')
    && !publicUrl.isLoopbackIp('');
});

console.log('\n=== 内部主机识别 ===');

check('容器名 / 回环 / localhost 都算内部', () => {
  return publicUrl.isInternalHost('zabbix-web')
    && publicUrl.isInternalHost('zabbix-server')
    && publicUrl.isInternalHost('localhost')
    && publicUrl.isInternalHost('127.0.0.1')
    && publicUrl.isInternalHost('::1');
});
check('真实内网 IP 不算内部', () => {
  return !publicUrl.isInternalHost('171.12.200.244')
    && !publicUrl.isInternalHost('10.0.0.1');
});
check('空值算内部（拿不到就当内部处理）', () => {
  return publicUrl.isInternalHost('') === true;
});

console.log('\n=== 请求上下文与对外基址 ===');

check('上下文外 getPublicBase 返回空串', () => {
  return publicUrl.getPublicBase() === '';
});
check('上下文内取 Host 拼出基址', () => {
  return withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.getPublicBase() === 'http://171.12.200.244:8080');
});
check('x-forwarded-proto=https 时用 https', () => {
  return withCtx({ host: 'monitor.example.com', proto: 'https' }, () =>
    publicUrl.getPublicBase() === 'https://monitor.example.com');
});
check('对外 Zabbix API 地址带 /zabbix 前缀', () => {
  return withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.getPublicZabbixUrl() === 'http://171.12.200.244:8080/zabbix/api_jsonrpc.php');
});

console.log('\n=== 对外显示地址映射 ===');

check('回环地址 → 平台实际地址，真实值保留在 raw', () => {
  const r = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.resolveDisplayIp('127.0.0.1'));
  eq(r, { display: '171.12.200.244', raw: '127.0.0.1', replaced: true });
});
check('非回环地址原样返回', () => {
  const r = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.resolveDisplayIp('10.1.2.3'));
  eq(r, { display: '10.1.2.3', raw: '10.1.2.3', replaced: false });
});
check('没有请求上下文时不做替换', () => {
  const r = publicUrl.resolveDisplayIp('127.0.0.1');
  eq(r, { display: '127.0.0.1', raw: '127.0.0.1', replaced: false });
});
check('withDisplayAddress 只加字段、不改 ip', () => {
  const out = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.withDisplayAddress({ id: '10084', ip: '127.0.0.1', port: '10050' }));
  eq(out.ip, '127.0.0.1', 'ip 必须保持 Zabbix 真实值');
  eq(out.displayIp, '171.12.200.244');
  eq(out.rawIp, '127.0.0.1');
});
check('非回环设备只补 displayIp=ip，不带 rawIp', () => {
  const out = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.withDisplayAddress({ id: '1', ip: '10.1.2.3' }));
  eq(out.ip, '10.1.2.3');
  eq(out.displayIp, '10.1.2.3');
  eq(out.rawIp, undefined);
});
check('批量映射保持顺序与数量', () => {
  const out = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.withDisplayAddresses([
      { id: '1', ip: '127.0.0.1' },
      { id: '2', ip: '10.1.2.3' }
    ]));
  eq(out.length, 2);
  eq(out[0].displayIp, '171.12.200.244');
  eq(out[1].displayIp, '10.1.2.3');
});
check('非数组输入不抛异常', () => {
  return Array.isArray(publicUrl.withDisplayAddresses(null)) && publicUrl.withDisplayAddresses(null).length === 0;
});

console.log('\n=== 自身代理地址识别 ===');

check('平台自身的 /zabbix/ 地址会被识别', () => {
  return withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.isOwnProxyUrl('http://171.12.200.244:8080/zabbix/api_jsonrpc.php', 'http://171.12.200.244:8080'));
});
check('别的平台的 /zabbix/ 地址不算自身', () => {
  return !withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.isOwnProxyUrl('http://other.example.com/zabbix/api_jsonrpc.php', 'http://171.12.200.244:8080'));
});
check('不带 /zabbix/ 前缀的不算', () => {
  return !withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.isOwnProxyUrl('http://171.12.200.244:8080/api_jsonrpc.php', 'http://171.12.200.244:8080'));
});
check('空值 / 非法 URL 不算', () => {
  return publicUrl.isOwnProxyUrl('', 'http://x') === false
    && publicUrl.isOwnProxyUrl('不是网址', 'http://x') === false;
});

console.log('\n=== 内部 / 对外地址分离 ===');

check('proxyBaseOf 去掉尾部 api_jsonrpc.php', () => {
  return publicUrl.proxyBaseOf('http://zabbix-web:8080/api_jsonrpc.php') === 'http://zabbix-web:8080'
    && publicUrl.proxyBaseOf('http://171.12.200.248/zabbix/api_jsonrpc.php') === 'http://171.12.200.248/zabbix'
    && publicUrl.proxyBaseOf('') === '';
});
check('容器内地址 → 对外走平台代理', () => {
  const r = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.resolveZabbixUrls('http://zabbix-web:8080/api_jsonrpc.php'));
  eq(r.internal, 'http://zabbix-web:8080/api_jsonrpc.php');
  eq(r.public, 'http://171.12.200.244:8080/zabbix/api_jsonrpc.php');
  eq(r.proxied, true);
});
check('外部可达地址 → 对外就是它本身', () => {
  const r = withCtx({ host: '171.12.200.244:8080', proto: 'http' }, () =>
    publicUrl.resolveZabbixUrls('http://171.12.200.248/zabbix/api_jsonrpc.php'));
  eq(r.public, 'http://171.12.200.248/zabbix/api_jsonrpc.php');
  eq(r.proxied, false);
});
check('未配置时两个地址都为空', () => {
  const r = publicUrl.resolveZabbixUrls('');
  eq(r, { internal: '', public: '', proxied: false });
});

console.log('\n=== hostOf ===');

check('从 URL 取主机名', () => {
  return publicUrl.hostOf('http://zabbix-web:8080/api_jsonrpc.php') === 'zabbix-web'
    && publicUrl.hostOf('http://171.12.200.244:8080/zabbix/api_jsonrpc.php') === '171.12.200.244'
    && publicUrl.hostOf('不是网址') === '';
});

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) process.exit(1);
