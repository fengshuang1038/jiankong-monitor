'use strict';
/**
 * Zabbix 服务器地址 → API 端点的自动解析与探测。
 *
 * 用户在设置页只填「Zabbix 服务器地址」，本模块负责：
 *   1. 补全协议（没写 http:// 就加）
 *   2. 探测 API 端点在哪 —— 不同部署的路径不一样：
 *        http://zabbix-web:8080/api_jsonrpc.php      （容器、根路径）
 *        http://171.12.200.248/zabbix/api_jsonrpc.php  （源码包、子路径）
 *      逐个候选探测，用 apiinfo.version 确认（该方法无需认证）
 *   3. 完整 URL（含 api_jsonrpc.php）直接直通，不探测
 *
 * 探测结果带缓存，避免每次保存都重新打网络。
 */

const http = require('http');
const https = require('https');

const DEFAULT_TIMEOUT = 8000;
// 候选路径：按常见程度排序。先命中先用。
const CANDIDATE_PATHS = [
  '/api_jsonrpc.php',
  '/zabbix/api_jsonrpc.php'
];

// 地址 → 解析结果 的缓存。key 为原始输入。
const resolveCache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

/**
 * 规范化用户输入：
 *   "171.12.200.248"           → "http://171.12.200.248"
 *   "171.12.200.248/zabbix"    → "http://171.12.200.248/zabbix"
 *   "http://x:8080"            → "http://x:8080"
 *   "https://x/"               → "https://x"
 * 非法输入返回 null。
 */
function normalizeBase(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return null;

  // 已经是完整的 API 端点 → 直通
  if (/api_jsonrpc\.php(\?|$)/i.test(raw)) {
    const url = safeParse(withScheme(raw));
    return url ? url.toString() : null;
  }

  const withProto = withScheme(raw);
  const url = safeParse(withProto);
  if (!url || !url.hostname) return null;

  // 去掉末尾斜杠与多余路径（探测时路径单独拼）
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path;
  return url.toString().replace(/\/+$/, '');
}

function withScheme(raw) {
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^\/\//.test(raw)) return 'http:' + raw;
  return 'http://' + raw;
}

function safeParse(value) {
  try {
    return new URL(value);
  } catch (e) {
    return null;
  }
}

/**
 * 候选端点列表。
 *
 * 处理「用户已经填了子路径」的情况：
 *   http://host            → 候选 http://host/api_jsonrpc.php、http://host/zabbix/api_jsonrpc.php
 *   http://host/zabbix     → 候选 http://host/zabbix/api_jsonrpc.php（不再拼成 /zabbix/zabbix/…）
 */
function candidates(base) {
  const url = safeParse(base);
  if (!url) return [];
  const prefix = url.pathname.replace(/\/+$/, '');
  const list = [];

  // 情况一：地址里已经带了 api_jsonrpc.php 之前的子路径（如 /zabbix）
  if (prefix && prefix !== '') {
    const u = new URL(url.toString());
    u.pathname = prefix + '/api_jsonrpc.php';
    list.push(u.toString());
    // 再补一个根路径候选，覆盖「用户多写了路径但接口在根上」的情况
    const root = new URL(url.toString());
    root.pathname = '/api_jsonrpc.php';
    if (root.toString() !== list[0]) list.push(root.toString());
    return list;
  }

  // 情况二：只给了主机 —— 逐个试候选路径
  for (const p of CANDIDATE_PATHS) {
    const u = new URL(url.toString());
    u.pathname = p;
    list.push(u.toString());
  }
  return list;
}

/**
 * 探测一个候选端点是否是真 Zabbix API。
 * 用 apiinfo.version —— 该方法无需认证，跨版本都可用。
 */
function probeEndpoint(endpoint, timeoutMs) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(endpoint);
    } catch (e) {
      resolve(null);
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'apiinfo.version', params: {}, id: 1 });
    const req = mod.request(
      {
        method: 'POST',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + (u.search || ''),
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        timeout: timeoutMs || DEFAULT_TIMEOUT
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; if (data.length > 65536) req.destroy(); });
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            if (j && j.result) {
              resolve({ endpoint, version: String(j.result), ok: true });
            } else {
              resolve(null);
            }
          } catch (e) {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.write(body);
    req.end();
  });
}

/**
 * 解析用户输入的地址，返回可用的 API 端点。
 *
 * @param {string} input  用户填的服务器地址
 * @param {object} opts   { probe: 是否真的发网络请求（默认 true）, force: 忽略缓存 }
 * @returns {Promise<{ok:boolean, endpoint?:string, version?:string, base?:string,
 *                     tried?:string[], error?:string, reason?:string}>}
 */
async function resolveEndpoint(input, opts) {
  const options = opts || {};
  const probe = options.probe !== false;
  const force = !!options.force;
  const raw = String(input == null ? '' : input).trim();

  if (!raw) {
    return { ok: false, soft: false, reason: 'empty', error: '请填写 Zabbix 服务器地址' };
  }

  const base = normalizeBase(raw);
  if (!base) {
    return {
      ok: false,
      soft: false,
      reason: 'invalid',
      error: `地址格式不正确：「${raw}」。请填写 IP 或域名，例如 171.12.200.248`
    };
  }

  // 完整端点：不探测，直接返回（但标记未验证）
  if (/api_jsonrpc\.php(\?|$)/i.test(base)) {
    return { ok: true, endpoint: base, base, verified: false, version: '' };
  }

  const cacheKey = base;
  if (!force && resolveCache.has(cacheKey)) {
    const hit = resolveCache.get(cacheKey);
    if (Date.now() - hit.at < CACHE_TTL) return hit.value;
  }

  const list = candidates(base);
  if (!probe) {
    const value = { ok: true, endpoint: list[0], base, verified: false, version: '', tried: list };
    resolveCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }

  for (const endpoint of list) {
    const hit = await probeEndpoint(endpoint);
    if (hit && hit.ok) {
      const value = {
        ok: true,
        endpoint,
        base,
        verified: true,
        version: hit.version,
        tried: list
      };
      resolveCache.set(cacheKey, { at: Date.now(), value });
      return value;
    }
  }

  // 全部候选都失败 —— 判断是网络不通还是路径不对
  const reachable = await probeReachability(base);
  const triedPaths = list.map((u) => shortPath(u)).join('、');

  // 先看看同机有没有可用的 Zabbix —— 有就直接告诉用户该填什么
  let local = null;
  try {
    local = await discoverLocalZabbix();
  } catch (e) {
    local = null;
  }
  const localHint = local
    ? `已在本机找到可用的 Zabbix：${local.endpoint} —— 请直接填 ${local.host}。`
    : '';

  // 探测不到 ≠ 不能保存。
  // 「只要与 zabbix 互通就可连接」—— 平台不预判连通性，
  // 把最可能的端点连同诊断一起返回，由使用方决定是否先存下来。
  const value = reachable.ok
    ? {
        ok: false,
        soft: true,
        reason: 'not-found',
        base,
        endpoint: list[0],
        tried: list,
        error: `已连上 ${reachable.host}，但没找到 Zabbix API 接口。已尝试：${triedPaths}。` +
          (local ? ` 本机可用的 Zabbix 是 ${local.host}，请改填该地址。` : ''),
        hint: (localHint ? localHint + ' ' : '') +
          '若 Zabbix 与平台在同一台机器上，请填容器名或服务名（如 zabbix-web:8080）而不是宿主机 IP —— ' +
          '宿主机上通常不映射 Zabbix 端口。也请确认端口是否写全（如 171.12.200.244:8080）。'
      }
    : {
        ok: false,
        soft: true,
        reason: 'unreachable',
        base,
        endpoint: list[0],
        tried: list,
        error: `连不上 ${reachable.host}。` + (local ? ` 本机可用的 Zabbix 是 ${local.host}，请改填该地址。` : ''),
        hint: (localHint ? localHint + ' ' : '') +
          '请检查网络连通性与端口（Zabbix API 默认 80/443，容器映射端口以实际为准；' +
          '同机部署建议用容器名如 zabbix-web:8080）。'
      };
  resolveCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

/** 只探测主机可达性（TCP + HTTP 任意响应即认为可达） */
function probeReachability(base) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(base);
    } catch (e) {
      resolve({ ok: false, host: String(base) });
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      {
        method: 'GET',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: '/',
        timeout: 5000
      },
      () => resolve({ ok: true, host: u.hostname + (u.port ? ':' + u.port : '') })
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, host: u.hostname + (u.port ? ':' + u.port : '') }); });
    req.on('error', () => resolve({ ok: false, host: u.hostname + (u.port ? ':' + u.port : '') }));
    req.end();
  });
}

function shortPath(url) {
  try {
    const u = new URL(url);
    return u.pathname;
  } catch (e) {
    return url;
  }
}

/**
 * 发现**同机**（平台所在主机/容器网络内）可用的 Zabbix。
 *
 * 场景：用户填了宿主机的 IP，但 Zabbix 与平台同机部署、只在容器网络内可达，
 * 宿主 IP 上自然找不到 API。此时与其让用户自己猜容器名，
 * 不如主动扫一遍常见名字，直接把能用的地址告诉他。
 *
 * 候选按常见程度排序：容器/服务名优先，其次本机回环。
 */
const LOCAL_CANDIDATES = [
  'zabbix-web:8080',
  'zabbix-web:80',
  'zabbix-server:8080',
  'zabbix-server:80',
  'zabbix:8080',
  'zabbix:80',
  '127.0.0.1:8080',
  '127.0.0.1:80',
  'localhost:8080'
];

async function discoverLocalZabbix() {
  // 全部候选**并发**探测，取第一个命中的。
  // 串行的话：9 个主机 × 2 条路径 × 8 秒超时 = 最坏 2 分钟，用户会以为页面卡死。
  const attempts = [];
  for (const host of LOCAL_CANDIDATES) {
    for (const endpoint of candidates('http://' + host)) {
      attempts.push({ host, endpoint });
    }
  }
  // 发现阶段用短超时 —— 容器/本机网络延迟极低，2 秒足够；
  // 真正连不上的候选会快速失败（ECONNREFUSED），不会真的等满。
  const results = await Promise.all(attempts.map((a) =>
    probeEndpoint(a.endpoint, 2500).then((hit) => (hit && hit.ok ? { ...a, version: hit.version } : null))
  ));
  const found = results.find(Boolean);
  return found || null;
}

/** 清缓存（保存配置后调用） */
function clearCache() {
  resolveCache.clear();
}

module.exports = {
  normalizeBase,
  candidates,
  probeEndpoint,
  resolveEndpoint,
  probeReachability,
  discoverLocalZabbix,
  clearCache,
  CANDIDATE_PATHS,
  LOCAL_CANDIDATES,
  DEFAULT_TIMEOUT
};
