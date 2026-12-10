#!/bin/sh
# Zabbix external check：用容器内的 OpenSSH 采集网络设备 CPU / 内存
#
# 用法：net-collect.sh <ip> <port> <proto> <user> <pass> <cmd> <regex>
#   proto  ssh | telnet
#   cmd    要执行的命令（%0A 表示换行；多行命令依次执行）
#   regex  格式 "<行匹配ERE>|<数字提取ERE>"
#           例：CPU Usage[ ]+:[ ]+[0-9]+%|:[ ]*[0-9]+
#           行匹配用于定位输出行；数字提取用于从该行里抠出数值
#           两者都必须用 ERE（grep -E）
#
# 输出：单个数值；失败输出 ZBX_NOTSUPPORTED 并 exit 1

SSH_BASE="-F /dev/null -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
 -o PreferredAuthentications=password -o PubkeyAuthentication=no
 -o NumberOfPasswordPrompts=1 -o LogLevel=ERROR -o ConnectTimeout=15
 -o KexAlgorithms=+diffie-hellman-group14-sha1,diffie-hellman-group-exchange-sha1
 -o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa
 -o Ciphers=+aes128-cbc,3des-cbc,aes128-ctr,aes256-ctr
 -o MACs=+hmac-sha1,hmac-sha2-256"

IP="$1"; PORT="$2"; PROTO="$3"; USER="$4"; PASS="$5"; CMD="$6"; REGEX="$7"

if [ -z "$IP" ] || [ -z "$CMD" ] || [ -z "$REGEX" ]; then
  echo "ZBX_NOTSUPPORTED"; exit 1
fi

# 工具二进制：优先用自建工具目录（容器镜像内），否则回退到系统自带。
# ⚠️ 硬编码 /opt/ssh-tools/bin/* 会让**裸机部署**（源码包安装的 Zabbix）全部失败：
#    那里没有这个目录 → ssh/nc 调用失败 → 返回 ZBX_NOTSUPPORTED，
#    现象是「模板已关联但永远 not enough data」，很难一眼看出原因。
SSH_BIN="${SSH_BIN:-}"
if [ -z "$SSH_BIN" ]; then
  if [ -x /opt/ssh-tools/bin/ssh ]; then SSH_BIN=/opt/ssh-tools/bin/ssh; else SSH_BIN=ssh; fi
fi
NC_BIN="${NC_BIN:-}"
if [ -z "$NC_BIN" ]; then
  if [ -x /opt/ssh-tools/bin/nc ]; then NC_BIN=/opt/ssh-tools/bin/nc; else NC_BIN=nc; fi
fi
# LD_LIBRARY_PATH 只影响自建 ssh 的依赖库；目录不存在时动态链接器会忽略。
export LD_LIBRARY_PATH="${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}/opt/ssh-tools/lib"
ASKPASS=/var/tmp/ask_net_$$.sh

umask 077
printf '#!/bin/sh\nprintf "%%s\\n" "%s"\n' "$PASS" > "$ASKPASS"
chmod 700 "$ASKPASS"
export SSH_ASKPASS="$ASKPASS" SSH_ASKPASS_REQUIRE=force DISPLAY=:0

# %0A → 真实换行（多行命令）
CMD_DECODED=$(printf '%b' "$CMD")

case "$PROTO" in
  ssh)
    OUT=$(timeout 30 "$SSH_BIN" $SSH_BASE "$USER@$IP" "$CMD_DECODED" 2>/dev/null)
    ;;
  telnet)
    OUT=$(printf '%s\n%s\n%s\n' "$USER" "$PASS" "$CMD_DECODED" | \
      timeout 30 "$NC_BIN" "$IP" "$PORT" 2>/dev/null)
    ;;
  *)
    rm -f "$ASKPASS"; echo "ZBX_NOTSUPPORTED"; exit 1 ;;
esac
rm -f "$ASKPASS"

if [ -z "$OUT" ]; then
  echo "ZBX_NOTSUPPORTED"; exit 1
fi

# 行匹配 + 数字提取
LINE_RE=${REGEX%%|*}
NUM_RE=${REGEX#*|}
if [ "$LINE_RE" = "$REGEX" ]; then
  LINE_RE="$REGEX"
  NUM_RE='[0-9]+(\.[0-9]+)?'
fi

LINE=$(printf '%s' "$OUT" | tr -d '\r' | grep -E "$LINE_RE" 2>/dev/null | head -1)
if [ -z "$LINE" ]; then
  echo "ZBX_NOTSUPPORTED"; exit 1
fi

VALUE=$(printf '%s' "$LINE" | grep -oE "$NUM_RE" 2>/dev/null | head -1)
if [ -z "$VALUE" ]; then
  echo "ZBX_NOTSUPPORTED"; exit 1
fi

# 只保留数字部分（可能带小数点）
VALUE=$(printf '%s' "$VALUE" | grep -oE '[0-9]+(\.[0-9]+)?' | head -1)
if [ -z "$VALUE" ]; then
  echo "ZBX_NOTSUPPORTED"; exit 1
fi

echo "$VALUE"
exit 0
