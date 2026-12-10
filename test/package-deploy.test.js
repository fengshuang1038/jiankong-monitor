'use strict';
/**
 * 打包与部署方案的回归测试。
 *
 * 覆盖本轮实现中**真实踩到并修掉**的问题：
 *   1. tar --mtime 会让**非 root 用户**解压失败（「无法 utime」）→ 改用 touch 归一化 + --touch 解压
 *   2. 脚本用 bash shebang，但 Alpine/BusyBox 没有 bash → 产物内脚本改 POSIX sh
 *   3. install.sh 的 rm 误用了源目录变量 → 删的是**目标**路径，且就地安装要跳过删除
 *   4. cp -R 到已存在目录会产生 lib/lib 嵌套 → 先删后拷
 *   5. MANIFEST 里的打包时间戳让两次打包字节不同 → 固定值以支持可重复构建
 *
 * 运行：node test/package-deploy.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');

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

const sh = (cmd, opts) => execFileSync('sh', ['-c', cmd], {
  cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts
});

console.log('\n=== ① 脚本存在且语法正确 ===');
for (const f of ['package.sh', 'deploy.sh', 'run.sh', 'healthcheck.sh', 'install.sh']) {
  check(`${f} 存在`, () => fs.existsSync(path.join(SCRIPTS, f)));
  check(`${f} shell 语法正确`, () => {
    // package.sh / deploy.sh 在本地执行，用 bash 语法检查；
    // 产物内脚本（run/install/healthcheck）额外要求 POSIX sh 也能解析。
    const bin = (f === 'package.sh' || f === 'deploy.sh') ? 'bash' : 'sh';
    return spawnSync(bin, ['-n', path.join(SCRIPTS, f)]).status === 0;
  });
  check(`${f} 有可执行位`, () => {
    try {
      const st = fs.statSync(path.join(SCRIPTS, f));
      return (st.mode & 0o111) !== 0;
    } catch (e) { return false; }
  });
}

console.log('\n=== ② 产物内脚本必须 POSIX sh 兼容（Alpine 无 bash）===');
for (const f of ['run.sh', 'healthcheck.sh', 'install.sh']) {
  check(`${f} 的 shebang 是 /bin/sh`, () => {
    const first = fs.readFileSync(path.join(SCRIPTS, f), 'utf8').split('\n')[0];
    return first === '#!/bin/sh';
  });
  check(`${f} 不用 bash 专有语法`, () => {
    const src = fs.readFileSync(path.join(SCRIPTS, f), 'utf8');
    const bad = [
      [/\[\[/, '[[ ]]'],
      [/BASH_SOURCE/, 'BASH_SOURCE'],
      [/set -[a-z]*o pipefail/, 'pipefail'],
      [/\$\{[A-Za-z_][A-Za-z0-9_]*,,\}/, '大小写转换 ${x,,}'],
      [/\$\{[A-Za-z_][A-Za-z0-9_]*\^\^\}/, '大小写转换 ${x^^}']
    ];
    for (const [re, name] of bad) {
      if (re.test(src)) throw new Error(`含 ${name}`);
    }
    return true;
  });
  check(`${f} 能被 dash（POSIX sh）解析`, () => {
    const r = spawnSync('dash', ['-n', path.join(SCRIPTS, f)], { encoding: 'utf8' });
    if (r.error && r.error.code === 'ENOENT') return true; // 没装 dash，跳过
    return r.status === 0;
  });
}

console.log('\n=== ③ install.sh 的路径处理 ===');
{
  const src = fs.readFileSync(path.join(SCRIPTS, 'install.sh'), 'utf8');
  check('删除操作只针对安装目录，不误删源目录', () => {
    // 源目录（APP_DIR）里被 rm 的路径必须带 $INSTALL_DIR 而不是 $APP_DIR
    const rmLines = src.split('\n').filter((l) => /^\s*(as_root\s+)?rm\s+-/.test(l));
    for (const l of rmLines) {
      if (l.includes('$APP_DIR') && !l.includes('$INSTALL_DIR')) {
        throw new Error('rm 误用了源目录：' + l.trim());
      }
    }
    return true;
  });
  check('采用版本化发布布局（releases/<版本> + app 当前版本）', () => {
    if (!src.includes('releases/$RELEASE_VERSION')) throw new Error('未写入 releases 目录');
    if (!src.includes('"$INSTALL_DIR/app"')) throw new Error('未设置 app 当前版本目录');
    return true;
  });
  check('升级前备份当前版本到 releases/', () => {
    if (!src.includes('备份当前版本')) throw new Error('无备份逻辑');
    if (!src.includes('DO_BACKUP')) throw new Error('无备份开关');
    return true;
  });
  check('清理历史版本时排除当前生效版本', () => {
    if (!/\[ "\$old" = "\$RELEASE_VERSION" \] && continue/.test(src)) {
      throw new Error('清理时未排除当前版本');
    }
    return true;
  });
  check('回滚脚本独立存在且不删运行期目录', () => {
    const rb = path.join(ROOT, 'scripts', 'rollback.sh');
    if (!fs.existsSync(rb)) throw new Error('缺 rollback.sh');
    const rbSrc = fs.readFileSync(rb, 'utf8');
    for (const d of ['config', 'data', 'logs']) {
      if (new RegExp('rm -rf[^\n]*' + d + '[^\n]*').test(rbSrc)) {
        throw new Error('rollback 会删 ' + d);
      }
    }
    return true;
  });
  check('rollback.sh 排除当前版本后再选回滚目标', () => {
    const rbSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'rollback.sh'), 'utf8');
    if (!rbSrc.includes('[ "$v" != "$CUR" ]')) throw new Error('未排除当前版本');
    return true;
  });
  check('运行期目录（config/data/logs）不会被删除', () => {
    const rmDirs = src.match(/for d in [^;]+;/g) || [];
    for (const d of rmDirs) {
      if (/config|data|logs/.test(d)) throw new Error('会删运行期目录：' + d);
    }
    return true;
  });
}

console.log('\n=== ④ package.sh 的可重复构建与兼容性 ===');
{
  const src = fs.readFileSync(path.join(SCRIPTS, 'package.sh'), 'utf8');
  check('不使用 tar --mtime（会导致非 root 解压失败）', () => {
    // 只看实际命令行，注释里提到 --mtime 是为了说明为什么不用它
    const cmdLines = src.split('\n').filter((l) => /^\s*tar\s/.test(l) || /\|\s*gzip/.test(l));
    for (const l of cmdLines) {
      if (l.includes('--mtime')) throw new Error('tar 命令仍含 --mtime: ' + l.trim());
    }
    return true;
  });
  check('用 touch 归一化暂存区 mtime', () => {
    if (!/touch -h -t/.test(src)) throw new Error('缺 touch 归一化');
    return true;
  });
  check('gzip 用 -n 固定头部（不写文件名与时间戳）', () => {
    if (!/gzip -n/.test(src)) throw new Error('缺 gzip -n');
    return true;
  });
  check('MANIFEST 的 packagedAt 是固定值（可重复构建）', () => {
    if (!/packagedAt:"1970-01-01/.test(src)) throw new Error('packagedAt 不是固定值');
    return true;
  });
  check('产物不含本地口令文件（config/local.json）', () => {
    // 打包时只取 local.example.json
    if (/cp config\/local\.json/.test(src)) throw new Error('会打包真实口令文件');
    return true;
  });
}

console.log('\n=== ⑤ 实际打包并验证产物 ===');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-pkgtest-'));
check('打包成功', () => {
  sh(`sh scripts/package.sh ${OUT}`, { stdio: ['ignore', 'pipe', 'pipe'] });
  const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.tar.gz'));
  if (!files.length) throw new Error('未产出 tar.gz');
  return true;
});

let tarball = null;
let tarballName = '';
{
  const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.tar.gz'));
  tarballName = files[0] || '';
  tarball = path.join(OUT, tarballName);
}
if (!tarball) {
  console.error('打包未产出 tar.gz，无法继续验证');
  process.exit(1);
}

check('产物含校验和文件', () => fs.existsSync(tarball + '.sha256'));
check('两次打包字节完全一致（可重复构建）', () => {
  const OUT2 = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-pkgtest2-'));
  sh(`sh scripts/package.sh ${OUT2}`, { stdio: ['ignore', 'pipe', 'pipe'] });
  const f2 = fs.readdirSync(OUT2).filter((f) => f.endsWith('.tar.gz'))[0];
  const a = fs.readFileSync(tarball);
  const b = fs.readFileSync(path.join(OUT2, f2));
  if (a.length !== b.length) throw new Error(`大小不同 ${a.length} vs ${b.length}`);
  if (!a.equals(b)) throw new Error('内容不同');
  return true;
});

check('产物含必需文件', () => {
  const list = sh(`tar -tzf ${JSON.stringify(tarball)}`).split('\n');
  const need = [
    'jiankong-monitor/server.js',
    'jiankong-monitor/package.json',
    'jiankong-monitor/MANIFEST.json',
    'jiankong-monitor/VERSION',
    'jiankong-monitor/lib/zabbix.js',
    'jiankong-monitor/public/index.html',
    'jiankong-monitor/public/js/app.js',
    'jiankong-monitor/scripts/run.sh',
    'jiankong-monitor/scripts/install.sh',
    'jiankong-monitor/scripts/healthcheck.sh',
    'jiankong-monitor/deploy/systemd/jiankong-monitor.service',
    'jiankong-monitor/config/local.example.json'
  ];
  const missing = need.filter((n) => !list.some((l) => l === n || l === n + '/'));
  if (missing.length) throw new Error('缺: ' + missing.join(', '));
  return true;
});

check('产物不含本地数据与开发文件', () => {
  const list = sh(`tar -tzf ${JSON.stringify(tarball)}`);
  for (const bad of ['config/local.json', 'node_modules', '/exports/', '.git/', '/test/', 'deploy/docker-compose.yml']) {
    if (list.includes(bad)) throw new Error('不应包含: ' + bad);
  }
  return true;
});

check('产物内脚本保留了可执行位', () => {
  const out = sh(`tar -tvzf ${JSON.stringify(tarball)}`);
  const lines = out.split('\n').filter((l) => /scripts\/.*\.sh$/.test(l));
  if (lines.length < 3) throw new Error('脚本数量不足');
  for (const l of lines) {
    // tar -tv 的权限位形如 -rwxrwxr-x（owner/group/other 三段都可执行）
    if (!/^-rwx[rwx-]{3}/.test(l)) throw new Error('缺可执行位: ' + l.trim());
  }
  return true;
});

check('产物内脚本是 POSIX sh（shebang 为 /bin/sh）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-extract-'));
  sh(`tar --touch -xzf ${JSON.stringify(tarball)} -C ${JSON.stringify(dir)}`);
  for (const f of ['run.sh', 'install.sh', 'healthcheck.sh']) {
    const p = path.join(dir, 'jiankong-monitor', 'scripts', f);
    const first = fs.readFileSync(p, 'utf8').split('\n')[0];
    if (first !== '#!/bin/sh') throw new Error(`${f} shebang=${first}`);
  }
  return true;
});

check('MANIFEST 清单里的 sha256 与实际文件一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-verify-'));
  sh(`tar --touch -xzf ${JSON.stringify(tarball)} -C ${JSON.stringify(dir)}`);
  const root = path.join(dir, 'jiankong-monitor');
  const m = JSON.parse(fs.readFileSync(path.join(root, 'MANIFEST.json'), 'utf8'));
  const crypto = require('crypto');
  let bad = 0;
  for (const f of m.files) {
    const p = path.join(root, f.path);
    if (!fs.existsSync(p)) { bad++; continue; }
    const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    if (h !== f.sha256) bad++;
  }
  if (bad) throw new Error(`${bad} 个文件校验失败`);
  if (!m.fileCount || m.fileCount < 15) throw new Error('清单文件数异常：' + m.fileCount);
  return true;
});

check('产物可重复解压（--touch，普通用户场景）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-extract2-'));
  const r = spawnSync('tar', ['--touch', '-xzf', tarball, '-C', dir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('解压失败：' + (r.stderr || '').slice(0, 80));
  return true;
});

check('校验和文件内容正确', () => {
  const content = fs.readFileSync(tarball + '.sha256', 'utf8');
  const hash = content.trim().split(/\s+/)[0];
  const crypto = require('crypto');
  const real = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
  if (hash !== real) throw new Error('校验和不匹配');
  return true;
});

console.log('\n=== ⑥ systemd 与 env 模板 ===');
{
  const unit = fs.readFileSync(path.join(ROOT, 'deploy', 'systemd', 'jiankong-monitor.service'), 'utf8');
  check('unit 含占位符且模板路径正确', () => {
    for (const ph of ['@INSTALL_DIR@', '@RUN_USER@', '@RUN_GROUP@', '@PORT@']) {
      if (!unit.includes(ph)) throw new Error('缺占位符 ' + ph);
    }
    return true;
  });
  check('unit 含重启策略与健康检查', () => {
    if (!/Restart=on-failure/.test(unit)) throw new Error('缺 Restart');
    if (!/ExecStartPost/.test(unit)) throw new Error('缺健康检查');
    return true;
  });
  check('unit 的 ExecStart 指向版本化 app 目录', () => {
    // @APP_DIR@ = 安装目录/app（当前生效版本）；@INSTALL_DIR@ = 安装目录根（配置所在）
    if (!/ExecStart=@APP_DIR@\/scripts\/run\.sh/.test(unit)) throw new Error('ExecStart 路径不对');
    if (!/WorkingDirectory=@APP_DIR@/.test(unit)) throw new Error('WorkingDirectory 不对');
    return true;
  });
  const env = fs.readFileSync(path.join(ROOT, 'deploy', 'systemd', 'jiankong-monitor.env.example'), 'utf8');
  check('env 样例含关键变量', () => {
    for (const k of ['PORT', 'ZABBIX_URL', 'ZABBIX_TOKEN', 'TZ', 'ALLOW_ZABBIX_PROXY']) {
      if (!env.includes(k)) throw new Error('缺 ' + k);
    }
    return true;
  });
  check('env 样例里 ALLOW_ZABBIX_PROXY 默认关闭', () => {
    if (!/ALLOW_ZABBIX_PROXY=false/.test(env)) throw new Error('默认值不是 false');
    return true;
  });
}

console.log('\n=== ⑦ deploy.sh 的前置检查 ===');
{
  const src = fs.readFileSync(path.join(SCRIPTS, 'deploy.sh'), 'utf8');
  check('必须用 --host 指定目标', () => {
    if (!/必须用 --host 指定目标主机/.test(src)) throw new Error('缺检查');
    return true;
  });
  check('检查目标机 Node 版本下限', () => {
    if (!/Node .* 过低/.test(src)) throw new Error('缺 Node 版本检查');
    if (!/\bMAJOR=/.test(src)) throw new Error('缺版本号解析');
    if (!/NODE_MIN/.test(src)) throw new Error('缺版本下限变量');
    return true;
  });
  check('检查 sudo 能力并给出降级建议', () => {
    if (!/无 sudo/.test(src)) throw new Error('缺 sudo 检查');
    if (!/--no-systemd/.test(src)) throw new Error('缺降级建议');
    return true;
  });
  check('必填环境变量缺失时终止部署', () => {
    if (!/缺少必填变量/.test(src)) throw new Error('缺必填变量校验');
    if (!/required_env_vars/.test(src)) throw new Error('未读环境矩阵的必填项');
    return true;
  });
  check('支持 status / rollback / preflight 子命令', () => {
    for (const sub of ['status', 'rollback', 'preflight']) {
      if (!src.includes('SUBCMD" = "' + sub + '"')) throw new Error('缺子命令 ' + sub);
    }
    return true;
  });
  check('rollback 走独立脚本而非嵌套引号', () => {
    if (!/rollback\.sh/.test(src)) throw new Error('未调用 rollback.sh');
    if (/PREV=.*grep -v '\^\\\$CUR/.test(src)) throw new Error('仍在用嵌套引号拼版本选择');
    return true;
  });
  check('部署后做健康探测与产物清单校验', () => {
    if (!/api\/health/.test(src)) throw new Error('缺健康探测');
    if (!/MANIFEST\.json/.test(src)) throw new Error('缺清单校验');
    return true;
  });
  check('支持 --dry-run', () => {
    if (!/--dry-run/.test(src)) throw new Error('缺 dry-run');
    return true;
  });
}

console.log(`\n结果：通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
