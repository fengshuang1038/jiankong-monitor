#!/bin/sh
# 简控监控平台 —— 目标主机安装脚本（产物内）
#
#   ./scripts/install.sh [安装目录]
#
# 默认安装到 /opt/jiankong-monitor，用专用非特权用户 jiankong 运行，
# 并注册 systemd 服务。全部动作幂等：重复执行不会重复建用户/改配置/重启服务。
#
# 环境变量：
#   INSTALL_DIR   安装目录（默认 /opt/jiankong-monitor）
#   SERVICE_NAME  systemd 服务名（默认 jiankong-monitor）
#   RUN_USER      运行用户（默认 jiankong）
#   RUN_GROUP     运行组（默认 jiankong）
#   PORT          监听端口（默认 8080）
#   ENABLE_SERVICE=0 则不注册/不启动 systemd（容器场景用）
#   NO_SUDO=1     不使用 sudo（当前已是 root）
#
# POSIX sh 不支持 pipefail（dash 会直接报错），只保留 -eu
set -eu

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
INSTALL_DIR="${INSTALL_DIR:-/opt/jiankong-monitor}"
SERVICE_NAME="${SERVICE_NAME:-jiankong-monitor}"
RUN_USER="${RUN_USER:-jiankong}"
RUN_GROUP="${RUN_GROUP:-jiankong}"
PORT="${PORT:-8080}"
ENABLE_SERVICE="${ENABLE_SERVICE:-1}"
# 版本化发布目录：每次部署写入 releases/<版本>，app 是当前生效版本的软链接/副本
RELEASE_VERSION="${RELEASE_VERSION:-$(cat "$APP_DIR/VERSION" 2>/dev/null || echo unknown)}"
KEEP_RELEASES="${KEEP_RELEASES:-3}"
DO_BACKUP="${DO_BACKUP:-1}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-30}"

log()  { echo "[install] $*"; }
fail() { echo "[install] 错误：$*" >&2; exit 1; }

# ---------- 权限助手 ----------
#
# 三种模式：
#   root            直接执行
#   sudo            用 sudo 提权（密码方式支持 SUDO_PASSWORD / SSH_ASKPASS）
#   NO_SUDO=1       普通用户安装 —— 只能装到当前用户有写权限的目录，
#                   且不能注册 systemd、不能创建系统用户
SUDO=""
PLAIN_USER=0
if [ "$(id -u)" -ne 0 ]; then
  if [ "${NO_SUDO:-0}" = "1" ]; then
    PLAIN_USER=1
    log "普通用户模式：安装到 $INSTALL_DIR（不注册 systemd、不创建系统用户）"
    # 普通用户模式下必须能写安装目录，否则后面会失败
    mkdir -p "$INSTALL_DIR" 2>/dev/null || fail "普通用户模式需要可写的安装目录：$INSTALL_DIR"
    [ -w "$INSTALL_DIR" ] || fail "安装目录不可写：$INSTALL_DIR"
  else
    command -v sudo >/dev/null 2>&1 || fail "需要 root 权限，请用 sudo 运行（或加 NO_SUDO=1 以普通用户方式安装）"
    SUDO="sudo"
  fi
fi

# sudo 在非交互场景（ssh 批处理）会要求终端 → 用 -S 从标准输入读密码。
# 密码来源优先级：
#   1. SUDO_PASSWORD 环境变量（由部署脚本从本地注入）
#   2. SSH_ASKPASS helper（配合 SSH_ASKPASS_REQUIRE=force）
#   3. 目标机已配置免密 sudo（此时不需要密码）
as_root() {
  if [ -n "$SUDO" ]; then
    if [ -n "${SUDO_PASSWORD:-}" ]; then
      printf '%s\n' "$SUDO_PASSWORD" | $SUDO -S "$@"
    elif [ -n "${SSH_ASKPASS:-}" ] && [ -f "${SSH_ASKPASS:-}" ]; then
      SUDO_ASKPASS="$SSH_ASKPASS" SSH_ASKPASS_REQUIRE=force $SUDO -A "$@"
    else
      $SUDO "$@"
    fi
  else
    "$@"
  fi
}

# ---------- 前置检查 ----------
# SKIP_NODE_CHECK=1：容器化部署时由镜像提供 Node，宿主无需安装
if [ "${SKIP_NODE_CHECK:-0}" != "1" ]; then
  command -v node >/dev/null 2>&1 || fail "未找到 node，请先安装 Node.js 18+（容器化部署可用 SKIP_NODE_CHECK=1 跳过）"
  NODE_MAJOR="$(node -p 'process.versions.node' 2>/dev/null | cut -d. -f1)"
  [ "${NODE_MAJOR:-0}" -ge 18 ] 2>/dev/null || fail "需要 Node.js >= 18，当前 $(node -v)"
else
  log "已跳过 Node 检查（SKIP_NODE_CHECK=1）"
fi

HAS_SYSTEMD=0
if command -v systemctl >/dev/null 2>&1; then
  # systemctl 存在但系统里没有 systemd（容器里常见）→ 不注册服务
  if [ -d /run/systemd/system ] || [ -d /etc/systemd/system ]; then
    HAS_SYSTEMD=1
  fi
fi
[ "$ENABLE_SERVICE" = "1" ] && [ "$HAS_SYSTEMD" = "0" ] && log "未检测到 systemd，跳过服务注册（可用 ENABLE_SERVICE=0 显式关闭）"

# ---------- 创建运行用户 ----------
if [ "$PLAIN_USER" = "1" ]; then
  RUN_USER="$(id -un)"
  RUN_GROUP="$(id -gn)"
  log "运行身份：$RUN_USER:$RUN_GROUP（当前用户）"
elif ! id -u "$RUN_USER" >/dev/null 2>&1; then
  log "创建运行用户 $RUN_USER"
  if command -v useradd >/dev/null 2>&1; then
    as_root useradd --system --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin "$RUN_USER" 2>/dev/null \
      || as_root useradd --system --home-dir "$INSTALL_DIR" --shell /sbin/nologin "$RUN_USER"
  elif command -v adduser >/dev/null 2>&1; then
    as_root adduser --system --home "$INSTALL_DIR" --no-create-home --group "$RUN_USER" 2>/dev/null || true
  else
    log "无 useradd/adduser，跳过创建用户（将用当前用户运行）"
  fi
fi
if [ "$PLAIN_USER" != "1" ] && ! getent group "$RUN_GROUP" >/dev/null 2>&1; then
  command -v groupadd >/dev/null 2>&1 && as_root groupadd --system "$RUN_GROUP" 2>/dev/null || true
fi

# ---------- 停旧服务（升级场景） ----------
if [ "$HAS_SYSTEMD" = "1" ] && [ "$PLAIN_USER" != "1" ]; then
  if systemctl list-unit-files "${SERVICE_NAME}.service" >/dev/null 2>&1 || [ -f "/etc/systemd/system/${SERVICE_NAME}.service" ]; then
    log "停止旧服务 $SERVICE_NAME"
    as_root systemctl stop "$SERVICE_NAME" 2>/dev/null || true
  fi
fi

# ---------- 安装文件（版本化发布） ----------
#
# 目录结构：
#   $INSTALL_DIR/
#     ├── app/            当前生效版本（服务从这里启动）
#     ├── releases/       历史版本（按版本号存），供回滚
#     ├── config/         运行期配置（跨版本保留）
#     ├── data/           运行期数据（跨版本保留）
#     └── logs/           日志
#
# 为什么要版本化：升级失败时能把 app 原子切回上一个版本，
# 不需要重新上传产物 —— 这是回滚能在分钟级完成的前提。
log "安装到 $INSTALL_DIR（版本 $RELEASE_VERSION）"
as_root mkdir -p "$INSTALL_DIR" "$INSTALL_DIR/releases" "$INSTALL_DIR/config" "$INSTALL_DIR/data" "$INSTALL_DIR/logs"

# 备份当前生效版本到 releases/（升级前的现场留存）
CUR_VERSION=""
[ -f "$INSTALL_DIR/app/VERSION" ] && CUR_VERSION="$(cat "$INSTALL_DIR/app/VERSION" 2>/dev/null || echo '')"
if [ "$DO_BACKUP" = "1" ] && [ -n "$CUR_VERSION" ] && [ "$CUR_VERSION" != "$RELEASE_VERSION" ]; then
  log "备份当前版本 $CUR_VERSION 到 releases/"
  as_root rm -rf "$INSTALL_DIR/releases/$CUR_VERSION"
  as_root cp -R "$INSTALL_DIR/app" "$INSTALL_DIR/releases/$CUR_VERSION"
fi

# 把新版本放进 releases/
RELEASE_DIR="$INSTALL_DIR/releases/$RELEASE_VERSION"
log "写入版本目录 releases/$RELEASE_VERSION"
as_root rm -rf "$RELEASE_DIR"
as_root mkdir -p "$RELEASE_DIR"
as_root cp -R "$APP_DIR/lib" "$APP_DIR/public" "$APP_DIR/scripts" "$APP_DIR/deploy" "$RELEASE_DIR/"
as_root cp "$APP_DIR/server.js" "$APP_DIR/package.json" "$APP_DIR/VERSION" "$APP_DIR/MANIFEST.json" "$RELEASE_DIR/"

# 切换当前生效版本：先放 app.new 再原子替换 app
as_root rm -rf "$INSTALL_DIR/app.new"
as_root cp -R "$RELEASE_DIR" "$INSTALL_DIR/app.new"
if [ -d "$INSTALL_DIR/app" ]; then
  as_root rm -rf "$INSTALL_DIR/app.previous"
  as_root mv "$INSTALL_DIR/app" "$INSTALL_DIR/app.previous"
fi
as_root mv "$INSTALL_DIR/app.new" "$INSTALL_DIR/app"

# 安装目录根放一份 VERSION 指针 —— status / rollback 从这里读当前版本，
# 不用去 app/ 里找（app 目录在切换过程中会短暂不存在）
as_root cp "$RELEASE_DIR/VERSION" "$INSTALL_DIR/VERSION"

# 清理过老的历史版本（保留最近 KEEP_RELEASES 个）
#
# ⚠️ 关键：先备份再清理。
# 反过来的话，KEEP_RELEASES=1 时会把刚备份的上一版一起删掉 → 失去回滚能力。
# 清理时也必须**排除当前生效版本**，否则会删掉正在跑的版本。
if [ "$KEEP_RELEASES" -gt 0 ] 2>/dev/null; then
  OLD_COUNT=$(ls -1 "$INSTALL_DIR/releases" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$OLD_COUNT" -gt "$KEEP_RELEASES" ]; then
    for old in $(ls -1t "$INSTALL_DIR/releases" | tail -n +$((KEEP_RELEASES + 1))); do
      [ "$old" = "$RELEASE_VERSION" ] && continue
      log "清理历史版本 $old"
      as_root rm -rf "$INSTALL_DIR/releases/$old"
    done
  fi
fi

# 运行期配置：已有则保留（不覆盖用户的口令）
if [ ! -f "$INSTALL_DIR/config/local.json" ]; then
  if [ -f "$APP_DIR/config/local.example.json" ]; then
    as_root cp "$APP_DIR/config/local.example.json" "$INSTALL_DIR/config/local.json"
    # 默认地址按部署形态给：
    #   容器部署（compose）→ 用 ZABBIX_URL 注入的真实地址；
    #   裸机部署 → **留空**，由用户在设置页填服务器地址。
    # ⚠️ 不能沿用示例里的容器名（zabbix-web:8080）—— 裸机上解析不了，
    #    而对外映射又会把回环/容器名地址转成平台自己的 /zabbix/ 入口 → 自指代理 → 502。
    # ⚠️ sed 表达式里的引号必须转义（外层用双引号以便插值 $ZABBIX_URL）——
    #    否则 shell 会把内层引号当成外层的结束，模式里就少了引号，匹配不到任何东西。
    if [ -n "${ZABBIX_URL:-}" ]; then
      as_root sed -i "s|\"zabbixUrl\": \".*\"|\"zabbixUrl\": \"$ZABBIX_URL\"|" \
        "$INSTALL_DIR/config/local.json" 2>/dev/null || true
      log "默认配置已写入 Zabbix 地址 $ZABBIX_URL"
    else
      as_root sed -i "s|\"zabbixUrl\": \".*\"|\"zabbixUrl\": \"\"|" \
        "$INSTALL_DIR/config/local.json" 2>/dev/null || true
      # 地址留空时先用演示数据 —— 否则平台一启动就因「连不上 Zabbix」报错。
      # 用户在设置页填好地址并保存后，demo 自动转 false。
      as_root sed -i "s|\"demo\": .*|\"demo\": true|" \
        "$INSTALL_DIR/config/local.json" 2>/dev/null || true
      log "默认配置已生成（Zabbix 地址留空，暂用演示数据；请在设置页填写服务器地址后连接）"
    fi
  fi
  as_root chown -R "$RUN_USER:$RUN_GROUP" "$INSTALL_DIR/config" 2>/dev/null || true
fi
# 环境变量文件（部署脚本 --env-file 传上来的）：同样只在首次写入
if [ -f "$INSTALL_DIR/config/env" ]; then
  as_root chmod 600 "$INSTALL_DIR/config/env" 2>/dev/null || true
fi

# ---------- 权限 ----------
# 权限口径：
#   应用代码  755 可执行、644 可读
#   运行用户  对整个安装目录有读 + 配置/数据/日志目录可写
chmod 755 "$INSTALL_DIR" "$INSTALL_DIR/app" "$INSTALL_DIR/app/scripts"/*.sh 2>/dev/null || true
chmod 644 "$INSTALL_DIR/app/server.js" "$INSTALL_DIR/app/package.json" 2>/dev/null || true
if [ "$PLAIN_USER" != "1" ]; then
  as_root chown -R "$RUN_USER:$RUN_GROUP" "$INSTALL_DIR" 2>/dev/null || true
fi
chmod 750 "$INSTALL_DIR/config" "$INSTALL_DIR/data" "$INSTALL_DIR/logs" 2>/dev/null || true

# ---------- 注册 systemd ----------
if [ "$PLAIN_USER" = "1" ]; then
  log "普通用户模式：跳过 systemd 注册（用 nohup 或进程守护器运行）"
elif [ "$ENABLE_SERVICE" = "1" ] && [ "$HAS_SYSTEMD" = "1" ]; then
  # unit 模板用固定文件名 + 占位符替换 ——
  # 若按服务名找文件，多实例场景下每加一个服务名就要多一份模板。
  UNIT_SRC="$APP_DIR/deploy/systemd/jiankong-monitor.service"
  if [ ! -f "$UNIT_SRC" ]; then
    log "未找到 unit 模板 $UNIT_SRC，跳过服务注册"
  else
    log "注册 systemd 服务 $SERVICE_NAME"
    # 用 sed 替换模板里的占位符（不依赖 envsubst，多数 minimal 主机没有它）
    # 安装目录在 /home 下时不能启用 ProtectHome ——
    # systemd 的沙箱会把 /home 挂成不可访问，服务会以 203/EXEC 失败。
    PROTECT_HOME=true
    case "$INSTALL_DIR" in
      /home/*|*/home/*) PROTECT_HOME=false
        log "安装目录在 /home 下，unit 的 ProtectHome 设为 false（否则 203/EXEC）" ;;
    esac
    sed -e "s|@INSTALL_DIR@|$INSTALL_DIR|g" \
        -e "s|@APP_DIR@|$INSTALL_DIR/app|g" \
        -e "s|@CONFIG_DIR@|$INSTALL_DIR/config|g" \
        -e "s|@DATA_DIR@|$INSTALL_DIR/data|g" \
        -e "s|@LOG_DIR@|$INSTALL_DIR/logs|g" \
        -e "s|@RUN_USER@|$RUN_USER|g" \
        -e "s|@RUN_GROUP@|$RUN_GROUP|g" \
        -e "s|@PORT@|$PORT|g" \
        -e "s|@SERVICE_NAME@|$SERVICE_NAME|g" \
        -e "s|@PROTECT_HOME@|$PROTECT_HOME|g" \
        "$UNIT_SRC" > "/tmp/${SERVICE_NAME}.service.$$"
    as_root cp "/tmp/${SERVICE_NAME}.service.$$" "/etc/systemd/system/${SERVICE_NAME}.service"
    rm -f "/tmp/${SERVICE_NAME}.service.$$"
    as_root chmod 644 "/etc/systemd/system/${SERVICE_NAME}.service"
    as_root systemctl daemon-reload
    as_root systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
    log "启动服务 $SERVICE_NAME"
    as_root systemctl restart "$SERVICE_NAME"
    sleep 2
    if as_root systemctl is-active --quiet "$SERVICE_NAME"; then
      log "服务已启动"
    else
      log "服务启动失败，最近日志："
      as_root journalctl -u "$SERVICE_NAME" -n 30 --no-pager 2>/dev/null || true
      exit 1
    fi
  fi
fi

log "完成。访问地址：http://<主机地址>:$PORT/"
