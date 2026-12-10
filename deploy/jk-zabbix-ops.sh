#!/bin/sh
# 受控运维命令 —— 「简控」平台通过 SSH 调用本脚本执行 Zabbix Server 重启。
#
# 安全设计：
#   本脚本是部署机 ~/.ssh/authorized_keys 里该公钥的强制命令（command="..."），
#   因此无论客户端发来什么，最终执行的都只有下面白名单里的动作。
#   公钥条目同时关闭 agent 转发、端口转发与 pty。
#
# 用法（平台侧）：ssh <user>@<host> restart-zabbix-server

set -eu

DEPLOY_DIR="${JK_DEPLOY_DIR:-$HOME/jiankong-deploy}"
COMPOSE_DIR="$DEPLOY_DIR/deploy"
COMPOSE="docker compose --project-directory $COMPOSE_DIR -f $COMPOSE_DIR/docker-compose.yml"

CMD="${SSH_ORIGINAL_COMMAND:-}"

case "$CMD" in
  "restart-zabbix-server")
    echo "[$(date '+%F %T')] 重启 Zabbix Server …"
    cd "$COMPOSE_DIR"
    # 带上 .env，保证与 compose 启动时使用同一套环境变量
    $COMPOSE --env-file "$COMPOSE_DIR/.env" up -d zabbix-server zabbix-agent
    $COMPOSE --env-file "$COMPOSE_DIR/.env" ps zabbix-server --format 'table {{.Name}}\t{{.Status}}'
    echo "[$(date '+%F %T')] 完成"
    ;;
  "status-zabbix-server")
    cd "$COMPOSE_DIR"
    $COMPOSE --env-file "$COMPOSE_DIR/.env" ps --format 'table {{.Name}}\t{{.Status}}'
    ;;
  *)
    echo "不支持的命令：${CMD:-（空）}" >&2
    echo "可用命令：restart-zabbix-server / status-zabbix-server" >&2
    exit 64
    ;;
esac
