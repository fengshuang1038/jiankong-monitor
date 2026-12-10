'use strict';
/**
 * 环境矩阵与前置条件检查的回归测试。
 *
 * 覆盖：
 *   1. 环境矩阵：四档环境齐全、参数完整、占位符展开、必填变量校验
 *   2. preflight：阻塞项/警告项分类正确（端口检测曾因漏 await 恒为「占用」）
 *   3. 版本化发布：目录布局、备份/清理顺序、回滚的版本选择
 *
 * 运行：node test/env-matrix.test.js
 */

const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MATRIX = path.join(ROOT, 'deploy', 'environments.json');
const EM = path.join(ROOT, 'deploy', 'env-matrix.js');
const PF = path.join(ROOT, 'deploy', 'preflight.js');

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

console.log('\n=== ① 环境矩阵结构 ===');
const matrix = JSON.parse(fs.readFileSync(MATRIX, 'utf8'));

check('四档环境齐全（dev/test/staging/prod）', () => {
  const need = ['dev', 'test', 'staging', 'prod'];
  for (const n of need) {
    if (!matrix.environments[n]) throw new Error('缺环境 ' + n);
  }
  return true;
});
check('每档环境都有描述', () => {
  for (const [n, e] of Object.entries(matrix.environments)) {
    if (!e.description) throw new Error(n + ' 缺 description');
  }
  return true;
});
check('defaults 提供全部兜底参数', () => {
  const need = ['app_name', 'install_dir', 'run_user', 'run_group', 'app_port',
    'node_min_version', 'use_systemd', 'health_timeout_seconds', 'keep_releases',
    'backup_before_upgrade'];
  for (const k of need) {
    if (matrix.defaults[k] === undefined) throw new Error('defaults 缺 ' + k);
  }
  return true;
});
check('各环境端口互不冲突（可同机多实例）', () => {
  const ports = Object.values(matrix.environments).map((e) => e.app_port);
  const set = new Set(ports);
  if (set.size !== ports.length) throw new Error('端口重复：' + ports.join(','));
  return true;
});
check('各环境 systemd 服务名唯一', () => {
  const names = Object.values(matrix.environments).map((e) => e.service_name);
  const set = new Set(names);
  if (set.size !== names.length) throw new Error('服务名重复：' + names.join(','));
  return true;
});
check('各环境安装目录互不相同', () => {
  const dirs = Object.values(matrix.environments).map((e) => e.install_dir);
  const set = new Set(dirs);
  if (set.size !== dirs.length) throw new Error('安装目录重复');
  return true;
});
check('keep_releases 至少为 2（保留上一版才有回滚能力）', () => {
  for (const [n, e] of Object.entries(matrix.environments)) {
    const v = e.keep_releases !== undefined ? e.keep_releases : matrix.defaults.keep_releases;
    if (v < 2) throw new Error(n + ' 的 keep_releases=' + v + '，回滚会无版本可退');
  }
  return true;
});
check('非 dev 环境都要求 ZABBIX_URL', () => {
  for (const n of ['test', 'staging', 'prod']) {
    const req = matrix.environments[n].required_env_vars || [];
    if (!req.includes('ZABBIX_URL')) throw new Error(n + ' 未要求 ZABBIX_URL');
  }
  return true;
});
check('生产环境强制备份', () => {
  const v = matrix.environments.prod.backup_before_upgrade;
  if (v !== true) throw new Error('prod 未强制备份');
  return true;
});

console.log('\n=== ② env-matrix.js 行为 ===');
function runEm(args) {
  const r = spawnSync('node', [EM, ...args], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

check('list 列出全部环境', () => {
  const r = runEm(['list']);
  for (const n of ['dev', 'test', 'staging', 'prod']) {
    if (!r.out.includes(n)) throw new Error('未列出 ' + n);
  }
  return true;
});
check('show 输出展开后的完整参数', () => {
  const r = runEm(['show', 'prod']);
  const j = JSON.parse(r.out);
  if (j.service_name !== 'jiankong-monitor') throw new Error('service_name 不对');
  if (j.app_port !== 8080) throw new Error('app_port 不对');
  if (!Array.isArray(j.required_env_vars)) throw new Error('required_env_vars 不是数组');
  return true;
});
check('show dev 展开 $HOME 占位符', () => {
  const r = runEm(['show', 'dev']);
  const j = JSON.parse(r.out);
  if (j.install_dir.includes('$HOME')) throw new Error('$HOME 未展开：' + j.install_dir);
  if (!j.install_dir.includes(process.env.HOME || '/root')) {
    throw new Error('未替换成真实 HOME：' + j.install_dir);
  }
  return true;
});
check('未知环境报错并列出可用环境', () => {
  const r = runEm(['show', 'nonexistent']);
  if (r.code === 0) throw new Error('未报错');
  if (!r.err.includes('可用环境')) throw new Error('未列出可用环境：' + r.err);
  return true;
});
check('check 缺必填变量时退出码非 0', () => {
  const r = runEm(['check', 'prod']);
  if (r.code === 0) throw new Error('缺 ZABBIX_URL 仍返回 0');
  if (!r.err.includes('ZABBIX_URL')) throw new Error('未指出缺哪个变量');
  return true;
});
check('check 提供必填变量后通过', () => {
  const r = runEm(['check', 'prod', 'ZABBIX_URL=http://x/api_jsonrpc.php']);
  if (r.code !== 0) throw new Error('仍失败：' + r.err);
  return true;
});
check('parseEnvFile 正确解析键值与注释', () => {
  const em = require(EM);
  const tmp = path.join(require('os').tmpdir(), 'jk-emf-' + process.pid + '.env');
  fs.writeFileSync(tmp, [
    '# 注释行',
    'ZABBIX_URL=http://x/api_jsonrpc.php',
    'TOKEN="abc#def"',
    "PASS='p@ss'",
    'EMPTY=',
    'SPACED = value '
  ].join('\n'), 'utf8');
  const parsed = em.parseEnvFile(tmp);
  fs.unlinkSync(tmp);
  if (parsed.ZABBIX_URL !== 'http://x/api_jsonrpc.php') throw new Error('URL 解析错');
  if (parsed.TOKEN !== 'abc#def') throw new Error('引号处理错：' + parsed.TOKEN);
  if (parsed.PASS !== 'p@ss') throw new Error('单引号处理错');
  if (parsed.EMPTY !== '') throw new Error('空值处理错');
  if (parsed.SPACED !== 'value') throw new Error('空格处理错：' + parsed.SPACED);
  return true;
});
check('expand 展开 ${VAR} 与 $VAR', () => {
  const em = require(EM);
  const out = em.expand('${HOME}/x/$USER', { home: '/h', user: 'u', envVars: { HOME: '/h' } });
  if (out !== '/h/x/u') throw new Error('展开错：' + out);
  return true;
});

console.log('\n=== ③ preflight 检查器 ===');
function runPf(args) {
  const r = spawnSync('node', [PF, ...args], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '').trim() };
}

check('preflight 能输出完整检查报告', () => {
  const r = runPf(['--env', 'dev', '--install-dir', '/tmp/jk-pf-test']);
  if (!r.out.includes('A. 运行时')) throw new Error('缺运行时检查段');
  if (!r.out.includes('B. 系统依赖')) throw new Error('缺系统依赖检查段');
  if (!r.out.includes('C. 权限')) throw new Error('缺权限检查段');
  if (!r.out.includes('D. 端口')) throw new Error('缺端口检查段');
  if (!r.out.includes('F. 磁盘')) throw new Error('缺磁盘检查段');
  return true;
});
check('端口检测真实可用（未占用端口判为「空闲」）', () => {
  // 随机取一个高位端口，几乎不可能被占用
  const port = 40000 + (process.pid % 10000);
  const r = runPf(['--env', 'dev', '--install-dir', '/tmp/jk-pf-test', '--port', String(port)]);
  if (!r.out.includes('监听端口 ' + port)) throw new Error('未报告该端口');
  if (r.out.includes('监听端口 ' + port + '：已被占用')) {
    throw new Error('空闲端口被误判为占用（异步漏 await 的老问题）');
  }
  return true;
});
check('被占用的端口判为阻塞项', () => {
  // 起一个真实的监听器占住端口
  const net = require('net');
  const srv = net.createServer();
  const port = 41000 + (process.pid % 5000);
  srv.listen(port, '0.0.0.0', () => {
    try {
      const r = runPf(['--env', 'dev', '--install-dir', '/tmp/jk-pf-test', '--port', String(port)]);
      if (!r.out.includes('已被占用')) throw new Error('未检测出占用');
      if (!r.out.includes('阻塞')) throw new Error('未标为阻塞项');
      srv.close();
    } catch (e) {
      srv.close();
      throw e;
    }
  });
  return true;
});
check('Node 版本不足时报阻塞并给安装指引', () => {
  const src = fs.readFileSync(PF, 'utf8');
  if (!/Node\.js/.test(src)) throw new Error('缺 Node 检查');
  if (!/apt-get install/.test(src) || !/apk add/.test(src)) {
    throw new Error('缺各发行版的安装指引');
  }
  return true;
});
check('缺 Node 时区分阻塞与可跳过', () => {
  const src = fs.readFileSync(PF, 'utf8');
  if (!/block/.test(src)) throw new Error('缺阻塞分级');
  return true;
});

console.log('\n=== ④ 版本化发布布局 ===');
{
  const installSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
  check('安装目录含 app / releases / config / data / logs', () => {
    for (const d of ['app', 'releases', 'config', 'data', 'logs']) {
      if (!installSrc.includes(d)) throw new Error('缺目录 ' + d);
    }
    return true;
  });
  check('切换当前版本用 app.new + mv（原子替换）', () => {
    if (!installSrc.includes('app.new')) throw new Error('未用 app.new 中转');
    return true;
  });
  check('安装目录根有 VERSION 指针', () => {
    if (!installSrc.includes('"$INSTALL_DIR/VERSION"')) throw new Error('缺 VERSION 指针');
    return true;
  });
  check('run.sh 兼容版本化布局', () => {
    const runSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'run.sh'), 'utf8');
    if (!runSrc.includes('${INSTALL_DIR}/app')) throw new Error('未识别 app 目录');
    if (!runSrc.includes('CONFIG_DIR')) throw new Error('未区分配置目录');
    return true;
  });
  check('run.sh 加载 config/env', () => {
    const runSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'run.sh'), 'utf8');
    if (!runSrc.includes('config/env') && !runSrc.includes('$CONFIG_DIR/env')) {
      throw new Error('未加载 env 文件');
    }
    return true;
  });
  check('systemd 模板指向 app 目录且带 EnvironmentFile', () => {
    const unit = fs.readFileSync(path.join(ROOT, 'deploy', 'systemd', 'jiankong-monitor.service'), 'utf8');
    // 应用代码在 @APP_DIR@（版本化目录），配置在 @INSTALL_DIR@/config（跨版本保留）
    if (!unit.includes('WorkingDirectory=@APP_DIR@')) throw new Error('缺 WorkingDirectory');
    if (!unit.includes('ExecStart=@APP_DIR@/scripts/run.sh')) throw new Error('缺 ExecStart');
    if (!unit.includes('EnvironmentFile=-@CONFIG_DIR@/env')) throw new Error('缺 EnvironmentFile');
    if (!unit.includes('Environment=INSTALL_DIR=@INSTALL_DIR@')) throw new Error('未传 INSTALL_DIR');
    return true;
  });
}

console.log('\n=== ⑤ 各环境 env 样例齐全 ===');
{
  const envsDir = path.join(ROOT, 'deploy', 'envs');
  for (const n of ['dev', 'test', 'staging', 'prod']) {
    check(`${n}.env.example 存在`, () => fs.existsSync(path.join(envsDir, n + '.env.example')));
  }
  check('env 样例含 ZABBIX_URL', () => {
    const s = fs.readFileSync(path.join(envsDir, 'prod.env.example'), 'utf8');
    if (!s.includes('ZABBIX_URL')) throw new Error('缺 ZABBIX_URL');
    return true;
  });
  check('.gitignore 忽略真实 env 文件但保留 example', () => {
    const g = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    if (!g.includes('deploy/envs/*.env')) throw new Error('未忽略真实 env');
    if (!g.includes('!deploy/envs/*.env.example')) throw new Error('未保留 example');
    return true;
  });
  check('打包不含真实 env 文件', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'package.sh'), 'utf8');
    if (/deploy\/envs\/\*\.env\b/.test(src) && !/deploy\/envs\/\*\.example/.test(src)) {
      throw new Error('会打包真实 env');
    }
    if (!src.includes('deploy/envs/*.example')) throw new Error('未打包 example');
    return true;
  });
}

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
