'use strict';
/**
 * 新增设备 SNMP 优先探测的单元测试。
 * 运行：node test/snmp-probe.test.js
 */

const assert = require('assert');
const probe = require('../lib/snmp-probe');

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
  console.log('=== SNMP 探测参数与解析 ===');

  check('IPv4 校验', () => probe.isValidIpv4('171.12.29.254') && !probe.isValidIpv4('999.1.1.1') && !probe.isValidIpv4('abc'));
  check('v2c 参数包含团体名与 HOST:PORT（net-snmp 5.9+ 弃用 -p）', () => {
    const args = probe.buildArgs({ ip: '10.0.0.1', port: '161', snmpVersion: '2', community: 'public200' });
    return args.includes('-v') && args.includes('2c') && args.includes('-c') && args.includes('public200')
      && args.includes('10.0.0.1:161') && !args.includes('-p');
  });
  check('v3 参数按安全级别展开', () => {
    const args = probe.buildArgs({
      snmpVersion: '3', securityLevel: '2', securityName: 'admin',
      authProtocol: 'SHA', authPassphrase: 'a1', privProtocol: 'AES', privPassphrase: 'p1'
    });
    return args.includes('authPriv') && args.includes('admin') && args.includes('SHA') && args.includes('AES');
  });
  check('解析 snmpget 输出', () => {
    const text = [
      '.1.3.6.1.2.1.1.1.0 = STRING: "Huawei Versatile Routing Platform Software"',
      '.1.3.6.1.2.1.1.5.0 = STRING: "GYDS-HKYQZ-SW1"',
      '.1.3.6.1.2.1.1.3.0 = Timeticks: (1032546) 2:51:45.46',
      '.1.3.6.1.2.1.2.1.0 = INTEGER: 28'
    ].join('\n');
    const r = probe.parseOutput(text);
    assert.strictEqual(r.sysName, 'GYDS-HKYQZ-SW1');
    assert.strictEqual(r.ifNumber, '28');
    assert.ok(r.sysDescr.includes('Huawei'));
    return true;
  });

  console.log('\n=== SNMP 失败时的 CLI 兜底提示 ===');

  const bad = await probe.probeSnmp({ ip: 'bad-ip' });
  check('非法 IP 直接返回失败', () => bad.ok === false && bad.error.includes('IPv4'));

  const missing = await probe.probeSnmp({ ip: '171.12.29.254', community: 'public200' }, { binary: 'jk-no-such-snmpget' });
  check('探测工具不可用时提示改用 CLI 登录采集', () =>
    missing.ok === false && missing.hint.includes('CLI 登录采集') && missing.hint.includes('SSH'));

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERR:', e && e.stack ? e.stack : e); process.exit(1); });
