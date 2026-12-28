#!/bin/sh
# OpenSSH SSH_ASKPASS 回调：从环境变量读取口令，避免写临时口令文件。
printf '%s\n' "$JK_SSH_PASS"
