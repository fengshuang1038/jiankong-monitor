#!/usr/bin/env bash
# 监控平台「简控」一体化部署脚本
#
#   ./deploy.sh up        构建并启动（默认，首次会自动生成 .env 与数据库口令）
#   ./deploy.sh down      停止并移除容器（保留数据卷）
#   ./deploy.sh restart   重启
#   ./deploy.sh status    查看容器与健康状态
#   ./deploy.sh logs      跟踪平台日志
#   ./deploy.sh init      单独执行 Admin 口令初始化（幂等）
#   ./deploy.sh import    把 exports/ 下的配置导入 Zabbix
#   ./deploy.sh reset     停止并删除数据卷（危险：会清空所有监控数据）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if docker compose version >/dev/null 2>&1; then
  DC=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  DC=(docker-compose)
else
  echo "未检测到 Docker Compose。请先安装 Docker 与 Compose 插件：https://docs.docker.com/engine/install/" >&2
  exit 1
fi

gen_password() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 24 | tr -d '/+=' | cut -c1-20
  else
    head -c 32 /dev/urandom | base64 | tr -d '/+=' | cut -c1-20
  fi
}

ensure_env() {
  if [ -f .env ]; then
    return
  fi
  echo "首次运行：根据 .env.example 生成 .env"
  cp .env.example .env
  local pwd_value
  pwd_value="$(gen_password)"
  # 用 python/perl 都不可靠，这里用 sed 精确替换示例口令
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${pwd_value}|" .env
  echo "已生成随机数据库口令并写入 deploy/.env"
  echo "提示：Zabbix 管理员口令请修改 .env 中的 ZBX_ADMIN_PASSWORD，并同步在 Zabbix 内修改。"
}

platform_port() {
  # shellcheck disable=SC1091
  local port
  port="$(grep -E '^PLATFORM_PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
  echo "${port:-8080}"
}

wait_ready() {
  local port
  port="$(platform_port)"
  printf "等待平台就绪"
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:${port}/api/health" >/dev/null 2>&1; then
      printf " 完成\n"
      return 0
    fi
    printf "."
    sleep 3
  done
  printf "\n平台启动超时，请查看：./deploy.sh logs\n"
  return 1
}

# 统一 Admin 口令：Zabbix 镜像把 Admin 口令固定初始化为 zabbix，
# 且不支持 ZBX_ADMIN_PASSWORD 环境变量，需由 init-admin 任务改密。
run_init_admin() {
  echo "初始化 Zabbix Admin 口令..."
  if "${DC[@]}" --profile tools run --rm --no-deps init-admin; then
    echo "让平台用新口令重新建立会话..."
    "${DC[@]}" restart jiankong >/dev/null 2>&1 || true
    return 0
  fi
  echo "Admin 口令初始化失败（不影响平台启动，但平台可能无法连接 Zabbix）" >&2
  return 1
}

cmd="${1:-up}"
case "$cmd" in
  up)
    ensure_env
    echo "构建并启动（首次拉取镜像可能需要几分钟）..."
    "${DC[@]}" up -d --build
    run_init_admin || true
    wait_ready || exit 1
    port="$(platform_port)"
    echo
    echo "监控平台已启动：http://<本机IP>:${port}"
    echo "Zabbix 数据库初始化需要 1~2 分钟，期间页面顶部可能提示连接失败，稍后刷新即可。"
    echo "如需导入历史配置：./deploy.sh import"
    ;;
  init)
    ensure_env
    run_init_admin
    ;;
  down)
    "${DC[@]}" down
    ;;
  restart)
    # 注意：zabbix-server 每次 stop/start 都会重建网络 sandbox（netns inode 变化），
    # 而 zabbix-agent 用 network_mode:"service:zabbix-server" 与它共享网络命名空间，
    # 只 restart server 会让 agent 留在旧 netns 上 → 自监控断链
    #（Zabbix 报 "Linux: Zabbix agent is not available"，127.0.0.1:10050 connection refused）。
    # 所以这里必须连带重建 agent。
    "${DC[@]}" restart
    "${DC[@]}" up -d --no-deps --force-recreate zabbix-agent
    wait_ready || true
    ;;
  status|ps)
    "${DC[@]}" ps
    ;;
  logs)
    "${DC[@]}" logs -f --tail=200 jiankong
    ;;
  import)
    ensure_env
    "${DC[@]}" --profile tools run --rm importer
    ;;
  reset)
    echo "危险操作：将删除容器与全部监控数据卷。"
    read -r -p "确认输入 yes 继续：" answer
    if [ "$answer" = "yes" ]; then
      "${DC[@]}" down -v
      echo "已清空。重新启动请执行：./deploy.sh up"
    else
      echo "已取消。"
    fi
    ;;
  *)
    echo "未知命令：$cmd" >&2
    echo "可用命令：up | down | restart | status | logs | init | import | reset" >&2
    exit 1
    ;;
esac
