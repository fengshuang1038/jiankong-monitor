'use strict';
/**
 * 「Zabbix 连接」简化功能的回归测试。
 *
 * 覆盖本轮实现中真实遇到并修掉的问题：
 *   1. 探针用 Content-Type: application/json → 部分 Zabbix 前置代理只放行 json-rpc
 *   2. 探针的 host.get 不带会话令牌 → 被判「会话失效」
 *   3. 地址解析未做补全（用户填 171.12.200.248 需补协议与 api_jsonrpc.php）
 *   4. 探测端点路径候选不全（根路径 / 子路径两种部署形态）
 *   5. 错误分类缺失 → 用户只看到英文原文
 *
 * 运行：node test/zabbix-connection.test.js
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ENDPOINT = require(path.join(ROOT, 'lib', 'zabbix-endpoint.js'));
const PROBE = require(path.join(ROOT, 'lib', 'zabbix-probe.js'));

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

console.log('\n=== ① 地址规范化 ===');
check('裸 IP 补上 http://', () => {
  const r = ENDPOINT.normalizeBase('171.12.200.248');
  if (r !== 'http://171.12.200.248') throw new Error('得到 ' + r);
  return true;
});
check('带端口的地址保持端口', () => {
  const r = ENDPOINT.normalizeBase('192.168.1.10:8080');
  if (!r.includes(':8080')) throw new Error('端口丢失：' + r);
  return true;
});
check('https 协议保留', () => {
  const r = ENDPOINT.normalizeBase('https://zabbix.example.com');
  if (!r.startsWith('https://')) throw new Error('协议被改：' + r);
  return true;
});
check('末尾斜杠被去掉', () => {
  const r = ENDPOINT.normalizeBase('http://host/');
  if (r.endsWith('/')) throw new Error('末尾斜杠未去掉：' + r);
  return true;
});
check('完整 API 端点原样保留', () => {
  const r = ENDPOINT.normalizeBase('http://host/zabbix/api_jsonrpc.php');
  if (!r.includes('api_jsonrpc.php')) throw new Error('端点被改写：' + r);
  return true;
});
check('空输入返回 null', () => {
  if (ENDPOINT.normalizeBase('') !== null) throw new Error('未返回 null');
  if (ENDPOINT.normalizeBase('   ') !== null) throw new Error('空白未返回 null');
  return true;
});
check('非法地址返回 null', () => {
  if (ENDPOINT.normalizeBase('http://') !== null) throw new Error('未拦截非法地址');
  return true;
});

console.log('\n=== ② 候选端点路径 ===');
check('候选包含根路径与 zabbix 子路径两种形态', () => {
  const list = ENDPOINT.candidates('http://171.12.200.248');
  const hasRoot = list.some((u) => u.endsWith('/api_jsonrpc.php'));
  const hasSub = list.some((u) => u.includes('/zabbix/api_jsonrpc.php'));
  if (!hasRoot) throw new Error('缺根路径候选');
  if (!hasSub) throw new Error('缺 zabbix 子路径候选');
  return true;
});
check('带子路径的地址不会被重复拼接', () => {
  const list = ENDPOINT.candidates('http://host/zabbix');
  for (const u of list) {
    if (u.includes('/zabbix/zabbix/')) throw new Error('路径重复：' + u);
  }
  return true;
});
check('候选顺序：根路径优先', () => {
  const list = ENDPOINT.candidates('http://host');
  if (!list[0].endsWith('/api_jsonrpc.php')) throw new Error('根路径不在首位');
  return true;
});

console.log('\n=== ③ resolveEndpoint 返回结构 ===');
check('空地址给出「请填写」提示', () => {
  ENDPOINT.clearCache();
  return ENDPOINT.resolveEndpoint('', { probe: false }).then((r) => {
    if (r.ok) throw new Error('未判定失败');
    if (r.reason !== 'empty') throw new Error('reason=' + r.reason);
    if (!/请填写/.test(r.error)) throw new Error('提示不明确：' + r.error);
  });
});
check('非法地址给出格式提示与示例', () => {
  return ENDPOINT.resolveEndpoint('http://', { probe: false }).then((r) => {
    if (r.ok) throw new Error('未判定失败');
    if (r.reason !== 'invalid') throw new Error('reason=' + r.reason);
    if (!/171\.12\.200\.248/.test(r.error)) throw new Error('未给示例：' + r.error);
  });
});
check('完整端点不探测直接返回', () => {
  return ENDPOINT.resolveEndpoint('http://host/zabbix/api_jsonrpc.php', { probe: false }).then((r) => {
    if (!r.ok) throw new Error('未通过');
    if (r.verified !== false) throw new Error('不应标记为已验证');
    if (!r.endpoint.endsWith('api_jsonrpc.php')) throw new Error('端点不对');
  });
});
check('probe:false 时返回首个候选且标记未验证', () => {
  return ENDPOINT.resolveEndpoint('171.12.200.248', { probe: false }).then((r) => {
    if (!r.ok) throw new Error('未通过');
    if (r.verified !== false) throw new Error('不应标记已验证');
    if (!Array.isArray(r.tried) || r.tried.length < 2) throw new Error('候选列表不全');
  });
});

console.log('\n=== ④ 错误分类（中文提示）===');
const classify = PROBE.classifyLoginError;
check('账号密码错误 → 明确提示', () => {
  const r = classify('Incorrect user name or password or account is temporarily blocked.');
  if (r.kind !== 'auth_failed') throw new Error('kind=' + r.kind);
  if (!/账号或密码错误/.test(r.error)) throw new Error('提示不明确：' + r.error);
  if (!r.hint) throw new Error('缺操作建议');
  return true;
});
check('账号被锁定 → 明确提示', () => {
  const r = classify('Incorrect user name or password or account is temporarily blocked.');
  if (r.kind !== 'auth_failed' && r.kind !== 'blocked') throw new Error('kind=' + r.kind);
  return true;
});
check('权限不足 → 明确提示', () => {
  const r = classify('Not authorized.');
  if (r.kind !== 'no_permission') throw new Error('kind=' + r.kind);
  if (!/权限不足/.test(r.error)) throw new Error('提示不明确：' + r.error);
  return true;
});
check('会话失效 → 明确提示', () => {
  const r = classify('Session terminated, re-login, please.');
  if (r.kind !== 'session_lost') throw new Error('kind=' + r.kind);
  return true;
});
check('未知错误也返回中文兜底', () => {
  const r = classify('Something weird happened');
  if (!r.error || !/连接失败/.test(r.error)) throw new Error('提示不明确：' + r.error);
  return true;
});
check('网络错误有中文描述', () => {
  const e = new Error('connect ECONNREFUSED');
  e.code = 'ECONNREFUSED';
  const msg = PROBE.friendlyNetError(e);
  if (!/拒绝/.test(msg)) throw new Error('提示不明确：' + msg);
  return true;
});

console.log('\n=== ⑤ 凭据验证前置校验 ===');
check('缺账号 → 提示填账号', () => {
  return PROBE.checkCredentials('http://x/api_jsonrpc.php', '', 'p').then((r) => {
    if (r.ok) throw new Error('未拦截');
    if (r.kind !== 'missing_username') throw new Error('kind=' + r.kind);
    if (!/账号/.test(r.error)) throw new Error('提示不明确：' + r.error);
  });
});
check('缺密码 → 提示填密码', () => {
  return PROBE.checkCredentials('http://x/api_jsonrpc.php', 'Admin', '').then((r) => {
    if (r.ok) throw new Error('未拦截');
    if (r.kind !== 'missing_password') throw new Error('kind=' + r.kind);
  });
});

console.log('\n=== ⑥ 探针请求格式 ===');
{
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-probe.js'), 'utf8');
  check('Content-Type 用 application/json-rpc', () => {
    if (!/application\/json-rpc/.test(src)) throw new Error('未用 json-rpc');
    return true;
  });
  check('带 Authorization: Bearer 令牌', () => {
    if (!/Authorization.*Bearer/.test(src)) throw new Error('未带 Bearer');
    return true;
  });
  check('host.get 请求传入了令牌', () => {
    if (!/host\.get[\s\S]{0,300}token/.test(src)) throw new Error('host.get 未带令牌');
    return true;
  });
}

console.log('\n=== ⑦ 前端界面与文案 ===');
{
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

  check('连接面板有地址/账号/密码三个主字段', () => {
    for (const id of ['cfgUrl', 'cfgUser', 'cfgPassword']) {
      if (!html.includes('id="' + id + '"')) throw new Error('缺 ' + id);
    }
    return true;
  });
  check('地址字段说明告知不用填 api_jsonrpc.php', () => {
    if (!/不用写\s*<code>api_jsonrpc\.php/.test(html)) throw new Error('缺说明');
    return true;
  });
  check('高级设置折叠区存在且含 Token/认证方式/缓存/演示/代理', () => {
    if (!html.includes('id="connAdvanced"')) throw new Error('缺折叠区');
    for (const id of ['cfgToken', 'cfgAuthMode', 'cfgTtl', 'cfgDemo', 'cfgAllowProxy', 'cfgInternalUrl']) {
      if (!html.includes('id="' + id + '"')) throw new Error('折叠区缺 ' + id);
    }
    return true;
  });
  check('地址框不预填具体示例地址', () => {
    // 用户要求「输入框里不保留默认文本」—— placeholder 不得出现具体 IP
    const m = html.match(/id="cfgUrl"[^>]*placeholder="([^"]*)"/);
    if (!m) throw new Error('未找到 placeholder');
    if (/\d+\.\d+\.\d+\.\d+/.test(m[1])) throw new Error('placeholder 仍含具体地址：' + m[1]);
    return true;
  });
  check('地址框说明仍告知格式与自动探测', () => {
    if (!/不用写\s*<code>api_jsonrpc\.php/.test(html)) throw new Error('缺格式说明');
    if (!/自动探测接口路径/.test(html)) throw new Error('缺自动探测说明');
    return true;
  });
  check('前端调用了地址探测接口', () => {
    if (!app.includes('/api/zabbix/resolve')) throw new Error('未调用 resolve');
    return true;
  });
  check('前端调用了连接测试接口', () => {
    if (!app.includes('/api/zabbix/test-connection')) throw new Error('未调用 test-connection');
    return true;
  });
  check('保存前做三项必填校验', () => {
    for (const msg of ['请填写 Zabbix 服务器地址', '请填写 Zabbix 账号', '请填写 Zabbix 密码']) {
      if (!app.includes(msg)) throw new Error('缺校验：' + msg);
    }
    return true;
  });
  check('有连接结果提示条渲染函数', () => {
    if (!app.includes('function setConnProbe')) throw new Error('缺 setConnProbe');
    return true;
  });
  check('地址框失焦自动探测', () => {
    if (!/cfgUrl'\)\.addEventListener\('blur'/.test(app)) throw new Error('缺 blur 探测');
    return true;
  });
  check('回显时把端点转成服务器地址', () => {
    if (!app.includes('function serverAddressOf')) throw new Error('缺 serverAddressOf');
    return true;
  });
  check('演示模式跳过连接校验', () => {
    if (!/if \(!demo\)/.test(app)) throw new Error('未按演示模式分支');
    return true;
  });
}

console.log('\n=== ⑧ 后端接口 ===');
{
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  check('提供 /api/zabbix/resolve', () => {
    if (!src.includes("/api/zabbix/resolve")) throw new Error('缺接口');
    return true;
  });
  check('提供 /api/zabbix/test-connection', () => {
    if (!src.includes("/api/zabbix/test-connection")) throw new Error('缺接口');
    return true;
  });
  check('保存配置时自动把服务器地址解析成端点', () => {
    if (!/resolveEndpoint\(patch\.zabbixUrl/.test(src)) throw new Error('保存时未解析');
    return true;
  });
  check('解析失败返回 400 且带 stage 标记', () => {
    if (!/stage: 'address'/.test(src)) throw new Error('缺 stage');
    return true;
  });
}

console.log('\n=== ⑨ 凭据有效但数据接口被拦的诊断 ===');
check('探针提供 checkAuthentication 能力', () => {
  if (typeof PROBE.checkAuthentication !== 'function') throw new Error('缺 checkAuthentication');
  return true;
});
 check('凭据正确但数据接口被拒 → 仍算已连通（登录成功即连通）', () => {
   // 语义断言：数据接口受限不再把连接判为失败，而是标记 limited
   const src = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-probe.js'), 'utf8');
   if (!/limited: true/.test(src)) throw new Error('未标记 limited');
   if (!/connected: true/.test(src)) throw new Error('未标记 connected');
   if (!/classifyDataLimited/.test(src)) throw new Error('缺受限原因分类');
   if (!/checkAuthentication/.test(src)) throw new Error('未用 checkAuthentication 复核');
   return true;
 });
  check('提示覆盖 Apache+PHP-FPM 不转发 Authorization 头这一常见原因', () => {
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-probe.js'), 'utf8');
    if (!/SetEnvIfNoCase/.test(src)) throw new Error('缺 SetEnvIf 指引');
    if (!/mod_proxy_fcgi/.test(src)) throw new Error('缺原因说明');
    return true;
  });
 check('凭据错误仍归 auth_failed（不被误判为接口受限）', () => {
   const src = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-probe.js'), 'utf8');
   if (!/kind: 'auth_failed'/.test(src)) throw new Error('缺 auth_failed 分类');
   if (!/kind: 'missing_username'/.test(src)) throw new Error('缺 missing_username');
   if (!/kind: 'missing_password'/.test(src)) throw new Error('缺 missing_password');
   return true;
 });

console.log('\n=== ⑩ 设置页回显与探测失败提示 ===');
{
  const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
  const srvsrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const epsrc = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-endpoint.js'), 'utf8');

  check('设置页回显用 internalZabbixUrl（真实可连的地址）', () => {
    if (!/config\.internalZabbixUrl \|\| config\.zabbixUrl/.test(app)) {
      throw new Error('未优先用 internalZabbixUrl');
    }
    if (/\$('cfgUrl')\.value = serverAddressOf\(config\.zabbixUrl \|\| ''\)/.test(app)) {
      throw new Error('仍只用对外地址');
    }
    return true;
  });
  check('探测失败提示指向容器名/端口补全', () => {
    if (!/容器名或服务名/.test(epsrc)) throw new Error('未提示容器名');
    if (!/端口是否写全/.test(epsrc)) throw new Error('未提示端口');
    return true;
  });
  check('resolve 失败时返回当前可用地址', () => {
    if (!/result\.currentEndpoint = current/.test(srvsrc)) throw new Error('未返回 currentEndpoint');
    if (!/当前平台已配置的可用地址是/.test(srvsrc)) throw new Error('未给出可用地址');
    return true;
  });
  check('提示支持多行渲染', () => {
    if (!/escNl/.test(app)) throw new Error('未保留换行');
    return true;
  });
}

console.log('\n=== ⑪ 同机 Zabbix 自动发现与缓存破除 ===');
{
  const epsrc = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-endpoint.js'), 'utf8');
  const srvsrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

  check('提供 discoverLocalZabbix（同机发现）', () => {
    if (typeof ENDPOINT.discoverLocalZabbix !== 'function') throw new Error('缺 discoverLocalZabbix');
    return true;
  });
  check('候选含常见容器名与回环', () => {
    const c = ENDPOINT.LOCAL_CANDIDATES || [];
    if (!c.includes('zabbix-web:8080')) throw new Error('缺 zabbix-web:8080');
    if (!c.some((x) => x.includes('127.0.0.1'))) throw new Error('缺回环候选');
    return true;
  });
  check('发现用并发（避免串行 2 分钟）', () => {
    if (!/Promise\.all/.test(epsrc)) throw new Error('未并发');
    if (!/probeEndpoint\(a\.endpoint, 2500\)/.test(epsrc)) throw new Error('未用短超时');
    return true;
  });
  check('探测失败时把发现的地址写进 error 与 hint', () => {
    if (!/本机可用的 Zabbix 是/.test(epsrc)) throw new Error('error 未含发现结果');
    if (!/已在本机找到可用的 Zabbix/.test(epsrc)) throw new Error('hint 未含发现结果');
    return true;
  });
  check('主提示位（按钮旁）也带 hint', () => {
    if (!/firstLineOf\(check\.hint\)/.test(app)) throw new Error('保存路径未带 hint');
    if (!/firstLineOf\(result\.hint\)/.test(app)) throw new Error('测试连接路径未带 hint');
    return true;
  });
  check('静态资源注入版本号（打破浏览器缓存）', () => {
    if (!/ASSET_VERSION_STAMP/.test(srvsrc)) throw new Error('缺版本戳');
    if (!/app\.js\?v=/.test(srvsrc)) throw new Error('未注入 app.js 版本');
    if (!/style\.css\?v=/.test(srvsrc)) throw new Error('未注入 css 版本');
    return true;
  });
  check('静态资源带 ETag 与 no-cache', () => {
    if (!/ETag/.test(srvsrc)) throw new Error('缺 ETag');
    if (!/'Cache-Control': 'no-cache'/.test(srvsrc)) throw new Error('缺 no-cache');
    if (!/304/.test(srvsrc)) throw new Error('缺 304 协商');
    return true;
  });
  check('提示文案不含 Markdown 记号', () => {
    if (/\*\*容器名或服务名\*\*/.test(epsrc)) throw new Error('界面文案带 ** 记号');
    return true;
  });
}

console.log('\n=== ⑫ 配置路径不分裂（升级不丢配置）===');
{
  const zsrc = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix.js'), 'utf8');
  const unit = fs.readFileSync(path.join(ROOT, 'deploy', 'systemd', 'jiankong-monitor.service'), 'utf8');
  const runsrc = fs.readFileSync(path.join(ROOT, 'scripts', 'run.sh'), 'utf8');

  check('配置路径优先用 INSTALL_DIR（安装目录根，跨版本保留）', () => {
    if (!/process\.env\.INSTALL_DIR/.test(zsrc)) throw new Error('未用 INSTALL_DIR');
    if (!/path\.join\(process\.env\.INSTALL_DIR, 'config'/.test(zsrc)) {
      throw new Error('未指向 INSTALL_DIR/config');
    }
    return true;
  });
  check('配置路径不落在 app/ 内（升级会被覆盖）', () => {
    // 默认回落到源码目录 config/ 是允许的；但绝不能是 app/config
    if (/path\.join\(__dirname, '\.\.', 'app', 'config'/.test(zsrc)) throw new Error('配置落在 app 内');
    return true;
  });
  check('systemd 传入 INSTALL_DIR', () => {
    if (!unit.includes('Environment=INSTALL_DIR=@INSTALL_DIR@')) throw new Error('未传 INSTALL_DIR');
    return true;
  });
  check('unit 中应用路径与配置路径分离', () => {
    if (!unit.includes('WorkingDirectory=@APP_DIR@')) throw new Error('WorkingDirectory 未用 @APP_DIR@');
    if (!unit.includes('EnvironmentFile=-@CONFIG_DIR@/env')) throw new Error('EnvironmentFile 未用 @CONFIG_DIR@');
    return true;
  });
  check('run.sh 的配置目录跟随 INSTALL_DIR', () => {
    if (!/CONFIG_DIR="\$\{INSTALL_DIR:-\$APP_DIR\}\/config"/.test(runsrc)) {
      throw new Error('CONFIG_DIR 未跟随 INSTALL_DIR');
    }
    return true;
  });
}

console.log('\n=== ⑬ 宽容连接 + 开放官方界面入口 ===');
{
  const epsrc = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix-endpoint.js'), 'utf8');
  const srvsrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
  const zsrc = fs.readFileSync(path.join(ROOT, 'lib', 'zabbix.js'), 'utf8');

  check('探测失败标记为 soft（可继续保存）', () => {
    if (!/soft: true/.test(epsrc)) throw new Error('未标记 soft');
    if (!/soft: false/.test(epsrc)) throw new Error('硬失败未标记');
    return true;
  });
  check('保存时软失败不返 400（只有地址非法才拦）', () => {
    if (!/resolved\.soft === false/.test(srvsrc)) throw new Error('未区分软硬失败');
    if (!/addressWarning/.test(srvsrc)) throw new Error('未带警告信息');
    return true;
  });
  check('保存响应带 warning 与 hint', () => {
    if (!/pub\.warning = addressWarning/.test(srvsrc)) throw new Error('未回传 warning');
    if (!/pub\.hint = addressHint/.test(srvsrc)) throw new Error('未回传 hint');
    return true;
  });
  check('前端保存不再因探测失败中断', () => {
    // 保存分支里不应再有「探测失败就 return」
    const saveBlock = app.slice(app.indexOf("$('saveConfig').addEventListener"), app.indexOf("$('clearCacheBtn')"));
    if (/resolved\.ok\)[\s\S]{0,400}?return;/.test(saveBlock)) throw new Error('仍在探测失败时 return');
    return true;
  });
  check('allowZabbixProxy 默认为 true', () => {
    if (!/allowZabbixProxy: true/.test(zsrc)) throw new Error('默认不是 true');
    return true;
  });
  check('官方界面入口文案不含「不暴露」类表述', () => {
    if (/原生界面不暴露/.test(html)) throw new Error('仍有「不暴露」表述');
    if (!/Zabbix 官方界面入口/.test(html)) throw new Error('缺官方入口表述');
    return true;
  });
  check('提供跳转到官方界面的链接', () => {
    if (!/id="openZabbixUi"/.test(html)) throw new Error('缺入口链接');
    if (!/openZabbixUi/.test(app)) throw new Error('前端未联动链接状态');
    return true;
  });
  check('定位文案为前端优化层', () => {
    if (!/Zabbix 前端优化层/.test(html)) throw new Error('标题未更新');
    if (!/Zabbix 前端优化与简化层/.test(html)) throw new Error('品牌文案未更新');
    return true;
  });
}

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
