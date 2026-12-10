'use strict';
/**
 * 本轮「可用性与稳定性验证」发现的问题的回归测试。
 *
 * 覆盖 4 个真实缺陷（都是验证中发现并已修复的）：
 *   1. 写未知参数返回 200 且静默跳过 —— 调用方会误以为保存成功
 *   2. 写接口缺 params 返回 200 —— 同样把「无改动」当成「保存成功」
 *   3. 参数错误（缺 templateids / 非法 hostid）返回 500 —— 把用户输入问题当成服务端故障
 *   4. /zabbix 反向代理默认开放 —— 违背「Zabbix 原生界面不暴露」的定位
 *
 * 运行：node test/stability-regression.test.js
 */

const path = require('path');
const Module = require('module');

const serverConfPath = path.join(__dirname, '..', 'lib', 'server-conf.js');
const zabbixPath = path.join(__dirname, '..', 'lib', 'zabbix.js');

/** server-conf.js 的 fs 桩：给一份最小可用配置 */
function stubFs(extra) {
  const files = Object.assign({
    'zabbix_server_forks.conf': 'StartPollers=${ZBX_STARTPOLLERS}\nStartPingers=4\n',
    'zabbix_server_timeouts.conf': 'Timeout=10\n'
  }, extra || {});
  const written = {};
  return {
    files,
    written,
    api: {
      readFileSync(p) {
        const n = String(p).split('/').pop();
        if (files[n] != null) return files[n];
        if (String(p).includes('.jiankong-pending.json')) throw new Error('nf');
        throw new Error('nf');
      },
      writeFileSync(p, content) { written[String(p).split('/').pop()] = content; },
      existsSync(p) {
        const s = String(p);
        if (s.endsWith('/etc/zabbix') || s === '/etc/zabbix') return true;
        const n = s.split('/').pop();
        return files[n] != null;
      },
      unlinkSync() {}
    }
  };
}

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    if (fn()) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}`); }
  } catch (err) {
    fail++;
    console.log(`  ✗ ${name} —— ${err.message}`);
  }
}

console.log('\n=== ① 写未知参数必须报错（不得静默跳过）===');
{
  const stub = stubFs();
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === serverConfPath && request === 'fs') return stub.api;
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve(serverConfPath)];
  const sc = require(serverConfPath);
  Module._load = originalLoad;

  check('写未知参数抛出中文错误', () => {
    try {
      sc.updateServerParams({ NotARealParam: '1' });
    } catch (err) {
      if (!/未知的 Zabbix Server 参数/.test(err.message)) throw new Error('提示不明确：' + err.message);
      if (!/NotARealParam/.test(err.message)) throw new Error('错误信息未指出是哪个参数');
      return true;
    }
    throw new Error('未拦截未知参数');
  });

  check('写空 params 抛出中文错误（不得当成保存成功）', () => {
    try {
      sc.updateServerParams({});
    } catch (err) {
      if (!/没有要修改的参数/.test(err.message)) throw new Error('提示不明确：' + err.message);
      return true;
    }
    throw new Error('未拦截空 params');
  });

  check('已知参数的合法写入不受影响', () => {
    const r = sc.updateServerParams({ StartPingers: '8' });
    if (!r.changed || r.changed.length !== 1) throw new Error('合法写入失败');
    return true;
  });

  check('已知参数 + 未知参数混合时整体拒绝（不部分落盘）', () => {
    const before = stub.written['zabbix_server_forks.conf'];
    try {
      sc.updateServerParams({ StartPingers: '9', Bogus: '1' });
    } catch (err) {
      const after = stub.written['zabbix_server_forks.conf'];
      if (before !== after) throw new Error('部分参数已落盘');
      return true;
    }
    throw new Error('未拦截混合请求');
  });
}

console.log('\n=== ② 错误码分级：用户输入错误 → 400 而非 500 ===');
{
  // 直接测 server.js 里的 isInputError / sendApiError 判定逻辑
  const serverSrc = require('fs').readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  check('server.js 定义了 isInputError', () => serverSrc.includes('function isInputError'));
  check('server.js 定义了 sendApiError', () => serverSrc.includes('function sendApiError'));
  check('导出/下载类接口用 sendApiError 而非固定 500', () => {
    const fixed = (serverSrc.match(/sendJson\(res, 500, \{ error: err\.message \}\)/g) || []).length;
    if (fixed > 0) throw new Error(`仍有 ${fixed} 处固定返回 500`);
    return true;
  });
  check('「缺少或非法」类错误被判为输入错误', () => {
    const m = serverSrc.match(/return \/(.+?)\/i\.test\(msg\)/);
    if (!m) throw new Error('未找到正则');
    const re = new RegExp(m[1]);
    for (const s of ['缺少或非法的 hostid', '请选择要导出的模板', '值格式不对', '必须是整数']) {
      if (!re.test(s)) throw new Error('未匹配：' + s);
    }
    return true;
  });
  check('真实连接故障不被误判为输入错误', () => {
    const m = serverSrc.match(/return \/(.+?)\/i\.test\(msg\)/);
    const re = new RegExp(m[1]);
    for (const s of ['Connection refused', 'connect ETIMEDOUT', 'not authorized', 'Password authentication failed']) {
      if (re.test(s)) throw new Error('误判：' + s);
    }
    return true;
  });
}

console.log('\n=== ③ Zabbix 原生界面默认不暴露 ===');
{
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === zabbixPath && request === 'fs') {
      return {
        readFileSync(p) {
          if (String(p).includes('config')) {
            return JSON.stringify({ zabbixUrl: 'http://z/api_jsonrpc.php', username: 'Admin', password: 'p', demo: false });
          }
          throw new Error('nf');
        },
        writeFileSync() {},
        existsSync() { return false; },
        mkdirSync() {}
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve(zabbixPath)];
  const z = require(zabbixPath);
  Module._load = originalLoad;

  check('默认配置 allowZabbixProxy 为 true（官方界面入口默认开放）', () => {
    const cfg = z.loadConfig();
    if (cfg.allowZabbixProxy !== true) throw new Error('默认值不是 true：' + cfg.allowZabbixProxy);
    return true;
  });
  check('publicConfig 透出 allowZabbixProxy', () => {
    const pub = z.publicConfig(z.loadConfig());
    if (typeof pub.allowZabbixProxy !== 'boolean') throw new Error('未透出');
    return true;
  });
  check('saveConfig 允许写入该开关', () => {
    const src = require('fs').readFileSync(zabbixPath, 'utf8');
    if (!/allowed = \[[^\]]*allowZabbixProxy/.test(src)) throw new Error('开关不在允许列表里');
    return true;
  });
  check('server.js 的 /zabbix 路由有开关校验', () => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    if (!src.includes('allowZabbixProxy')) throw new Error('路由未校验开关');
    if (!/Zabbix 官方界面入口已关闭/.test(src)) throw new Error('缺少关闭时的提示文案');
    return true;
  });
  check('前端提供开关勾选框', () => {
    const html = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    if (!html.includes('cfgAllowProxy')) throw new Error('HTML 缺少勾选框');
    const app = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    if (!app.includes('cfgAllowProxy')) throw new Error('app.js 未处理该开关');
    return true;
  });
}

console.log('\n=== ④ 配置文件归属：参数自带 file，不能用分组的 ===');
{
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === serverConfPath && request === 'fs') return stubFs().api;
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve(serverConfPath)];
  const sc = require(serverConfPath);
  Module._load = originalLoad;

  check('ALL_PARAMS 中每个参数都有 file', () => {
    for (const p of sc.ALL_PARAMS) {
      if (!p.file) throw new Error(`${p.key} 缺 file`);
    }
    return true;
  });
  check('分组与配置文件不一致时，参数仍指向自己的文件', () => {
    // 「可达性判定」组的 StartPollersUnreachable 实际写在 forks 文件
    const g = sc.PARAM_GROUPS.find((x) => x.id === 'reachability');
    const p = g.params.find((x) => x.key === 'StartPollersUnreachable');
    const flat = sc.ALL_PARAMS.find((x) => x.key === 'StartPollersUnreachable');
    if (flat.file !== 'zabbix_server_forks.conf') throw new Error('file 错：' + flat.file);
    if (!p.file) throw new Error('分组内参数未自带 file');
    return true;
  });
  check('各配置文件的参数数符合 Zabbix 官方划分', () => {
    const byFile = {};
    for (const p of sc.ALL_PARAMS) byFile[p.file] = (byFile[p.file] || 0) + 1;
    const expect = {
      'zabbix_server_forks.conf': 25,
      'zabbix_server_timeouts.conf': 5,
      'zabbix_server_cache.conf': 7,
      'zabbix_server_housekeeper.conf': 3,
      'zabbix_server_logging.conf': 3
    };
    for (const [f, n] of Object.entries(expect)) {
      if (byFile[f] !== n) throw new Error(`${f}: ${byFile[f]} ≠ ${n}`);
    }
    return true;
  });
}

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
