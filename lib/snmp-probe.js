'use strict';
/**
 * 新增设备时的 SNMP 采集探测。
 *
 * 用目标机已安装的 net-snmp `snmpget` 直接读取 sysDescr / sysName / sysUpTime / ifNumber，
 * 判断 SNMP 是否可用；失败时给出「改用 CLI 登录采集」的明确提示。
 *
 * 只用参数数组调用（不经过 shell），避免团体名/用户名中的特殊字符引起注入。
 */

const { spawn } = require('child_process');

const OIDS = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysName: '1.3.6.1.2.1.1.5.0',
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  ifNumber: '1.3.6.1.2.1.2.1.0'
};

function isValidIpv4(ip) {
  const s = String(ip || '').trim();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return false;
  return s.split('.').every((p) => Number(p) <= 255);
}

function buildArgs(input) {
  const version = String(input.snmpVersion || '2');
  const args = ['-On', '-t', '3', '-r', '0', '-v', version === '1' ? '1' : version === '3' ? '3' : '2c'];
  if (version === '3') {
    const level = String(input.securityLevel || '1');
    const v3Level = level === '0' ? 'noAuthNoPriv' : level === '2' ? 'authPriv' : 'authNoPriv';
    args.push('-l', v3Level, '-u', String(input.securityName || '').trim());
    if (v3Level !== 'noAuthNoPriv') {
      args.push('-a', String(input.authProtocol || 'SHA').trim(), '-A', String(input.authPassphrase || ''));
    }
    if (v3Level === 'authPriv') {
      args.push('-x', String(input.privProtocol || 'AES').trim(), '-X', String(input.privPassphrase || ''));
    }
  } else {
    args.push('-c', String(input.community || 'public').trim());
  }
  // net-snmp 5.9+ 已弃用 -p，改用 HOST:PORT 形态（兼容 5.7 及以上）
  const host = String(input.ip || '').trim();
  const port = Number(input.port) || 161;
  args.push(`${host}:${port}`, ...Object.values(OIDS));
  return args;
}

function parseOutput(text) {
  const result = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const at = line.indexOf(' = ');
    if (at < 0) continue;
    const oid = line.slice(0, at).trim().replace(/^\./, '');
    let value = line.slice(at + 3).trim();
    // "STRING: \"xxx\"" / "INTEGER: 24" / "Timeticks: (123) 0:00:01.23"
    value = value.replace(/^[A-Za-z0-9-]+:\s*/, '').replace(/^"|"$/g, '').trim();
    for (const [key, o] of Object.entries(OIDS)) {
      if (oid === o || oid.endsWith('.' + o)) result[key] = value;
    }
  }
  return result;
}

const CLI_HINT = 'SNMP 未获取到数据（可能是设备未开启 SNMP、团体名/版本不匹配或网络不通）。可点击「改用 CLI 登录采集」，通过 SSH / Telnet 登录设备采集参数。';

/**
 * 探测目标设备 SNMP 是否可用。
 * @param {Object} input { ip, port, snmpVersion, community, securityName, ... }
 * @param {Object} options { timeoutMs, binary } 便于测试注入
 * @returns {Promise<Object>} { ok, sysName, sysDescr, uptime, interfaces, error, hint }
 */
function probeSnmp(input = {}, options = {}) {
  const ip = String(input.ip || '').trim();
  if (!isValidIpv4(ip)) return Promise.resolve({ ok: false, error: '请填写有效的 IPv4 地址', hint: '' });
  const binary = options.binary || 'snmpget';
  const timeoutMs = Number(options.timeoutMs) || 8000;
  const args = buildArgs(input);

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ ok: false, error: `无法启动 SNMP 探测工具：${err.message}`, hint: CLI_HINT });
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (data) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(data);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_) {}
      finish({ ok: false, error: 'SNMP 探测超时（3 秒无响应）', hint: CLI_HINT });
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => finish({ ok: false, error: `无法运行 snmpget：${err.message}`, hint: CLI_HINT }));
    child.on('close', (code) => {
      const parsed = parseOutput(stdout);
      const hasAny = Object.keys(parsed).some((k) => parsed[k] && !/^No Such Object/i.test(parsed[k]));
      if (code === 0 && hasAny) {
        return finish({
          ok: true,
          sysName: parsed.sysName || '',
          sysDescr: parsed.sysDescr || '',
          uptime: parsed.sysUpTime || '',
          interfaces: Number(parsed.ifNumber) || 0,
          hint: ''
        });
      }
      const detail = (stderr || stdout || '').trim().split(/\r?\n/)[0] || `退出码 ${code}`;
      finish({ ok: false, error: `SNMP 未返回有效数据：${detail.slice(0, 200)}`, hint: CLI_HINT });
    });
  });
}

module.exports = { probeSnmp, buildArgs, parseOutput, isValidIpv4, CLI_HINT };
