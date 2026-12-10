#!/usr/bin/env bash
# 简控监控平台 —— 标准化一键部署
#
#   ./scripts/deploy.sh <子命令> [选项]
#
# 子命令：
#   deploy      打包 → 上传 → 安装 → 启动 → 验证（默认）
#   status      查看目标机上的部署状态
#   rollback   回滚到上一个版本
#   preflight  只做前置条件检查，不部署
#   pack       只在本地打包，产出到 dist/
#   envs       列出所有环境
#
# 常用：
#   ./scripts/deploy.sh deploy --host 192.168.1.10 --env prod
#   ./scripts/deploy.sh deploy --host 192.168.1.10 --env staging --env-file deploy/envs/staging.env
#   ./scripts/deploy.sh status  --host 192.168.1.10 --env prod
#   ./scripts/deploy.sh rollback --host 192.168.1.10 --env prod
#   ./scripts/deploy.sh preflight --host 192.168.1.10 --env prod --check-network
#
# 选项：
#   --host <目标>        user@host 或 host（必填，除 pack/envs 外）
#   --env <环境>         dev / test / staging / prod（默认 prod）
#   --env-file <文件>    额外的环境变量文件（覆盖矩阵里的 env_vars）
#   --port <端口>        SSH 端口（默认 22）
#   --identity <文件>    SSH 私钥
#   --app-port <端口>    覆盖环境矩阵里的应用端口
#   --install-dir <目录> 覆盖环境矩阵里的安装目录
#   --service <名字>     覆盖 systemd 服务名
#   --run-user <用户>    覆盖运行用户
#   --no-systemd         不注册 systemd
#   --systemd            强制注册 systemd（覆盖环境矩阵里的 use_systemd）
#   --no-start           只安装不启动
#   --skip-node-check    跳过目标机 Node 检查（容器化部署由镜像提供 Node）
#   --check-network      部署前检查到 Zabbix 的连通性
#   --skip-upload        复用已有产物，不重新上传
#   --dry-run            只打印命令
#   --keep-remote        保留远程临时文件
#
# 环境变量（供自动化调用）：
#   SSH_ASKPASS / SSH_ASKPASS_REQUIRE  密码方式认证
#   SSH_IGNORE_SYSTEM_CONFIG=1          忽略系统 ssh_config
#   SUDO_PASSWORD                      目标机 sudo 密码（非交互场景）
#
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

APP_NAME="jiankong-monitor"

# ---------- 子命令 ----------
SUBCMD="${1:-deploy}"
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then shift; fi

TARGET_HOST=""
ENV_NAME="prod"
ENV_FILE=""
SSH_PORT="22"
SSH_IDENTITY=""
APP_PORT=""
INSTALL_DIR=""
SERVICE_NAME=""
RUN_USER=""
DO_START=1
DO_SYSTEMD=""
SKIP_NODE_CHECK=0
CHECK_NETWORK=0
SKIP_UPLOAD=0
DRY_RUN=0
KEEP_REMOTE=0
# 远程临时目录（rollback 子命令也会用）
REMOTE_TMP="/tmp/jk-deploy-$$"

while [ $# -gt 0 ]; do
  case "$1" in
    --host) TARGET_HOST="${2:-}"; shift 2 ;;
    --env) ENV_NAME="${2:-}"; shift 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 ;;
    --port) SSH_PORT="${2:-}"; shift 2 ;;
    --identity) SSH_IDENTITY="${2:-}"; shift 2 ;;
    --app-port) APP_PORT="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --service) SERVICE_NAME="${2:-}"; shift 2 ;;
    --run-user) RUN_USER="${2:-}"; shift 2 ;;
    --no-systemd) DO_SYSTEMD=0; shift ;;
    --systemd) DO_SYSTEMD=1; shift ;;
    --no-start) DO_START=0; shift ;;
    --skip-node-check) SKIP_NODE_CHECK=1; shift ;;
    --check-network) CHECK_NETWORK=1; shift ;;
    --skip-upload) SKIP_UPLOAD=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --keep-remote) KEEP_REMOTE=1; shift ;;
    -h|--help) sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1（用 --help 看用法）" >&2; exit 1 ;;
  esac
done

# ---------- 环境矩阵 ----------
load_env_matrix() {
  # 直接读 JSON —— require() 加载的是 JS 模块，不能直接当 JSON 解析
  node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const envs = Object.keys(m.environments || {});
    if (!envs.includes(process.argv[2])) {
      console.error("未知环境「" + process.argv[2] + "」。可用：" + envs.join(" / "));
      process.exit(1);
    }
    const d = Object.assign({}, m.defaults, m.environments[process.argv[2]]);
    const out = {
      app_name: d.app_name, service_name: d.service_name, install_dir: d.install_dir,
      run_user: d.run_user, run_group: d.run_group, app_port: d.app_port,
      node_min_version: d.node_min_version, use_systemd: d.use_systemd,
      health_timeout_seconds: d.health_timeout_seconds, keep_releases: d.keep_releases,
      backup_before_upgrade: d.backup_before_upgrade,
      required_env_vars: d.required_env_vars || []
    };
    console.log(JSON.stringify(out));
  ' "$PROJECT_DIR/deploy/environments.json" "$ENV_NAME"
}

case "$SUBCMD" in
  envs)
    node "$PROJECT_DIR/deploy/env-matrix.js" list | while IFS="$(printf '\t')" read -r name desc; do
      printf "  %-10s %s\n" "$name" "$desc"
    done
    exit 0 ;;
  pack)
    exec bash "$SCRIPT_DIR/package.sh" ;;
esac

MATRIX_JSON="$(load_env_matrix)"
getm() { echo "$MATRIX_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log(j[process.argv[1]]===undefined?'':j[process.argv[1]]);});" "$1"; }

SERVICE_NAME="${SERVICE_NAME:-$(getm service_name)}"
INSTALL_DIR="${INSTALL_DIR:-$(getm install_dir)}"
RUN_USER="${RUN_USER:-$(getm run_user)}"
RUN_GROUP="${RUN_GROUP:-$(getm run_group)}"
APP_PORT="${APP_PORT:-$(getm app_port)}"
NODE_MIN="$(getm node_min_version)"
KEEP_RELEASES="$(getm keep_releases)"
HEALTH_TIMEOUT="$(getm health_timeout_seconds)"
DO_BACKUP="$(getm backup_before_upgrade)"
# 必填变量是数组，取出来时用空格分隔（shell 里逐个遍历）
REQUIRED_VARS="$(getm required_env_vars | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const a=JSON.parse(d);console.log(Array.isArray(a)?a.join(' '):'');}catch(e){console.log('');}});")"
# DO_SYSTEMD 优先级：命令行 --systemd/--no-systemd > 环境矩阵 use_systemd
if [ -z "$DO_SYSTEMD" ]; then
  if [ "$(getm use_systemd)" = "true" ]; then DO_SYSTEMD=1; else DO_SYSTEMD=0; fi
fi

# ---------- 前置检查（本地）----------
[ -n "$TARGET_HOST" ] || { echo "错误：必须用 --host 指定目标主机（$SUBCMD 子命令除 pack/envs 外都需要）" >&2; exit 1; }
if [ -n "$ENV_FILE" ] && [ ! -f "$ENV_FILE" ]; then
  echo "错误：环境变量文件不存在：$ENV_FILE" >&2; exit 1
fi
if [ -n "$SSH_IDENTITY" ] && [ ! -f "$SSH_IDENTITY" ]; then
  echo "错误：指定的私钥不存在：$SSH_IDENTITY" >&2; exit 1
fi
command -v node >/dev/null 2>&1 || { echo "错误：本地未找到 node" >&2; exit 1; }
command -v ssh >/dev/null 2>&1 || { echo "错误：未找到 ssh" >&2; exit 1; }

# 必填环境变量校验（避免连错 Zabbix）
if [ -n "$REQUIRED_VARS" ]; then
  MISSING=""
  for k in $REQUIRED_VARS; do
    val=""
    if [ -n "$ENV_FILE" ]; then
      val="$(grep -E "^${k}=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
    fi
    # 取当前 shell 里已导出的同名变量
    if [ -z "$val" ]; then
      val="$(printenv "$k" 2>/dev/null || true)"
    fi
    [ -z "$val" ] && MISSING="$MISSING $k"
  done
  if [ -n "$MISSING" ]; then
    echo "错误：环境 $ENV_NAME 缺少必填变量：$MISSING" >&2
    echo "      请用 --env-file 提供，或直接导出同名环境变量后重试" >&2
    exit 1
  fi
fi

# ---------- SSH 参数 ----------
case "$TARGET_HOST" in
  *@*) SSH_USER="${TARGET_HOST%%@*}"; HOST_ONLY="${TARGET_HOST#*@}" ;;
  *)   SSH_USER="${SSH_USER:-$(id -un)}"; HOST_ONLY="$TARGET_HOST" ;;
esac

SSH_OPTS=(-p "$SSH_PORT" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15)
if [ -n "$SSH_IDENTITY" ]; then
  SSH_OPTS+=(-i "$SSH_IDENTITY" -o IdentitiesOnly=yes)
fi
if [ "${SSH_IGNORE_SYSTEM_CONFIG:-0}" = "1" ]; then
  SSH_OPTS+=(-F /dev/null)
fi
if [ -n "${SSH_ASKPASS:-}" ] && [ -f "${SSH_ASKPASS:-}" ]; then
  export SSH_ASKPASS SSH_ASKPASS_REQUIRE=force
  SSH_OPTS+=(-o PreferredAuthentications=password -o PubkeyAuthentication=no)
fi

say() { echo "[deploy] $*"; }
run() { if [ "$DRY_RUN" = "1" ]; then echo "  DRY-RUN: $*"; return 0; fi; "$@"; }
run_ssh() {
  if [ "$DRY_RUN" = "1" ]; then
    echo "  DRY-RUN: ssh ${SSH_OPTS[*]} $SSH_USER@$HOST_ONLY $*"
    return 0
  fi
  ssh "${SSH_OPTS[@]}" "$SSH_USER@$HOST_ONLY" "$@"
}
run_scp() {
  local src="$1" dst="$2"
  local opts=(-P "$SSH_PORT" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15)
  [ -n "$SSH_IDENTITY" ] && opts+=(-i "$SSH_IDENTITY" -o IdentitiesOnly=yes)
  [ "${SSH_IGNORE_SYSTEM_CONFIG:-0}" = "1" ] && opts+=(-F /dev/null)
  [ -n "${SSH_ASKPASS:-}" ] && [ -f "${SSH_ASKPASS:-}" ] && opts+=(-o PreferredAuthentications=password -o PubkeyAuthentication=no)
  if [ "$DRY_RUN" = "1" ]; then
    echo "  DRY-RUN: scp ${opts[*]} $src $SSH_USER@$HOST_ONLY:$dst"
    return 0
  fi
  scp "${opts[@]}" "$src" "$SSH_USER@$HOST_ONLY:$dst"
}

# ---------- 1. 连通性 ----------
say "连接 $SSH_USER@$HOST_ONLY:$SSH_PORT"
if ! run_ssh "echo ok" >/dev/null 2>&1; then
  echo "错误：无法连接 $SSH_USER@$HOST_ONLY:$SSH_PORT" >&2
  echo "      检查网络/端口/账号/密钥；系统 ssh_config 权限异常时加 SSH_IGNORE_SYSTEM_CONFIG=1" >&2
  exit 1
fi

# ---------- 2. 目标机环境探测 ----------
say "探测目标主机环境"
REMOTE_INFO="$(run_ssh 'echo "os=$(uname -s)"
echo "arch=$(uname -m)"
echo "user=$(id -un)"
echo "home=$HOME"
echo "sudo=$(command -v sudo >/dev/null 2>&1 && echo yes || echo no)"
echo "systemd=$(command -v systemctl >/dev/null 2>&1 && echo yes || echo no)"
echo "node=$(command -v node >/dev/null 2>&1 && node -v || echo none)"
echo "locale=$(locale 2>/dev/null | head -1 || echo unknown)"' 2>/dev/null || true)"

REMOTE_OS="$(echo "$REMOTE_INFO" | sed -n 's/^os=//p')"
REMOTE_ARCH="$(echo "$REMOTE_INFO" | sed -n 's/^arch=//p')"
REMOTE_HOME="$(echo "$REMOTE_INFO" | sed -n 's/^home=//p')"
REMOTE_USER="$(echo "$REMOTE_INFO" | sed -n 's/^user=//p')"
REMOTE_NODE="$(echo "$REMOTE_INFO" | sed -n 's/^node=//p')"
REMOTE_SUDO="$(echo "$REMOTE_INFO" | sed -n 's/^sudo=//p')"
REMOTE_SYSTEMD="$(echo "$REMOTE_INFO" | sed -n 's/^systemd=//p')"
REMOTE_LOCALE="$(echo "$REMOTE_INFO" | sed -n 's/^locale=//p')"

if [ -z "$REMOTE_OS" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    REMOTE_OS=unknown; REMOTE_ARCH=unknown; REMOTE_NODE=none
    REMOTE_SUDO=unknown; REMOTE_SYSTEMD=unknown; REMOTE_LOCALE=unknown
    REMOTE_HOME="$HOME"; REMOTE_USER="$(id -un)"
    echo "  （dry-run 跳过环境检查）"
  else
    echo "错误：无法在目标主机执行探测命令" >&2
    echo "      目标机 shell 可能异常（可加 SSH_IGNORE_SYSTEM_CONFIG=1 重试）" >&2
    exit 1
  fi
fi
say "  $REMOTE_OS/$REMOTE_ARCH · Node=${REMOTE_NODE:-无} · sudo=$REMOTE_SUDO · systemd=$REMOTE_SYSTEMD · $REMOTE_LOCALE"

# 在目标机上展开安装目录与用户里的 $HOME / $USER
INSTALL_DIR="$(node -e '
  let d=""; process.stdin.on("data",c=>d+=c).on("end",()=>{
    console.log(d.replace(/\$HOME|\$\{HOME\}/g, process.argv[1]).replace(/\$USER|\$\{USER\}/g, process.argv[2]));
  });' <<< "$INSTALL_DIR" "$REMOTE_HOME" "$REMOTE_USER")"
RUN_USER="$(node -e '
  let d=""; process.stdin.on("data",c=>d+=c).on("end",()=>{
    console.log(d.replace(/\$USER|\$\{USER\}/g, process.argv[1]));
  });' <<< "$RUN_USER" "$REMOTE_USER")"
RUN_GROUP="$(node -e '
  let d=""; process.stdin.on("data",c=>d+=c).on("end",()=>{
    console.log(d.replace(/\$USER|\$\{USER\}/g, process.argv[1]));
  });' <<< "$RUN_GROUP" "$REMOTE_USER")"

# Node 版本校验
if [ "$REMOTE_NODE" != "none" ] && [ -n "$REMOTE_NODE" ]; then
  MAJOR="$(echo "$REMOTE_NODE" | sed 's/^v//' | cut -d. -f1)"
  if [ "${MAJOR:-0}" -lt "$NODE_MIN" ]; then
    echo "错误：目标主机 Node $REMOTE_NODE 过低，需要 >= $NODE_MIN" >&2
    exit 1
  fi
fi
# ⚠️ Node 缺失的最终判定放在 preflight **之后** ——
# preflight 的职责就是报告这类问题并给出安装指引；
# 若在这里提前拦下，用户看到的只是单条错误，失去了完整的前置条件报告。

# sudo 能力
if [ "$REMOTE_USER" != "root" ] && [ "$REMOTE_SUDO" != "yes" ] && [ "$REMOTE_SUDO" != "unknown" ] && [ "$DO_SYSTEMD" = "1" ]; then
  echo "错误：目标主机非 root 且无 sudo，无法注册 systemd" >&2
  echo "      降级方案：--install-dir ~/jiankong-monitor --no-systemd" >&2
  exit 1
fi

# ---------- 3. rollback 子命令 ----------
if [ "$SUBCMD" = "rollback" ]; then
  say "回滚到上一个版本"
  # 回滚逻辑放在产物内的 scripts/rollback.sh —— 避免在 SSH 命令里嵌套多层引号，
  # 那种写法极易出现「变量不展开」这类难以察觉的 bug。
  if [ "$DRY_RUN" != "1" ]; then
    run_ssh "mkdir -p '$REMOTE_TMP'" >/dev/null
    run_scp "$PROJECT_DIR/scripts/rollback.sh" "$REMOTE_TMP/rollback.sh" >/dev/null
    # 必须传 SERVICE_NAME / ENABLE_SERVICE —— rollback.sh 靠它决定是否操作 systemd
    run_ssh "SERVICE_NAME='$SERVICE_NAME' ENABLE_SERVICE='$DO_SYSTEMD' sh '$REMOTE_TMP/rollback.sh' '$INSTALL_DIR'"
    run_ssh "rm -rf '$REMOTE_TMP'" >/dev/null 2>&1 || true
  else
    echo "  DRY-RUN: 远程执行 rollback.sh $INSTALL_DIR"
  fi
  exit 0
fi

# ---------- 4. status 子命令 ----------
if [ "$SUBCMD" = "status" ]; then
  say "查询目标机状态"
  run_ssh "echo '  当前版本: '\$(cat '$INSTALL_DIR/VERSION' 2>/dev/null || echo '未安装')
echo '  历史版本:'\$(ls -1 '$INSTALL_DIR/releases' 2>/dev/null | tr '\n' ' ' || echo 无)
echo
if [ '$DO_SYSTEMD' = '1' ] && command -v systemctl >/dev/null 2>&1; then
  echo \"  服务状态: \$(systemctl is-active '$SERVICE_NAME' 2>/dev/null || echo inactive)\"
fi
echo \"  健康检查: \$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 5 'http://127.0.0.1:$APP_PORT/api/health' 2>/dev/null || echo 无响应)\"
"
  exit 0
fi

# ---------- 5. 前置条件检查（在目标机上跑） ----------
if [ "$CHECK_NETWORK" = "1" ] || [ "$SUBCMD" = "preflight" ]; then
  say "目标机前置条件检查"
  if [ "$DRY_RUN" != "1" ]; then
    run_ssh "mkdir -p /tmp/jk-pf" >/dev/null 2>&1 || true
    run_scp "$PROJECT_DIR/deploy/preflight.js" "/tmp/jk-pf/preflight.js" >/dev/null
    run_scp "$PROJECT_DIR/deploy/env-matrix.js" "/tmp/jk-pf/env-matrix.js" >/dev/null
    run_scp "$PROJECT_DIR/deploy/environments.json" "/tmp/jk-pf/environments.json" >/dev/null
    PF_ARGS="--env $ENV_NAME --install-dir '$INSTALL_DIR' --port $APP_PORT"
    [ "$CHECK_NETWORK" = "1" ] && PF_ARGS="$PF_ARGS --check-network"
    if [ -n "$ENV_FILE" ]; then
      run_scp "$ENV_FILE" "/tmp/jk-pf/env" >/dev/null
      PF_ARGS="$PF_ARGS --env-file /tmp/jk-pf/env"
    fi
    # 目标机没装 Node 时，preflight.js 自身跑不起来 ——
    # 但它恰恰是要检查 Node 是否存在的那一步。
    # 此时退化为 shell 版最小检查（Node / tar / 端口），其余项由 deploy.sh 自身的检查覆盖。
    PF_RUNNER="node preflight.js"
    if ! run_ssh "command -v node >/dev/null 2>&1"; then
      say "  目标机无 Node，preflight 降级为 shell 版检查"
      PF_RUNNER="sh preflight.sh"
      run_scp "$PROJECT_DIR/deploy/preflight.sh" "/tmp/jk-pf/preflight.sh" >/dev/null
    fi
    if ! run_ssh "cd /tmp/jk-pf && $PF_RUNNER $PF_ARGS"; then
      echo "错误：目标机前置条件检查未通过，部署终止" >&2
      exit 1
    fi
  fi
  [ "$SUBCMD" = "preflight" ] && { say "前置条件检查完成"; exit 0; }

  # preflight 放行后再做最终判定：Node 缺失且未显式跳过 → 终止
  if [ "$REMOTE_NODE" = "none" ] && [ "$SKIP_NODE_CHECK" != "1" ] && [ "$DRY_RUN" != "1" ]; then
    echo "错误：目标主机未安装 Node.js（需要 >= $NODE_MIN），部署终止" >&2
    echo "      请先安装（preflight 已给出各发行版的命令），或用 --skip-node-check 走容器化部署" >&2
    exit 1
  fi
fi

# Node 缺失 → 自动补跑一次 preflight（shell 降级版），让用户拿到完整的前置条件报告
# 而不是只看到一句「没装 Node」。preflight 自身的退出码即为最终判定。
if [ "$CHECK_NETWORK" != "1" ] && [ "$SUBCMD" != "preflight" ] \
   && [ "$REMOTE_NODE" = "none" ] && [ "$SKIP_NODE_CHECK" != "1" ] && [ "$DRY_RUN" != "1" ]; then
  say "目标机无 Node，先做完整前置条件检查（shell 版）"
  if [ "$DRY_RUN" != "1" ]; then
    run_ssh "mkdir -p /tmp/jk-pf" >/dev/null 2>&1 || true
    run_scp "$PROJECT_DIR/deploy/preflight.sh" "/tmp/jk-pf/preflight.sh" >/dev/null
    run_ssh "cd /tmp/jk-pf && sh preflight.sh --env $ENV_NAME --install-dir '$INSTALL_DIR' --port $APP_PORT"
    run_ssh "rm -rf /tmp/jk-pf" >/dev/null 2>&1 || true
  fi
  echo "错误：目标主机未安装 Node.js（需要 >= $NODE_MIN），部署终止" >&2
  echo "      上面是完整的前置条件报告；安装 Node 后重试，或用 --skip-node-check 走容器化部署" >&2
  exit 1
fi

# ---------- 6. 打包 ----------
say "打包产物"
PKG_OUT="$(mktemp -d "${TMPDIR:-/tmp}/jk-deploy.XXXXXX")"
cleanup() { rm -rf "$PKG_OUT"; }
trap cleanup EXIT

if [ "$SKIP_UPLOAD" = "1" ]; then
  TARBALL="$(ls -t "$PROJECT_DIR"/dist/$APP_NAME-*.tar.gz 2>/dev/null | head -1 || true)"
  [ -n "$TARBALL" ] || { echo "错误：--skip-upload 但 dist/ 下找不到产物" >&2; exit 1; }
  say "  复用已有产物 $(basename "$TARBALL")"
else
  bash "$SCRIPT_DIR/package.sh" "$PKG_OUT" >/dev/null
  TARBALL="$(ls -t "$PKG_OUT"/$APP_NAME-*.tar.gz | head -1)"
  say "  $(basename "$TARBALL") ($(du -h "$TARBALL" | cut -f1))"
fi
PKG_VERSION="$(basename "$TARBALL" | sed "s/^$APP_NAME-//; s/-.*$//")"

# ---------- 7. 上传 ----------
REMOTE_TARBALL="$REMOTE_TMP/$(basename "$TARBALL")"
say "上传到 $SSH_USER@$HOST_ONLY:$REMOTE_TMP"
run_ssh "mkdir -p '$REMOTE_TMP'" >/dev/null
run_scp "$TARBALL" "$REMOTE_TARBALL"
[ -f "$TARBALL.sha256" ] && run_scp "$TARBALL.sha256" "$REMOTE_TARBALL.sha256"
[ -n "$ENV_FILE" ] && run_scp "$ENV_FILE" "$REMOTE_TMP/env"

# ---------- 8. 远程安装 ----------
say "远程安装（版本 $PKG_VERSION）"
INSTALL_CMD="set -e
cd '$REMOTE_TMP'
if [ -f '$(basename "$TARBALL").sha256' ] && command -v sha256sum >/dev/null 2>&1; then
  sha256sum -c '$(basename "$TARBALL").sha256' >/dev/null || { echo '校验和不匹配，传输可能损坏' >&2; exit 1; }
fi
# --touch 让普通用户也能解压（不还原 mtime，避免「无法 utime」导致非 0 退出）
TAR_TOUCH=''
if tar --touch -xzf '$(basename "$TARBALL")' -C . 2>/dev/null; then TAR_TOUCH='--touch'; fi
rm -rf jiankong-monitor
tar \$TAR_TOUCH -xzf '$(basename "$TARBALL")'
cd jiankong-monitor
export INSTALL_DIR='$INSTALL_DIR'
export SERVICE_NAME='$SERVICE_NAME'
export RUN_USER='$RUN_USER'
export RUN_GROUP='$RUN_GROUP'
export PORT='$APP_PORT'
export ENABLE_SERVICE='$DO_SYSTEMD'
export SKIP_NODE_CHECK='$SKIP_NODE_CHECK'
export KEEP_RELEASES='$KEEP_RELEASES'
export DO_BACKUP='$DO_BACKUP'
export RELEASE_VERSION='$PKG_VERSION'
export HEALTH_TIMEOUT='$HEALTH_TIMEOUT'
if [ -f '$REMOTE_TMP/env' ]; then
  mkdir -p '$INSTALL_DIR/config'
  cp '$REMOTE_TMP/env' '$INSTALL_DIR/config/env'
  chmod 600 '$INSTALL_DIR/config/env' || true
fi
bash scripts/install.sh
# 无 systemd 时用 nohup 兜底启动 —— 否则服务不会运行，
# 后续的健康探测必然失败（表现为「部署流程最后一步超时」）。
if [ '$DO_SYSTEMD' != '1' ]; then
  mkdir -p '$INSTALL_DIR/logs'
  cd '$INSTALL_DIR/app'
  PORT='$APP_PORT' INSTALL_DIR='$INSTALL_DIR' nohup sh scripts/run.sh > '$INSTALL_DIR/logs/run.log' 2>&1 &
  echo \"  已用 nohup 启动（日志：$INSTALL_DIR/logs/run.log）\"
fi
"

if [ -n "${SUDO_PASSWORD:-}" ]; then
  run_ssh "export SUDO_PASSWORD='$SUDO_PASSWORD'; $INSTALL_CMD"
else
  run_ssh "$INSTALL_CMD"
fi

# ---------- 9. 验证 ----------
if [ "$DO_START" = "1" ]; then
  say "等待服务就绪（最多 ${HEALTH_TIMEOUT}s）"
  READY=0
  i=1
  while [ "$i" -le "$HEALTH_TIMEOUT" ]; do
    if run_ssh "curl -fsS -o /dev/null --max-time 5 'http://127.0.0.1:$APP_PORT/api/health'" >/dev/null 2>&1; then
      READY=1
      say "  已就绪（第 ${i} 次探测）"
      break
    fi
    i=$((i + 1))
    sleep 1
  done
  if [ "$READY" != "1" ]; then
    echo "错误：服务在 ${HEALTH_TIMEOUT}s 内未就绪" >&2
    if [ "$DO_SYSTEMD" = "1" ]; then
      echo "最近日志：" >&2
      run_ssh "journalctl -u '$SERVICE_NAME' -n 40 --no-pager" >&2 || true
    else
      echo "最近日志（nohup）：" >&2
      run_ssh "tail -n 30 '$INSTALL_DIR/logs/run.log' 2>/dev/null" >&2 || true
    fi
    echo "回滚命令：./scripts/deploy.sh rollback --host $TARGET_HOST --env $ENV_NAME" >&2
    exit 1
  fi

  say "校验产物完整性"
  # MANIFEST 与应用文件都在 app/ 下（版本化发布布局）
  run_ssh "cd '$INSTALL_DIR/app' && node -e '
    const fs=require(\"fs\"),path=require(\"path\"),crypto=require(\"crypto\");
    const m=JSON.parse(fs.readFileSync(\"MANIFEST.json\",\"utf8\"));
    let bad=0,miss=0;
    for(const f of m.files){
      const p=path.join(\".\",f.path);
      if(!fs.existsSync(p)){miss++;console.log(\"    缺失: \"+f.path);continue;}
      const h=crypto.createHash(\"sha256\").update(fs.readFileSync(p)).digest(\"hex\");
      if(h!==f.sha256){bad++;console.log(\"    不一致: \"+f.path);}
    }
    console.log(\"    文件 \"+m.fileCount+\" 个，缺失 \"+miss+\"，不一致 \"+bad);
    process.exit(miss||bad?1:0);
  '" || { echo "错误：产物校验未通过" >&2; exit 1; }
fi

# ---------- 10. 清理 ----------
if [ "$KEEP_REMOTE" = "0" ] && [ "$DRY_RUN" != "1" ]; then
  run_ssh "rm -rf '$REMOTE_TMP' /tmp/jk-pf" >/dev/null 2>&1 || true
fi

say "部署完成 → http://$HOST_ONLY:$APP_PORT/（环境 $ENV_NAME，版本 $PKG_VERSION）"
