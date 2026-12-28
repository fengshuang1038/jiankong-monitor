'use strict';
/**
 * 设备 CLI 交互式终端后端单元测试。
 *
 * 覆盖：
 *   - RFC6455 帧编解码（含掩码、分片与大帧）
 *   - Telnet IAC 选项协商与用户名/密码登录状态机
 *   - 从 Zabbix 主机/模板宏解析登录目标，且绝不向前端暴露口令
 *
 * 运行：node test/cli-terminal.test.js
 */

const assert = require('assert');
const term = require('../lib/cli-terminal');
const zabbix = require('../lib/zabbix');
const collectSource = require('../lib/collect-source');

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

(async () => {
  console.log('=== WebSocket 帧编解码 ===');

  check('文本帧可正常编码与解码', () => {
    const frame = term.encodeFrame('hello 中文', 1);
    const { frames, rest } = term.decodeFrames(frame);
    assert.strictEqual(rest.length, 0);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].opcode, 1);
    assert.strictEqual(frames[0].payload.toString('utf8'), 'hello 中文');
  });

  check('客户端掩码帧可正确还原', () => {
    const payload = Buffer.from('{"type":"input","data":"show interface\r"}');
    const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
    const head = Buffer.alloc(6);
    head[0] = 0x81;
    head[1] = 0x80 | payload.length;
    mask.copy(head, 2);
    const { frames } = term.decodeFrames(Buffer.concat([head, masked]));
    assert.strictEqual(frames[0].payload.toString('utf8'), payload.toString('utf8'));
  });

  check('不完整帧留待下次解析', () => {
    const frame = term.encodeFrame('abcdef', 1);
    const { frames, rest } = term.decodeFrames(frame.subarray(0, 5));
    assert.strictEqual(frames.length, 0);
    assert.strictEqual(rest.length, 5);
  });

  check('超过 1MB 的帧被拒绝', () => {
    const head = Buffer.alloc(10);
    head[0] = 0x81;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(2 * 1024 * 1024), 2);
    assert.throws(() => term.decodeFrames(head), /帧过大/);
  });

  console.log('\n=== Telnet 选项协商与登录状态机 ===');

  check('IAC 字节在输出中被转义', () => {
    assert.deepStrictEqual(term.escapeIac('a\xffb'), Buffer.from([0x61, 0xff, 0xff, 0x62]));
  });

  check('拒绝服务端 WILL/DO 协商并提取文本', () => {
    const state = term.createTelnetState();
    const chunk = Buffer.from([0xff, 251, 24, 0xff, 253, 1, 65, 66]);
    const r = term.parseTelnetChunk(chunk, state, 'raisecom', 'secret');
    assert.strictEqual(r.text, 'AB');
    assert.deepStrictEqual(r.replies, [
      Buffer.from([255, 254, 24]),
      Buffer.from([255, 252, 1])
    ]);
  });

  check('识别 Username / Password 提示并自动登录', () => {
    const state = term.createTelnetState();
    const r1 = term.parseTelnetChunk(Buffer.from('Username: '), state, 'raisecom', 'secret');
    assert.strictEqual(r1.replies[0].toString(), 'raisecom\r\n');
    assert.strictEqual(state.stage, 'pass');
    const r2 = term.parseTelnetChunk(Buffer.from('Password: '), state, 'raisecom', 'secret');
    assert.strictEqual(r2.replies[0].toString(), 'secret\r\n');
    assert.strictEqual(r2.loginDone, true);
    assert.strictEqual(state.stage, 'ready');
    const r3 = term.parseTelnetChunk(Buffer.from('Switch#'), state, 'raisecom', 'secret');
    assert.strictEqual(r3.text, 'Switch#');
    assert.strictEqual(r3.replies.length, 0);
    assert.strictEqual(r3.loginDone, false, '登录成功事件只应触发一次');
  });

  check('子协商 IAC SB ... IAC SE 被忽略', () => {
    const state = term.createTelnetState();
    const chunk = Buffer.from([0xff, 250, 24, 0, 80, 0x01, 0xff, 240, 79, 75]);
    const r = term.parseTelnetChunk(chunk, state, 'u', 'p');
    assert.strictEqual(r.text, 'OK');
  });

  console.log('\n=== 凭据解析（Zabbix 宏） ===');

  const origCall = zabbix.call;
  const origIndex = collectSource.fetchCliSourceIndex;
  try {
    let hostGetParams = null;
    zabbix.call = async (method, params) => {
      if (method === 'host.get') {
        hostGetParams = params;
        return [{
        hostid: '10808', host: 'cxsyz', name: '成县输油站', interfaces: [],
        macros: [
          { macro: '{$CLI.HOST}', value: '171.12.76.254' },
          { macro: '{$CLI.PORT}', value: '23' },
          { macro: '{$CLI.USER}', value: 'raisecom' },
          { macro: '{$CLI.PASS}', value: 'TOP_SECRET_PASSWORD' }
        ],
        parentTemplates: [{ templateid: '10893', host: 'CLI_PARAM_TPL_TELNET' }]
        }];
      }
      if (method === 'template.get') return [{
        templateid: '10893',
        macros: [
          { macro: '{$CLI.PROTO}', value: 'ssh' },
          { macro: '{$CLI.PORT}', value: '22' },
          { macro: '{$CLI.SSH.OPTS}', value: 'KexAlgorithms=diffie-hellman-group14-sha1' }
        ]
      }];
      throw new Error('unexpected method ' + method);
    };
    collectSource.fetchCliSourceIndex = async () => new Map([['10808', { channel: 'telnet' }]]);

    const target = await term.resolveCliTarget('10808');
    check('host.get 必须显式请求 selectInterfaces', () => Boolean(hostGetParams && hostGetParams.selectInterfaces));
    check('主机级宏覆盖模板默认端口与协议', () =>
      target.available && target.protocol === 'telnet' && target.port === 23 && target.host === '171.12.76.254');
    check('口令仅存在于内部 target 对象', () => target.password === 'TOP_SECRET_PASSWORD');
    const pub = term.publicTargetInfo(target);
    check('公开信息不含口令与 SSH 算法参数', () =>
      !JSON.stringify(pub).includes('TOP_SECRET_PASSWORD') && !JSON.stringify(pub).includes('SSH.OPTS'));
    check('公开信息含协议/地址/端口/用户名/ready', () =>
      pub.available && pub.protocol === 'telnet' && pub.port === 23 && pub.username === 'raisecom' && pub.ready === true);

    collectSource.fetchCliSourceIndex = async () => new Map();
    zabbix.call = async () => [{ hostid: '10813', host: 'glyqez', macros: [], interfaces: [{ ip: '10.0.0.5', type: '1' }], parentTemplates: [] }];
    const manual = await term.resolveCliTarget('10813');
    check('无 CLI 宏的设备也可基于自身 IP 登录', () =>
      manual.available && manual.protocol === 'ssh' && manual.host === '10.0.0.5' && !manual.ready);
    const overridden = term.applyOverrides({ ...manual, allowedHosts: manual.allowedHosts }, {
      protocol: 'telnet', host: '10.0.0.5', port: '23', username: 'admin', password: 'pwd'
    });
    check('可手工选择 Telnet 并填写凭据', () =>
      overridden.protocol === 'telnet' && overridden.port === 23 && overridden.username === 'admin' && overridden.password === 'pwd');
    check('拒绝连接非该设备自身的地址', () => {
      assert.throws(() => term.applyOverrides({ ...manual, allowedHosts: manual.allowedHosts }, { host: '169.254.169.254' }), /不是该设备允许的地址/);
    });
    check('缺少凭据时拒绝发起连接', () => {
      assert.throws(() => term.applyOverrides({ ...manual, allowedHosts: manual.allowedHosts }, {}), /请填写登录用户名与口令/);
    });
  } finally {
    zabbix.call = origCall;
    collectSource.fetchCliSourceIndex = origIndex;
  }

  console.log('\n=== SSH 老算法兼容参数 ===');
  const baseArgs = term.buildSshArgs({ host: '171.12.95.254', port: 22, username: 'gsgs', sshOptions: '' });
  const optValues = (list) => {
    const out = [];
    for (let i = 0; i < list.length - 1; i++) if (list[i] === '-o') out.push(list[i + 1]);
    return out;
  };
  const baseOpts = optValues(baseArgs);
  check('默认追加 SHA-1 密钥交换算法（兼容 OpenSSH 10.x 与老设备）', () =>
    baseOpts.some((o) => o.startsWith('KexAlgorithms=+') && o.includes('diffie-hellman-group-exchange-sha1') && o.includes('diffie-hellman-group14-sha1')));
  check('默认追加 ssh-rsa 主机密钥与 CBC 加密兼容', () =>
    baseOpts.some((o) => o === 'HostKeyAlgorithms=+ssh-rsa') &&
    baseOpts.some((o) => o.startsWith('Ciphers=+') && o.includes('aes128-cbc')));
  check('不下发 OpenSSH 10.x 已移除的 ssh-dss 主机密钥类型', () =>
    baseOpts.every((o) => !o.includes('ssh-dss')));
  check('目标地址与端口正确拼接', () => baseArgs[baseArgs.length - 2] === '22' && baseArgs[baseArgs.length - 1] === 'gsgs@171.12.95.254');
  const macroArgs = term.buildSshArgs({
    host: '171.12.95.254', port: 22, username: 'gsgs',
    sshOptions: 'KexAlgorithms=diffie-hellman-group14-sha1;HostkeyAlgorithms=ssh-rsa;Ciphers=aes128-cbc;MACs=hmac-sha1;bad-option'
  });
  const macroOpts = optValues(macroArgs);
  check('宏显式定义的同名算法选项优先，不与默认兼容项重复', () =>
    macroOpts.filter((o) => o.toLowerCase().startsWith('kexalgorithms=')).length === 1 &&
    macroOpts.filter((o) => o.toLowerCase().startsWith('hostkeyalgorithms=')).length === 1 &&
    macroOpts.filter((o) => o.toLowerCase().startsWith('ciphers=')).length === 1);
  check('宏里的非法选项被忽略', () => !macroOpts.includes('bad-option'));

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERR:', e && e.stack ? e.stack : e); process.exit(1); });
