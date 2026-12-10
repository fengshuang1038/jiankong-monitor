#!/bin/sh
# 简控监控平台 —— 前置条件检查（纯 shell 版）
#
#   sh preflight.sh [--env <环境>] [--install-dir <目录>] [--port <端口>] [--check-network]
#
# 为什么需要 shell 版：
#   preflight.js 要检查「目标机有没有装 Node」，
#   但目标机没装 Node 时 preflight.js 自身就跑不起来 —— 逻辑上矛盾。
#   这个版本用纯 shell 实现，在**没有 Node 的机器上也能跑**，
#   专门用于那种「正要部署到一台裸机」的首次部署场景。
#
# 检查项（与 Node 版一致，深度略浅）：
#   A 运行时 · B 系统工具 · C 权限 · D 端口 · E 网络（可选）· F 磁盘 · G 编码
#
# 退出码：0 通过 / 1 有阻塞项
set -u

ENV_NAME="prod"
INSTALL_DIR="/opt/jiankong-monitor"
PORT=""
CHECK_NETWORK=0
NODE_MIN=18

while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_NAME="${2:-prod}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --check-network) CHECK_NETWORK=1; shift ;;
    *) shift ;;
  esac
done

BLOCKS=0
WARNS=0

ok()   { echo "  ✓ $1：$2"; }
warn() { echo "  ! $1：$2"; WARNS=$((WARNS+1)); }
block() {
  echo "  ✗ $1：$2"
  if [ -n "${3:-}" ]; then
    printf '%s\n' "$3" | while IFS= read -r line; do echo "      $line"; done
  fi
  BLOCKS=$((BLOCKS+1))
}

have() { command -v "$1" >/dev/null 2>&1; }

echo "=== 部署前置条件检查（环境：$ENV_NAME，shell 版）==="
echo ""

# ---------- A. 运行时 ----------
echo "A. 运行时"
if have node; then
  NV="$(node -v 2>/dev/null)"
  MAJOR="$(echo "$NV" | sed 's/^v//' | cut -d. -f1)"
  if [ "${MAJOR:-0}" -ge "$NODE_MIN" ] 2>/dev/null; then
    ok "Node.js" "$NV"
  else
    block "Node.js 版本" "$NV（需 >= $NODE_MIN）" "请先安装 Node.js $NODE_MIN+ 后再部署"
  fi
else
  block "Node.js" "未安装" \
"简控平台需要 Node.js $NODE_MIN+ 才能运行。请先在目标主机安装：
    Debian/Ubuntu : apt-get install -y nodejs npm
    RHEL/CentOS   : dnf install -y nodejs
    Alpine        : apk add --no-cache nodejs
    或用 NodeSource / nvm 安装 Node 20"
fi

# ---------- B. 系统工具 ----------
echo "B. 系统工具"
for t in tar gzip; do
  if have "$t"; then ok "$t" "已安装"; else block "$t" "未安装" "核心工具，几乎所有发行版自带"; fi
done
if have curl; then ok "curl" "已安装"; else warn "curl" "未安装（健康检查会自动改用 Node fetch）"; fi
if have sha256sum || have shasum; then ok "sha256sum/shasum" "已安装"; else warn "sha256sum/shasum" "均未安装（无法自动校验传输完整性）"; fi

# ---------- C. 权限 ----------
echo "C. 权限"
if [ "$(id -u)" -eq 0 ]; then
  ok "当前身份" "root"
elif have sudo; then
  ok "sudo" "可用（非交互场景需配 NOPASSWD 或用 SUDO_PASSWORD）"
else
  warn "sudo" "不可用" "请用普通用户目录 + --no-systemd 部署"
fi

# ---------- D. 端口 ----------
echo "D. 端口"
if [ -n "$PORT" ]; then
  if have ss; then
    if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${PORT}\$"; then
      block "监听端口 $PORT" "已被占用" "换端口：--app-port <其它端口>"
    else
      ok "监听端口 $PORT" "空闲"
    fi
  elif have netstat; then
    if netstat -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${PORT}\$"; then
      block "监听端口 $PORT" "已被占用" "换端口：--app-port <其它端口>"
    else
      ok "监听端口 $PORT" "空闲"
    fi
  else
    warn "监听端口 $PORT" "无 ss/netstat，无法检测"
  fi
else
  ok "监听端口" "未指定"
fi

# ---------- E. 网络 ----------
echo "E. 网络"
if [ "$CHECK_NETWORK" = "1" ]; then
  ZURL="$(grep -E '^ZABBIX_URL=' "$INSTALL_DIR/config/env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"')"
  if [ -z "$ZURL" ]; then
    warn "Zabbix 连通性" "未提供 Zabbix 地址，跳过"
  elif have curl; then
    if curl -fsS --max-time 8 -o /dev/null "$ZURL" 2>/dev/null; then
      ok "Zabbix 连通性" "可达"
    else
      warn "Zabbix 连通性" "不可达（$ZURL）" "检查目标机到 Zabbix 的网络与防火墙"
    fi
  else
    warn "Zabbix 连通性" "无 curl，跳过"
  fi
else
  ok "Zabbix 连通性" "未要求检查（--check-network 开启）"
fi

# ---------- F. 磁盘 ----------
echo "F. 磁盘"
PROBE="$INSTALL_DIR"
while [ -n "$PROBE" ] && [ ! -d "$PROBE" ] && [ "$PROBE" != "/" ]; do PROBE="$(dirname "$PROBE")"; done
if [ -d "$PROBE" ] && have df; then
  FREE_KB="$(df -Pk "$PROBE" 2>/dev/null | awk 'NR==2{print $4}')"
  FREE_MB=$((FREE_KB / 1024))
  if [ "$FREE_MB" -lt 200 ] 2>/dev/null; then
    block "安装目录剩余空间" "${FREE_MB} MB（需 >= 200 MB）" "清理磁盘或换安装目录"
  else
    ok "安装目录剩余空间" "${FREE_MB} MB"
  fi
else
  warn "安装目录剩余空间" "无法检测"
fi

# ---------- G. 编码 ----------
echo "G. 编码"
LANG_V="${LANG:-${LC_ALL:-}}"
case "$LANG_V" in
  ""|C|POSIX) warn "locale" "${LANG_V:-未设置}" "建议 export LANG=C.UTF-8（平台的 run.sh 会自动兜底）" ;;
  *utf*|*UTF*) ok "locale" "$LANG_V" ;;
  *) warn "locale" "$LANG_V" "建议改用 UTF-8 locale" ;;
esac

echo ""
echo "检查结果：阻塞 $BLOCKS，警告 $WARNS"
if [ "$BLOCKS" -gt 0 ]; then
  echo ""
  echo "存在阻塞项，无法部署。请按上面的提示处理后重试。"
  exit 1
fi
echo ""
echo "全部通过，可以部署。"
exit 0
