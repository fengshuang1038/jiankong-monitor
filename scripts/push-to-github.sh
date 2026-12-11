#!/bin/bash
# 把本仓库推送到 GitHub。
#
# 用法：
#   ./scripts/push-to-github.sh <仓库URL>
# 例：
#   ./scripts/push-to-github.sh https://github.com/<用户名>/jiankong-monitor.git
#   ./scripts/push-to-github.sh git@github.com:<用户名>/jiankong-monitor.git
#
# 前置：GitHub 账号需已配置 SSH key（本机 ~/.ssh/id_ed25519）。
#
# 网络受限环境（无法直连 github.com）可走内网 HTTP CONNECT 代理：
#   export GIT_SSH_COMMAND="ssh -F /dev/null -i ~/.ssh/id_ed25519 \
#     -o ProxyCommand='/bin/bash /tmp/ssh-proxy-github443.sh' \
#     -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
# 代理脚本需固定连 ssh.github.com:443（git 传 %p 会是 22，代理会拒）。

set -e
cd "$(dirname "$0")/.."

REPO_URL="${1:-}"
if [ -z "$REPO_URL" ]; then
  echo "错误：请提供 GitHub 仓库 URL" >&2
  echo "用法：$0 <仓库URL>" >&2
  exit 1
fi

# 避免重复添加
if git remote get-url origin >/dev/null 2>&1; then
  echo "更新 origin → $REPO_URL"
  git remote set-url origin "$REPO_URL"
else
  echo "添加 origin → $REPO_URL"
  git remote add origin "$REPO_URL"
fi

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
echo "推送 $BRANCH 分支..."
git push -u origin "$BRANCH"

echo "完成：仓库已上传到 $REPO_URL"
