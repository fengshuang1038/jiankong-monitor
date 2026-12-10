#!/usr/bin/env node
/**
 * 部署前置条件检查器（preflight）。
 *
 * 在**目标机**上执行，检查：
 *   A. 运行时：Node.js 是否存在、版本是否满足下限
 *   B. 系统依赖：tar / gzip / curl（或 node 兜底）/ sha256sum
 *   C. 权限：当前身份是否有 root 或 sudo、安装目录是否可写
 *   D. 端口：目标端口是否被占用
 *   E. 网络：能否连到 Zabbix API（可选，用 --check-network 打开）
 *   F. 磁盘：安装目录所在分区剩余空间
 *
 * 用法：
 *   node deploy/preflight.js --env prod --install-dir /opt/jiankong-monitor --port 8080
 *   node deploy/preflight.js --env prod --check-network --zabbix-url http://...
 *
 * 退出码：0 全部通过 / 1 有阻塞项 / 2 只有警告
 *
 * 设计原则：
 *   - **阻塞项**（必须修）：缺 Node、版本过低、无 root/sudo、端口被占
 *   - **警告项**（可继续）：缺 curl（有 node 兜底）、磁盘偏紧、locale 非 UTF-8
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const { resolveEnv, parseEnvFile } = require('./env-matrix');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return dflt;
}
const hasFlag = (name) => process.argv.includes('--' + name);

/** 执行命令取输出，失败返回空串 */
function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim();
  } catch (e) {
    return '';
  }
}

function has(cmd) {
  const r = spawnSync('sh', ['-c', `command -v ${cmd} >/dev/null 2>&1`], { encoding: 'utf8' });
  return r.status === 0;
}

const results = [];
const add = (level, group, name, detail, fix) => results.push({ level, group, name, detail, fix });

// ---------------------------------------------------------------- 运行时
function checkRuntime(minVersion) {
  const nodeBin = has('node') ? run('which', ['node']) : '';
  if (!nodeBin) {
    add('block', 'A. 运行时', 'Node.js', '未安装',
      '安装 Node.js ' + minVersion + '+：\n' +
      '    Debian/Ubuntu : apt-get install -y nodejs npm\n' +
      '    RHEL/CentOS   : dnf install -y nodejs\n' +
      '    Alpine        : apk add --no-cache nodejs\n' +
      '    或用 NodeSource / nvm 安装 Node 20 LTS');
    return;
  }
  const ver = run('node', ['-p', 'process.versions.node']);
  const major = Number(String(ver).split('.')[0]);
  if (!major || major < minVersion) {
    add('block', 'A. 运行时', 'Node.js 版本', ver + '（需 >= ' + minVersion + '）',
      '升级 Node.js 到 ' + minVersion + ' 以上');
  } else {
    add('pass', 'A. 运行时', 'Node.js', ver + ' @ ' + nodeBin);
  }
  // npm 不是必需（零依赖），只提示
  if (!has('npm')) {
    add('info', 'A. 运行时', 'npm', '未安装（本项目零依赖，不需要 npm）');
  }
}

// ---------------------------------------------------------------- 系统依赖
function checkSystemTools() {
  const required = [
    { cmd: 'tar', why: '解压产物', fallback: '核心工具，几乎所有发行版自带' },
    { cmd: 'gzip', why: '解压 .tar.gz', fallback: '若缺失，产物改用 .tar 格式' }
  ];
  for (const t of required) {
    if (has(t.cmd)) add('pass', 'B. 系统依赖', t.cmd, '已安装');
    else add('block', 'B. 系统依赖', t.cmd, '未安装（' + t.why + '）', t.fallback);
  }

  // curl 用于健康检查；没有则用 node 的 fetch 兜底
  if (has('curl')) add('pass', 'B. 系统依赖', 'curl', '已安装');
  else add('warn', 'B. 系统依赖', 'curl', '未安装',
    '健康检查会自动改用 Node 内置 fetch，不影响部署；但 curl 便于手工排查');

  // 校验和工具
  if (has('sha256sum')) add('pass', 'B. 系统依赖', 'sha256sum', '已安装');
  else if (has('shasum')) add('pass', 'B. 系统依赖', 'shasum', '已安装（macOS）');
  else add('warn', 'B. 系统依赖', 'sha256sum/shasum', '均未安装',
    '无法自动校验传输完整性，请人工比对 sha256');

  // tar 的 --touch 支持（非 root 解压需要）
  if (has('tar')) {
    const supports = spawnSync('tar', ['--touch', '--help'], { encoding: 'utf8' });
    // GNU tar 支持 --touch；BSD tar 不支持，但 BSD tar 解压不会因 mtime 失败
    const isGnu = run('tar', ['--version']).indexOf('GNU tar') >= 0;
    if (isGnu && supports.status !== 0) {
      add('warn', 'B. 系统依赖', 'tar --touch', '不支持',
        '普通用户解压可能报「无法 utime」，可改用 sudo 解压');
    } else if (isGnu) {
      add('pass', 'B. 系统依赖', 'tar --touch', '支持（普通用户可安全解压）');
    } else {
      add('pass', 'B. 系统依赖', 'tar', 'BSD tar（解压不还原 mtime，普通用户可用）');
    }
  }
}

// ---------------------------------------------------------------- 权限
function checkPermissions(installDir, needsRoot) {
  const uid = process.getuid ? process.getuid() : 0;
  const isRoot = uid === 0;
  const sudoAvailable = has('sudo');

  if (isRoot) {
    add('pass', 'C. 权限', '当前身份', 'root');
  } else if (sudoAvailable) {
    add('pass', 'C. 权限', 'sudo', '可用（非交互场景需配 NOPASSWD 或用 SUDO_PASSWORD）');
  } else if (!needsRoot) {
    add('warn', 'C. 权限', 'sudo', '不可用',
      '将以普通用户部署：请把安装目录放在该用户有写权限的位置，并加 --no-systemd');
  } else {
    add('block', 'C. 权限', 'root / sudo', '既不是 root，也没有 sudo',
      '改用普通用户目录 + --no-systemd：\n' +
      '    --install-dir ~/jiankong-monitor --no-systemd');
  }

  // 安装目录可写性
  const target = installDir.replace(/^\$HOME/, os.homedir()).replace(/^\$USER/, os.userInfo().username);
  if (isRoot || sudoAvailable) {
    add('pass', 'C. 权限', '安装目录写入', target + '（安装时以 root/sudo 操作）');
  } else {
    // 普通用户：检查父目录可写
    const probe = path.join(os.tmpdir(), '.jk-write-probe-' + process.pid);
    try {
      fs.writeFileSync(probe, 'x');
      fs.unlinkSync(probe);
      add('pass', 'C. 权限', '安装目录写入', target + '（普通用户模式）');
    } catch (e) {
      add('block', 'C. 权限', '安装目录写入', target + ' 不可写：' + e.message,
        '换一个当前用户可写的目录，或使用 sudo 部署');
    }
  }
}

// ---------------------------------------------------------------- 端口
async function checkPort(port) {
  if (!port) return;
  const busy = await isPortBusy(port);
  if (busy) {
    add('block', 'D. 端口', '监听端口 ' + port, '已被占用',
      '换端口：--app-port <其它端口>（或改环境矩阵里的 app_port）');
  } else {
    add('pass', 'D. 端口', '监听端口 ' + port, '空闲');
  }
}

function isPortBusy(port) {
  const net = require('net');
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(Number(port), '0.0.0.0');
  });
}

// ---------------------------------------------------------------- 磁盘
function checkDisk(installDir, needBytes) {
  try {
    let probe = installDir.replace(/^\$HOME/, os.homedir()).replace(/^\$USER/, os.userInfo().username);
    // 找最近的已存在祖先目录
    while (probe && !fs.existsSync(probe) && probe !== '/') probe = path.dirname(probe);
    const st = fs.statfsSync(probe || '/');
    const free = st.bavail * st.bsize;
    const freeMb = Math.floor(free / 1024 / 1024);
    if (free < needBytes) {
      add('block', 'F. 磁盘', '安装目录剩余空间', freeMb + ' MB（需 >= ' + Math.ceil(needBytes / 1024 / 1024) + ' MB）',
        '清理磁盘或换安装目录');
    } else {
      add('pass', 'F. 磁盘', '安装目录剩余空间', freeMb + ' MB');
    }
  } catch (e) {
    add('warn', 'F. 磁盘', '安装目录剩余空间', '无法检测：' + e.message);
  }
}

// ---------------------------------------------------------------- 编码
function checkLocale() {
  const lang = process.env.LANG || process.env.LC_ALL || '';
  if (!lang || lang === 'C' || lang === 'POSIX') {
    add('warn', 'G. 编码', 'locale', lang || '(未设置)',
      '建议设 UTF-8，否则中文设备名/告警可能乱码：export LANG=C.UTF-8\n' +
      '（平台的 run.sh 会自动兜底，但系统日志与手工命令仍可能乱码）');
  } else if (/utf-?8/i.test(lang)) {
    add('pass', 'G. 编码', 'locale', lang);
  } else {
    add('warn', 'G. 编码', 'locale', lang, '建议改用 UTF-8 locale');
  }
}

// ---------------------------------------------------------------- 网络
async function checkNetwork(zabbixUrl) {
  if (!zabbixUrl) {
    add('warn', 'E. 网络', 'Zabbix 连通性', '未提供 Zabbix 地址，跳过',
      '部署后可手动验证：curl -s <zabbix-url>');
    return;
  }
  try {
    const ctl = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8000) : undefined;
    const res = await fetch(zabbixUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'apiinfo.version', params: {}, id: 1 }),
      signal: ctl
    });
    const text = await res.text();
    if (res.ok && text.includes('"result"')) {
      let ver = '';
      try { ver = JSON.parse(text).result; } catch (_) {}
      add('pass', 'E. 网络', 'Zabbix 连通性', '可达' + (ver ? '（Zabbix ' + ver + '）' : ''));
    } else {
      add('warn', 'E. 网络', 'Zabbix 连通性',
        '可达但返回非预期（HTTP ' + res.status + '）',
        '确认地址是否为 api_jsonrpc.php 端点');
    }
  } catch (e) {
    add('block', 'E. 网络', 'Zabbix 连通性', '不可达：' + e.message,
      '检查目标机到 Zabbix 的网络与防火墙；容器内注意容器名 vs 宿主 IP');
  }
}

// ---------------------------------------------------------------- 主流程
(async function main() {
  const envName = arg('env', 'prod');
  let cfg;
  try {
    cfg = resolveEnv(envName, { home: os.homedir(), user: os.userInfo().username });
  } catch (e) {
    console.error('错误：' + e.message);
    process.exit(1);
  }

  const installDir = arg('install-dir', cfg.install_dir);
  const port = Number(arg('port', cfg.app_port));
  const zabbixUrl = arg('zabbix-url', process.env.ZABBIX_URL || '');
  const envFile = arg('env-file', '');
  if (envFile) {
    Object.assign(cfg.env_vars, parseEnvFile(envFile));
  }

  console.log('=== 部署前置条件检查（环境：' + envName + '）===');
  console.log('目标：' + (process.env.JK_TARGET_HOST || '本地'));
  console.log('');

  checkRuntime(cfg.node_min_version);
  checkSystemTools();
  checkPermissions(installDir, cfg.use_systemd);
  await checkPort(port);
  checkDisk(installDir, 200 * 1024 * 1024);
  checkLocale();
  if (hasFlag('check-network')) await checkNetwork(zabbixUrl);

  const order = { pass: 0, warn: 0, block: 1, info: 2 };
  const icon = { pass: '✓', warn: '!', block: '✗', info: '·' };
  let lastGroup = '';
  for (const r of results) {
    if (r.group !== lastGroup) {
      console.log(r.group);
      lastGroup = r.group;
    }
    console.log('  ' + icon[r.level] + ' ' + r.name + '：' + r.detail);
    if (r.fix && (r.level === 'block' || r.level === 'warn')) {
      for (const line of String(r.fix).split('\n')) console.log('      ' + line);
    }
  }

  const blocks = results.filter((r) => r.level === 'block');
  const warns = results.filter((r) => r.level === 'warn');
  console.log('');
  console.log('检查结果：通过 ' + results.filter((r) => r.level === 'pass').length +
    '，警告 ' + warns.length + '，阻塞 ' + blocks.length);
  if (blocks.length) {
    console.log('\n存在阻塞项，无法部署。请按上面的提示处理后重试。');
    process.exit(1);
  }
  if (warns.length) {
    console.log('\n有警告项，可继续部署，但建议先确认。');
    process.exit(2);
  }
  console.log('\n全部通过，可以部署。');
  process.exit(0);
})();
