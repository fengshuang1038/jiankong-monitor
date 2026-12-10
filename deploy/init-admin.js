#!/usr/bin/env node
/**
 * 一次性任务：把 Zabbix 的 Admin 口令统一为 ZBX_ADMIN_PASSWORD 指定的值。
 *
 * 背景：Zabbix 官方容器镜像在数据库初始化时会把 Admin 用户的口令固定写死为
 * `zabbix`，并不支持通过 ZBX_ADMIN_PASSWORD 环境变量覆盖（本项目已在
 * zabbix-server / zabbix-web 镜像内全盘检索确认无此变量）。
 * 因此本脚本负责把「镜像初始口令」升级为部署时指定的强口令：
 *
 *   1. 先用目标口令登录 —— 若已生效则直接退出（幂等，可重复执行）
 *   2. 否则用镜像初始口令（zabbix / admin 等常见值）登录
 *   3. 通过 user.update 改成目标口令，再回验一次
 *
 * 用法（compose 内）：
 *   docker compose --profile tools run --rm init-admin
 * 宿主机直跑：
 *   ZABBIX_URL=http://127.0.0.1:8080/api_jsonrpc.php \
 *   ZBX_ADMIN_USER=Admin ZBX_ADMIN_PASSWORD=xxx node deploy/init-admin.js
 */
'use strict';

const ZABBIX_URL = process.env.ZABBIX_URL || '';
const ADMIN_USER = process.env.ZBX_ADMIN_USER || 'Admin';
const TARGET_PASS = process.env.ZBX_ADMIN_PASSWORD || '';

// Zabbix 官方镜像初始化时可能使用的初始口令
const SEED_PASSWORDS = ['zabbix', 'admin', 'Admin123', 'zabbix123'];

let rpcId = 0;

async function rpc(method, params, token) {
  const headers = {
    'Content-Type': 'application/json-rpc',
    'Accept': 'application/json'
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(ZABBIX_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id: ++rpcId }),
    signal: AbortSignal.timeout(25000)
  });
  if (!res.ok) throw new Error(`Zabbix API HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) {
    const err = new Error(json.error.message || 'Zabbix API 错误');
    err.data = json.error.data || '';
    throw err;
  }
  return json.result;
}

async function tryLogin(password) {
  try {
    const token = await rpc('user.login', { username: ADMIN_USER, password });
    return typeof token === 'string' && token ? token : null;
  } catch (err) {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 等待 Zabbix API 就绪（数据库 schema 初始化期间会短暂不可用） */
async function waitApiReady(timeoutSec = 300) {
  const deadline = Date.now() + timeoutSec * 1000;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const v = await rpc('apiinfo.version', {});
      if (v) return v;
    } catch (err) {
      lastErr = err.message;
    }
    await sleep(5000);
  }
  throw new Error(`等待 Zabbix API 就绪超时（${timeoutSec}s）${lastErr ? '：' + lastErr : ''}`);
}

/** 在限定时间内反复尝试登录，返回第一个成功的会话 */
async function loginWithRetry(passwords, timeoutSec = 180) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    for (const pwd of passwords) {
      const token = await tryLogin(pwd);
      if (token) return { token, password: pwd };
    }
    await sleep(5000);
  }
  return null;
}

async function main() {
  if (!ZABBIX_URL) {
    console.error('未设置 ZABBIX_URL');
    return 1;
  }
  if (!TARGET_PASS) {
    console.log('未设置 ZBX_ADMIN_PASSWORD，跳过 Admin 口令初始化');
    return 0;
  }

  // 0) 等待 Zabbix API 与数据库就绪（首次初始化需要 1~2 分钟）
  const version = await waitApiReady(300);
  console.log(`Zabbix API 已就绪（版本 ${version}）`);

  // 1) 目标口令已生效 —— 幂等返回
  let token = await tryLogin(TARGET_PASS);
  if (token) {
    console.log(`✓ Admin（${ADMIN_USER}）口令已是目标值，无需修改`);
    return 0;
  }

  // 2) 用镜像初始口令登录（数据库可能刚建好，Admin 行尚未落库，轮询等待）
  const seeded = await loginWithRetry(SEED_PASSWORDS, 180);
  if (!seeded) {
    console.error(`✗ 无法用已知口令登录 ${ADMIN_USER}，请确认数据库已初始化完成，或手工重置口令`);
    return 1;
  }
  token = seeded.token;
  const usedSeed = seeded.password;

  // 3) 定位 Admin 的 userid 并改密
  const users = await rpc('user.get', {
    output: ['userid', 'username'],
    filter: { username: ADMIN_USER }
  }, token);
  if (!users || !users.length) {
    console.error(`✗ 未找到用户 ${ADMIN_USER}`);
    return 1;
  }
  const userid = users[0].userid;

  const updateParams = { userid, passwd: TARGET_PASS };
  try {
    await rpc('user.update', updateParams, token);
  } catch (err) {
    // Zabbix 6.4+ 要求改自己的密码时必须带上当前口令，参数名为 current_passwd
    if (/current[ _]?passw?d/i.test(`${err.message} ${err.data}`)) {
      await rpc('user.update', { ...updateParams, current_passwd: usedSeed }, token);
    } else {
      throw err;
    }
  }

  // 4) 回验
  const verify = await tryLogin(TARGET_PASS);
  if (!verify) {
    console.error('✗ 已提交改密，但用目标口令登录失败');
    return 1;
  }
  console.log(`✓ Admin（${ADMIN_USER}）口令已由镜像初始值更新为 ZBX_ADMIN_PASSWORD 指定值`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('Admin 口令初始化失败：', err.message);
    process.exit(1);
  });
