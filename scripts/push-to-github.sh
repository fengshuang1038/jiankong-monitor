#!/bin/bash
# 把本仓库推送到 GitHub。
#
# 用法：
#   ./scripts/push-to-github.sh <仓库URL>
# 例：
#   ./scripts/push-to-github.sh https://github.com/<用户名>/jiankong-monitor.git
#   ./scripts/push-to-github.sh git@github.com:<用户名>/jiankong-monitor.git
#
# 前置：GitHub 账号需已配置 PAT 或 SSH key（此环境当前两者都没有）。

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

echo "推送 master 分支..."
git push -u origin master

echo "完成：仓库已上传到 $REPO_URL"
