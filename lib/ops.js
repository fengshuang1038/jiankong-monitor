'use strict';

/**
 * 受控运维通道：让「设置 → Zabbix 参数」里保存的服务端启动参数真正生效
 * （这些参数必须重启 Zabbix Server 才会加载）。
 *
 * 通道优先级：
 *   1. **运维代理**（首选，零外部依赖）
 *      单独起一个极小的 ops-broker 容器持有 docker.sock，只暴露「重启 Zabbix Server」
 *      一个动作并用共享令牌鉴权。平台容器本身不接触 docker.sock。
 *      环境变量：OPS_BROKER_URL / OPS_TOKEN
 *   2. **SSH 受控命令**（备选，需要部署机已装 ssh 客户端并配好密钥）
 *      部署机 ~/.ssh/authorized_keys 用 `command="..."` 把公钥锁死到单一脚本，
 *      平台只发起固定的 `restart-zabbix-server` 动作，不拼接任何用户输入。
 *      环境变量：ZBX_OPS_SSH_HOST / ZBX_OPS_SSH_USER / ZBX_OPS_SSH_KEY …
 *
 * 两条通道都没配置时，接口会返回可读的错误提示与等效的手工命令，
 * 界面据此退化为「请运维手工重启」，不影响其它参数功能。
 */

const { spawn } = require('child_process');
const fs = require('fs');

const BROKER_URL = process.env.OPS_BROKER_URL || '';
const BROKER_TOKEN = process.env.OPS_TOKEN || '';

const SSH_HOST = process.env.ZBX_OPS_SSH_HOST || '';
const SSH_USER = process.env.ZBX_OPS_SSH_USER || '';
const SSH_PORT = process.env.ZBX_OPS_SSH_PORT || '22';
const SSH_KEY = process.env.ZBX_OPS_SSH_KEY || '';
const SSH_KNOWN_HOSTS = process.env.ZBX_OPS_SSH_KNOWN_HOSTS || '';
const SSH_TIMEOUT = Number(process.env.ZBX_OPS_SSH_TIMEOUT || 60) * 1000;

/** 允许的动作白名单 —— 与部署机侧脚本保持一致 */
const ALLOWED_ACTIONS = {
  'restart-zabbix-server': '重启 Zabbix Server 使新参数生效'
};

/** 等效的手工命令，便于运维直接复制执行 */
const MANUAL_COMMAND = 'cd ~/jiankong-deploy/deploy && docker compose restart zabbix-server';

/** 通道状态 */
function opsStatus() {
  const broker = { configured: Boolean(BROKER_URL), url: BROKER_URL };
  let ssh = { configured: false, missing: [] };
  const missing = [];
  if (!SSH_HOST) missing.push('ZBX_OPS_SSH_HOST');
  if (!SSH_USER) missing.push('ZBX_OPS_SSH_USER');
  if (!SSH_KEY) missing.push('ZBX_OPS_SSH_KEY');
  if (!missing.length) {
    try {
      if (!fs.existsSync(SSH_KEY)) missing.push('ZBX_OPS_SSH_KEY(文件不存在)');
    } catch (err) {
      missing.push('ZBX_OPS_SSH_KEY(不可读)');
    }
  }
  ssh = { configured: missing.length === 0, missing, host: SSH_HOST, user: SSH_USER };
  return {
    configured: broker.configured || ssh.configured,
    channel: broker.configured ? 'broker' : (ssh.configured ? 'ssh' : 'none'),
    broker,
    ssh,
    actions: Object.keys(ALLOWED_ACTIONS).map((key) => ({ action: key, desc: ALLOWED_ACTIONS[key] })),
    manual: MANUAL_COMMAND
  };
}

/** 通过运维代理重启 */
function restartViaBroker(action) {
  const url = String(BROKER_URL || '').replace(/\/$/, '') + '/' + action;
  return new Promise((resolve) => {
    const started = Date.now();
    let req;
    try {
      req = require('http').request(url, {
        method: 'POST',
        headers: { 'X-Ops-Token': BROKER_TOKEN || '', 'Content-Type': 'application/json' },
        timeout: 90000
      }, (res) => {
        let raw = '';
        res.on('data', (d) => { raw += d.toString(); });
        res.on('end', () => {
          let data = {};
          try { data = raw ? JSON.parse(raw) : {}; } catch (err) { /* ignore */ }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ ok: true, channel: 'broker', action, ms: Date.now() - started, output: data.message || '', data });
          } else {
            resolve({ ok: false, reason: 'broker_failed', error: data.error || `运维代理返回 ${res.statusCode}`, manual: MANUAL_COMMAND });
          }
        });
      });
    } catch (err) {
      resolve({ ok: false, reason: 'broker_spawn_failed', error: `无法连接运维代理：${err.message}`, manual: MANUAL_COMMAND });
      return;
    }
    req.on('timeout', () => { req.destroy(new Error('运维代理响应超时')); });
    req.on('error', (err) => {
      resolve({ ok: false, reason: 'broker_error', error: `运维代理调用失败：${err.message}`, manual: MANUAL_COMMAND });
    });
    req.end();
  });
}

/**
 * 读取 Zabbix Server 容器里 ZBX_* 环境变量的当前取值。
 *
 * 配置文件里写成 ${ZBX_STARTPINGERS} 的占位符，由 zabbix_server 启动时替换成环境变量的值。
 * 光看配置文件只知道「由环境变量控制」，不知道现在实际生效的是多少。
 * 这里通过运维代理读容器 Env，把真实取值带回来给界面展示。
 *
 * 读不到时返回空对象（不报错），界面退化为只显示「由环境变量控制」。
 */
async function readZabbixEnv() {
  if (!BROKER_URL) return {};
  const result = await restartViaBroker('read-zabbix-env');
  if (!result.ok) return {};
  const list = (result.data && result.data.env) || [];
  const out = {};
  for (const item of list) {
    if (item && item.name) out[item.name] = item.value;
  }
  return out;
}

/** 通过受控 SSH 通道执行白名单动作 */
function restartViaSsh(action) {
  const status = opsStatus();
  if (!status.ssh.configured) {
    return Promise.resolve({
      ok: false,
      reason: 'ssh_unconfigured',
      error: `SSH 通道未配置（缺少 ${status.ssh.missing.join('、')}）`,
      manual: MANUAL_COMMAND
    });
  }
  if (!ALLOWED_ACTIONS[action]) {
    return Promise.resolve({ ok: false, reason: 'denied', error: `不支持的操作：${action}` });
  }

  const args = [
    '-i', SSH_KEY,
    '-p', String(SSH_PORT),
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'IdentitiesOnly=yes'
  ];
  if (SSH_KNOWN_HOSTS) args.push('-o', `UserKnownHostsFile=${SSH_KNOWN_HOSTS}`);
  args.push(`${SSH_USER}@${SSH_HOST}`, action);

  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn('ssh', args, { env: { ...process.env, HOME: process.env.HOME || '/root' } });
    } catch (err) {
      resolve({ ok: false, reason: 'spawn_failed', error: `无法启动 ssh：${err.message}`, manual: MANUAL_COMMAND });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (err) { /* ignore */ }
    }, SSH_TIMEOUT);

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: 'ssh_error', error: `SSH 执行失败：${err.message}`, manual: MANUAL_COMMAND });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const ms = Date.now() - started;
      if (code === 0) {
        resolve({ ok: true, channel: 'ssh', action, desc: ALLOWED_ACTIONS[action], ms, output: (stdout || stderr).trim().slice(0, 2000) });
      } else {
        resolve({
          ok: false,
          reason: 'ssh_failed',
          error: `远程命令退出码 ${code}：${(stderr || stdout).trim().slice(0, 500) || '无输出'}`,
          manual: MANUAL_COMMAND
        });
      }
    });
  });
}

/**
 * 重启 Zabbix Server。优先走运维代理，失败再退回 SSH 通道。
 */
async function restartZabbixServer() {
  const status = opsStatus();
  if (!status.configured) {
    return {
      ok: false,
      reason: 'unconfigured',
      error: '未配置自动重启通道，请在部署机上手工执行重启命令；参数已保存，手工重启后同样生效。',
      manual: MANUAL_COMMAND
    };
  }
  if (status.channel === 'broker') {
    const result = await restartViaBroker('restart-zabbix-server');
    if (result.ok) return result;
    // 代理不可用时，若 SSH 可用则退回
    if (status.ssh.configured) {
      const fallback = await restartViaSsh('restart-zabbix-server');
      if (fallback.ok) return fallback;
    }
    return result;
  }
  return restartViaSsh('restart-zabbix-server');
}

module.exports = {
  opsStatus,
  restartZabbixServer,
  readZabbixEnv,
  manualCommand: () => MANUAL_COMMAND,
  ALLOWED_ACTIONS
};
