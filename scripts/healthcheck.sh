#!/bin/sh
# 简控监控平台 —— 健康检查（产物内）
#
#   ./scripts/healthcheck.sh [地址]
#
# 退出码：0 健康 / 1 不健康
#
# 环境变量：
#   HEALTHCHECK_URL          探测地址（默认 http://127.0.0.1:$PORT/api/health）
#   HEALTHCHECK_TIMEOUT      单次请求超时秒数（默认 10）
#   HEALTHCHECK_WAIT         等待服务就绪的最长秒数（默认 0 = 不等待）
#                            ⚠️ systemd 的 ExecStartPost 必须设这个值 ——
#                            服务刚启动时端口还没监听，立即探测必然失败，
#                            会让 systemd 判定「启动失败」并杀掉主进程。
#
set -u

ADDR="${1:-${HEALTHCHECK_URL:-http://127.0.0.1:${PORT:-8080}/api/health}}"
TIMEOUT="${HEALTHCHECK_TIMEOUT:-10}"
WAIT="${HEALTHCHECK_WAIT:-0}"

# 单次探测：curl 优先，没有则用 Node 的 fetch
probe() {
  if command -v curl >/dev/null 2>&1; then
    code="$(curl -fsS -o /dev/null -w '%{http_code}' --max-time "$TIMEOUT" "$ADDR" 2>/dev/null || echo 000)"
    [ "$code" = "200" ]
  else
    node -e '
      const url = process.argv[1];
      const ctl = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(10000) : undefined;
      fetch(url, { signal: ctl })
        .then(r => process.exit(r.ok ? 0 : 1))
        .catch(() => process.exit(1));
    ' "$ADDR"
  fi
}

if [ "$WAIT" -gt 0 ] 2>/dev/null; then
  elapsed=0
  while [ "$elapsed" -lt "$WAIT" ]; do
    if probe; then
      exit 0
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  echo "健康检查失败：等待 ${WAIT}s 后 $ADDR 仍无响应" >&2
  exit 1
fi

probe
