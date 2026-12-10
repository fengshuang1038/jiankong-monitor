'use strict';
/**
 * Zabbix 连接凭据验证 —— 只验证，不落盘。
 *
 * 供设置页「测试连接」用：用户填完地址+账号+密码后点一下，
 * 立刻知道能不能连上、错在哪一步。
 *
 * 错误分类（对应前端提示）：
 *   auth_failed    账号或密码错误
 *   no_permission  账号有效但权限不足
 *   unreachable    连不上服务器
 *   not_zabbix     端点不是 Zabbix API
 *   unknown        其它错误
 */

const http = require('http');
const https = require('https');

const DEFAULT_TIMEOUT = 10000;

function postJson(endpoint, payload, timeoutMs, token) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(endpoint);
    } catch (e) {
      resolve({ ok: false, error: 'API 地址不合法', kind: 'unknown' });
      return;
    }
    const mod = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify(payload);
    // ⚠️ Content-Type 必须是 application/json-rpc —— 有些 Zabbix 前置代理
    // （如 nginx/网关）只放行 json-rpc 类型，用 application/json 会被拒。
    const headers = {
      'Content-Type': 'application/json-rpc',
      'Accept': 'application/json',
      'Content-Length': Buffer.byteLength(body)
    };
    // Zabbix 6.4+ 用 Authorization: Bearer 传会话令牌（更早版本用 body 里的 auth 字段）
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = mod.request(
      {
        method: 'POST',
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + (u.search || ''),
        headers,
        timeout: timeoutMs || DEFAULT_TIMEOUT
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; if (data.length > 65536) req.destroy(); });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            resolve({ error: '服务器返回的不是合法 JSON', kind: 'unknown' });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ error: '连接超时', kind: 'unreachable' }); });
    req.on('error', (err) => resolve({ error: friendlyNetError(err), kind: 'unreachable' }));
    req.write(body);
    req.end();
  });
}

function friendlyNetError(err) {
  const code = err && err.code ? err.code : '';
  if (code === 'ECONNREFUSED') return '连接被拒绝（服务器或端口没开）';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败';
  if (code === 'ETIMEDOUT' || code === 'ECONNRESET') return '连接超时或被重置';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达';
  return err && err.message ? err.message : '网络错误';
}

/**
 * 用账号密码验证连接。
 *
 * @returns {Promise<{ok:boolean, version?:string, hostCount?:number,
 *                     error?:string, hint?:string, kind?:string}>}
 */
async function checkCredentials(endpoint, username, password) {
  if (!username || !String(username).trim()) {
    return { ok: false, kind: 'missing_username', error: '请填写 Zabbix 账号' };
  }
  if (!password) {
    return { ok: false, kind: 'missing_password', error: '请填写 Zabbix 密码' };
  }

  // 1) 登录
  const login = await postJson(endpoint, {
    jsonrpc: '2.0',
    method: 'user.login',
    params: { username: String(username).trim(), password: String(password) },
    id: 1
  });

  if (login.error) {
    const raw = String(login.error.data || login.error.message || '');
    return classifyLoginError(raw, login.error);
  }
  const token = login.result;
  if (!token) {
    return { ok: false, kind: 'auth_failed', error: '登录失败：服务器未返回会话令牌' };
  }

  // 2) 用令牌取主机数 —— 验证权限与实际可用性
  //
  // 「只要与 zabbix 互通就可连接」：**登录成功即视为已连通**。
  // host.get 读不到数据属于「数据读取受限」，是另一回事（前置网关限制 /
  // Apache 不转发 Authorization 头等），不应把整个连接判为失败。
  const version = await getVersion(endpoint);
  const hosts = await postJson(endpoint, {
    jsonrpc: '2.0',
    method: 'host.get',
    params: { output: ['hostid'], limit: 1 },
    id: 2
  }, DEFAULT_TIMEOUT, token);

  if (hosts.error) {
    const limited = await classifyDataLimited(hosts.error, token, endpoint);
    const raw = String(hosts.error.data || hosts.error.message || '');
    if (limited) {
      return {
        ok: true,
        connected: true,
        limited: true,
        version,
        hostCount: null,
        error: limited.error,
        hint: limited.hint,
        message: '已连通 Zabbix（登录成功），但数据接口读取受限'
      };
    }
    return {
      ok: true,
      connected: true,
      limited: true,
      version,
      hostCount: null,
      error: '已登录，但读取设备列表失败：' + raw,
      message: '已连通 Zabbix（登录成功），但读取数据失败'
    };
  }

  // 3) 取总数（host.get 带 countOutput）
  const counted = await postJson(endpoint, {
    jsonrpc: '2.0',
    method: 'host.get',
    params: { countOutput: true, limit: 1 },
    id: 3
  }, DEFAULT_TIMEOUT, token);
  const hostCount = counted && counted.result ? Number(counted.result) || 0 : 0;

  return { ok: true, version, hostCount, token };
}

/**
 * 用 user.checkAuthentication 确认令牌是否仍然有效。
 *
 * Zabbix 5.0+ 的该方法接受 params.sessionid（或 6.4+ 的 Bearer 头）。
 * 返回 valid=true 表示「凭据没问题，问题在别处」。
 */
async function checkAuthentication(endpoint, token) {
  if (!token) return { valid: false };
  const withHeader = await postJson(endpoint, {
    jsonrpc: '2.0',
    method: 'user.checkAuthentication',
    params: {},
    id: 10
  }, DEFAULT_TIMEOUT, token);
  if (withHeader && withHeader.result) return { valid: true };

  const withParam = await postJson(endpoint, {
    jsonrpc: '2.0',
    method: 'user.checkAuthentication',
    params: { sessionid: token },
    id: 11
  }, DEFAULT_TIMEOUT);
  if (withParam && withParam.result) return { valid: true };

  return { valid: false };
}

/**
 * 判断「登录成功但数据方法被拒」的具体原因。
 *
 * 会话有效 → 说明凭据没问题，问题在数据接口这一侧（网关限制 / Apache 不转发头）。
 * 会话无效 → 才是权限或令牌问题。
 */
async function classifyDataLimited(err, token, endpoint) {
  const raw = String((err && (err.data || err.message)) || '');
  if (!/Not authorized/i.test(raw) && !/re-login/i.test(raw) && !/Invalid params/i.test(raw)) {
    return null;
  }
  const authd = await checkAuthentication(endpoint, token);
  if (authd.valid) {
    return {
      error: '已连通，但该 Zabbix 的数据接口读取受限',
      hint: '会话有效，但 host.get 被拒绝。两种常见原因：\n' +
        '① 该实例前置网关只放行了登录接口，未放行 API 数据接口；\n' +
        '② Zabbix 前面是 Apache + PHP-FPM，而 mod_proxy_fcgi 默认不转发 Authorization 头 —— ' +
        '需在 Zabbix 的 Apache 配置里加 ' +
        '`<IfModule setenvif_module>SetEnvIfNoCase ^Authorization$ "(.+)" HTTP_AUTHORIZATION=$1</IfModule>`。\n' +
        '旁证：apiinfo.version / user.login 这类免认证方法都正常，只有带令牌的数据方法失败。'
    };
  }
  return {
    error: '已连通，但会话无法读取数据',
    hint: '该账号可能权限不足，或该 Zabbix 要求用 API Token 而非账号密码'
  };
}

async function getVersion(endpoint) {
  const r = await postJson(endpoint, { jsonrpc: '2.0', method: 'apiinfo.version', params: {}, id: 9 });
  return r && r.result ? String(r.result) : '';
}

/** 把 Zabbix 的登录错误翻译成用户能懂的中文 */
function classifyLoginError(raw, err) {
  const text = String(raw || '');
  if (/Incorrect user name or password/i.test(text) || /incorrect user name or password/i.test(text)) {
    return {
      ok: false,
      kind: 'auth_failed',
      error: '账号或密码错误',
      hint: '请核对 Zabbix 的账号与密码（注意区分大小写，密码末尾不要多空格）'
    };
  }
  if (/account is temporarily blocked/i.test(text)) {
    return {
      ok: false,
      kind: 'blocked',
      error: '账号被临时锁定',
      hint: '连续输错会触发锁定，等待解锁后再试，或联系管理员重置'
    };
  }
  if (/Session terminated, re-login/i.test(text)) {
    return {
      ok: false,
      kind: 'session_lost',
      error: '会话已失效，请重新登录',
      hint: '该 Zabbix 可能要求使用 API Token 而非账号密码'
    };
  }
  if (/Not authorized/i.test(text)) {
    return {
      ok: false,
      kind: 'no_permission',
      error: '账号权限不足',
      hint: '该账号能登录但没有读取权限，请改用管理员账号或 API Token'
    };
  }
  if (/Application error/i.test(text)) {
    return { ok: false, kind: 'auth_failed', error: '登录被拒绝：' + (text || 'Application error') };
  }
  return {
    ok: false,
    kind: 'unknown',
    error: '连接失败：' + (text || (err && err.message) || '未知错误')
  };
}

module.exports = { checkCredentials, classifyLoginError, friendlyNetError, checkAuthentication };
