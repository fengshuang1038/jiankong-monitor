'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zabbix = require('./lib/zabbix');
const demo = require('./lib/demo');
const manage = require('./lib/manage');
const alertsExport = require('./lib/alerts-export');
const hostMetrics = require('./lib/host-metrics');
const hostDetail = require('./lib/host-detail');
const zparams = require('./lib/zabbix-params');
const serverConf = require('./lib/server-conf');
const ops = require('./lib/ops');
const publicUrl = require('./lib/public-url');
const cliTerminal = require('./lib/cli-terminal');
const snmpProbe = require('./lib/snmp-probe');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function isAuthError(err) {
  return /not authorized|unauthorized|invalid token|认证失败/i.test(err.message || '');
}

/**
 * 用户输入错误 → 400，而不是 500。
 *
 * 「请选择要导出的模板」「值格式不对」这类是调用方传参不对，
 * 报 500 会让监控/日志把它当成服务端故障，掩盖真正的错误。
 */
function isInputError(err) {
  const msg = String((err && err.message) || '');
  return /请选择|格式不对|只能是|必须是|需在|不能填|不能带|未知的|没有要|不能为空|不合法|未知参数|未挂载|缺少或非法|非法|缺少/i.test(msg);
}

/** 按错误性质返回合适的 HTTP 状态码 */
function sendApiError(res, err, fallbackStatus) {
  const status = isInputError(err) ? 400 : (fallbackStatus || 500);
  return sendJson(res, status, { error: err.message });
}

function fallbackHeaders(reason) {
  return { 'X-Monitor-Fallback': encodeURIComponent(reason) };
}

// 静态资源版本号 —— 每次构建变化，用于给 CSS/JS 加 ?v= 打破浏览器缓存。
// ⚠️ 没有它，用户会一直用旧的 app.js（提示文案改了但界面不变），排查起来极费时间。
let ASSET_VERSION = '0';
try {
  ASSET_VERSION = fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim() || '0';
} catch (e) {
  ASSET_VERSION = '0';
}
const ASSET_VERSION_STAMP = ASSET_VERSION + '-' + (() => {
  try {
    const st = fs.statSync(path.join(PUBLIC_DIR, 'js', 'app.js'));
    return String(st.mtimeMs | 0);
  } catch (e) {
    return '0';
  }
})();

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '/index.html') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('页面不存在');
      return;
    }
    let body = data;
    // index.html 注入资源版本号 —— 部署新版本后浏览器必然重新拉 JS/CSS
    if (rel === '/index.html') {
      body = Buffer.from(
        body.toString('utf8')
          .replace(/(["'])\/js\/app\.js\1/g, '$1/js/app.js?v=' + ASSET_VERSION_STAMP + '$1')
          .replace(/(["'])\/css\/style\.css\1/g, '$1/css/style.css?v=' + ASSET_VERSION_STAMP + '$1'),
        'utf8'
      );
    }
    const etag = 'W/"' + Buffer.byteLength(body) + '-' +
      require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 12) + '"';
    // 304 协商 + no-cache：浏览器可缓存但每次都要校验，避免拿到过期脚本
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Content-Length': body.length,
      ETag: etag,
      'Cache-Control': 'no-cache'
    });
    res.end(body);
  });
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
  });
}

function sendDownload(res, filename, content, contentType) {
  // HTTP 头必须是 ASCII；中文名只放在 RFC5987 的 filename* 中，
  // filename 用 ASCII 回退名，否则 Node 会抛 Invalid character in header content
  const raw = String(filename || 'download');
  const fallback = raw.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(raw)}`,
    'Cache-Control': 'no-store'
  });
  res.end(content);
}

function isDemo() {
  const config = zabbix.loadConfig();
  return Boolean(config.demo) || !config.zabbixUrl;
}

/**
 * 给设备详情补上「对外显示地址」。
 *
 * 详情里的 host 来自 fetchHosts（有 30s 缓存），所以映射必须放在响应边界，
 * 不能写进 normalizeHost —— 否则不同入口访问平台会串味。
 */
function withDisplayHostDetail(detail) {
  if (!detail || typeof detail !== 'object') return detail;
  if (!detail.host) return detail;
  return { ...detail, host: publicUrl.withDisplayAddress(detail.host) };
}

/* ================= Zabbix 反向代理（/zabbix/* → 容器内 Zabbix Web） ================= */

/**
 * 把平台的 /zabbix/ 前缀反向代理到容器内的 Zabbix Web。
 *
 * 目的：Zabbix Web 只在 docker 网络内可达，外部拿到的容器名地址
 * （http://zabbix-web:8080/api_jsonrpc.php）复制出去是没法用的。
 * 由平台自己转发一份，对外就是一个能直接用的地址：
 *   http://<平台实际地址>:8080/zabbix/api_jsonrpc.php
 *
 * 注意：
 * - 只做转发，不做鉴权。Zabbix 自身的账号/Token 鉴权照常生效，
 *   所以外部用这个地址调 API 仍然需要 Zabbix 凭据。
 * - Set-Cookie 的 Path 必须从 / 改成 /zabbix，否则浏览器会把
 *   zbx_session 发到平台的其它路径上。
 * - Zabbix 前端页面内部用绝对路径（/zabbix/... 之外的 /js、/styles），
 *   所以本代理主要服务 API（api_jsonrpc.php）；页面跳转由前端处理。
 */
function proxyZabbix(req, res, pathname, query) {
  const config = zabbix.loadConfig();
  const base = publicUrl.proxyBaseOf(config.zabbixUrl);
  if (!base) {
    return sendJson(res, 503, { error: '尚未配置 Zabbix API 地址，无法提供对外转发。' });
  }
  // /zabbix/api_jsonrpc.php → /api_jsonrpc.php
  const rest = pathname.replace(/^\/zabbix/, '') || '/';
  const basePath = new URL(base).pathname.replace(/\/+$/, '');
  const finalUrl = new URL(base);
  finalUrl.pathname = basePath + (rest.startsWith('/') ? rest : '/' + rest);
  finalUrl.search = query ? '?' + query : '';
  const client = finalUrl.protocol === 'https:' ? https : http;

  const headers = { ...req.headers };
  // Host 必须换成目标主机，否则 Zabbix 会按 Host 生成跳转地址
  headers.host = finalUrl.host;

  const proxyReq = client.request(finalUrl, {
    method: req.method,
    headers
  }, (proxyRes) => {
    const outHeaders = { ...proxyRes.headers };
    // Cookie 路径改写：只在 /zabbix 前缀下携带 Zabbix 会话
    const setCookie = outHeaders['set-cookie'];
    if (Array.isArray(setCookie)) {
      outHeaders['set-cookie'] = setCookie.map((line) => {
        if (/path=\//i.test(line)) return line.replace(/path=\/[^;]*/i, 'path=/zabbix');
        return line + '; Path=/zabbix';
      });
    }
    delete outHeaders['content-length'];
    delete outHeaders['transfer-encoding'];
    res.writeHead(proxyRes.statusCode || 502, outHeaders);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    sendJson(res, 502, { error: '转发到 Zabbix 失败：' + err.message });
  });

  if (req.method === 'GET' || req.method === 'HEAD') {
    proxyReq.end();
    return;
  }
  req.pipe(proxyReq);
  return undefined;
}

async function handleApi(req, res, pathname) {
  const config = zabbix.loadConfig();
  const query = new URL(req.url, 'http://localhost').searchParams;

  if (pathname === '/api/health' && req.method === 'GET') {
    const publicCfg = zabbix.publicConfig(config);
    return sendJson(res, 200, {
      ok: true,
      demo: Boolean(isDemo()),
      zabbixUrl: publicCfg.zabbixUrl ? 'configured' : '',
      authMode: publicCfg.authMode,
      uptime: Math.round(process.uptime())
    });
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, zabbix.publicConfig(config));
  }

  // 设备详情「CLI 登录」入口的元信息（只返回协议/地址/端口/用户名，绝不返回口令）
  if (pathname === '/api/hosts/terminal-info' && req.method === 'GET') {
    if (isDemo()) return sendJson(res, 200, { available: false, reason: '演示模式不支持设备终端登录' });
    const hostId = (query.get('hostid') || '').trim();
    try {
      const target = await cliTerminal.resolveCliTarget(hostId);
      return sendJson(res, 200, cliTerminal.publicTargetInfo(target));
    } catch (err) {
      if (isAuthError(err)) return sendJson(res, 200, { available: false, reason: 'Zabbix 登录失败，请检查连接配置' });
      return sendJson(res, 502, { available: false, reason: '读取 CLI 登录配置失败：' + err.message });
    }
  }

  if (pathname === '/api/config' && req.method === 'POST') {
    const patch = await readBody(req);
    if (patch.token === '') patch.token = '';

    // 用户可能只填「服务器地址」（如 171.12.200.248）——
    // 这里自动探测出完整的 API 端点再落盘。
    //
    // 「只要与 zabbix 互通就可连接」：探测不到也**不阻断保存**——
    //   地址格式非法（存下去就是垃圾）→ 400；
    //   探测不到接口（可能只是网络此刻不通）→ 仍然保存最可能的端点，
    //   并在响应里带上诊断，由使用方决定。
    let addressWarning = '';
    let addressHint = '';
    // 用户可能填「127.0.0.1/zabbix/api_jsonrpc.php」—— 带了路径所以跳过下面的探测，
    // 但缺协议前缀会让 fetch('127.0.0.1/...') 直接抛 "Failed to parse URL"。
    // 先补齐协议再走后续逻辑。
    if (patch.zabbixUrl && /^[^a-z][^:]*\/api_jsonrpc\.php/i.test(patch.zabbixUrl)) {
      patch.zabbixUrl = 'http://' + String(patch.zabbixUrl).replace(/^\/+/, '');
    }
    if (patch.zabbixUrl && !/api_jsonrpc\.php(\?|$)/i.test(patch.zabbixUrl)) {
      const endpoint = require('./lib/zabbix-endpoint');
      const resolved = await endpoint.resolveEndpoint(patch.zabbixUrl, { force: true });
      if (!resolved.ok && resolved.soft === false) {
        return sendJson(res, 400, {
          error: resolved.error || '无法解析 Zabbix 服务器地址',
          hint: resolved.hint || '',
          stage: 'address'
        });
      }
      if (!resolved.ok) {
        // 探测不到：保存最可能的端点（用户填的地址 + 标准 API 路径）
        patch.zabbixUrl = resolved.endpoint || patch.zabbixUrl;
        addressWarning = resolved.error || '尚未连通 Zabbix，已按填写内容保存';
        addressHint = resolved.hint || '';
      } else {
        patch.zabbixUrl = resolved.endpoint;
      }
    }

    // 用户在设置页看到的是「对外可用地址」（平台的 /zabbix/ 转发入口）。
    // 如果他原样保存，平台内部不能改用这个地址 —— 那会绕一圈自己代理自己。
    // 这里把它换回内部地址，保持内部走容器内快速通道。
    if (patch.zabbixUrl && publicUrl.isOwnProxyUrl(patch.zabbixUrl, publicUrl.getPublicBase())) {
      patch.zabbixUrl = config.zabbixUrl;
    }
    const saved = zabbix.saveConfig(patch);
    hostMetrics.clearCache();
    require('./lib/zabbix-endpoint').clearCache();
    const pub = zabbix.publicConfig(saved);
    if (addressWarning) {
      pub.warning = addressWarning;
      pub.hint = addressHint;
    }
    return sendJson(res, 200, pub);
  }

  // ---------- Zabbix 连接向导 ----------
  //
  // 设置页只需用户填「服务器地址 + 账号 + 密码」，
  // 这两个接口负责把地址解析成 API 端点并验证凭据。
  if (pathname === '/api/zabbix/resolve' && req.method === 'POST') {
    const body = await readBody(req);
    const endpoint = require('./lib/zabbix-endpoint');
    const result = await endpoint.resolveEndpoint(body.address || body.zabbixUrl || '', { force: !!body.force });
    if (!result.ok) {
      // 探测失败时，把「当前已配置且可用的地址」一并返回 ——
      // 用户多半是照着地址框里的值填的，指出现成可用地址最省事
      const current = config.zabbixUrl || '';
      if (current) {
        result.currentEndpoint = current;
        result.hint = (result.hint ? result.hint + '\n' : '')
          + `当前平台已配置的可用地址是 ${current}，可直接填这个。`;
      }
    }
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/zabbix/test-connection' && req.method === 'POST') {
    const body = await readBody(req);
    const endpoint = require('./lib/zabbix-endpoint');
    // 1) 先解析地址
    const resolved = await endpoint.resolveEndpoint(body.address || body.zabbixUrl || '', { force: true });
    if (!resolved.ok) {
      return sendJson(res, 200, { ok: false, stage: 'address', ...resolved });
    }
    // 2) 再用填写的账号密码验证凭据（不落盘）
    //
    // 「只要与 zabbix 互通就可连接」：
    //   地址探测不到 → 不阻断，改用最可能的端点继续试（网络可能只是此刻不通）；
    //   凭据有效 → 即视为已连通（数据接口受限只是附带的提醒，不是连接失败）。
    const probe = require('./lib/zabbix-probe');
    const target = resolved.ok ? resolved.endpoint : (resolved.endpoint || resolved.base);
    const auth = await probe.checkCredentials(target, body.username, body.password);
    if (!auth.ok) {
      return sendJson(res, 200, {
        ok: false,
        stage: 'auth',
        endpoint: target,
        version: resolved.version,
        error: auth.error,
        hint: auth.hint,
        addressNotice: resolved.ok ? '' : (resolved.error || '')
      });
    }
    return sendJson(res, 200, {
      ok: true,
      connected: true,
      limited: Boolean(auth.limited),
      endpoint: target,
      version: resolved.version || auth.version,
      hostCount: auth.hostCount,
      error: auth.error || '',
      hint: auth.hint || '',
      message: auth.message || '连接成功'
    });
  }

  if (pathname === '/api/cache/clear' && req.method === 'POST') {
    zabbix.clearCache();
    hostMetrics.clearCache();
    hostDetail.clearCache();
    return sendJson(res, 200, { ok: true });
  }

  // ---------- Zabbix 参数管理（设置页） ----------
  if (pathname.startsWith('/api/zabbix-params/')) {
    const action = pathname.slice('/api/zabbix-params/'.length);
    const isWrite = req.method === 'POST';
    if (!['GET', 'POST'].includes(req.method)) return sendJson(res, 405, { error: '不支持的请求方法' });
    // 采集间隔 / 超时 / 宏 都走 Zabbix API，演示模式下没有真实数据可改
    const needsZabbix = ['collection', 'timeouts', 'macros'].includes(action);
    if (isWrite && needsZabbix && isDemo()) {
      return sendJson(res, 403, { error: '演示模式不支持写入，请先在设置页连接 Zabbix。' });
    }
    try {
      if (action === 'collection') {
        if (!isWrite) return sendJson(res, 200, await zparams.fetchCollection());
        const body = await readBody(req);
        if (body.preview) return sendJson(res, 200, await zparams.previewCollection(body));
        return sendJson(res, 200, await zparams.updateCollection(body));
      }
      if (action === 'timeouts') {
        if (!isWrite) return sendJson(res, 200, await zparams.fetchTimeouts());
        const body = await readBody(req);
        return sendJson(res, 200, await zparams.updateTimeouts(body));
      }
      if (action === 'macros') {
        if (!isWrite) return sendJson(res, 200, await zparams.fetchMacros(query.get('keyword') || ''));
        const body = await readBody(req);
        return sendJson(res, 200, await zparams.updateMacro(body));
      }
      if (action === 'server') {
        if (!isWrite) {
          // 环境变量映射：把配置文件里的 ${ZBX_XXX} 占位符还原成实际生效值
          const envVars = await ops.readZabbixEnv();
          return sendJson(res, 200, { ...serverConf.listServerParams(envVars), ops: ops.opsStatus() });
        }
        const body = await readBody(req);
        if (body.reset) return sendJson(res, 200, serverConf.resetServerParam(body.reset));
        return sendJson(res, 200, serverConf.updateServerParams(body.params || body));
      }
      if (action === 'server/restart' && isWrite) {
        const result = await ops.restartZabbixServer();
        if (result.ok) serverConf.markApplied();
        return sendJson(res, result.ok ? 200 : 502, result);
      }
      return sendJson(res, 404, { error: '接口不存在' });
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---------- 导出下载（设备 CSV / 模板 XML）----------
  if (pathname === '/api/hosts/export' && req.method === 'GET') {
    if (isDemo()) return sendJson(res, 403, { error: '演示模式不支持导出，请先在设置页连接 Zabbix。' });
    try {
      const result = await manage.exportDevicesCsv({
        type: query.get('type') || '',
        group: query.get('group') || '',
        keyword: query.get('keyword') || ''
      });
      return sendDownload(res, result.filename, result.content, 'text/csv; charset=utf-8');
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendApiError(res, err);
    }
  }

  // 设备导入模板（静态生成，演示模式也可下载，便于先了解格式）
  if (pathname === '/api/hosts/import-template' && req.method === 'GET') {
    const result = manage.deviceImportTemplate();
    return sendDownload(res, result.filename, result.content, 'text/csv; charset=utf-8');
  }

  // 告警导出 CSV：支持多维筛选（主机 / 等级 / 时间范围 / 确认状态 / 问题状态）
  // scope=current 用 problem.get（与告警页所见完全一致）
  // scope=history 用 event.get（含已恢复的历史告警）
  if (pathname === '/api/alerts/export' && req.method === 'GET') {
    if (isDemo()) return sendJson(res, 403, { error: '演示模式不支持导出，请先在设置页连接 Zabbix。' });
    try {
      const rawIds = query.get('eventids') || '';
      const eventids = rawIds
        ? rawIds.split(',').map((id) => id.trim()).filter(Boolean).slice(0, 5000)
        : [];
      const result = await alertsExport.exportAlertsCsv(alertsExport.buildFilter(query, eventids));
      return sendDownload(res, result.filename, result.content, 'text/csv; charset=utf-8');
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendApiError(res, err);
    }
  }

  // 告警导出预览：只返回条数与分布，用于下载前确认筛选效果
  if (pathname === '/api/alerts/export/preview' && req.method === 'GET') {
    if (isDemo()) return sendJson(res, 403, { error: '演示模式不支持导出，请先在设置页连接 Zabbix。' });
    try {
      const rawIds = query.get('eventids') || '';
      const eventids = rawIds
        ? rawIds.split(',').map((id) => id.trim()).filter(Boolean).slice(0, 5000)
        : [];
      const result = await alertsExport.previewAlerts(alertsExport.buildFilter(query, eventids));
      return sendJson(res, 200, result);
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendApiError(res, err);
    }
  }

  if (pathname === '/api/templates/export' && req.method === 'GET') {
    if (isDemo()) return sendJson(res, 403, { error: '演示模式不支持导出，请先在设置页连接 Zabbix。' });
    try {
      const result = await manage.exportTemplatesXml(query.get('templateids') || '');
      return sendDownload(res, result.filename, result.content, 'application/xml; charset=utf-8');
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendApiError(res, err);
    }
  }

  const writeEndpoints = [
    '/api/hosts/create',
    '/api/hosts/snmp-probe',
    '/api/hosts/delete',
    '/api/hosts/import',
    '/api/hosts/templates',
    '/api/hosts/update',
    '/api/groups/create',
    '/api/groups/update',
    '/api/groups/delete',
    '/api/groups/members',
    '/api/alerts/acknowledge',
    '/api/alerts/severity',
    '/api/templates/import'
  ];
  if (writeEndpoints.includes(pathname)) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: '不支持的请求方法' });
    if (isDemo()) return sendJson(res, 403, { error: '演示模式不支持写入，请先在设置页连接 Zabbix。' });
    const bodyLimits = {
      '/api/templates/import': 16 * 1024 * 1024,
      '/api/hosts/import': 4 * 1024 * 1024
    };
    try {
      const payload = await readBody(req, bodyLimits[pathname]);
      if (pathname === '/api/hosts/snmp-probe') {
        return sendJson(res, 200, await snmpProbe.probeSnmp(payload));
      }
      if (pathname === '/api/hosts/create') {
        return sendJson(res, 200, await zabbix.createHost(payload));
      }
      if (pathname === '/api/hosts/delete') {
        return sendJson(res, 200, await manage.deleteHosts(payload.hostids || payload.ids));
      }
      if (pathname === '/api/hosts/update') {
        return sendJson(res, 200, await zabbix.updateHost(payload));
      }
      if (pathname === '/api/hosts/import') {
        return sendJson(res, 200, await manage.importDevices(payload));
      }
      if (pathname === '/api/hosts/templates') {
        return sendJson(res, 200, await manage.linkHostTemplates(payload.hostid, payload.templateids, payload.action));
      }
      if (pathname === '/api/templates/import') {
        return sendJson(res, 200, await manage.importTemplateXml(payload.source || payload.xml));
      }
      if (pathname === '/api/groups/create') {
        return sendJson(res, 200, await manage.createGroup(payload.name));
      }
      if (pathname === '/api/groups/update') {
        return sendJson(res, 200, await manage.renameGroup(payload.id || payload.groupid, payload.name));
      }
      if (pathname === '/api/groups/delete') {
        return sendJson(res, 200, await manage.deleteGroups(payload.groupids || payload.ids));
      }
      if (pathname === '/api/groups/members') {
        return sendJson(res, 200, await manage.assignGroupMembers(
          payload.hostids, payload.groupid, payload.action || 'add'
        ));
      }
      if (pathname === '/api/alerts/acknowledge') {
        return sendJson(res, 200, await zabbix.acknowledgeEvents(payload.eventids, payload.message));
      }
      return sendJson(res, 200, await zabbix.changeEventSeverity(payload.eventids, payload.severity, payload.message));
    } catch (err) {
      console.error('[api]', pathname, err.message);
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: '不支持的请求方法' });
  }

  if (pathname === '/api/items') {
    const hostId = query.get('hostid') || '';
    try {
      return sendJson(res, 200, isDemo() ? demo.items(hostId) : await zabbix.fetchItems(hostId));
    } catch (err) {
      console.error('[api]', pathname, err.message);
      if (isAuthError(err)) return sendJson(res, 200, demo.items(hostId), fallbackHeaders(err.message));
      // 参数非法是用户输入问题（400），不是 Zabbix 连不上（502）
      if (isInputError(err)) return sendJson(res, 400, { error: err.message });
      return sendJson(res, 502, { error: '连接 Zabbix 失败：' + err.message });
    }
  }

  // 主机资源指标：CPU / 内存 / 硬盘使用率与进程数
  // 可选 hostids=10084,10085 指定主机；不传则返回全部主机
  if (pathname === '/api/hosts/metrics') {
    const hostIds = hostMetrics.normalizeHostIds(query.get('hostids') || '');
    try {
      if (isDemo()) return sendJson(res, 200, demo.hostMetrics(hostIds));
      const result = await hostMetrics.fetchHostMetrics(hostIds, query.get('force') === '1');
      return sendJson(res, 200, result);
    } catch (err) {
      console.error('[api]', pathname, err.message);
      if (isAuthError(err)) return sendJson(res, 200, demo.hostMetrics(hostIds), fallbackHeaders(err.message));
      // 参数非法是用户输入问题（400），不是 Zabbix 连不上（502）
      if (isInputError(err)) return sendJson(res, 400, { error: err.message });
      return sendJson(res, 502, { error: '连接 Zabbix 失败：' + err.message });
    }
  }

  // 设备详情：点击设备名称后展示占用率、温度、功率、网络接口状态与吞吐率等
  if (pathname === '/api/hosts/detail') {
    const hostId = query.get('hostid') || '';
    try {
      if (isDemo()) return sendJson(res, 200, demo.hostDetail(hostId));
      const result = await hostDetail.fetchHostDetail(hostId, query.get('force') === '1');
      return sendJson(res, 200, withDisplayHostDetail(result));
    } catch (err) {
      console.error('[api]', pathname, err.message);
      if (isAuthError(err)) return sendJson(res, 200, demo.hostDetail(hostId), fallbackHeaders(err.message));
      // 参数非法是用户输入问题（400），不是 Zabbix 连不上（502）
      if (isInputError(err)) return sendJson(res, 400, { error: err.message });
      // 参数非法是用户输入问题（400），不是 Zabbix 连不上（502）
      if (isInputError(err)) return sendJson(res, 400, { error: err.message });
      return sendJson(res, 502, { error: '连接 Zabbix 失败：' + err.message });
    }
  }

  // 接口流量曲线：按接口名查 Zabbix 历史/趋势数据，供详情页画流量曲线
  if (pathname === '/api/hosts/interface-history') {
    const hostId = query.get('hostid') || '';
    const ifname = query.get('name') || query.get('ifname') || '';
    const range = query.get('range') || '24h';
    try {
      if (isDemo()) return sendJson(res, 200, demo.interfaceHistory(hostId, ifname, range));
      const result = await hostDetail.fetchInterfaceHistory(hostId, ifname, range);
      return sendJson(res, 200, result);
    } catch (err) {
      console.error('[api]', pathname, err.message);
      if (isAuthError(err)) {
        return sendJson(res, 200, demo.interfaceHistory(hostId, ifname, range), fallbackHeaders(err.message));
      }
      if (isInputError(err)) return sendJson(res, 400, { error: err.message });
      return sendJson(res, 502, { error: '查询接口流量历史失败：' + err.message });
    }
  }

  const demoData = {
    '/api/overview': demo.overview,
    '/api/hosts': demo.hosts,
    '/api/alerts': demo.problems,
    '/api/meta': demo.meta,
    '/api/templates': () => [],
    '/api/groups': () => []
  };
  try {
    if (!demoData[pathname]) return sendJson(res, 404, { error: '接口不存在' });
    const overviewLimit = Math.max(1, Math.min(200, Number(query.get('recent')) || 5));
    // 仅 /api/overview 需要条数参数；其余 handler 忽略额外入参
    const overviewArg = pathname === '/api/overview' ? overviewLimit : undefined;
    if (isDemo()) return sendJson(res, 200, demoData[pathname](overviewArg));
    const live = {
      '/api/overview': zabbix.fetchOverview,
      '/api/hosts': zabbix.fetchHosts,
      '/api/alerts': zabbix.fetchProblems,
      '/api/meta': zabbix.fetchMeta,
      '/api/templates': manage.fetchTemplates,
      '/api/groups': manage.fetchGroups
    };
    const data = await live[pathname](overviewArg);
    // 设备列表在响应边界补「对外显示地址」（真实 ip 保留在 ip 字段）
    if (pathname === '/api/hosts') return sendJson(res, 200, publicUrl.withDisplayAddresses(data));
    return sendJson(res, 200, data);
  } catch (err) {
    console.error('[api]', pathname, err.message);
    if (isAuthError(err)) {
      return sendJson(res, 200, demoData[pathname](), fallbackHeaders(err.message));
    }
    return sendJson(res, 502, {
      error: '连接 Zabbix 失败：' + err.message,
      hint: '请检查 API 地址、凭据与网络连通性，或切换到演示模式。'
    });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  // 请求上下文：把「用户实际访问平台用的地址」带进整条调用链，
  // 对外地址（Zabbix API 地址、设备的对外显示地址）都按它推导，
  // 零配置且永远与用户看到的一致。
  const ctx = {
    host: req.headers.host || '',
    proto: String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http'
  };
  await publicUrl.runWithRequestContext(ctx, async () => {
    // Zabbix 对外转发：/zabbix/* → 容器内 Zabbix Web
    //
    // Zabbix 官方界面入口（/zabbix）—— 默认开放。
    //
    // 定位：本平台是 Zabbix 的**前端优化与简化层**，官方界面本身是 Zabbix 能力的一部分，
    // 需要时随时可达。设置里关掉它，等价于「只保留精简视图」。
    if (url.pathname === '/zabbix' || url.pathname.startsWith('/zabbix/')) {
      if (!zabbix.loadConfig().allowZabbixProxy) {
        return sendJson(res, 404, {
          error: 'Zabbix 官方界面入口已关闭。如需恢复，请在设置中重新打开。'
        });
      }
      // 没有可用地址时不盲目转发 —— 给出明确提示，而不是让人对着 502 猜
      const cfg = zabbix.loadConfig();
      const internal = cfg.zabbixUrl || '';
      if (!internal || publicUrl.isOwnProxyUrl(internal, publicUrl.getPublicBase())) {
        return sendJson(res, 503, {
          error: '尚未配置可用的 Zabbix 地址，官方界面暂时无法打开。',
          hint: '请先在设置页填写 Zabbix 服务器地址并保存连接。',
          stage: 'address'
        });
      }
      try {
        proxyZabbix(req, res, url.pathname, url.search.replace(/^\?/, ''));
      } catch (err) {
        sendJson(res, 502, { error: '转发到 Zabbix 失败：' + err.message });
      }
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, url.pathname);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }
    serveStatic(req, res, url.pathname);
  });
});

cliTerminal.attach(server);

const port = Number(zabbix.loadConfig().port) || 8080;
server.listen(port, '0.0.0.0', () => {
  const config = zabbix.loadConfig();
  console.log(`简控（Zabbix 前端优化层）已启动: http://localhost:${port}`);
  console.log(`当前模式: ${isDemo() ? '演示数据' : 'Zabbix 实时数据'}`);
  if (!isDemo()) console.log(`Zabbix API: ${config.zabbixUrl}`);
});
