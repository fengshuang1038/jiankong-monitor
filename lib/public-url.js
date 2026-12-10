'use strict';

/**
 * 「平台对外实际地址」上下文。
 *
 * 背景：部署栈里 Zabbix 跑在 docker 网络内，会出现两类「内部值」——
 *   1. Zabbix Web 的 API 地址是容器名 `http://zabbix-web:8080/api_jsonrpc.php`
 *      —— 用户拿到这个地址在浏览器/脚本里根本用不了；
 *   2. Zabbix 自监控主机（hostid 10084）的 Agent 接口是 `127.0.0.1:10050`
 *      —— 只在 zabbix-server 容器的网络命名空间内有效，外部连不上。
 *
 * 这两处都要按「实际可用地址」展示，但**不能改 Zabbix 的真实配置**
 * （改了自监控会断、platform 自身也会绕远路）。所以：
 *   - 平台内部调用仍用容器内地址（快、稳）；
 *   - 对外展示用平台自己的实际访问地址（由请求 Host 推导，零配置、永远真实）。
 *
 * 对外可用性由平台自己的 `/zabbix/` 反向代理提供：
 *   http://<平台实际地址>/zabbix/api_jsonrpc.php  →  容器内的 Zabbix API
 *
 * 用 AsyncLocalStorage 传递请求上下文，避免把 req 一路穿到 lib 层，
 * 也避免用全局变量在并发请求下串味。
 */

const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

/** 在给定请求上下文里执行 fn（context 会贯穿整条异步调用链） */
function runWithRequestContext(context, fn) {
  return storage.run(context || {}, fn);
}

/** 取当前请求上下文（不在请求里时返回空对象） */
function getRequestContext() {
  return storage.getStore() || {};
}

/**
 * 平台对外实际基址，如 `http://171.12.200.244:8080`。
 * 取自请求的 Host 头，因此用户用什么地址访问平台，就显示什么地址。
 */
function getPublicBase() {
  const ctx = getRequestContext();
  const host = String(ctx.host || '').trim();
  if (!host) return '';
  const proto = String(ctx.proto || 'http').trim() || 'http';
  return `${proto}://${host}`;
}

/** 对外可用的 Zabbix API 地址（平台 /zabbix/ 反向代理的入口） */
function getPublicZabbixUrl() {
  const base = getPublicBase();
  return base ? `${base}/zabbix/api_jsonrpc.php` : '';
}

/** 取基址里的主机名（不含端口），用于替换回环地址 */
function publicHostOf(base) {
  try {
    return new URL(base || '').hostname || '';
  } catch (err) {
    return '';
  }
}

/** 判断是否回环地址（127.0.0.0/8 或 ::1） */
function isLoopbackIp(ip) {
  const value = String(ip || '').trim().toLowerCase();
  if (!value) return false;
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true;
  // IPv4 映射的 IPv6 回环：::ffff:127.0.0.1
  if (value.startsWith('::ffff:')) return isLoopbackIp(value.slice(7));
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

/**
 * 判断主机名是否是「仅容器网络内可达」的内部地址。
 *
 * 这类地址（容器服务名、localhost、回环）拿到外部是没法用的，
 * 对外必须换成平台自己的实际地址。
 */
function isInternalHost(host) {
  const value = String(host || '').trim().toLowerCase();
  if (!value) return true;
  if (value === 'localhost' || value === '127.0.0.1' || value === '::1') return true;
  // docker compose 里的服务名
  if (value === 'zabbix-web' || value === 'zabbix-server') return true;
  if (value.endsWith('.local') || value.endsWith('.internal') || value.endsWith('.lan')) return true;
  return false;
}

/** 取 URL 里的主机名（解析失败返回空串） */
function hostOf(url) {
  try {
    return new URL(String(url || '')).hostname || '';
  } catch (err) {
    return '';
  }
}

/**
 * 把「只能在本机/容器内用的地址」翻译成对外实际地址。
 *
 * 典型场景：Zabbix 自监控主机（hostid 10084）的 Agent 接口是 `127.0.0.1:10050`，
 * 因为自监控 Agent 与 Zabbix Server 共享网络命名空间。
 * 这个值在 Zabbix 里是**正确的**（改了自监控就断），但对使用者毫无意义，
 * 所以界面上换成平台实际地址，同时把真实值留在 raw 里供查证。
 *
 * @returns {{display: string, raw: string, replaced: boolean}}
 */
function resolveDisplayIp(ip) {
  const raw = String(ip || '').trim();
  if (!raw || !isLoopbackIp(raw)) return { display: raw, raw, replaced: false };
  const host = publicHostOf(getPublicBase());
  if (!host) return { display: raw, raw, replaced: false };
  return { display: host, raw, replaced: true };
}

/**
 * 给单个主机补上对外显示地址。
 *
 * 只加字段，不改 `ip` —— `ip` 是 Zabbix 里的真实值，
 * 编辑弹窗回填、CSV 导出都要用它，写坏了会毁掉真实配置。
 *
 * @returns {Object} 补上 displayIp / rawIp 的主机对象
 */
function withDisplayAddress(host) {
  if (!host || typeof host !== 'object') return host;
  const resolved = resolveDisplayIp(host.ip);
  if (!resolved.replaced) {
    return host.displayIp === host.ip ? host : { ...host, displayIp: host.ip };
  }
  return { ...host, displayIp: resolved.display, rawIp: resolved.raw };
}

/** 给主机列表批量补上对外显示地址 */
function withDisplayAddresses(hosts) {
  const list = Array.isArray(hosts) ? hosts : [];
  return list.map((host) => withDisplayAddress(host));
}

/**
 * 判断用户填的地址是否指向平台自身的 /zabbix/ 反向代理。
 * 是的话，平台内部连接仍走容器内地址（外部地址只是给人复制用的）。
 */
function isOwnProxyUrl(url, base) {
  const value = String(url || '').trim();
  if (!value) return false;
  let target;
  try {
    target = new URL(value);
  } catch (err) {
    return false;
  }
  if (!target.pathname.startsWith('/zabbix/')) return false;
  if (!base) return true;   // 拿不到基址时，只按路径判断
  try {
    return new URL(base).origin === target.origin;
  } catch (err) {
    return true;
  }
}

/**
 * 取 Zabbix Web 的基址（去掉尾部 /api_jsonrpc.php）。
 *
 * 用它做反向代理目标有个好处：无论配置写的是
 *   http://zabbix-web:8080/api_jsonrpc.php        （容器内）
 *   http://171.12.200.248/zabbix/api_jsonrpc.php  （自带子路径）
 * 把外部路径 /zabbix/<rest> 映射到 <base>/<rest> 都能对上。
 */
function proxyBaseOf(internalUrl) {
  const raw = String(internalUrl || '').trim();
  if (!raw) return '';
  return raw.replace(/\/api_jsonrpc\.php\/?$/, '').replace(/\/+$/, '');
}

/**
 * 区分「内部连接地址」与「对外可用地址」。
 *
 * - 内部地址：平台自己调 Zabbix 用的（容器名 / 回环），外部拿不到
 * - 对外地址：能复制出去直接用的
 *
 * 内部地址的 host 是容器名/回环时，对外地址 = 平台的 /zabbix/ 反向代理入口；
 * 内部地址本身就是外部可达地址时，对外地址 = 它本身。
 */
function resolveZabbixUrls(internalUrl) {
  const internal = String(internalUrl || '').trim();
  if (!internal) return { internal: '', public: '', proxied: false };
  const host = hostOf(internal);
  if (host && !isInternalHost(host)) {
    return { internal, public: internal, proxied: false };
  }
  const viaProxy = getPublicZabbixUrl();
  return {
    internal,
    public: viaProxy || internal,
    proxied: true
  };
}

module.exports = {
  runWithRequestContext,
  getRequestContext,
  getPublicBase,
  getPublicZabbixUrl,
  publicHostOf,
  isLoopbackIp,
  isInternalHost,
  hostOf,
  isOwnProxyUrl,
  proxyBaseOf,
  resolveZabbixUrls,
  resolveDisplayIp,
  withDisplayAddress,
  withDisplayAddresses
};
