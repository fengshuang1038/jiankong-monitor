# 各环境的变量文件

每个文件对应 `deploy/environments.json` 里的一个环境档。
用法：

```bash
./scripts/deploy.sh deploy --host <主机> --env prod --env-file deploy/envs/prod.env
```

文件里的变量会写入目标机的 `<安装目录>/config/env`（权限 600），
由 `scripts/run.sh` 在启动时加载。

## ⚠️ 必须按环境替换的内容

| 变量 | 说明 | 怎么填 |
| --- | --- | --- |
| `ZABBIX_URL` | Zabbix API 地址 | **必填**。容器网络内用容器名 `http://zabbix-web:8080/api_jsonrpc.php`；裸机用实际 IP |
| `ZABBIX_TOKEN` | API Token | **推荐**填（权限最小）。留空则回落到账号密码 |
| `ZABBIX_USER` / `ZABBIX_PASSWORD` | 账号密码 | Token 为空时才需要 |

其余变量（PORT / TZ / CACHE_TTL 等）在 `environments.json` 的 `env_vars` 里已按环境给好默认值，
只有需要覆盖时才写进本文件。

## 口令安全

- 这些文件**不要提交到版本库**（`.gitignore` 已忽略 `deploy/envs/*.env`）
- 只保留 `*.env.example` 作为模板
- 部署后目标机上的 `config/env` 权限为 600，仅运行用户可读
