#!/bin/sh
# 在部署机上初始化「简控 → Zabbix 参数」的受控运维通道。
#
# 做三件事：
#   1. 生成一对专用 ed25519 密钥（私钥交给平台容器挂载，公钥注册到本机 authorized_keys）
#   2. 把公钥以 `command="..."` 强制命令方式写入 authorized_keys —— 该密钥只能执行
#      deploy/jk-zabbix-ops.sh，无法执行任意命令
#   3. 打印需要写进 deploy/.env 的参数
#
# 幂等：重复执行会复用已有私钥并替换旧的授权条目。

set -eu

DEPLOY_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SSH_DIR="$DEPLOY_DIR/deploy/ssh"
KEY="$SSH_DIR/jiankong_ops"
OPS_SCRIPT="$DEPLOY_DIR/deploy/jk-zabbix-ops.sh"

mkdir -p "$SSH_DIR"
chmod 700 "$SSH_DIR"

if [ ! -f "$KEY" ]; then
  ssh-keygen -t ed25519 -N '' -C 'jiankong-ops' -f "$KEY" >/dev/null
  echo "已生成密钥对：$KEY"
else
  echo "复用已有密钥：$KEY"
fi
chmod 600 "$KEY"
chmod 644 "$KEY.pub" 2>/dev/null || true

chmod 755 "$OPS_SCRIPT"

PUB="$(cat "$KEY.pub")"
AUTH="$HOME/.ssh/authorized_keys"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
touch "$AUTH"

# 去掉旧的同源条目，保持幂等
grep -v 'jiankong-ops' "$AUTH" > "$AUTH.tmp" 2>/dev/null || true
mv "$AUTH.tmp" "$AUTH"

printf 'command="%s",no-agent-forwarding,no-port-forwarding,no-pty %s\n' "$OPS_SCRIPT" "$PUB" >> "$AUTH"
chmod 600 "$AUTH"

echo "已注册受控运维通道（强制命令 → $OPS_SCRIPT）"
echo
echo "请把下面几行追加到 deploy/.env："
echo "  ZBX_OPS_SSH_HOST=$(hostname -I 2>/dev/null | awk '{print $1}')"
echo "  ZBX_OPS_SSH_USER=$(id -un)"
echo "  ZBX_OPS_SSH_PORT=22"
