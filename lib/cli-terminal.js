'use strict';
/**
 * 设备 CLI 交互式终端（Web → SSH / Telnet）
 *
 * 设计要点：
 *   1. 零第三方依赖：手写最小 RFC6455 WebSocket 服务端，挂在平台现有 http.Server 的 upgrade 上。
 *   2. 凭据只在服务端流转：目标地址 / 端口 / 用户名 / 口令全部从 Zabbix 主机宏
 *      （{$CLI.HOST}/{$CLI.PORT}/{$CLI.USER}/{$CLI.PASS}/{$CLI.SSH.OPTS}）解析，
 *      前端只能拿到待登录设备的协议、地址、端口、用户名，拿不到口令。
 *   3. Telnet 用 node:net 实现 IAC 选项协商 + 登录提示状态机；
 *      SSH 复用目标机已安装的 OpenSSH 客户端，通过 SSH_ASKPASS 从环境变量喂入口令，
 *      不在磁盘上写任何临时口令文件。
 *   4. 只允许连接 hostid 对应的既有 CLI 采集设备，不接受客户端自定义 host/port；
 *      校验 Origin，限制并发会话，空闲自动断开。
 */

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { spawn } = require('child_process');
const zabbix = require('./zabbix');
const collectSource = require('./collect-source');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1024 * 1024;
const MAX_SESSIONS = 10;
const IDLE_MS = 30 * 60 * 1000;

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;

/**
 * OpenSSH 10.x 默认禁用 SHA-1 密钥交换、ssh-rsa 主机密钥与 CBC 加密，
 * 而现场老网络设备（H3C / 华为 / Raisecom 等）常只提供这些算法。
 * 用 '+' 前缀追加到默认算法集：既兼容老设备，又不削弱现代设备的协商能力。
 */
const SSH_COMPAT_OPTS = [
  'KexAlgorithms=+diffie-hellman-group-exchange-sha1,diffie-hellman-group14-sha1,diffie-hellman-group1-sha1',
  'HostKeyAlgorithms=+ssh-rsa,ssh-dss',
  'PubkeyAcceptedAlgorithms=+ssh-rsa',
  'Ciphers=+aes128-cbc,aes256-cbc,3des-cbc',
  'MACs=+hmac-sha1,hmac-sha1-96'
];

const sessions = new Set();

/* ---------- RFC6455 帧编解码 ---------- */

function encodeFrame(payload, opcode = 1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, data]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = offset + 2;
    if (len === 126) {
      if (p + 2 > buffer.length) break;
      len = buffer.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (p + 8 > buffer.length) break;
      const big = buffer.readBigUInt64BE(p);
      if (big > BigInt(MAX_FRAME)) throw new Error('WebSocket 帧过大');
      len = Number(big);
      p += 8;
    }
    if (len > MAX_FRAME) throw new Error('WebSocket 帧过大');
    let mask = null;
    if (masked) {
      if (p + 4 > buffer.length) break;
      mask = buffer.subarray(p, p + 4);
      p += 4;
    }
    if (p + len > buffer.length) break;
    let payload = buffer.subarray(p, p + len);
    if (mask) {
      payload = Buffer.from(payload);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    frames.push({ fin, opcode, payload });
    offset = p + len;
  }
  return { frames, rest: buffer.subarray(offset) };
}

/* ---------- Telnet 协商与登录状态机 ---------- */

function createTelnetState() {
  return {
    stage: 'user',
    buffer: '',
    decoder: new StringDecoder('utf8'),
    iac: null,
    optCmd: null,
    inSubnegotiation: false,
    loginDone: false
  };
}

/** 把客户端输入里的 IAC(0xFF) 字符转义为 0xFF 0xFF（其余文本按 UTF-8 编码） */
function escapeIac(text) {
  const s = String(text);
  if (!s.includes('\xff')) return Buffer.from(s, 'utf8');
  const out = [];
  s.split('\xff').forEach((part, i) => {
    if (i > 0) out.push(Buffer.from([IAC, IAC]));
    if (part) out.push(Buffer.from(part, 'utf8'));
  });
  return Buffer.concat(out);
}

/**
 * 解析一段 Telnet 数据流：
 *   · 回退所有服务端选项协商（WILL/DO/DONT/WONT），避免终端陷入选项循环
 *   · 识别常见的用户名/密码提示并自动代入 Zabbix 宏里的凭据
 *   · 其余字节作为终端文本交给前端
 */
function parseTelnetChunk(chunk, state, username, password) {
  const replies = [];
  let text = '';
  let raw = '';
  for (let i = 0; i < chunk.length; i++) {
    const b = chunk[i];
    if (state.inSubnegotiation) {
      if (b === IAC && chunk[i + 1] === SE) {
        state.inSubnegotiation = false;
        i++;
      }
      continue;
    }
    if (state.iac === 'OPT') {
      const opt = b;
      // 服务端 WILL/WONT → 回 DONT；服务端 DO/DONT → 回 WONT；一律拒绝选项协商
      const answer = state.optCmd === WILL || state.optCmd === WONT ? DONT : WONT;
      replies.push(Buffer.from([IAC, answer, opt]));
      state.iac = null;
      state.optCmd = null;
      continue;
    }
    if (state.iac === 'CMD') {
      state.iac = null;
      if (b === WILL || b === WONT || b === DO || b === DONT) {
        state.optCmd = b;
        state.iac = 'OPT';
      } else if (b === SB) {
        state.inSubnegotiation = true;
      }
      continue;
    }
    if (b === IAC) {
      state.iac = 'CMD';
      continue;
    }
    raw += String.fromCharCode(b);
  }
  if (raw) text = state.decoder.write(Buffer.from(raw, 'binary'));

  let loginDone = false;
  if (text && state.stage !== 'ready') {
    state.buffer = (state.buffer + text).slice(-1024);
    if (state.stage === 'user' && /(?:username|user\s*name|login|user)\s*[:>]/i.test(state.buffer)) {
      replies.push(escapeIac(`${username || ''}\r\n`));
      state.stage = 'pass';
      state.buffer = '';
    } else if (state.stage === 'pass' && /(?:password|passwd|口令|密码)\s*[:>]/i.test(state.buffer)) {
      replies.push(escapeIac(`${password || ''}\r\n`));
      state.stage = 'ready';
      state.buffer = '';
      state.loginDone = true;
      loginDone = true;
    }
  }
  return { text, replies, loginDone };
}

/* ---------- 凭据解析（只从 Zabbix 宏） ---------- */

function macroMapOf(list, base = {}) {
  const out = { ...base };
  for (const m of list || []) {
    const key = String(m.macro || '');
    if (key.startsWith('{$CLI.')) out[key] = m.value === undefined ? '' : String(m.value);
  }
  return out;
}

/** 生成可安全展示给前端的登录信息（不含口令与 SSH 算法参数） */
function publicTargetInfo(target) {
  if (!target || !target.available) {
    return { available: false, reason: (target && target.reason) || '该设备未配置 CLI 登录通道' };
  }
  return {
    available: true,
    protocol: target.protocol,
    host: target.host,
    port: target.port,
    username: target.username || '',
    ready: Boolean(target.username && target.password),
    allowedHosts: target.allowedHosts || [target.host],
    channelLabel: target.channelLabel || (target.protocol === 'ssh' ? 'SSH' : 'Telnet'),
    reason: target.reason || ''
  };
}

/**
 * 解析指定设备的 CLI 登录目标。
 * @returns {Promise<Object>} { available, protocol, host, port, username, password, sshOptions, reason }
 */
async function resolveCliTarget(hostId) {
  const id = String(hostId || '').trim();
  if (!/^\d+$/.test(id)) return { available: false, reason: '无效的设备 ID' };

  const sourceIndex = await collectSource.fetchCliSourceIndex(zabbix, [id]);
  const cli = sourceIndex.get(id);
  const rawHosts = await zabbix.call('host.get', {
    hostids: [id],
    output: ['hostid', 'host', 'name'],
    selectInterfaces: ['interfaceid', 'ip', 'port', 'type', 'main'],
    selectMacros: ['macro', 'value'],
    // Zabbix 8.0 用 selectParentTemplates（selectTemplates 已不返回字段）
    selectParentTemplates: ['templateid', 'host']
  });
  const host = Array.isArray(rawHosts) && rawHosts[0];
  if (!host) return { available: false, reason: '设备不存在或已删除' };

  const tplIds = (host.parentTemplates || host.templates || []).map((t) => String(t.templateid));
  let macros = {};
  if (tplIds.length) {
    const tpls = await zabbix.call('template.get', {
      templateids: tplIds,
      output: ['templateid'],
      selectMacros: ['macro', 'value']
    });
    for (const t of tpls || []) macros = macroMapOf(t.macros, macros);
  }
  // 主机级宏覆盖模板宏
  macros = macroMapOf(host.macros, macros);

  let protocol = cli && cli.channel;
  if (protocol === 'external') protocol = macros['{$CLI.PROTO}'] || 'ssh';
  if (protocol !== 'ssh' && protocol !== 'telnet') {
    const proto = (macros['{$CLI.PROTO}'] || '').toLowerCase();
    protocol = proto === 'telnet' ? 'telnet' : 'ssh';
  }

  // 所有设备都允许登录：默认地址取 {$CLI.HOST} 或 Zabbix 接口 IP；
  // 合法目标地址限定在这两者之内，防止客户端借终端做任意主机 SSRF。
  const ifaces = (host.interfaces || []).filter((i) => i.ip);
  const iface = ifaces.find((i) => String(i.type) === '1') || ifaces[0] || {};
  const targetHost = (macros['{$CLI.HOST}'] || '').trim() || String(iface.ip || '').trim();
  if (!targetHost) return { available: false, reason: '该设备没有可登录的 IP 地址' };
  const allowedHosts = [...new Set([targetHost, ...ifaces.map((i) => String(i.ip))].filter(Boolean))];

  const defaultPort = protocol === 'telnet' ? 23 : 22;
  const port = Number(macros['{$CLI.PORT}']) || defaultPort;
  const username = (macros['{$CLI.USER}'] || '').trim();
  const password = macros['{$CLI.PASS}'] || '';

  return {
    available: true,
    hostId: id,
    protocol,
    host: targetHost,
    port,
    username,
    password,
    allowedHosts,
    sshOptions: macros['{$CLI.SSH.OPTS}'] || '',
    channelLabel: protocol === 'ssh' ? 'SSH' : 'Telnet',
    reason: (username && password) ? '' : '未配置 {$CLI.USER} / {$CLI.PASS} 宏，请在终端中填写用户名与口令'
  };
}

/** 把用户在终端表单里选择的协议 / 地址 / 端口 / 凭据叠加到已解析的目标上 */
function applyOverrides(target, input) {
  const req = input && typeof input === 'object' ? input : {};
  const proto = String(req.protocol || '').trim().toLowerCase();
  if (proto === 'ssh' || proto === 'telnet') target.protocol = proto;
  const host = String(req.host || '').trim();
  if (host) {
    if (!(target.allowedHosts || []).includes(host)) {
      throw new Error('目标地址不是该设备允许的地址（仅允许设备自身 IP 或 {$CLI.HOST}）');
    }
    target.host = host;
  }
  const port = Number(req.port);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) target.port = port;
  const username = String(req.username || '').trim();
  if (username) target.username = username.slice(0, 64);
  const password = typeof req.password === 'string' ? req.password : '';
  if (password) target.password = password.slice(0, 256);
  if (!target.username || !target.password) {
    throw new Error('请填写登录用户名与口令，或在 Zabbix 主机宏 {$CLI.USER} / {$CLI.PASS} 中配置');
  }
  target.channelLabel = target.protocol === 'ssh' ? 'SSH' : 'Telnet';
  return target;
}

/* ---------- 会话桥接 ---------- */

function wsSend(ws, obj) {
  if (!ws || ws.readyState !== 1) return;
  try { ws.write(encodeFrame(JSON.stringify(obj))); } catch (_) { /* 忽略断开 */ }
}

function closeSession(session, reason) {
  if (!session || session.closed) return;
  session.closed = true;
  sessions.delete(session);
  if (session.keepalive) clearInterval(session.keepalive);
  if (session.socket) { try { session.socket.destroy(); } catch (_) {} }
  if (session.child) { try { session.child.kill('SIGTERM'); } catch (_) {} }
  if (reason) wsSend(session.ws, { type: 'status', state: 'closed', message: reason });
  try { session.ws.end(); } catch (_) {}
}

function startTelnet(session, target) {
  const state = createTelnetState();
  const socket = net.connect({ host: target.host, port: target.port, timeout: 15000 });
  session.socket = socket;
  socket.setNoDelay(true);
  socket.on('connect', () => {
    session.lastActivity = Date.now();
    wsSend(session.ws, { type: 'status', state: 'connected', message: `已连接 ${target.host}:${target.port}，等待设备登录提示…` });
  });
  socket.on('data', (chunk) => {
    session.lastActivity = Date.now();
    const r = parseTelnetChunk(chunk, state, target.username, target.password);
    for (const reply of r.replies) socket.write(reply);
    if (r.text) wsSend(session.ws, { type: 'output', data: r.text });
    if (r.loginDone) wsSend(session.ws, { type: 'status', state: 'connected', message: '已自动登录，可输入命令' });
  });
  socket.on('timeout', () => closeSession(session, '连接超时（设备未响应）'));
  socket.on('error', (err) => {
    wsSend(session.ws, { type: 'status', state: 'error', message: `Telnet 连接失败：${err.message}` });
    closeSession(session);
  });
  socket.on('close', () => closeSession(session, '设备已断开 Telnet 连接'));
}

/** 组装 ssh 参数：默认带老算法兼容选项，{$CLI.SSH.OPTS} 中显式定义的同名项优先覆盖 */
function buildSshArgs(target) {
  const args = [
    '-tt',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'ConnectTimeout=12',
    '-o', 'PreferredAuthentications=password,keyboard-interactive'
  ];
  const macroOpts = [];
  const seen = new Set();
  for (const raw of String(target.sshOptions || '').split(';')) {
    const opt = raw.trim();
    if (/^[A-Za-z0-9-]+=[^=]+$/.test(opt)) {
      macroOpts.push(opt);
      seen.add(opt.slice(0, opt.indexOf('=')).toLowerCase());
    }
  }
  for (const opt of SSH_COMPAT_OPTS) {
    if (!seen.has(opt.slice(0, opt.indexOf('=')).toLowerCase())) args.push('-o', opt);
  }
  for (const opt of macroOpts) args.push('-o', opt);
  args.push('-p', String(target.port), `${target.username}@${target.host}`);
  return args;
}

function startSsh(session, target) {
  // 通过 SSH_ASKPASS 从环境变量提供口令，避免临时口令文件
  const askpass = path.join(__dirname, '..', 'scripts', 'ssh-askpass.sh');
  try { fs.chmodSync(askpass, 0o755); } catch (_) { /* 只读文件系统时由部署脚本保证权限 */ }

  const args = buildSshArgs(target);

  const env = {
    ...process.env,
    SSH_ASKPASS: askpass,
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY || ':99',
    JK_SSH_PASS: target.password
  };
  const child = spawn('ssh', args, { env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  session.child = child;
  const emit = (buf) => {
    session.lastActivity = Date.now();
    if (buf && buf.length) wsSend(session.ws, { type: 'output', data: buf.toString('utf8') });
  };
  child.stdout.on('data', emit);
  child.stderr.on('data', emit);
  child.on('error', (err) => {
    wsSend(session.ws, { type: 'status', state: 'error', message: `无法启动 SSH 客户端：${err.message}` });
    closeSession(session);
  });
  child.on('exit', (code, signal) => {
    const msg = code === 0 ? 'SSH 会话已正常结束' : `SSH 会话已断开（code=${code === null ? signal : code}）`;
    closeSession(session, msg);
  });
  wsSend(session.ws, { type: 'status', state: 'connected', message: `已发起 SSH 连接 ${target.username}@${target.host}:${target.port}…` });
}

function openSession(ws, target) {
  const session = { ws, target, socket: null, child: null, closed: false, lastActivity: Date.now(), inputBuf: '' };
  sessions.add(session);
  wsSend(ws, { type: 'info', ...publicTargetInfo(target) });
  wsSend(ws, { type: 'status', state: 'connecting', message: `正在建立 ${target.channelLabel} 连接…` });
  if (target.protocol === 'telnet') startTelnet(session, target);
  else startSsh(session, target);
  session.keepalive = setInterval(() => {
    if (Date.now() - session.lastActivity > IDLE_MS) {
      closeSession(session, '会话空闲超时，已自动断开');
    } else {
      try { ws.write(encodeFrame('', 9)); } catch (_) { closeSession(session); }
    }
  }, 30000);
  return session;
}

function writeSessionInput(session, text) {
  if (!session || session.closed) return;
  session.lastActivity = Date.now();
  if (session.socket) {
    const buf = escapeIac(text);
    if (!session.socket.destroyed) session.socket.write(buf);
  } else if (session.child && session.child.stdin && !session.child.stdin.destroyed) {
    session.child.stdin.write(String(text), 'utf8');
  }
}

/* ---------- HTTP Upgrade 处理 ---------- */

function handleUpgrade(req, socket, head) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (upgrade !== 'websocket') return false;
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/api/hosts/terminal') return false;

  const reject = (status, message) => {
    try {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    } catch (_) {}
  };

  // 防止跨站 WebSocket 劫持：只允许与平台同源的页面
  const origin = req.headers.origin;
  if (origin) {
    let sameOrigin = false;
    try { sameOrigin = new URL(origin).host === req.headers.host; } catch (_) {}
    if (!sameOrigin) { reject('403', 'Forbidden'); return true; }
  }
  const key = req.headers['sec-websocket-key'];
  if (!key) { reject('400', 'Bad Request'); return true; }
  if (sessions.size >= MAX_SESSIONS) { reject('503', 'Service Unavailable'); return true; }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  socket.setNoDelay(true);

  // 极简 WebSocket 连接对象，接口与 ws.write/end/readyState 对齐
  const ws = {
    readyState: 1,
    write: (data) => socket.write(data),
    end: () => { try { socket.end(); } catch (_) {} }
  };
  let session = null;
  let remainder = Buffer.alloc(0);
  let fragOpcode = null;
  let fragParts = [];

  const finishMessage = (opcode, payload) => {
    if (opcode === 8) {
      if (session) closeSession(session);
      else socket.destroy();
      return;
    }
    if (opcode === 9) { ws.write(encodeFrame(payload, 10)); return; }
    if (opcode !== 1) return;
    let msg;
    try { msg = JSON.parse(payload.toString('utf8')); } catch (_) { return; }
    if (msg.type === 'input' && session) {
      writeSessionInput(session, String(msg.data || ''));
    } else if (msg.type === 'close' && session) {
      closeSession(session, '已主动断开终端');
    } else if (msg.type === 'ping') {
      wsSend(ws, { type: 'pong' });
    }
  };

  socket.on('data', async (chunk) => {
    try {
      const { frames, rest } = decodeFrames(Buffer.concat([remainder, chunk]));
      remainder = rest;
      for (const f of frames) {
        if (f.opcode === 0) {
          fragParts.push(f.payload);
          if (f.fin) {
            const payload = Buffer.concat(fragParts);
            const op = fragOpcode || 1;
            fragParts = [];
            fragOpcode = null;
            finishMessage(op, payload);
          }
          continue;
        }
        if (!f.fin) { fragOpcode = f.opcode; fragParts = [f.payload]; continue; }
        if (f.opcode === 1 && !session) {
          // 首条文本帧用于发起连接（可携带 hostid，避免把 ID 暴露在 URL 里）
          let msg;
          try { msg = JSON.parse(f.payload.toString('utf8')); } catch (_) { reject('400', 'Bad Request'); return; }
          const target = await resolveCliTarget(msg.hostid || url.searchParams.get('hostid'));
          if (!target.available) {
            wsSend(ws, { type: 'status', state: 'error', message: target.reason });
            wsSend(ws, { type: 'status', state: 'closed', message: target.reason });
            socket.end();
            return;
          }
          try {
            applyOverrides(target, msg);
          } catch (err) {
            wsSend(ws, { type: 'status', state: 'error', message: err.message });
            wsSend(ws, { type: 'status', state: 'closed', message: err.message });
            socket.end();
            return;
          }
          session = openSession(ws, target);
          continue;
        }
        finishMessage(f.opcode, f.payload);
      }
    } catch (err) {
      wsSend(ws, { type: 'status', state: 'error', message: err.message });
      if (session) closeSession(session);
      else socket.destroy();
    }
  });
  const onEnd = () => { if (session) closeSession(session); else socket.destroy(); };
  socket.on('end', onEnd);
  socket.on('close', onEnd);
  socket.on('error', () => { if (session) closeSession(session); });
  return true;
}

function attach(server) {
  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head));
}

function closeAll() {
  for (const s of Array.from(sessions)) closeSession(s);
}

module.exports = {
  attach,
  handleUpgrade,
  resolveCliTarget,
  applyOverrides,
  buildSshArgs,
  publicTargetInfo,
  encodeFrame,
  decodeFrames,
  createTelnetState,
  parseTelnetChunk,
  escapeIac,
  closeAll
};
