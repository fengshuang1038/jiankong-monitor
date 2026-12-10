#!/bin/sh
# 简控监控平台 —— 启动脚本（产物内）
#
# 用 POSIX sh 而非 bash：Alpine（node:20-alpine 镜像）、BusyBox 环境没有 bash，
# 目标主机上直接跑会报 "env: can't execute 'bash'"。
# 下列语法刻意保持 POSIX 兼容。
#
# 统一处理三件在目标主机上最容易出问题的事：
#   1. **编码**：强制 UTF-8，否则中文告警/设备名会乱码
#   2. **时区**：默认 Asia/Shanghai，避免告警时间与本地对不上
#   3. **路径**：全部基于脚本自身位置计算，不依赖调用时的工作目录
#
# POSIX sh 不支持 pipefail（dash 会直接报错），只保留 -eu
set -eu

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

# 版本化发布布局：$INSTALL_DIR/app 是当前生效版本；
# 直接在源码目录运行时则没有 app/ 子目录。
if [ -n "${INSTALL_DIR:-}" ] && [ -d "${INSTALL_DIR}/app" ]; then
  APP_DIR="${INSTALL_DIR}/app"
  cd "$APP_DIR"
fi

# ---------- 编码 ----------
# Node.js 读文件用 utf8，但进程 locale 影响 stdout 输出与命令行参数处理。
# 目标主机可能是 POSIX/C locale（容器与 minimal 镜像的常见默认值）。
if [ -z "${LANG:-}" ] || [ "${LANG:-}" = "C" ] || [ "${LANG:-}" = "POSIX" ]; then
  if locale -a 2>/dev/null | grep -qix "C.UTF-8"; then
    export LANG=C.UTF-8
  elif locale -a 2>/dev/null | grep -qix "en_US.UTF-8"; then
    export LANG=en_US.UTF-8
  else
    # 没有 UTF-8 locale 时只能退回 C，但至少让 Node 内部按 UTF-8 处理文件
    export LANG=C
    export NODE_OPTIONS="${NODE_OPTIONS:-} --icu-data-dir=\$(dirname \$(dirname \$(command -v node)))" 2>/dev/null || true
  fi
  export LC_ALL="${LC_ALL:-$LANG}"
fi
export TZ="${TZ:-Asia/Shanghai}"

# ---------- Node 版本校验 ----------
# 项目要求 Node >= 18（用到 fetch 与 node: 内置模块）
if ! command -v node >/dev/null 2>&1; then
  echo "错误：未找到 node 命令。请先安装 Node.js 18 或更高版本。" >&2
  exit 1
fi
NODE_VER="$(node -p 'process.versions.node' 2>/dev/null || echo 0)"
NODE_MAJOR="${NODE_VER%%.*}"
if [ "$NODE_MAJOR" -lt 18 ] 2>/dev/null; then
  echo "错误：需要 Node.js >= 18，当前为 $NODE_VER" >&2
  exit 1
fi

# ---------- 运行参数 ----------
PORT="${PORT:-8080}"
HOST="${HOST:-0.0.0.0}"
# 配置目录可用环境变量覆盖（多实例部署时指向不同目录）
# 配置文件在安装目录的 config/ 下（跨版本保留），不在 app/ 里
CONFIG_DIR="${INSTALL_DIR:-$APP_DIR}/config"
export ZABBIX_CONFIG_FILE="${ZABBIX_CONFIG_FILE:-$CONFIG_DIR/local.json}"

mkdir -p "$(dirname "$ZABBIX_CONFIG_FILE")"

# 加载 config/env 里的环境变量（部署时 --env-file 写入）
# 优先级：已导出的环境变量 > config/env > config/local.json
if [ -f "$CONFIG_DIR/env" ]; then
  while IFS='=' read -r k v; do
    case "$k" in ''|'#'*) continue ;; esac
    eval "export $k=\"\$v\""
  done < "$CONFIG_DIR/env"
fi

# 只监听回环还是对外：默认对外（0.0.0.0）
export HOST
export PORT

echo "[简控] 启动中… 版本 $(cat "$APP_DIR/VERSION" 2>/dev/null || echo '?') / Node $NODE_VER / 端口 $PORT"
exec node "$APP_DIR/server.js"
