'use strict';

/**
 * 简控运维代理（ops-broker）——「设置 → Zabbix 参数」的一键重启通道。
 *
 * 为什么需要它：
 *   服务端启动参数（进程数 / 缓存 / 超时）改完后必须重启 Zabbix Server 才生效，
 *   而平台容器没有 docker 权限、部署机又没有外网 DNS 装不了 ssh 客户端，
 *   Zabbix 8.0 的 script.execute 又必须绑定 eventid，无法当运维通道用。
 *
 * 做法：单独起一个极小的代理容器持有 docker.sock，只对外暴露一个
 *       「重启 Zabbix Server」的动作，并用共享令牌鉴权。
 *       平台容器本身**不接触** docker.sock，即使平台被攻破也拿不到宿主 root。
 *
 * 零依赖：只用 Node 内置模块。
 */

const http = require('http');
const fs = require('fs');

const PORT = Number(process.env.OPS_PORT || 9099);
const TOKEN = process.env.OPS_TOKEN || '';
const SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const TARGET = process.env.OPS_TARGET_CONTAINER || 'jiankong-zabbix-server';
const AGENT = process.env.OPS_AGENT_CONTAINER || 'jiankong-zabbix-agent';
/** 允许的动作白名单 */
const ALLOWED = new Set(['restart-zabbix-server', 'restart-zabbix-agent', 'read-zabbix-env']);

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

/** 调用 Docker API（走 unix socket） */
function dockerCall(method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ socketPath: SOCKET, method, path: apiPath, headers, timeout: 60000 }, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d.toString(); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch (err) { /* 非 JSON */ }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ ok: true, status: res.statusCode, data: parsed });
        else reject(new Error(`Docker API ${res.statusCode}: ${(parsed && parsed.message) || raw || '未知错误'}`));
      });
    });
    req.on('timeout', () => { req.destroy(new Error('Docker API 调用超时')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 重建容器。
 *
 * 为什么要「重建」而不是「重启」：
 *   zabbix-agent 用 network_mode:"service:zabbix-server" 与 server 共享网络命名空间，
 *   server 容器一旦被重建，其网络命名空间随之更换，agent 里保存的旧命名空间引用立即失效
 *   （表现为 10050 端口 connection refused、自监控接口 available=2）。
 *   restart 不会修复这个引用，只能把 agent 重新拉起来加入新的命名空间。
 *
 * 为什么要「先建后删」：
 *   早期实现是先 DELETE 旧容器再 CREATE 新容器，一旦 CREATE 失败（例如参数不合法），
 *   容器就彻底消失了，只能人工恢复。这里改成先用新名字建好并启动、确认可用后，
 *   才停掉并删除旧容器，最后把新容器改回原名 —— 任何一步失败都不会让服务消失。
 */
async function recreateContainer(name) {
  const info = await dockerCall('GET', `/containers/${name}/json`);
  const src = info.data || {};
  const cfg = src.Config || {};
  const host = src.HostConfig || {};

  const body = {
    Image: cfg.Image,
    Cmd: cfg.Cmd,
    Entrypoint: cfg.Entrypoint,
    Env: cfg.Env,
    Labels: cfg.Labels,
    WorkingDir: cfg.WorkingDir,
    User: cfg.User,
    Hostname: cfg.Hostname,
    HostConfig: {
      NetworkMode: host.NetworkMode,
      RestartPolicy: host.RestartPolicy || { Name: 'unless-stopped' },
      Binds: host.Binds || [],
      LogConfig: host.LogConfig || { Type: 'json-file', Config: {} }
    },
    NetworkingConfig: src.NetworkingConfig || {}
  };
  // 清理 create 接口不接受的字段
  delete body.NetworkingConfig.EndpointsConfig;
  if (body.Hostname === src.Name) delete body.Hostname;
  // 使用 container:xxx 网络模式时不能同时指定 hostname / dns / 域名相关设置，
  // 否则 Docker 返回 400「conflicting options: hostname and the network mode」。
  const netMode = String(host.NetworkMode || '');
  if (netMode.startsWith('container:') || netMode === 'host') {
    delete body.Hostname;
    delete body.ExtraHosts;
  }

  const tempName = `${name}__recreate_${Date.now().toString(36)}`;
  const created = await dockerCall('POST', `/containers/create?name=${encodeURIComponent(tempName)}`, body);
  const id = created.data && created.data.Id;
  await dockerCall('POST', `/containers/${id}/start`);
  const ready = await waitRunning(tempName);
  if (!ready) {
    // 新容器起不来：保留旧容器不动，只清理新容器
    await dockerCall('DELETE', `/containers/${id}?force=1&v=2`).catch(() => {});
    throw new Error(`新容器 ${tempName} 未能启动，旧容器保持原状`);
  }

  // 新容器已就绪，再下线旧容器并改名
  await dockerCall('POST', `/containers/${name}/stop?t=20`).catch(() => {});
  await dockerCall('DELETE', `/containers/${name}?force=1&v=2`).catch(() => {});
  await dockerCall('POST', `/containers/${id}/rename?name=${encodeURIComponent(name)}`);
  return { ok: true, id, name };
}

/** 等待容器进入 running 状态 */
async function waitRunning(name, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await dockerCall('GET', `/containers/${name}/json`);
      const state = res.data && res.data.State;
      if (state && state.Running) return true;
    } catch (err) { /* 容器可能正在重建，稍后重试 */ }
    await sleep(2000);
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // 健康检查
  if (req.method === 'GET' && url.pathname === '/health') {
    const sockOk = fs.existsSync(SOCKET);
    return send(res, 200, { ok: true, socket: sockOk, target: TARGET, actions: Array.from(ALLOWED) });
  }

  if (req.method !== 'POST') return send(res, 405, { error: '不支持的请求方法' });

  // 令牌鉴权
  const auth = String(req.headers['x-ops-token'] || '');
  if (!TOKEN || auth !== TOKEN) return send(res, 403, { error: '令牌无效' });

  const action = url.pathname.replace(/^\//, '');
  if (!ALLOWED.has(action)) return send(res, 404, { error: `不支持的动作：${action}` });

  const started = Date.now();
  try {
    if (action === 'restart-zabbix-server') {
      // 1) 先重启 Zabbix Server，让它加载新的启动参数（容器重启 → 网络命名空间更换）
      await dockerCall('POST', `/containers/${TARGET}/restart?t=30`);
      await waitRunning(TARGET);
      // 2) 再重建自监控 Agent —— 它与 server 共享网络命名空间，
      //    server 重建后旧命名空间引用失效，不重建就会出现 10050 connection refused
      let agentNote = '自监控 Agent 未重建（容器不存在）';
      try {
        await recreateContainer(AGENT);
        await waitRunning(AGENT);
        agentNote = `已重建自监控 Agent（${AGENT}）`;
      } catch (err) {
        agentNote = `自监控 Agent 重建失败：${err.message}`;
      }
      return send(res, 200, {
        ok: true,
        action,
        ms: Date.now() - started,
        message: `已重启 ${TARGET}，${agentNote}`
      });
    }
    if (action === 'restart-zabbix-agent') {
      await recreateContainer(AGENT);
      await waitRunning(AGENT);
      return send(res, 200, { ok: true, action, ms: Date.now() - started, message: `已重建 ${AGENT}` });
    }
    if (action === 'read-zabbix-env') {
      // 读取 Zabbix Server 容器的环境变量。
      // 配置里的 ${ZBX_STARTPINGERS} 这类占位符由 zabbix_server 启动时用环境变量替换，
      // 平台需要知道容器里这些变量的实际取值，才能告诉用户「现在生效的是多少」。
      const info = await dockerCall('GET', `/containers/${TARGET}/json`);
      const env = ((info.data && info.data.Config && info.data.Config.Env) || [])
        .filter((e) => e.startsWith('ZBX_'))
        .map((e) => {
          const i = e.indexOf('=');
          return { name: e.slice(0, i), value: e.slice(i + 1) };
        });
      return send(res, 200, { ok: true, action, env });
    }
  } catch (err) {
    return send(res, 502, { error: err.message });
  }
  return send(res, 500, { error: '未知错误' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[ops-broker] 监听 :${PORT} · 目标容器 ${TARGET} · 令牌${TOKEN ? '已配置' : '未配置'}`);
});
