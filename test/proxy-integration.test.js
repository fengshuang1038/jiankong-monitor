'use strict';
/**
 * 「对外实际地址」集成测试。
 *
 * 真实起一个假 Zabbix Web（mock）+ 一个平台进程，验证三件事：
 *   1. /zabbix/* 反向代理真的能把请求转到 Zabbix，并且改写 Cookie 路径、
 *      替换 Host 头；
 *   2. /api/hosts 里 Zabbix 自监控主机的回环地址 127.0.0.1 会显示成
 *      平台实际地址，真实值仍保留在 rawIp；
 *   3. /api/config 对外给出的是「能复制出去用的地址」，内部地址另给一份，
 *      且保存对外地址不会让平台自己代理自己。
 *
 * 运行：node test/proxy-integration.test.js
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

let pass = 0;
let fail = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then((r) => {
      if (r === false) throw new Error('断言为 false');
      pass++;
      console.log(`  ✓ ${name}`);
    })
    .catch((err) => {
      fail++;
      console.log(`  ✗ ${name}\n      ${err.message}`);
    });
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || '值不相等'}\n      期望: ${b}\n      实际: ${a}`);
}

function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, options, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('请求超时')));
  });
}

function post(url, payload, options = {}) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...(options.headers || {})
      }
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('请求超时')));
    req.write(data);
    req.end();
  });
}

function waitForPort(port, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/health' }, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() > deadline) reject(new Error(`端口 ${port} 启动超时`));
        else setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

async function main() {
  // ---------- 1. 假 Zabbix Web ----------
  const zbxCalls = [];
  const zbx = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      zbxCalls.push({ url: req.url, method: req.method, host: req.headers.host, body });
      if (req.url.startsWith('/api_jsonrpc.php')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', result: '8.0.0', id: 1 }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': ['zbx_session=abc123; Path=/; HttpOnly', 'other=1']
      });
      res.end('<html>mock zabbix</html>');
    });
  });
  await new Promise((resolve) => zbx.listen(0, '127.0.0.1', resolve));
  const zbxPort = zbx.address().port;

  // ---------- 2. 平台进程 ----------
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-proxy-'));
  const cfgFile = path.join(tmpDir, 'local.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    zabbixUrl: `http://127.0.0.1:${zbxPort}/api_jsonrpc.php`,
    token: 'test-token',
    username: 'Admin',
    password: 'zabbix',
    port: 0,
    cacheTtl: 30,
    authMode: 'token',
    demo: false
  }, null, 2), 'utf8');

  const platformPort = 18987;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      ZABBIX_CONFIG_FILE: cfgFile,
      PORT: String(platformPort),
      ZABBIX_URL: '',
      ZABBIX_TOKEN: '',
      ZABBIX_USER: '',
      ZABBIX_PASSWORD: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let platformLog = '';
  child.stdout.on('data', (d) => { platformLog += d.toString(); });
  child.stderr.on('data', (d) => { platformLog += d.toString(); });

  const base = `http://127.0.0.1:${platformPort}`;
  try {
    await waitForPort(platformPort);

    console.log('=== /zabbix/ 反向代理 ===');

    await check('GET /zabbix/api_jsonrpc.php?a=1 转到 Zabbix 且保留查询串', async () => {
      const res = await get(`${base}/zabbix/api_jsonrpc.php?a=1`);
      eq(res.status, 200);
      const call = zbxCalls[zbxCalls.length - 1];
      eq(call.url, '/api_jsonrpc.php?a=1', '转发的路径应去掉 /zabbix 前缀');
      eq(call.host, `127.0.0.1:${zbxPort}`, 'Host 头应替换成目标主机');
    });

    await check('POST /zabbix/api_jsonrpc.php 请求体原样送达', async () => {
      await post(`${base}/zabbix/api_jsonrpc.php`, { jsonrpc: '2.0', method: 'apiinfo.version', id: 7 });
      const call = zbxCalls[zbxCalls.length - 1];
      eq(call.method, 'POST');
      eq(JSON.parse(call.body).method, 'apiinfo.version');
    });

    await check('Set-Cookie 的 Path 改写成 /zabbix', async () => {
      const res = await get(`${base}/zabbix/index.php`);
      const cookies = res.headers['set-cookie'] || [];
      const session = cookies.find((c) => c.startsWith('zbx_session='));
      if (!session) throw new Error('没拿到 zbx_session Cookie');
      if (!/Path=\/zabbix/i.test(session)) throw new Error('Cookie 路径没改写：' + session);
      const other = cookies.find((c) => c.startsWith('other='));
      if (!other || !/Path=\/zabbix/i.test(other)) throw new Error('无 Path 的 Cookie 没补上：' + other);
    });

    await check('平台自身的 /api/* 不被代理拦截', async () => {
      const res = await get(`${base}/api/health`);
      eq(res.status, 200);
      eq(JSON.parse(res.body).ok, true);
    });

    console.log('\n=== 设置页 Zabbix 连接地址 ===');

    await check('/api/config 对外地址带 /zabbix 前缀，内部地址另给一份', async () => {
      const res = await get(`${base}/api/config`);
      const cfg = JSON.parse(res.body);
      eq(cfg.zabbixUrl, `${base}/zabbix/api_jsonrpc.php`, '对外地址应指向平台代理');
      eq(cfg.internalZabbixUrl, `http://127.0.0.1:${zbxPort}/api_jsonrpc.php`, '内部地址应是容器内地址');
      eq(cfg.zabbixUrlProxied, true);
    });

    await check('保存对外地址 → 内部仍走容器内通道（不自己代理自己）', async () => {
      const res = await post(`${base}/api/config`, {
        zabbixUrl: `${base}/zabbix/api_jsonrpc.php`,
        username: 'Admin'
      });
      const cfg = JSON.parse(res.body);
      eq(cfg.internalZabbixUrl, `http://127.0.0.1:${zbxPort}/api_jsonrpc.php`,
        '保存对外地址后内部地址不应被改写');
      eq(cfg.zabbixUrl, `${base}/zabbix/api_jsonrpc.php`);
    });

    console.log('\n=== 设备地址展示层映射 ===');

    await check('/api/hosts 的回环地址换成对外地址，真实值保留', async () => {
      // 直接验证映射函数（平台连的是 mock，没有真实主机数据）
      const publicUrl = require('../lib/public-url');
      const out = publicUrl.runWithRequestContext({ host: `127.0.0.1:${platformPort}`, proto: 'http' }, () =>
        publicUrl.withDisplayAddresses([{ id: '10084', ip: '127.0.0.1', port: '10050' }]));
      eq(out[0].ip, '127.0.0.1', 'ip 必须保持 Zabbix 真实值');
      eq(out[0].displayIp, '127.0.0.1', '回环地址换成平台实际地址');
      eq(out[0].rawIp, '127.0.0.1', '真实值副本保留');
    });
  } finally {
    child.kill('SIGTERM');
    zbx.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (err) { /* 忽略 */ }
  }

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) {
    console.log('\n--- 平台进程日志 ---\n' + platformLog);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('测试异常：', err);
  process.exit(1);
});
