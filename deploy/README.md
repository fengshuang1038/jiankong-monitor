# 一体化部署（Zabbix 核心 + 简控平台）

只保留 Zabbix 的三个核心组件——**数据库、Server、Web/API**——并把它和「简控」平台编排在一起。对外只开一个端口，用户只面对简控界面，Zabbix 退到后端当作采集与告警引擎。

> **官方界面依然可达**：简控是 Zabbix 的**前端优化层**，不是替代品。
> `http://<主机IP>:8080/zabbix` 可直达 Zabbix 官方 Web（默认开放）。

## 📖 部署文档导航

| 场景 | 文档 |
|---|---|
| **本机一键起一套**（含 Zabbix 核心） | 本文 ↓ |
| 打包成产物、部署到多台机器 | [`打包与部署指南.md`](打包与部署指南.md) |
| **接手开发前的排坑清单**（⚠️ 必读） | [`../开发排坑说明.md`](../开发排坑说明.md) |
| 按时间记录的功能实现与运维 | [`部署说明.md`](部署说明.md) |
| 各环境变量文件怎么填 | [`envs/README.md`](envs/README.md) |

**三条部署路线怎么选**：

| 路线 | 适用 | 命令 |
|---|---|---|
| **A. 一体化**（本文） | 新环境、从零起一套完整 Zabbix | `./deploy.sh up` |
| **B. 打包分发** | 同一份产物装到多台机器 | `scripts/package.sh` → `scripts/deploy.sh deploy` |
| **C. 只跑平台** | 已有 Zabbix，只要前端 | `node server.js` → 设置页填地址 |

---

## 架构

```
        浏览器
          │  :8080（唯一对外入口）
          ▼
   ┌──────────────┐        JSON-RPC        ┌─────────────────┐
   │  简控 jiankong │ ───────────────────▶ │ zabbix-web(API) │  仅容器网络内
   │   Node 服务    │                       └────────┬────────┘
   └──────────────┘                                 │ SQL
                                                    ▼
                                          ┌─────────────────┐
                                          │   zabbix-server  │
                                          └────────┬────────┘
                                                   │ SQL
                                                   ▼
                                          ┌─────────────────┐
                                          │    postgres      │  数据卷 pgdata
                                          └─────────────────┘
```

| 组件 | 作用 | 是否对外 |
| --- | --- | --- |
| `jiankong` | 监控平台：总览、设备、告警、添加设备、模板、主题与自定义布局 | **是**，`:8080` |
| `zabbix-web` | 仅提供 `api_jsonrpc.php`，供平台调用 | 否 |
| `zabbix-server` | SNMP / Agent 采集、触发器计算、生成告警 | 否（`10051` 可选，供 Agent 主动上报） |
| `zabbix-agent` | 自监控 Agent，与 server 共享网络命名空间，采集自身状态 | 否（仅 `127.0.0.1:10050`） |
| `postgres` | 配置与历史数据存储 | 否 |

## 前置条件

- Docker 20.10+ 与 Compose v2（`docker compose version` 可用）
- 2 核 4 GB 内存起步；监控 200 台以内设备足够
- 磁盘：配置与 30 天历史约 5~20 GB，视监控项数量而定

## 一条命令启动

```bash
cd zabbix-monitor/deploy
./deploy.sh up
```

脚本会：生成 `.env`（含随机数据库口令）→ 构建平台镜像 → 启动五个容器 → **统一 Zabbix Admin 口令** → 等待平台健康检查通过，最后输出访问地址 `http://<本机IP>:8080`。

首次启动时 Zabbix 会自动创建数据库表，约需 1~2 分钟；期间页面顶部可能提示连接失败，稍后刷新即可。

**关于管理员口令**：Zabbix 官方容器镜像在初始化数据库时会把 Admin 口令固定写死为 `zabbix`，
**不支持** `ZBX_ADMIN_PASSWORD` 环境变量覆盖（已在镜像内全盘检索确认）。
因此 `deploy.sh up` 会自动执行 `init-admin` 任务：先用镜像初始口令登录，再通过
`user.update` 把 Admin 口令改成 `.env` 中 `ZBX_ADMIN_PASSWORD` 指定的值，并回验登录。
该步骤**幂等**，可反复执行（`./deploy.sh init`）。

> Zabbix 6.4+ 修改自己的密码时必须携带当前口令，API 参数名为 **`current_passwd`**
> （不是 `current_password`），改密后当前会话会失效需重新登录。

因此只要在 `.env` 里填好 `ZBX_ADMIN_PASSWORD`，平台与 Zabbix 的凭据就会自动保持一致，
不需要手工同步。生产环境建议再加一层 HTTPS 反向代理。

## 导入已有配置

如果之前用 `tools/export_zabbix.js` 导出过配置包：

```bash
cd zabbix-monitor
node tools/export_zabbix.js          # 需要时重新导出，产物在 exports/
cd deploy
./deploy.sh import                    # 把 exports/raw/*.xml 按序导入
```

导入为**新增/更新**模式（不含 `deleteMissing`），不会删除目标环境已有对象。

导入任务按对象依赖**分阶段**执行，顺序为：

```
模板组 → 主机组 → 模板(含监控项/触发器/图形) → 主机 → 拓扑图 → 图片
```

原因：主机通过 `<templates>` 引用模板，若模板尚未创建就导入主机，
Zabbix 会报 `Template "..." for host "..." does not exist`。
每个阶段用 `rules` 参数限定只处理该阶段的类型，避免跨阶段引用缺失。

> **关键：主机阶段的 rules 必须带 `templateLinkage: { createMissing: true }`。**
> 漏掉这个参数时主机照样导入成功，但**所有主机的模板关联会全部丢失**——
> 表现为设备页「关联模板」一列为空、监控项与触发器不生效、告警状态与导入前完全不同。
> `deploy/import-config.js` 已默认包含该规则。

> **超时**：主机阶段批量导入 70+ 台设备可能超过默认 12 秒，
> `import-config.js` 对导入调用使用 600 秒超时（`call()` 支持 `options.timeout`）。

## Zabbix 8.0 API 参数差异（踩坑备忘）

以下旧写法在 Zabbix 8.0 中**会被静默忽略**（不报错、返回空值），最容易造成误判：

| 场景 | 正确写法 | 失效写法 |
| --- | --- | --- |
| 取主机所属组 | `selectHostGroups` → `hostgroups` | `selectGroups` / `groups` |
| 取主机关联模板 | `selectParentTemplates` | `selectTemplates` |
| 取模板所属组 | `selectTemplateGroups` → `templategroups` | `selectGroups` / `groups` |
| 导出模板 | `options: { templates: [...] }` | `options.templateids` |
| 计数 | `countOutput: true` 返回**纯字符串** | 以为返回对象/数组 |

统计模板的监控项 / 触发器 / 图形数量时，**不要**用全局 `item.get`
（返回的是展开后的有效项，`templateid` 多为 0，计数恒为 0），
要用 `template.get` 的 `selectItems` / `selectTriggers` / `selectGraphs` 子查询。

## 自监控 Agent

部署栈内含一个 `zabbix-agent` 容器，用 `network_mode: "service:zabbix-server"`
与 server **共享网络命名空间**，因此 `127.0.0.1:10050` 自然可达，
`Zabbix server` 这台主机被自动发现并关联系统模板后即可采集自身状态。

验证：

```bash
docker exec jiankong-zabbix-server ss -lntp | grep 10050
# LISTEN 0 4096 *:10050 *:*
```

> 若缺少该容器，自监控主机会持续报 `Linux: Zabbix agent is not available`——
> 根因是**没有任何进程监听 10050**，而不是配置问题。

## 被管主机的 Agent 白名单（业务侧）

本平台部署完成后，业务主机的 `Linux: Zabbix agent is not available` 告警最常见的根因是
**Agent 侧 `Server=` 白名单未包含新的 Zabbix Server 地址**。Agent 收到来自非白名单 IP 的
被动采集请求时会**主动 reset 连接**（表现为 `Connection reset by peer`，而不是超时）。

```bash
# 在被管主机上检查
grep -E '^(Server|ServerActive)=' /etc/zabbix/zabbix_agent2.conf
# 追加新 Server（保留旧地址做过渡），改完重启
systemctl restart zabbix-agent2
```

在 Zabbix Server 主机上可用握手探测快速区分「白名单问题」与「防火墙/未安装」：

```bash
python3 - <<'EOF'
import socket
s = socket.create_connection(("被管主机IP", 10050), timeout=5)
s.sendall(b"ZBXD\x01")
try:
    print("响应:", s.recv(13))
except Exception as e:
    print("失败:", e)   # reset => 白名单；timeout => 未安装/防火墙
EOF
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `./deploy.sh up` | 启动（默认） |
| `./deploy.sh down` | 停止并移除容器，保留数据卷 |
| `./deploy.sh restart` | 重启 |
| `./deploy.sh status` | 查看容器与健康状态 |
| `./deploy.sh logs` | 查看平台日志 |
| `./deploy.sh init` | 统一 Admin 口令（幂等，可单独执行） |
| `./deploy.sh import` | 导入 `exports/` 下的配置 |
| `./deploy.sh reset` | 停止并删除数据卷（危险，需输入 yes） |

## 需要 Zabbix 原生界面时

个别操作（用户与角色、媒介类型、告警脚本调试）仍需原生界面，可临时暴露：

```bash
docker compose -f docker-compose.yml -f docker-compose.admin.yml up -d
# 访问 http://<本机IP>:8081 ，用完执行：
docker compose -f docker-compose.yml -f docker-compose.admin.yml stop zabbix-web
docker compose up -d zabbix-web
```

## 配置项（deploy/.env）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | 首次运行随机生成 | 数据库口令，也可用于 `deploy.sh reset` 前的记录 |
| `PLATFORM_PORT` | `8080` | 平台对外端口 |
| `ZBX_TRAPPER_PORT` | `10051` | Agent 主动上报端口；不用 Agent 可关闭映射 |
| `ZBX_ADMIN_USER` / `ZBX_ADMIN_PASSWORD` | `Admin` / `zabbix` | 平台调用 API 所用账号 |
| `ZBX_API_TOKEN` | 空 | 填写后优先用 Token 认证（需在 Zabbix 内创建） |
| `ZBX_SERVER_NAME` | `简控监控平台` | Zabbix 内显示名 |
| `TZ` | `Asia/Shanghai` | 时区，影响图表时间轴 |
| `ZBX_CACHESIZE` | `128M` | Server 缓存；200 台以上建议 256M~512M |

改完 `.env` 后执行 `./deploy.sh up`（或 `docker compose up -d`）生效。容器模式下配置以环境变量为准，平台「设置」页保存的值会被环境变量覆盖。

## 数据备份与迁移

```bash
# 备份数据库
docker exec jiankong-db pg_dump -U zabbix zabbix | gzip > zabbix-$(date +%F).sql.gz

# 恢复（先停平台与 server，清空后导入）
docker compose stop jiankong zabbix-server
gunzip -c zabbix-2026-12-04.sql.gz | docker exec -i jiankong-db psql -U zabbix -d zabbix
docker compose start zabbix-server jiankong
```

只迁移配置（不含历史）时用 `tools/export_zabbix.js` + `./deploy.sh import` 更轻量。

## 排错

| 现象 | 处理 |
| --- | --- |
| `deploy.sh up` 报未设置 `POSTGRES_PASSWORD` | 删除 `deploy/.env` 重新运行，或手动补上该变量 |
| 页面顶部提示连接 Zabbix 失败 | Zabbix 首次初始化未完成，等 1~2 分钟刷新；仍失败看 `docker compose logs zabbix-server` |
| 平台显示 `Not authorized` | `.env` 中账号口令错误，改完 `docker compose up -d jiankong` |
| 导入配置返回 413 | 确认 `deploy/nginx-large-body.conf` 已挂载，或改用分批文件逐个导入 |
| 端口 8080 被占用 | 改 `.env` 的 `PLATFORM_PORT` 后重新 `up` |
| Zabbix Server 内存告警 | 提高 `ZBX_CACHESIZE`，或降低监控项采集频率 |
| 自监控主机报 `agent is not available` | 检查 `docker exec jiankong-zabbix-server ss -lntp \| grep 10050` 是否有监听 |
| 被管主机报 `agent is not available`，10050 端口能连上但被 reset | 被管主机 Agent 的 `Server=` 未包含本 Server IP，按上文追加后重启 Agent |
| 被管主机 10050 端口连接超时 | Agent 未安装/未启动，或防火墙拦截；先确认进程与本机 `zabbix_agent2 -t agent.ping` |
| 导入后设备页「关联模板」为空 | 导入时缺少 `templateLinkage:{createMissing:true}`，用 `deploy/import-config.js` 重导 |
| 导入接口报 413 | 反向代理 `client_max_body_size` 需同步调大（模板导入 16 MB、设备导入 4 MB） |
