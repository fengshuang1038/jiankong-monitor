#!/usr/bin/env bash
# 简控监控平台 —— 可分发产物打包脚本
#
#   ./scripts/package.sh [输出目录]
#
# 产物：dist/jiankong-monitor-<版本>-<平台>.tar.gz + .sha256 + .manifest.json
#
# 【为什么产物是架构无关的】
# 本项目**零第三方依赖**（只用 Node.js 内置模块），不需要编译，
# 所以同一份 tar.gz 能在 x86_64 / arm64 / ppc64le 等任意架构上直接运行。
# 产物名里的「平台」只标识**打包时的操作系统**（tar/gzip 格式差异），
# 不代表只能在该系统上运行。
#
# 【产物内容】
#   server.js / lib/ / public/     —— 应用本体
#   package.json                   —— 版本与 engines 声明
#   config/local.json              —— 运行期配置（口令等，默认不进产物）
#   scripts/                       —— 启动/健康检查/安装辅助脚本
#   deploy/systemd/                —— systemd unit 模板
#   deploy/env.example             —— 环境变量样例
#   VERSION / MANIFEST.json        —— 版本与清单（校验与追溯用）
#
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

OUT_DIR="${1:-$PROJECT_DIR/dist}"
APP_NAME="jiankong-monitor"

# ---------- 读取版本 ----------
VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo "0.0.0")"
# 有 git 时把短 commit 带进版本号，便于追溯产物对应哪次提交
if command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1; then
  GIT_SHORT="$(git rev-parse --short HEAD 2>/dev/null || true)"
  [ -n "$GIT_SHORT" ] && VERSION="${VERSION}+${GIT_SHORT}"
fi

# ---------- 平台标识 ----------
# 只用于产物命名；因为零依赖，产物本身跨架构通用
detect_platform() {
  local os arch
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$os" in
    linux) os="linux" ;;
    darwin) os="darwin" ;;
    freebsd) os="freebsd" ;;
    cygwin|msys) os="windows" ;;
    *) os="$(echo "$os" | tr -cd 'a-z0-9')" ;;
  esac
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch="x86_64" ;;
    aarch64|arm64) arch="arm64" ;;
    armv7l|armv7) arch="armv7" ;;
    i386|i686) arch="i386" ;;
    ppc64le) arch="ppc64le" ;;
    s390x) arch="s390x" ;;
    *) arch="$(echo "$arch" | tr -cd 'a-z0-9_-')" ;;
  esac
  echo "${os}-${arch}"
}

PLATFORM="$(detect_platform)"

# ---------- 打包 ----------
# 用显式清单而不是整目录复制，避免把 node_modules / 本地数据 / 版本库带进去。
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/jk-pkg.XXXXXX")"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

PKG_DIR="$STAGE/$APP_NAME"
mkdir -p "$PKG_DIR"

echo "==> 打包 $APP_NAME $VERSION ($PLATFORM)"

# 应用本体
cp -R server.js package.json "$PKG_DIR/"
cp -R lib "$PKG_DIR/lib"
cp -R public "$PKG_DIR/public"

# 运行期配置目录：只带 local.example.json，不带真实口令
mkdir -p "$PKG_DIR/config"
if [ -f config/local.example.json ]; then
  cp config/local.example.json "$PKG_DIR/config/"
elif [ -f config/local.json ]; then
  # 没有样例时，生成一份脱敏的（口令置空）
  node -e '
    const fs=require("fs");
    const c=JSON.parse(fs.readFileSync("config/local.json","utf8"));
    if (c.password) c.password="";
    if (c.token) c.token="";
    fs.writeFileSync(process.argv[1], JSON.stringify(c,null,2)+"\n");
  ' "$PKG_DIR/config/local.example.json"
fi

# 脚本与部署模板
mkdir -p "$PKG_DIR/scripts" "$PKG_DIR/deploy/systemd"
for f in scripts/run.sh scripts/healthcheck.sh scripts/install.sh scripts/rollback.sh; do
  [ -f "$f" ] && cp "$f" "$PKG_DIR/$f"
done
for f in deploy/systemd/*.service deploy/systemd/*.env.example; do
  [ -f "$f" ] && cp "$f" "$PKG_DIR/$f"
done
# 环境矩阵与前置检查器 —— 目标机上也要能跑（离线安装场景）
for f in deploy/environments.json deploy/env-matrix.js deploy/preflight.js deploy/preflight.sh; do
  [ -f "$f" ] && cp "$f" "$PKG_DIR/$f"
done
# 容器化部署用的 compose（只跑平台自身，Zabbix 在别处时用）
[ -f deploy/docker-compose.standalone.yml ] && cp deploy/docker-compose.standalone.yml "$PKG_DIR/deploy/"
# 各环境的变量样例（只带 .example，不带真实口令）
mkdir -p "$PKG_DIR/deploy/envs"
for f in deploy/envs/*.example deploy/envs/README.md; do
  [ -f "$f" ] && cp "$f" "$PKG_DIR/deploy/envs/"
done

# 脚本可执行位 —— tar 会记录权限位，缺了的话目标机上 ./scripts/x.sh 会报 Permission denied
chmod 755 "$PKG_DIR"/scripts/*.sh 2>/dev/null || true

# Shell 脚本统一转成 LF 行尾 —— Windows 上 checkout 出来的是 CRLF，
# 目标机直接执行会报 `$'\r': 未找到命令` / `set: -: 无效的选项`，安装脚本直接失败。
# （仓库已用 .gitattributes 固定 eol=lf，这里是打包侧的第二道保险）
for f in "$PKG_DIR"/scripts/*.sh "$PKG_DIR"/deploy/preflight.sh; do
  [ -f "$f" ] || continue
  if grep -qU $'\r' "$f" 2>/dev/null; then
    sed -i 's/\r$//' "$f"
  fi
done

# 版本与清单
printf '%s\n' "$VERSION" > "$PKG_DIR/VERSION"

# 计算清单（路径 + 大小 + sha256），用于部署后逐文件校验
node -e '
const fs=require("fs"), path=require("path"), crypto=require("crypto");
const root=process.argv[1];
// MANIFEST 本身与 config/ 不进清单：
//   - MANIFEST.json 是清单自身，算进去会自指
//   - config/ 在安装时会被移到安装目录根（跨版本保留），不在 app/ 里
const skip=new Set(["MANIFEST.json","config/local.example.json"]);
const files=[];
(function walk(dir){
  for (const name of fs.readdirSync(dir).sort()) {
    const full=path.join(dir,name);
    const st=fs.statSync(full);
    if (st.isDirectory()) walk(full);
    else {
      const rel=path.relative(root,full).split(path.sep).join("/");
      if (skip.has(rel)) continue;
      const buf=fs.readFileSync(full);
      files.push({path:rel,size:st.size,sha256:crypto.createHash("sha256").update(buf).digest("hex")});
    }
  }
})(root);
const manifest={
  app:"jiankong-monitor",
  version:fs.readFileSync(path.join(root,"VERSION"),"utf8").trim(),
  platform:process.argv[2],
  node:"'"$(node -v 2>/dev/null || echo unknown)"'",
  // 用固定值而非当前时间 —— 否则同一份源码两次打包字节不同，无法做可重复构建校验。
  // 真实构建时间由外层 tar 的 mtime 归一化处理，追溯用版本号里的 git commit。
  packagedAt:"1970-01-01T00:00:00.000Z",
  fileCount:files.length,
  totalBytes:files.reduce((n,f)=>n+f.size,0),
  files
};
fs.writeFileSync(path.join(root,"MANIFEST.json"), JSON.stringify(manifest,null,2)+"\n");
console.log("    文件 "+manifest.fileCount+" 个，共 "+Math.round(manifest.totalBytes/1024)+" KB");
' "$PKG_DIR" "$PLATFORM"

# ---------- 生成产物 ----------
mkdir -p "$OUT_DIR"
TARBALL="$OUT_DIR/${APP_NAME}-${VERSION}-${PLATFORM}.tar.gz"

# --sort=name + --owner/--group 归一化，避免不同机器上的属主/顺序差异导致校验和不一致。
#
# ⚠️ **不要用 --mtime**：
# tar 设置归档内文件的时间戳时需要修改目标文件的 mtime，
# 对**非 root 用户**会报「无法 utime: 不允许的操作」并以非 0 退出 ——
# 打包脚本往往由普通用户运行，加上这个参数会直接让打包失败。
# 可重复构建改由「文件内容固定（MANIFEST 里的 packagedAt 固定）+ 排序固定」保证。
# 把暂存区所有文件/目录的 mtime 归一化 —— tar 头会记录 mtime，
# 不归一化则两次打包字节不同。**只改暂存副本**，不碰用户源码的 mtime。
# 用 touch 而不是 tar --mtime：后者会在解压时要求修改文件时间戳，
# 非 root 用户会报「无法 utime: 不允许的操作」导致解压失败。
find "$PKG_DIR" -exec touch -h -t 202001010000.00 {} + 2>/dev/null || true

# gzip -n：不把原始文件名与时间戳写进 gzip 头，否则两次打包字节不同
tar --sort=name \
    --owner=0 --group=0 --numeric-owner \
    --exclude='.DS_Store' \
    --exclude='*.swp' \
    -C "$STAGE" -cf - "$APP_NAME" | gzip -n -9 > "$TARBALL"

# 校验和
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$OUT_DIR" && sha256sum "$(basename "$TARBALL")" > "$(basename "$TARBALL").sha256" )
elif command -v shasum >/dev/null 2>&1; then
  ( cd "$OUT_DIR" && shasum -a 256 "$(basename "$TARBALL")" > "$(basename "$TARBALL").sha256" )
else
  echo "警告：未找到 sha256sum/shasum，未生成校验和文件" >&2
fi

SIZE="$(du -h "$TARBALL" | cut -f1)"
echo "==> 产物：$TARBALL ($SIZE)"
[ -f "$TARBALL.sha256" ] && echo "==> 校验和：$TARBALL.sha256"
echo "==> 目标主机上用以下命令部署："
# --touch：解压时不还原文件时间戳 —— 普通用户对自己不拥有的文件做 utime 会失败，
# GNU tar 会报「无法 utime: 不允许的操作」并以非 0 退出。
# BSD tar（macOS）不支持 --touch，用 tar 的通用行为兜底。
echo "    tar -xzf $(basename "$TARBALL") && cd $APP_NAME && ./scripts/install.sh"
echo "    （若 tar 报「无法 utime」，加 --touch：tar --touch -xzf ...）"
