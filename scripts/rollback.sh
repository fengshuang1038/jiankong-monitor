#!/bin/sh
# 简控监控平台 —— 版本回滚（产物内）
#
#   ./scripts/rollback.sh [安装目录]
#
# 原理：
#   安装目录采用版本化发布布局
#     app/        当前生效版本（服务从这里启动）
#     releases/   历史版本
#   回滚 = 把 releases/ 里的上一版复制回 app/。
#   config/ data/ logs/ 跨版本保留，回滚不影响配置与数据。
#
# 退出码：0 成功 / 1 失败
set -eu

INSTALL_DIR="${1:-${INSTALL_DIR:-/opt/jiankong-monitor}}"
SERVICE_NAME="${SERVICE_NAME:-jiankong-monitor}"
ENABLE_SERVICE="${ENABLE_SERVICE:-1}"

log() { echo "[rollback] $*"; }
fail() { echo "[rollback] 错误：$*" >&2; exit 1; }

[ -d "$INSTALL_DIR/releases" ] || fail "没有历史版本目录：$INSTALL_DIR/releases（首次部署后才有）"

CUR="$(cat "$INSTALL_DIR/VERSION" 2>/dev/null || cat "$INSTALL_DIR/app/VERSION" 2>/dev/null || echo '')"
[ -n "$CUR" ] || fail "读不到当前版本号"

# 排除当前版本，取版本号最大的其它版本作为回滚目标
# 用双引号让 $CUR 在本 shell 里展开（单引号会导致 grep 拿到字面量）
PREV="$(ls -1 "$INSTALL_DIR/releases" 2>/dev/null | while IFS= read -r v; do
  [ "$v" != "$CUR" ] && echo "$v"
done | sort -V | tail -1)"

[ -n "$PREV" ] || fail "没有可回滚的历史版本（当前 $CUR）"
log "当前版本: $CUR"
log "回滚到:   $PREV"

SRC="$INSTALL_DIR/releases/$PREV"
[ -d "$SRC" ] || fail "历史版本目录不存在：$SRC"

# 判断服务是否真的由 systemd 托管：
#   - unit 文件存在 → 是
#   - unit 文件不存在 → 否（普通用户模式 / --no-systemd）
HAS_UNIT=0
if command -v systemctl >/dev/null 2>&1; then
  if [ -f "/etc/systemd/system/${SERVICE_NAME}.service" ] \
     || systemctl list-unit-files "${SERVICE_NAME}.service" >/dev/null 2>&1; then
    HAS_UNIT=1
  fi
fi
[ "$HAS_UNIT" = "1" ] && log "使用 systemd 单元 ${SERVICE_NAME}.service"

# 停服务（避免正在运行的进程持有被替换的文件）
if [ "$HAS_UNIT" = "1" ]; then
  log "停止服务 $SERVICE_NAME"
  systemctl stop "$SERVICE_NAME" 2>/dev/null || true
else
  log "未检测到 systemd 单元，跳过停服（若用 nohup 运行请自行停止进程）"
fi

# 切换：先移走旧版本，再拷回历史版本
# ⚠️ 必须先 rm -rf app 再 cp -R —— 直接 cp -R 到已存在目录会产生 app/releases/... 嵌套
log "切换应用目录"
rm -rf "$INSTALL_DIR/app.previous"
[ -d "$INSTALL_DIR/app" ] && mv "$INSTALL_DIR/app" "$INSTALL_DIR/app.previous"
rm -rf "$INSTALL_DIR/app"
cp -R "$SRC" "$INSTALL_DIR/app"
cp "$SRC/VERSION" "$INSTALL_DIR/VERSION" 2>/dev/null || true

# 恢复启动
if [ "$HAS_UNIT" = "1" ]; then
  log "启动服务 $SERVICE_NAME"
  systemctl start "$SERVICE_NAME" 2>/dev/null || true
  sleep 3
  if systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    log "服务已启动"
  else
    log "服务启动失败，最近日志："
    journalctl -u "$SERVICE_NAME" -n 30 --no-pager 2>/dev/null || true
    log "可用 app.previous 手动恢复"
    exit 1
  fi
else
  log "未注册 systemd，请自行启动服务（nohup ./scripts/run.sh &）"
fi

log "回滚完成，当前版本: $(cat "$INSTALL_DIR/VERSION" 2>/dev/null || echo '?')"
