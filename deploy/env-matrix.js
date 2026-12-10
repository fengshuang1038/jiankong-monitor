#!/usr/bin/env node
/**
 * 环境矩阵读取器 —— 部署脚本的唯一参数事实源入口。
 *
 * 数据源：deploy/environments.json
 *
 * 提供：
 *   - 读某档环境的完整参数（与 defaults 合并）
 *   - 展开 $HOME / $USER / ${VAR} 占位符（按目标机上的实际值展开）
 *   - 校验必填环境变量是否齐备
 *
 * 用法（命令行）：
 *   node deploy/env-matrix.js list                    列出所有环境
 *   node deploy/env-matrix.js show prod               查看某档环境的展开结果
 *   node deploy/env-matrix.js check prod ZABBIX_URL=… 校验必填变量
 *
 * 用法（作为模块）：
 *   const { resolveEnv, listEnvironments } = require('./deploy/env-matrix');
 *   const cfg = resolveEnv('prod', { ZABBIX_URL: '...' });
 */

const fs = require('fs');
const path = require('path');

const MATRIX_FILE = path.join(__dirname, 'environments.json');

function loadMatrix() {
  if (!fs.existsSync(MATRIX_FILE)) {
    throw new Error(`环境矩阵文件不存在：${MATRIX_FILE}`);
  }
  return JSON.parse(fs.readFileSync(MATRIX_FILE, 'utf8'));
}

/** 列出所有环境名 */
function listEnvironments() {
  const m = loadMatrix();
  return Object.keys(m.environments || {});
}

/**
 * 展开字符串里的占位符：
 *   $HOME / ${HOME} / $USER / ${USER}  → 取自 context（目标机上的真实值）
 *   其余 ${NAME} → 取自 context.envVars
 */
function expand(str, context) {
  if (typeof str !== 'string') return str;
  const vars = Object.assign({}, context.envVars || {});
  if (context.home) vars.HOME = context.home;
  if (context.user) vars.USER = context.user;
  return str.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => {
    const name = a || b;
    if (Object.prototype.hasOwnProperty.call(vars, name)) {
      const v = vars[name];
      return v === undefined || v === null ? '' : String(v);
    }
    return m;
  });
}

/**
 * 解析某档环境的完整参数。
 *
 * @param {string} envName   环境名（dev/test/staging/prod）
 * @param {object} context   { home, user, envVars }  envVars 为环境变量覆盖值
 */
function resolveEnv(envName, context) {
  const ctx = context || {};
  const matrix = loadMatrix();
  const envs = matrix.environments || {};
  if (!envs[envName]) {
    throw new Error(
      `未知环境「${envName}」。可用环境：${Object.keys(envs).join(' / ')}\n` +
      '如需新增，在 deploy/environments.json 的 environments 下增加一档。'
    );
  }
  const defaults = matrix.defaults || {};
  const raw = Object.assign({}, defaults, envs[envName]);

  // 合并环境变量：defaults 里的 env_vars → 环境档的 env_vars → 调用方传入
  const envVars = Object.assign({}, defaults.env_vars || {}, raw.env_vars || {}, ctx.envVars || {});

  const out = {
    env: envName,
    description: raw.description || '',
    app_name: raw.app_name || 'jiankong-monitor',
    service_name: expand(raw.service_name || defaults.app_name || 'jiankong-monitor', ctx),
    install_dir: expand(raw.install_dir || defaults.install_dir, ctx),
    run_user: expand(raw.run_user || defaults.run_user, ctx),
    run_group: expand(raw.run_group || defaults.run_group, ctx),
    app_port: Number(raw.app_port || defaults.app_port || 8080),
    node_min_version: Number(raw.node_min_version || defaults.node_min_version || 18),
    node_recommended_version: Number(raw.node_recommended_version || defaults.node_recommended_version || 20),
    use_systemd: raw.use_systemd !== undefined ? !!raw.use_systemd : !!defaults.use_systemd,
    health_timeout_seconds: Number(raw.health_timeout_seconds || defaults.health_timeout_seconds || 30),
    keep_releases: Number(raw.keep_releases || defaults.keep_releases || 3),
    backup_before_upgrade: raw.backup_before_upgrade !== undefined
      ? !!raw.backup_before_upgrade : !!defaults.backup_before_upgrade,
    demo_mode: !!raw.demo_mode,
    required_env_vars: Array.isArray(raw.required_env_vars) ? raw.required_env_vars.slice() : [],
    env_vars: envVars
  };
  return out;
}

/**
 * 校验必填环境变量。
 * @returns {string[]} 缺失的变量名（空数组表示齐备）
 */
function checkRequired(cfg, envVars) {
  const provided = envVars || {};
  const missing = [];
  for (const key of cfg.required_env_vars || []) {
    const v = provided[key] !== undefined ? provided[key] : (cfg.env_vars || {})[key];
    if (v === undefined || v === null || String(v).trim() === '') missing.push(key);
  }
  return missing;
}

/** 读 .env 风格的键值文件 */
function parseEnvFile(file) {
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    // 去掉行尾注释（值里有 # 时才处理，且 # 前要有空格）
    if (value.includes(' #')) value = value.slice(0, value.indexOf(' #')).trim();
    // 去掉成对引号
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

/** 从环境变量文件里提取「未注释的键」（用于判断用户是否显式配置过） */
function envFileKeys(file) {
  const out = [];
  if (!file || !fs.existsSync(file)) return out;
  for (const rawLine of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) out.push(line.slice(0, eq).trim());
  }
  return out;
}

module.exports = {
  MATRIX_FILE,
  loadMatrix,
  listEnvironments,
  resolveEnv,
  checkRequired,
  parseEnvFile,
  envFileKeys,
  expand
};

// ---- 命令行入口 ----
if (require.main === module) {
  const [, , cmd, ...rest] = process.argv;
  try {
    if (cmd === 'list') {
      const m = loadMatrix();
      for (const [name, e] of Object.entries(m.environments || {})) {
        console.log(`${name}\t${e.description || ''}`);
      }
    } else if (cmd === 'show') {
      const name = rest[0] || 'prod';
      const cfg = resolveEnv(name, { home: process.env.HOME, user: process.env.USER });
      console.log(JSON.stringify(cfg, null, 2));
    } else if (cmd === 'check') {
      const name = rest[0] || 'prod';
      const cfg = resolveEnv(name, { home: process.env.HOME, user: process.env.USER });
      const provided = {};
      for (const pair of rest.slice(1)) {
        const eq = pair.indexOf('=');
        if (eq > 0) provided[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      const missing = checkRequired(cfg, provided);
      if (missing.length) {
        console.error(`缺少必填环境变量：${missing.join('、')}`);
        process.exit(1);
      }
      console.log('必填环境变量齐备');
    } else {
      console.log('用法：node deploy/env-matrix.js list|show|check');
      process.exit(1);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
