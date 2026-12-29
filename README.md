# 简控 · Zabbix 前端优化与简化层

把 Zabbix 采集到的主机、网络设备和服务器数据，收敛成一个简洁易读的统一视图。

**定位**：本项目是 Zabbix 的**前端优化与简化层**，不是 Zabbix 的替代品，也不对 Zabbix 服务端做任何改造。

- 采集、触发器、告警动作、模板、宏 —— 全部仍由 Zabbix 负责，本项目只读不写（参数管理功能除外，那是经由 Zabbix API 走官方接口）。
- **Zabbix 官方界面随时可达**：设置页提供 `/zabbix` 入口，一键跳转到官方 Web；本项目只是多了一种更省事的看法。
- 连接方式很宽松：**只要与 Zabbix 互通就能连上** —— 填服务器地址即可，接口路径自动探测；探测不到也允许先保存，不会因为网络一时不通就卡住流程。

## 📖 文档导航

| 你想做的事 | 看这里 |
|---|---|
| **第一次部署**（3 分钟） | [快速启动](#快速启动) ↓ |
| 完整功能清单 | [功能](#功能) ↓ |
| Docker Compose 一体化部署 | [`deploy/README.md`](deploy/README.md) |
| 标准打包 / 部署流程 / 参数矩阵 | [`deploy/打包与部署指南.md`](deploy/打包与部署指南.md) |
| **接手开发前的排坑清单**（⚠️ 必读） | [`开发排坑说明.md`](开发排坑说明.md) |
| 按时间记录的功能实现与运维 | [`deploy/部署说明.md`](deploy/部署说明.md) |
| 各环境变量文件怎么填 | [`deploy/envs/README.md`](deploy/envs/README.md) |

---

## 功能

<details>
<summary><b>点击展开完整功能清单</b>（很长，建议按需查阅）</summary>


- **总览**：设备总数、在线率、活跃告警、严重告警，设备类型与告警级别分布，最近告警。点击 KPI 卡片或分布条可直接跳转到设备 / 告警页，并自动带上对应筛选条件（如「在线设备」「严重及以上」「网络设备」）。
- **自定义布局**：总览页点「自定义布局」进入编辑模式，可添加时钟、指定设备状态、指定设备告警、指定监控项数值等模块；**按住模块标题栏的 `⋮⋮` 手柄拖动**即可调整位置（悬停目标高亮，拖动中滚动页面模块仍跟手），也可从调色板添加 / 移除模块、配置设备与监控项。布局保存在浏览器本地；**「撤销上一步」可逐步回退所有调整**（最多 30 步），也可恢复默认布局且仍可撤销。
  - **模块宽高可调**：编辑模式下拖动卡片**右下角 `⤡` 手柄**，横拖改列数（3–12 列）、竖拖改高度（120–1600px）；也可在模块配置里直接输入。尺寸变更与其他布局操作一样可撤销。
  - **主机监控模块**：调色板新增「＋ 主机监控」，可绑定**指定一台设备**，持续展示它的 **CPU 使用率 / 内存使用率 / 硬盘使用率 / 进程数**四项资源指标（含数据来源与更新时间）。添加后在模块标题栏选设备即可。对**带外（IPMI）采集**的设备，模块会自动改用**硬件传感器面板**（温度、功耗、电源/内存/磁盘在位状态）并注明「带外采集看不到操作系统」。
  - **最近告警框可自定义大小**：编辑模式下拖动卡片**右下角 `⤡` 手柄**调整宽高，或在模块配置里选择**显示条数**（5 / 10 / 20 / 50 / 100）、直接输入列数与高度；超出部分在框内滚动。尺寸变更与其他布局操作一样可撤销。
- **界面主题**：顶栏「主题」或设置页「界面主题」中选择关键色（科技蓝、翡翠绿、典雅紫、活力橙、稳重红、深空灰），即时生效并本地保存。
- **侧边栏可收起**：顶栏左侧按钮把侧边栏收起为 60px 图标栏（图标 / 文本 / 告警数连续过渡，不跳变），展开 / 收起状态记在浏览器本地；窄屏下自动只显示图标。
- **设备**：按类型 / 状态 / 名称 / IP 筛选，展示采集方式、所属分组与告警数量。支持表格多选后**批量删除设备**（二次确认）。
  - **资源使用率列**：每台设备直接展示 **CPU 使用率 / 内存使用率 / 硬盘使用率 / 进程数**，带进度条与三档配色（<75% 正常、≥75% 警告、≥90% 危险）；该设备没有对应采集项或数据超过 10 分钟未更新时分别显示「—」和「陈旧」，鼠标悬停可看数据来源（Zabbix 监控项 key）。
  - **带外监控列**：通过 **IPMI / BMC 带外接口**采集的设备（如超融合服务器）看不到操作系统，**拿不到** CPU/内存/硬盘使用率与进程数。这一列专门展示它们**真正拿得到**的硬件传感器：CPU 核心温度、CPU 功耗、机箱进出风温度、磁盘最高温度、电源 / 内存条 / 磁盘在位状态。
  - **点击设备名称 → 设备详情**：设备列表里的**设备名称是可点击的**，点开即弹出该设备的「一页详情」，展示 Zabbix 里**真实采集到的**参数：
    - **概要**：状态、类型、地址（IP:端口）、采集方式（SNMP 版本）、分组、关联模板、型号、序列号、系统版本、运行时间、系统负载，以及接口总数 / 正常数 / 断开数、总吞吐、最高温度。
    - **参数来源标注**：部分设备的 CPU / 内存是走 **SSH / Telnet 命令行**采集的（设备侧不提供对应 SNMP MIB），此时概要里单列一行「参数来源」标明通道，资源占用率区也给出说明，避免把「采集方式 SNMP」误解成 CPU/内存来自 SNMP。只有命令行采集的设备才显示，**其它设备展示不变**。
    - **资源占用率**：CPU / 内存 / 硬盘使用率（带进度条与三档配色）、进程数，悬停可看数据来源的监控项 key；带外设备会注明「看不到操作系统」。
    - **温度 / 功率 / 电压 / 风扇**：SNMP 传感器（`sensor.temp.value` / `system.temp`）与带外 IPMI 传感器（`ipmi.value`）的实测值，按类型分组、带更新时间。
    - **网络接口**：逐口列出**状态（正常 / 断开）**、**入向 / 出向吞吐率**（自动换算 Kbps / Mbps / Gbps，带**带宽占比条**）、**链路速率**、**双工模式**（设备未上报时标「未知」）、错包与丢包数、接口类型与**备注**（取自设备 `ifAlias`）；支持按「全部 / 正常 / 断开 / 有错包」筛选、按名称或备注**实时搜索**，接口多时可「显示全部」；点某行「曲线」展开该接口近 **1 小时 / 6 小时 / 24 小时 / 7 天 / 30 天**的入向 / 出向流量曲线（渐变面积图）。
    - **存储分区**：各分区使用率、已用 / 总量 / 可用空间。
    - **当前告警**：该设备当前未恢复的问题（等级、内容、发生时间、是否已确认）。
    弹窗右上角可「刷新」重新拉取（`force=1` 跳缓存）。没有对应采集项时给出明确说明而不是空白。
    - **CLI 终端登录**：详情右上角「CLI 登录」打开交互式终端（SSH / Telnet 可选），直接在页面登录设备执行命令。黑窗口**点击即可输入**，支持 **Tab 补全**（协议命令 + 历史命令）、**↑↓ 历史**、**Ctrl+C 中断**、选中复制 / Ctrl+V 粘贴（多行逐条发送）、按协议区分的**常用命令按钮**（如 `display cpu` / `show cpu-utilization`）、`--More--` 分页时自动暂停输出、按**空格**继续；关闭窗口即断开，会话空闲 30 分钟自动断开，最多 10 个并发会话。地址 / 端口 / 用户名默认取 Zabbix 主机宏，**口令框留空即用宏凭据**，也可临时手填；**填写的口令不保存**（每次打开清空，只存在当次会话内存里，见「说明与限制」）。
- **分组**：作为「设备」页的子功能——顶部提供**分组筛选芯片**（「全部设备」+ 各分组及设备数），点击分组即筛选显示该分组下的设备；分组的新建 / 重命名 / 删除在「管理分组」弹窗中完成。仅显示**有设备的分组**（空分组自动隐藏）。系统内置组（如 `Zabbix servers`、`Discovered hosts`）标记为只读。**分组芯片可按住拖动调整先后顺序**（「全部设备」固定最前，不参与排序），顺序保存在浏览器本地，拖动中标签始终跟随鼠标。
- **弹窗交互**：所有弹窗内滚动滚轮不会带动背后页面（滚到弹窗内容底部继续滚、按 `PageDown` 等都不会把背景页面滚走），关闭弹窗后页面恢复滚动。
- **告警**：按级别（含「严重及以上」）、主机、关键字、时间范围、确认状态组合筛选；支持单条或批量修改告警等级、一键确认。**可按级别 / 时间 / 主机 / 名称 / 确认状态排序，并切换升序降序**。告警级别图标（彩色徽章 + 符号）醒目放大；每条告警在标题后**同一水平线内联显示时间轴**（发生 → 确认 → 消除/持续中，时间精确到 `年/月/日 时:分:秒`），总览「最近告警」模块同样显示。告警名称自动翻译成中文，鼠标悬停可查看 Zabbix 原文。
- **告警导出**：告警页两个入口 ——「导出告警」按**当前筛选与排序**直接导出（勾选了告警则只导所选）；「筛选导出」打开面板，可按**主机（多选）、告警等级（多选）、发生时间（预设或自定义起止）、确认状态、问题状态（持续中/已恢复）、关键字**自由组合，并可选择「当前告警」或「历史告警（含已恢复）」两种数据范围，导出前可「预览条数」查看分布。列为：告警主机、地址、连接方式、告警内容、告警等级、告警原文、发生时间、确认状态、确认人、确认时间、恢复时间、问题状态、设备状态、设备类型、所属分组、端口、事件ID。地址与连接方式靠 `hostId` 关联主机列表取得，带 UTF-8 BOM，Excel 直接打开不乱码。
- **添加 / 编辑设备**：在界面填写名称、IP、采集方式（SNMP v1/v2c/v3 或 Zabbix Agent）、主机组与模板（**支持多选**），直接调用 Zabbix API 创建主机。设备列表每行「编辑」可变更显示名称、IP / 端口、主机组、关联模板、设备类型与备注；主机名作为唯一标识不可修改。**编辑弹窗会对走命令行采集的设备标注参数来源（SSH / Telnet），说明「采集方式 SNMP」只是接口通道、CPU/内存另走命令行通道**，避免误改。
  - **SNMP 优先探测**：新增设备弹窗可点「检测 SNMP 采集」，用平台所在机的 `snmpget` 实测 sysName / sysDescr / 接口数 / 运行时间；不通时给出原因与**「改用 CLI 登录采集」**按钮。
  - **CLI 登录采集**：勾选（或探测失败后一键切换）「CLI 登录采集」，填协议（SSH / Telnet）、端口、用户名、口令，创建设备时会把 `{$CLI.HOST}` `{$CLI.PORT}` `{$CLI.USER}` `{$CLI.PASS}` `{$CLI.PROTO}` 写入 Zabbix 主机宏并自动关联对应 CLI 采集模板，之后在设备详情「CLI 登录」可直接用宏凭据测试连接。
- **地址显示（对外实际地址）**：Zabbix 装在容器里时，会出现两类「内部值」—— Zabbix Web 的 API 地址是容器名（外部拿不到）、Zabbix 自监控主机的 Agent 接口是 `127.0.0.1`（Agent 与 Server 共享网络命名空间，外部连不上）。平台**不改 Zabbix 的真实配置**（改了自监控会断），只做展示层映射：
  - 设备列表与详情里，回环地址显示成**平台实际地址**（如 `171.12.200.244`），**鼠标悬停或详情副标题**仍可看到 Zabbix 里的真实接口值（如 `127.0.0.1:10050`）；
  - 编辑弹窗回填与**设备 CSV 导出**始终用真实值 —— 导出是要再导入回 Zabbix 的，写成对外地址会写坏配置；
  - 设置页的「API 地址」显示**对外可用地址**（经平台的 `/zabbix/` 反向代理），复制出去即可调用；平台自身调用仍走容器内快速通道。
- **设备导入 / 导出**：导出为 CSV（主机名、显示名、IP、类型、采集方式、端口、主机组、关联模板、描述、SNMP 版本、团体名），可编辑后再导回；导入弹窗提供**标准 CSV 模板下载**（含表头与两条示例）；表头支持中英文别名匹配，导入时主机组不存在会自动创建，模板缺失只告警不中断，单行失败不影响整批。
- **模板管理**：独立「模板」页，列出全部模板及其模板组、关联主机数、监控项 / 触发器 / 图形数量，支持搜索、分类、**导入 / 导出模板 XML**、以及把模板**关联 / 解除关联**到已有设备。模板名称自动中文化（如 `Linux by Zabbix agent` → `Linux 服务器（Zabbix Agent）`），悬停可看原文。
- **设置**：配置 Zabbix API 地址、Token 或账号密码；未配置时自动进入演示模式。**「API 地址（对外可用）」显示的是复制出去就能直接用的地址**（Zabbix 装在容器里时，平台会通过自身的 `/zabbix/` 反向代理暴露一个对外入口，如 `http://<平台地址>:8080/zabbix/api_jsonrpc.php`）；下方另有一栏**只读的「内部通道地址」**，展示平台自己调用 Zabbix 用的容器内地址（外部访问不到，也不需要改）。另提供**连接状态卡片**（运行模式、Zabbix 版本、纳管设备 / 告警数、认证方式、缓存时间）、**测试连接**、**清除数据缓存**、**恢复默认布局 / 导出设备 / 管理模板 / 重新加载数据**快捷入口，以及接入排障说明。
- **Zabbix 参数**（设置页内新增面板，无需登录 Zabbix 原生界面即可调参）：四个分区——
  - **采集间隔**：按「监控项分类」（ICMP 探测 / SNMP 采集 / Agent 采集 / 其它简单检查 / 依赖项 / 其它类型）×「调整范围」（模板 / 主机组 / 指定设备）批量改 `item.delay`，支持**先预览影响范围**（影响多少项、当前分布）再应用。模板模式改的是模板主项（对所有继承主机生效），主机模式只影响所选设备。
  - **采集超时**：同样按分类 × 作用域批量设 `item.timeout`（1s–30s），并列出各分类的超时分布。Zabbix 8.0 的超时已收敛到监控项级。
  - **告警阈值**：按宏名检索 Zabbix **用户宏**（如 `{$ICMP_LOSS_WARN}`），按同名聚合展示「当前值 + 使用处数」，可一键统一改值（只影响该宏本身，不波及同名相近的其他宏）。
  - **服务端参数**：读写 `/etc/zabbix/zabbix_server_*.conf` 中的启动参数（进程池 25 项、超时 5 项、缓存 7 项、历史清理 3 项、日志 3 项），支持**恢复默认**（精确还原成原写法，如 `${ZBX_STARTPINGERS}`）与**一键重启 Zabbix Server** 使其生效。
- **国内设备兼容**：内置华为、新华三、锐捷、中兴的 SNMP OID 参考与模板生成工具，支持接口自动发现（LLD）。

</details>

---

## 快速启动

> **三步搞定**（对接已有 Zabbix）：
> 1. `git clone` 或拷贝本目录到目标机，**装 Node.js 18+**
> 2. `node server.js`（或用 `scripts/deploy.sh` 装成 systemd 服务）
> 3. 浏览器打开 → 设置页填 **Zabbix 服务器地址 + 账号 + 密码** → 保存
>
> 地址探测失败**不会阻断保存**，网络一时不通可以先存着。

### 方式一：一体化部署（推荐，含 Zabbix 核心组件）

一条命令拉起数据库、Zabbix Server、Zabbix API 和本平台，对外只暴露 `8080`，用户无需再登录 Zabbix 界面。

```bash
cd zabbix-monitor/deploy
./deploy.sh up
# 打开 http://<本机IP>:8080
```

需要 Docker 与 Compose v2。端口、账号、时区、缓存等配置在 `deploy/.env` 中调整；已有配置包可用 `./deploy.sh import` 导入。详细说明见 [`deploy/README.md`](deploy/README.md)。

- `deploy.sh up` 会自动完成：生成 `.env`（含随机数据库口令）→ 构建镜像 → 启动四个容器 →
  **把 Zabbix Admin 口令从镜像固定的 `zabbix` 改写为 `.env` 中 `ZBX_ADMIN_PASSWORD` 的值** →
  等待平台健康检查通过。
- **架构支持**：amd64 与 arm64 均可（PostgreSQL / Zabbix Server / Zabbix Web 官方镜像均提供 arm64 变体）。
- 若目标机无法直连 Docker Hub，可在 `/etc/docker/daemon.json` 配置 `registry-mirrors` 加速源。

### 方式二：单独运行平台（对接已有 Zabbix）

要求 Node.js 18+，无需安装第三方依赖。

```bash
cd zabbix-monitor
npm start
# 打开 http://localhost:8080
```

首次启动默认使用演示数据，方便直接查看界面效果。

### 连接 Zabbix

1. 在 Zabbix 中创建一个只读运维账号（例如 `monitor`），授予目标主机组的读权限。
2. 在该账号下生成 API Token（Zabbix 6.0+：用户 → API 令牌 → 创建令牌）。
3. 打开平台「设置」页，填写 API 地址，例如 `http://zabbix.example.com/api_jsonrpc.php`，填入 Token，取消勾选「使用演示数据」，保存。
4. 点击右上角「刷新」确认数据加载成功。

也可以通过环境变量预设，避免在界面里填写凭据：

```bash
ZABBIX_URL=http://zabbix.example.com/api_jsonrpc.php \
ZABBIX_TOKEN=你的令牌 \
DEMO_MODE=false \
node server.js
```

环境变量优先级高于 `config/local.json`。Token 只保存在本机 `config/local.json`，该文件已加入 `.gitignore`。

## 测试

零依赖、不需要测试框架，直接用 Node 跑：

```bash
for f in test/*.test.js; do printf '%-42s ' "$f"; node "$f" | tail -1; done
```

共 27 个测试文件、930+ 断言：Zabbix 归一化、告警翻译与导出、主机指标解析、CLI 模板 / 终端、
设备详情与接口历史、前端冒烟（Node + 极简 DOM 桩）等，改代码后应全部「失败 0 项」。
Windows 开发机上 `package-deploy` / `server-params-ui` / `stability-regression` 三个依赖 Linux 环境
（临时目录、配置卷挂载）的用例会失败，属既有环境限制，在 Linux 上应全绿。

## 批量管理与模板

### 设备分组（设备列表的子功能）

分组不再是独立子标签，而是「设备」页的一部分：

- **按分组看设备**：设备列表顶部一行筛选芯片——「全部设备」+ 各分组（带设备数徽标），点击某分组即只显示该分组下的设备，再点「全部设备」恢复。
- **管理分组**：工具栏右侧「管理分组」按钮打开弹窗，在其中新建 / 重命名 / 删除 / 搜索分组；**点击弹窗里的分组名称**会自动关闭弹窗并在设备列表中筛选该分组的设备。

列表**只显示已有设备的分组**，空分组自动隐藏（新建的分组在没有设备前不会出现在筛选芯片与管理列表中）：

| 操作 | 说明 |
| --- | --- |
| 新建 | 管理弹窗点「新建分组」，填写名称后创建（新组暂无设备，因此不会立即出现在列表中） |
| 重命名 | 每行「重命名」按钮，名称不超过 64 字符 |
| 删除 | 每行「删除」按钮；**非空分组与系统内置组会拒绝删除**，需先移出设备 |
| 搜索 | 按名称过滤当前分组 |

系统内置组（`Zabbix servers`、`Discovered hosts`、`Templates`）以及自动发现创建的组标记为只读。

**调整分组标签顺序**：在设备页顶部按住任意分组芯片左右拖动即可改变先后顺序 ——
移动超过 5px 才判定为拖动（不会把普通点击误判成排序），松手后顺序写入浏览器本地
（`localStorage['jiankong-group-order']`），刷新后保持；**「全部设备」固定在最前不参与排序**；
分组改名 / 删除时排序表会自动同步（改名保持位置、删除摘掉该项）；后端新增的分组追加在末尾。

后端提供 `GET /api/groups`（列表）、`POST /api/groups/create`、`/api/groups/update`、
`/api/groups/delete`、`/api/groups/members`（把设备加入 / 移出分组）。

### 设备批量删除

设备页表格首列勾选后，可点「删除所选」批量移除主机。平台会先取出主机名用于二次确认弹窗，
确认后调用 Zabbix `host.delete` 一次性删除，随后清空本地缓存。
**该操作不可撤销**，会连带移除主机上的监控项、触发器与告警历史关联，请谨慎使用。

### 设备导入 / 导出

- **导出**：设备页点「导出」，按当前筛选条件生成 CSV。列依次为
  主机名、显示名称、IP 地址、设备类型、采集方式、端口、主机组、关联模板、描述、SNMP 版本、团体名。
  团体名等凭据**留空不落盘**。
- **导入**：设备页点「导入」，上传 CSV 后先看预览（前若干行 + 统计），再确认导入。
  弹窗内提供「下载导入模板」按钮，生成含 11 列表头和两条示例的 CSV，按示例填写即可。
  - 表头支持中文与英文别名（如 `主机名` / `host`），未知表头按列序回退匹配；
  - 主机组不存在时**自动创建**；模板名不存在时记为告警项、该行仍会建出主机；
  - 采集方式支持 `snmp` / `agent`，SNMP 支持 `v1` / `v2c` / `v3`；
  - 单行失败只影响该行，其余行继续处理，最后返回成功 / 失败 / 告警明细。

CSV 表头示例：

```csv
主机名,IP地址,设备类型,采集方式,端口,主机组,关联模板,描述
core-sw-01,171.12.200.1,网络设备,snmp,161,网络设备,HW_SW VRP by SNMP,核心交换机
```

### 模板管理

侧栏「模板」进入模板页：

| 能力 | 说明 |
| --- | --- |
| 列表 | 模板名、模板组、关联主机数、监控项 / 触发器 / 图形数量、描述 |
| 搜索 / 分类 | 按名称关键字搜索，按模板组筛选 |
| 导出 | 勾选模板导出为 Zabbix XML（单次最多 40 个），可在 Zabbix 中直接导入 |
| 导入 | 上传模板 XML 回灌（支持 Zabbix 原生导出格式） |
| 关联设备 | 把模板关联到已有设备，或从设备上解除关联 |

模板导入 / 导出的本质是 Zabbix `configuration.export` / `configuration.import`，
只处理模板及其监控项、触发器、图形，不含主机与历史数据。

### 命令行参数采集模板（CPU / 内存）

一批网络设备（华三 11 台 / 锐捷 ROS 3 台 / FutureMatrix 1 台）的 **SNMP 接口是通的**，
但设备侧**不提供 CPU / 内存 MIB**（华三只有私有 MIB、锐捷私有 OID 查不到、FutureMatrix VRP 取不到）。
这类设备的 CPU / 内存改用**命令行采集**。

平台把这套采集逻辑做成了 **3 个通用模板**，在「模板」页可见、可关联：

| 模板 | 技术名 | 适用设备 | 通道 |
| --- | --- | --- | --- |
| CLI 参数采集（SSH） | `CLI_PARAM_TPL_SSH` | 华三 11 台 | Zabbix SSH agent（type 13） |
| CLI 参数采集（Telnet） | `CLI_PARAM_TPL_TELNET` | 锐捷 ROS 3 台 | Zabbix Telnet agent（type 14） |
| CLI 参数采集（外部脚本） | `CLI_PARAM_TPL_EXTERNAL` | FutureMatrix 1 台 | External check（type 10） |

每个模板含 4 个监控项：CPU / 内存两条**采集主项** + 两条**契约桥接项**
（`system.cpu.util` / `vm.memory.util`，平台指标只认这两个 key）。

**差异化内容全部参数化为用户宏**（模板承担通用默认，主机只表达差异）：

| 分类 | 宏 | 说明 |
| --- | --- | --- |
| 连接信息 | `{$CLI.HOST}` `{$CLI.PORT}` `{$CLI.USER}` `{$CLI.PASS}` `{$CLI.PROTO}` `{$CLI.SSH.OPTS}` | 地址、端口、凭据、协议、SSH 算法协商选项 |
| 命令 / 参数 | `{$CLI.CPU.CMD}` `{$CLI.MEM.CMD}` | 采集命令（外部脚本通道用 `%0A` 表示换行） |
| 返回解析 | `{$CLI.CPU.RE}` `{$CLI.MEM.RE}` `{$CLI.CPU.OUT}` `{$CLI.MEM.OUT}` | **SSH / Telnet**：REGSUB 单段正则，捕获组 `\1` 为数值 |
| | `{$CLI.CPU.ERE}` `{$CLI.MEM.ERE}` | **外部脚本**：双段 ERE「行匹配\|数字提取」，脚本自己抠数 |
| 数值语义 | `{$CLI.CPU.COEF}` `{$CLI.CPU.OFFSET}` `{$CLI.MEM.COEF}` `{$CLI.MEM.OFFSET}` | 结果 = 系数 × 采集值 + 偏移（直取 1/0，空闲率取反 -1/100） |

桥接公式**恒为仿射式** `{$CLI.*.COEF} * last(//x) + {$CLI.*.OFFSET}` —— 模板是多机共享的，
任何随设备而异的语义都必须走主机级宏，不能体现在公式形态里。
直取的主机不写系数宏（用模板默认 1/0，等价直取），需取反的主机写 −1/100。
| 异常处理 / 默认值 | `{$CLI.CPU.DEFAULT}` `{$CLI.MEM.DEFAULT}` | 采集失败时的回落值（平台侧落地） |
| 采集调度 | `{$CLI.CPU.DELAY}` `{$CLI.MEM.DELAY}` `{$CLI.BRIDGE.DELAY}` `{$CLI.TIMEOUT}` | 相位错开的采集间隔、桥接间隔、超时 |

**新增设备 / 新增厂商不用改代码**：在 `lib/cli-template.js` 的 `VENDORS` 里加一行方言
（命令 + 正则 + 数值语义），或在设备上直接覆盖宏。

> ⚠️ **两条通道的解析语义不同，不能共用一个宏**
> SSH / Telnet 返回原始文本、由 Zabbix 的 REGSUB 抠数（单段正则）；
> 外部脚本自己 `grep -E` 抠数、只返回纯数值（双段 ERE）。
> 用错会导致脚本返回 `ZBX_NOTSUPPORTED`。

**与 SNMP 采集方式兼容**：这些设备的 SNMP 接口仍然保留并继续采集接口 / 基础信息，
模板只新增 CPU / 内存两项，契约 key 不变，指标展示逻辑零改动。

**运维工具**（`deploy/cli-template.js`）：

```bash
node deploy/cli-template.js --plan                 # 查看 15 台设备的迁移计划
node deploy/cli-template.js --apply                # 落地模板 + 迁移设备
node deploy/cli-template.js --apply --host 10836   # 只迁移指定设备
node deploy/cli-template.js --verify                # 校验模板与设备引用情况
node deploy/cli-template.js --rollback             # 解除模板关联（回退）
```

模板与宏的唯一事实源是 `lib/cli-template.js`，部署脚本只做编排 + 设备画像。

### 在界面上接入 CLI 采集设备

1. 设备页点「添加设备」，填名称与 IP；SNMP 设备可先点「检测 SNMP 采集」验证连通性。
2. SNMP 不通（或设备本身无 CPU/内存 MIB）时，点「改用 CLI 登录采集」或直接勾选「CLI 登录采集」，
   选协议（SSH / Telnet）、端口、用户名、口令。创建时平台会把 `{$CLI.HOST}` `{$CLI.PORT}`
   `{$CLI.USER}` `{$CLI.PASS}` `{$CLI.PROTO}` 写入主机宏，并自动关联对应 CLI 采集模板。
3. 设备详情右上角「CLI 登录」打开交互式终端测试连接：**口令框留空即用主机宏凭据**，
   也可临时手填（不保存）；终端支持命令补全、历史、分页暂停与常用命令按钮（详见「功能」一节）。
4. 也可以不建采集模板、只把主机宏当「登录凭据仓库」用：任何设备都能打开 CLI 终端，
   在弹窗里选协议并填写用户名 / 口令即可登录。

## 设备接入

### 服务器 / 主机

安装并启动 Zabbix Agent，在 Zabbix 中按常规方式添加主机并关联系统模板。建议在主机标签中补充：

```
device_type = server
```

> **必查：Agent 的 `Server=` 白名单。** 被动式采集（默认 10050 端口）要求 Agent 侧配置
> `Server=<Zabbix Server 的 IP>`，否则 Agent 会**主动 reset 连接**（不是超时），表现为
> `Linux: Zabbix agent is not available`。换了 Zabbix Server 地址后，必须同步更新每台被管主机的
> `Server=`；或改用主动模式 `ServerActive=<Zabbix Server 的 IP>`，由 Agent 主动上报。
>
> ```bash
> # Linux
> grep -E '^(Server|ServerActive)=' /etc/zabbix/zabbix_agent2.conf
> # 追加新 Server（保留旧地址做过渡）
> sed -i 's|^Server=.*|Server=171.12.200.244,171.12.200.248|' /etc/zabbix/zabbix_agent2.conf
> systemctl restart zabbix-agent2
> ```
>
> 排查手法：在 Zabbix Server 所在主机上对被管主机 `10050` 端口发送 Agent 握手字节 `ZBXD\x01`，
> 若立即返回 `Connection reset by peer`，即可确认是白名单问题而非防火墙问题。

### 网络设备（SNMP）

以华为 VRP 为例，在设备上开启 SNMPv2c 只读团体：

```
snmp-agent
snmp-agent sys-info version v2c
snmp-agent community read cipher YourReadOnlyCommunity
snmp-agent protocol source-interface Vlanif10
```

新华三 Comware：

```
snmp-agent
snmp-agent sys-info version v2c
snmp-agent community read cipher YourReadOnlyCommunity
snmp-agent protocol source-interface Vlan-interface10
```

锐捷 RGOS：

```
snmp-server community YourReadOnlyCommunity ro
snmp-server version v2c enable
```

生产环境建议优先使用 SNMPv3，并限制 Zabbix Server 源地址。

### 生成并导入国内设备模板

```bash
# 生成华为 / 新华三 / 锐捷 / 中兴模板 XML
npm run templates
# 或
python3 tools/domestic_devices.py generate
```

产物位于 `tools/templates/`，在 Zabbix 中依次进入 **配置 → 模板 → 导入** 选择对应文件。模板包含：

- 基础信息：sysName、sysDescr、sysUpTime
- 性能：CPU 使用率、内存使用率、温度（按厂商支持情况）
- 接口 LLD 自动发现：接口名称、状态、入/出流量、入/出错误包
- 触发器：CPU / 内存高于 85%，接口链路 Down

同一台主机只关联一个厂商模板，避免监控项 key 冲突。中兴各系列私有 OID 差异较大，生成的模板只包含标准 MIB 项，需要按型号补充。

### 实测 OID

私有 OID 会随型号和系统版本变化。上线前先在 Zabbix Server 上实测：

```bash
python3 tools/domestic_devices.py probe --host 10.20.0.1 --community public --vendor huawei
```

需要本机安装 `snmpwalk`（`net-snmp-utils` 或 `snmp` 包）。输出中标记为 `OK` 的 OID 才可用于模板。若某 OID 不通，可在 `tools/vendor_oids.json` 中按厂商 MIB 修正后重新生成模板。

### 导出配置 / 迁移到新环境

```bash
node tools/export_zabbix.js
```

该脚本通过 `configuration.export` 分批导出当前 Zabbix 的主机组、主机、模板、拓扑图等配置，再合并为一份可导入文件：

- `exports/zabbix_config.xml`：完整配置（一份文件，体积可能较大）。
- `exports/raw/*.xml`：分批原始文件，完整文件过大时逐个导入。
- `exports/local.example.json`：监控平台连接配置模板（凭据已清空）。
- `exports/导入说明.md`：导入规则、API 示例与注意事项。

重新部署后，在 Zabbix 的 **管理 → 导出/导入** 中选择 `zabbix_config.xml`，导入规则务必**不勾选** `deleteMissing`（避免删除新环境已有对象）。若完整文件超过 PHP 上传限制，改用 `raw/` 下的分批文件按序导入。历史数据与告警事件不包含在配置导出内，需另行迁移数据库。

常见 OID 参考：

| 厂商 | CPU 使用率 | 内存使用率 | 备注 |
| --- | --- | --- | --- |
| 华为 VRP | `.1.3.6.1.4.1.2011.5.25.31.1.1.1.1.5` | `.1.3.6.1.4.1.2011.5.25.31.1.1.1.1.7` | 框式设备返回多个实体，需按 entPhysicalClass=9 过滤 |
| 新华三 Comware | `.1.3.6.1.4.1.25506.2.6.1.1.1.1.6` | `.1.3.6.1.4.1.25506.2.6.1.1.1.1.8` | 兼容模式前缀为 `2011.10` |
| 锐捷 RGOS | `.1.3.6.1.4.1.4881.1.1.10.2.36.1.1.2.0` | `.1.3.6.1.4.1.4881.1.1.10.2.35.1.1.1.3.1` | CPU 取 1 分钟均值更适合告警 |
| 标准 MIB | `.1.3.6.1.2.1.25.3.3.1.2` | `.1.3.6.1.2.1.25.2.3.1` | `hrStorage` 需计算使用率 |

### Zabbix 自动发现

在 Zabbix 中配置 **配置 → 自动发现**，可让新设备自动入网：

1. 发现规则：IP 范围填写管理网段，检查项选择 `Zabbix agent` 与 `SNMP v2c/v3` 探测。
2. 动作：满足条件时创建主机，添加到主机组 `网络设备` 或 `服务器`，关联对应厂商模板。
3. 为主机添加标签 `device_type = network` 或 `server`，平台会优先按标签分类；未设置标签时按主机组和名称自动推断。

## 目录结构

```
zabbix-monitor/
├── server.js                 # HTTP 服务与接口路由（含 WebSocket 终端 upgrade）
├── Dockerfile                # 平台镜像（零依赖）
├── lib/
│   ├── zabbix.js             # Zabbix API 客户端、缓存、数据归一化、告警中文化
│   ├── zabbix-endpoint.js    # Zabbix 地址探测与端点解析（软 / 硬失败分离）
│   ├── zabbix-probe.js       # 凭据校验（登录成功即视为连通）
│   ├── zabbix-params.js      # 采集间隔 / 采集超时 / 用户宏 的读取与批量修改
│   ├── server-conf.js        # Zabbix Server 启动参数（配置文件读写 + 待重启标记）
│   ├── ops.js                # 受控运维通道（重启 Zabbix Server / 读容器环境变量）
│   ├── host-metrics.js       # 主机资源指标采集与解析（CPU / 内存 / 硬盘 / 进程数）
│   ├── host-detail.js        # 设备详情聚合（传感器 / 接口 / 分区 / 接口流量历史）
│   ├── collect-source.js     # 采集来源判定（SNMP 风格 vs 命令行）
│   ├── cli-template.js       # ★ CLI 采集模板与宏的唯一事实源（SSH / Telnet / 外部脚本）
│   ├── cli-terminal.js       # 设备详情交互式 CLI 终端（手写 WebSocket + SSH/Telnet 桥接）
│   ├── snmp-probe.js         # 新增设备时的 SNMP 优先探测（调用 snmpget）
│   ├── public-url.js         # 对外地址映射（展示层专用）
│   ├── alerts-export.js      # 告警筛选与 CSV 导出
│   ├── manage.js             # 主机 / 分组 / 模板的增删改与导入导出
│   └── demo.js               # 演示数据
├── public/                   # 前端页面（index.html + js/app.js + css/style.css，原生 JS 无构建）
├── deploy/
│   ├── docker-compose.yml    # 一体化编排（数据库 + Server + API + 平台 + 运维代理）
│   ├── docker-compose.admin.yml  # 临时暴露 Zabbix 原生界面的覆盖文件
│   ├── deploy.sh             # 一键部署脚本
│   ├── cli-template.js       # CLI 模板落地编排 + 设备画像（hostid 清单在这）
│   ├── net-collect-setup.js  # 外部脚本通道（net-collect.sh）安装
│   ├── environments.json     # 环境矩阵（dev / test / staging / prod 参数事实源）
│   ├── preflight.js          # 部署前置校验（Node / 端口 / 磁盘 / locale）
│   ├── import-config.js      # 配置导入任务（按对象依赖分阶段导入）
│   ├── init-admin.js         # Admin 口令初始化任务（镜像固定口令 zabbix → .env 指定值）
│   ├── ops-broker.js         # 运维代理：持 docker.sock，只暴露「重启 Zabbix Server」等白名单动作
│   ├── jk-zabbix-ops.sh      # 受控 SSH 强制命令脚本（备选重启通道）
│   ├── setup-ops-channel.sh  # 生成 SSH 密钥并注册受控命令（备选通道）
│   ├── nginx-large-body.conf # 放宽 API 上传体积
│   ├── .env.example          # 部署参数模板
│   └── README.md             # 部署与运维说明
├── scripts/
│   ├── deploy.sh             # 远程部署编排（preflight → 上传 → install.sh）
│   ├── install.sh            # 目标机安装脚本（releases/ 版本目录、config 保留、systemd 注册）
│   ├── package.sh            # 打包（版本号 + MANIFEST + sha256，统一转 LF）
│   ├── healthcheck.sh        # 健康检查
│   ├── rollback.sh           # 回滚到历史版本
│   ├── ssh-askpass.sh        # 给 ssh 喂口令的 askpass 回调（终端与部署共用）
│   └── push-to-github.sh     # 推送仓库到 GitHub
├── test/                     # 27 个测试文件（node test/*.test.js，零依赖）
│   ├── cli-template.test.js  # CLI 模板与宏生成
│   ├── cli-terminal.test.js  # 终端解析（Telnet 协商 / 登录提示 / 宏凭据）
│   ├── snmp-probe.test.js    # SNMP 探测参数与输出解析
│   ├── dashboard-layout.test.js # 总览自定义布局 + 侧栏动画断言
│   ├── scroll-lock-group-sort.test.js # 弹窗滚动锁定 + 分组排序 + 拖拽偏移回归
│   ├── device-detail-ui.test.js # 设备详情（接口 / 曲线 / 终端入口）前端冒烟
│   ├── host-detail.test.js / interface-history.test.js # 设备详情聚合与接口历史
│   ├── zparams-ui.test.js    # 「Zabbix 参数」面板前端冒烟
│   ├── host-metrics.test.js / host-metrics-ui.test.js
│   ├── alerts-export*.test.js / alert-translation.test.js
│   └── …（其余为配置、部署、归一化等）
├── tools/
│   ├── vendor_oids.json      # 国内厂商 OID 映射
│   ├── domestic_devices.py   # 模板生成与 OID 探测工具
│   ├── export_zabbix.js      # 配置导出脚本
│   ├── merge_export.py       # 分批导出合并脚本
│   └── templates/            # 生成的 Zabbix 模板 XML
├── exports/                  # 导出的配置包（运行导出脚本后生成）
├── config/local.json         # 本机连接配置（运行后生成）
└── README.md
```

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查，供容器编排探活 |
| `GET /api/overview?recent=N` | 总览统计与最近告警；`recent` 指定最近告警条数（默认 5，上限 200） |
| `GET /api/hosts` | 归一化后的主机列表 |
| `GET /api/hosts/metrics` | 主机资源指标（CPU / 内存 / 硬盘使用率、进程数）。参数：`hostids`（逗号分隔的数字 ID，省略表示全部）、`force=1` 跳过缓存。返回 `{metrics:{hostid:{cpu,memory,disk,process}}, updatedAt}`，每项含 `value / unit / source / detail / clock / stale`；演示模式返回模拟数据 |
| `GET /api/hosts/detail?hostid=` | **单台设备的完整详情**（点设备名称时调用）。返回 `{host, metrics, info, sensors, hardware, interfaces, filesystems, alerts, summary, updatedAt}`：概要与设备信息（型号 / 系统 / 序列号 / 运行时间 / 负载）、温度 / 功率 / 电压 / 风扇传感器、**网络接口列表**（状态、进出吞吐率 bps、链路速率、利用率、错丢包、类型、双工、备注 ifAlias）、存储分区、当前告警。参数：`hostid`（必填）、`force=1` 跳过缓存；演示模式返回模拟数据 |
| `GET /api/hosts/interface-history?hostid=&name=&range=` | 单个网络接口的入向 / 出向流量历史，供详情页画曲线。`range` 取 `1h` / `6h` / `24h` / `7d` / `30d`（默认 `24h`） |
| `GET /api/hosts/terminal-info?hostid=` | CLI 终端连接前的元信息：协议 / 地址 / 端口 / 用户名 / 是否已有宏凭据（`ready`）/ 允许登录的地址白名单；**绝不返回口令** |
| `WS /api/hosts/terminal` | CLI 终端 WebSocket（同源校验）。首帧 `{"type":"open","hostid":"..."}` 建连，之后 `{"type":"input","data":"..."}` / `{"type":"close"}`；服务端回 `info` / `status` / `output` 帧 |
| `GET /api/alerts` | 活跃问题列表 |
| `GET /api/config` | 当前连接配置（Token 脱敏） |
| `POST /api/config` | 保存连接配置 |
| `GET /api/meta` | 获取主机组与模板列表，供添加设备表单使用 |
| `GET /api/items?hostid=` | 获取指定主机启用的监控项及最新值，供自定义监控项模块使用 |
| `POST /api/hosts/create` | 在 Zabbix 中创建主机（带 `macros` 时一并写入主机宏，CLI 登录采集即走这里） |
| `POST /api/hosts/snmp-probe` | 新增设备时探测 SNMP 是否可用：在平台所在机调用 `snmpget` 读 sysName / sysDescr / sysUpTime / ifNumber，返回 `{ok, sysName, sysDescr, uptime, interfaces, error?, hint?}`。支持 v1 / v2c / v3 参数 |
| `POST /api/hosts/update` | 编辑主机 `{hostid, name, ip, mode, port, type, groupIds[], templateIds[], description}`（`templateIds` 需显式传入才会替换关联） |
| `POST /api/hosts/delete` | 批量删除主机（`{hostids:[]}`），返回删除结果与主机名清单 |
| `GET /api/hosts/export` | 导出设备 CSV（可带 `type` / `group` / `status` 筛选） |
| `GET /api/hosts/import-template` | 下载设备导入 CSV 模板（含示例行） |
| `POST /api/hosts/import` | 导入设备 CSV（`{csv}`）或结构化数组（`{devices:[]}`） |
| `GET /api/groups` | 主机组列表（含设备数与只读标记） |
| `POST /api/groups/create` | 新建分组 `{name}` |
| `POST /api/groups/update` | 重命名分组 `{id, name}` |
| `POST /api/groups/delete` | 批量删除空分组 `{groupids:[]}` |
| `POST /api/groups/members` | 设备加入 / 移出分组 `{hostids:[], groupid, action:'add'|'remove'}` |
| `POST /api/hosts/templates` | 关联 / 解除关联模板（`{hostid, templateids, action}`） |
| `GET /api/templates` | 模板列表（模板组、关联主机数、监控项 / 触发器 / 图形计数） |
| `GET /api/templates/export` | 导出模板 XML（`?ids=1,2,3`，单次最多 40 个） |
| `POST /api/templates/import` | 导入模板 XML（`{xml}` 或原始文本） |
| `POST /api/alerts/acknowledge` | 确认告警（支持批量） |
| `POST /api/alerts/severity` | 修改告警等级（支持批量） |
| `GET /api/alerts/export` | 导出告警 CSV。参数：`scope`（`current` 当前未恢复告警，与告警页一致 / `history` 历史告警含已恢复）、`severity`（`all`/`4+`/0~5）、`severities`（等级多选，逗号分隔）、`host`、`hostIds`（主机 ID 多选）、`keyword`、`hours`（相对时间窗口）、`from`/`to`（绝对时间区间，毫秒时间戳）、`ack`（`all`/`unack`/`acked`）、`problemState`（`all`/`active`/`recovered`）、`unack=1`、`sortBy`、`sortDir`；传 `eventids`（逗号分隔）时只导这些告警并忽略其它筛选 |
| `GET /api/alerts/export/preview` | 导出预览：只算条数与分布（等级 / 主机 / 问题状态 / 确认状态），不生成 CSV。参数同上 |
| `GET /api/zabbix-params/collection` | 各分类监控项的采集间隔分布（模板 / 主机） |
| `POST /api/zabbix-params/collection` | 批量改采集间隔 `{scope, category, delay, groupids?, hostids?}`；带 `preview:true` 只统计影响范围不写入 |
| `GET /api/zabbix-params/timeouts` | 各分类监控项的超时分布 |
| `POST /api/zabbix-params/timeouts` | 批量改采集超时 `{scope, category, timeout, groupids?, hostids?}` |
| `GET /api/zabbix-params/macros?keyword=` | 按宏名 / 值检索用户宏（同名聚合，带使用处数与作用域） |
| `POST /api/zabbix-params/macros` | 改用户宏取值 `{macro, value, scope:'all'}` |
| `GET /api/zabbix-params/server` | 服务端启动参数列表（当前值 / 生效值 / 待重启标记）+ 运维通道状态 |
| `POST /api/zabbix-params/server` | 写服务端启动参数 `{params:{Key:值}}`；或 `{reset:'Key'}` 恢复默认写法 |
| `POST /api/zabbix-params/server/restart` | 重启 Zabbix Server 使新参数生效（经受控运维通道） |

## 说明与限制

- 平台不存储监控历史，数据实时来自 Zabbix API，默认缓存 30 秒。
- **CLI 终端与口令**：终端弹窗里填的用户名 / 口令**不落盘、不写浏览器存储**，每次打开弹窗口令框清空；口令只随当次 WebSocket 连接存在服务端会话内存里，会话结束即丢。要持久保存登录凭据，只能通过 Zabbix 主机宏 `{$CLI.USER}` / `{$CLI.PASS}`（新建 CLI 设备时自动写入，`type: 0` 普通文本宏，在 Zabbix 里可见）。SSH 口令经 `SSH_ASKPASS` 环境变量交给 `ssh`（不写临时文件、不出现在命令行参数）；Telnet 为明文协议，仅建议在内网使用。
- **CLI 终端限制**：单实例最多 10 个并发会话，空闲 30 分钟自动断开；SSH 不校验主机密钥（`StrictHostKeyChecking=no`）并默认追加老设备兼容算法（`+` 追加，不覆盖现代强算法）；登录目标地址限定为该设备接口 IP 或 `{$CLI.HOST}`，防止借终端做任意主机 SSRF。
- **SNMP 探测依赖**：`/api/hosts/snmp-probe` 在**平台所在机**调用 `snmpget`（net-snmp 5.9+，用 `HOST:PORT` 形态）；没装 net-snmp 时探测会失败但不影响创建设备，可改用 CLI 登录采集。
- Zabbix 6.4 及以上通过 `Authorization: Bearer` 传递 Token，6.0~6.2 自动回退到 `auth` 字段；已适配 Zabbix 8.0。
- 若部署环境中反向代理会丢弃 `Authorization` 头（表现为 Token 一直返回 `Not authorized`），可在 `config/local.json` 中设置 `"authMode": "cookie"`，平台改用 Zabbix 前端登录会话 Cookie 调用 API，此时需填写可用的用户名和密码。默认 `auto` 会先尝试 Token，失败后自动回退到会话认证。
- Zabbix 8.0 的 `problem.get` 不再支持 `selectHosts`，平台通过 `trigger.get` 按 `objectid` 反查主机名称。
- **Zabbix 8.0 的 API 参数重命名**（旧写法会被**静默忽略**而非报错，极易误判）：
  - `host.get` 取所属主机组用 `selectHostGroups`，返回字段为 `hostgroups`（`selectGroups` 已失效）；
  - `host.get` 取关联模板用 `selectParentTemplates`（`selectTemplates` 已失效）；
  - `template.get` 取模板组用 `selectTemplateGroups`，返回字段为 `templategroups`；
  - `configuration.export` 选模板用 `options: { templates: [...] }`（不是 `templateids`）；
  - `hostgroup.get` 的 `output` 仅接受 `groupid` / `name` / `flags` / `uuid`，传 `internal` 会报 `Invalid parameter "/output/4"`（无法从 API 取内部组标记，只能按名称识别内置组）；
  - `problem.get` 的 `selectAcknowledges` 不接受 `alias`，可用字段为 `acknowledgeid`/`userid`/`clock`/`message`/`action` 等；确认用户名需另调 `user.get` 按 `userid` 反查；
  - `countOutput: true` 返回的是**纯字符串**（如 `"69"`），不是对象或数组。
- **Zabbix 8.0 的 `problem.get` 把 `acknowledged` 返回为字符串 `"0"` / `"1"`**（不是布尔、也不是数字）。
  而 `Boolean("0")` 是 `true` —— 直接 `Boolean(problem.acknowledged)` 会让**所有告警都被误判成「已确认」**，
  表现为：告警列表状态全错、「仅看未确认」筛选永远为空、导出的确认状态列全错。
  必须写成 `Number(problem.acknowledged) === 1`。同类字段 `r_eventid` 也应按数值比较。
  回归测试见 `test/zabbix-normalize.test.js`。
- **`problem.get` 默认只返回「尚未恢复」的问题，取不到历史告警**（Zabbix 8.0 实测：`problem.get` 24 条，
  而 `problem` 表实际有 140 条 = 24 未恢复 + 116 已恢复）。
  早期版本只用 `problem.get` 做导出，导致导出的「问题状态」列**永远只有「持续中」**，历史告警一条也导不出来。
  正确做法是改用 `event.get(source=0, value=1)`（实测可取到全部 140 条问题事件），
  再用 `r_eventid` 反查恢复事件的 `clock` 得出恢复时间。
  - `event.get` 支持 `hostids` / `time_from` / `time_till` 下推，**不支持 `severity`**（等级只能应用层过滤）；
  - `event.get` 的 `output` **不含 `r_clock`**（合法字段里没有），恢复时间必须二次反查；
  - `event.get` 的 `selectHosts` 可直接返回 `hostid` + `name`，不必再走 `trigger.get`；
  - 事件记录受 **housekeeping 保留期**约束，超期数据无法查询 —— 导历史告警时要注意这个边界。
- **解析「逗号分隔的数字列表」时，空串必须特判**：`Number('')` 是 `0`，
  若直接 `Number(x)` 后用 `Number.isFinite` 过滤，空串会变成 `[0]`，
  使 `severities=` 被解析成「只选未分类」，把几乎所有告警都过滤掉（表现为导出 0 行但接口返回 200）。
  `lib/alerts-export.js` 的 `toNumberList()` 已做空串剔除，并有回归测试锁定。
- **导入配置必须带 `templateLinkage`**：`configuration.import` 的 rules 中若缺少 `templateLinkage: { createMissing: true }`，
  主机虽然导入成功，但**与模板的关联会全部丢失**（表现为设备页「关联模板」为空、触发器不生效）。
- 统计模板的监控项数量**不能用全局 `item.get`**（返回的是展开后的有效项，`templateid` 多为 0），
  要用 `template.get` 的 `selectItems` / `selectTriggers` / `selectGraphs` 子查询计数。
- **用 `item.get` 查主机监控项时有四个坑**（资源指标采集踩过）：
  - `search` 是**子串匹配**，写 `search: {key_: "system.cpu*"}` 这种通配符**一条都查不到**；
    要匹配多个 key 必须用数组 + **`searchByAny: true`**（否则数组默认是 AND 语义，结果恒为空）。
  - **必须显式传 `hostids`**。不传会把**模板的监控项**一起返回（实测 131 个 hostid vs 实际 69 台主机）。
  - `status` 字段返回的是**字符串** `"0"` / `"1"`，写 `i.status === 0` 会把全部监控项过滤掉，
    必须 `String(i.status) === "0"`。
  - 全量查询（`output: "extend"` + `limit: 100000`）会**超时**；按 key 关键词收敛后实测 632 条约 1 秒。
- **Zabbix 8.0 已移除的 API 方法**：`interface.get`、`queue.get` 都不存在了（8.0 的 `queue` 能力已下线）。
  取主机接口信息改用 `host.get` + `selectInterfaces`；`item.get` 的 `selectInterfaces` 仍可用。
  `problem.get` 的 `sortfield` 只接受 `eventid`（传 `clock` 会报 `value must be "eventid"`）。
- **读 ICMP 类监控项的值要注意语义**（`icmpping` 系列三个 key 各表示不同含义，容易读反）：
  | key_ | 含义 | 0 的含义 |
  | --- | --- | --- |
  | `icmpping` | 可达性 | **不可达**（异常） |
  | `icmppingloss` | 丢包率（%） | **零丢包**（正常） |
  | `icmppingsec` | 响应时间（秒） | 无响应 |
  把 `icmppingloss = 0` 误读成「探测失败」会把健康设备误判为故障。
  另外 `item.get` 的 `output` 里最新值字段是 **`lastvalue`**（平台 `/api/items` 则用 `value`）。
- **资源指标（CPU / 内存 / 硬盘 / 进程数）的覆盖率取决于 Zabbix 里有没有对应的采集项**，
  平台只做「有就显示、没有就显示 —」，不会自己造数据。生产环境实测 69 台设备：
  CPU 41 台、内存 41 台、进程数 5 台、硬盘 1 台 —— 多数网络设备只关联了 SNMP 模板，
  本身就没有磁盘与进程采集项；IPMI 设备四项全无。**要让某台设备出现这几列，
  需要在 Zabbix 侧给它挂上相应模板**（如 `Linux by Zabbix agent` 才有 `proc.num` / `vfs.fs.*`）。
- **带外（IPMI / BMC）采集拿不到操作系统层的资源指标，这是协议本身的限制**：
  IPMI 只暴露硬件传感器（温度、电压、风扇、电源、磁盘在位），
  **看不到操作系统**，因此没有 CPU/内存/硬盘使用率，**进程数更是纯操作系统概念，IPMI 里根本没有**。
  平台的做法是：这类设备的资源四列显示「—」，改用「带外监控」列与模块里的硬件面板展示真实可得的硬件指标。
  要拿到资源指标，只能在被管主机上装 Zabbix Agent（或接入 vCenter 走 VMware 模板）。
- **IPMI 采集默认是关闭的，必须显式启用**：Zabbix 6.0+ 把 IPMI 采集拆成独立的 `ipmi poller` 进程，
  `StartIPMIPollers` 默认 **0**，此时所有 `type=12`（IPMI）的监控项会报
  **「"ipmi poller" is disabled in configuration」** 而永远采不到值。
  配置项写的是 `${ZBX_STARTIPMIPOLLERS}` 占位符，**必须在 compose 里注入同名环境变量**，
  否则 Zabbix 读不到会**静默退化回默认值 0**（与 `ZBX_STARTPINGERS` 少写 `ZBX_` 前缀是同一类坑）。
- **Zabbix 6.0+ 的 IPMI 采集不需要外部 `ipmitool` 程序**：
  `zabbix_server` 直接链接内置的 OpenIPMI 库（`libOpenIPMI.so.0`，可用 `ldd` 验证），
  官方镜像已自带 `openipmi-libs`（但**不带** `ipmitool` 可执行文件 —— 有没有它都不影响采集）。
- **资源指标是按 key 语义抽取的，不是按 key 前缀**，抽取规则见 `lib/host-metrics.js`：
  - CPU：`system.cpu.util`（整机）/ `system.cpu.util[,idle]`（用 100−空闲率反推）/
    `system.cpu.util[<oid>]`（SNMP 多实体取最大值）。**分项 `system.cpu.util[,user]`、`[,system]` 不作为整机占用率**。
  - 内存：`vm.memory.util` / `vm.memory.size[pavailable]`（反推）/ `vm.memory.size[used]+[total]`（相除）/
    `vm.memory.util[hwEntityMemUsage.X]` / `system.mem.util[rcMEMutil.0]`。
  - 硬盘：`vfs.fs.size[/,pused]` / `vfs.fs.dependent.size[<fs>,pused]`（Zabbix 8.0 active 模板的新写法）/
    `vfs.fs.get`（JSON）/ `vfs.fs.pfree`（反推）。
  - 进程数：`proc.num`（Linux）/ `proc.num[]`（Windows）。
  同一指标有多种来源时按**优先级链**取值（直接值 > 实体值 > 反推值 > 比值），同级取**最大值**
  （多板卡设备取最忙的那块）。**数据超过 10 分钟未更新会标记为「陈旧」并置灰**。
- **模板导入 / 导出的请求体较大，平台已为对应路由放宽 body 限制**（模板导入 16 MB、设备导入 4 MB），
  反向代理侧仍需同步调整 `client_max_body_size`。

## 「Zabbix 参数」功能的边界与注意事项

- **服务端参数必须重启 Zabbix Server 才生效**。Zabbix 8.0 的 `SIGHUP` 只重载配置缓存，**不会**改变进程池数量
  （实测 `kill -HUP 1` 后 pinger 进程数不变），进程数 / 缓存这类参数只能靠重启。
  面板保存后会列出「待重启」清单，点「重启 Zabbix Server」即通过运维通道完成。
- **配置文件里的 `${ZBX_XXX}` 是占位符**。官方镜像把数值项写成 `${ZBX_STARTPINGERS}` 形式，
  由 `zabbix_server` 启动时用环境变量替换。面板显示的「生效值」是**环境变量的实际取值**
  （通过运维代理读容器 Env 得到），不是配置文件里的字面文本。
- **「恢复默认」必须精确还原原始写法**。恢复时用的是改动前记录的原始行内容；
  若凭参数名猜占位符（如把 `StartPingers` 写成 `${STARTPINGERS}`），Zabbix 启动时读不到环境变量，
  会**静默退化到默认值**（表现为 pinger 退回 1 个进程、ICMP 利用率告警复现）。
- **改模板间隔 vs 改主机间隔**：模板模式改的是模板主项，所有继承它的主机都会跟随变化；
  主机模式是给该主机的监控项单独设值。主机派生项的 `delay` 会跟随模板主项变化，所以改模板即可全局生效。
- **只改固定间隔**：调度型（形如 `0;m0-59s3`）与宏型（形如 `{$X}`）的 `delay` 不在批量修改范围内，会被跳过并在结果里计数。
- **ICMP 类监控项必须按 key 前缀识别**。Zabbix 的 type=3（简单检查）除 ICMP 外还包含
  `system.uptime` / `agent.ping` / `net.tcp.service` 等内置检查项（本环境实测 115 项），
  只按 type 归类会把它们误当成 ICMP 一起改。
- **重启 Zabbix Server 必须连带重建自监控 Agent**。自监控 agent 用 `network_mode: "service:zabbix-server"`
  与 server 共享网络命名空间，server 重建后命名空间更换，agent 里保存的旧引用立即失效
  （表现为 10050 connection refused、自监控接口 `available=2`）。运维代理已按「先建后删」的顺序处理，
  任何一步失败都保留原容器，不会让服务消失。
- **运维通道（ops-broker）**：单独起一个零依赖容器持有 `docker.sock`，只暴露
  「重启 Zabbix Server」「重启 Agent」「读容器环境变量」三个动作，用共享令牌（`OPS_TOKEN`）鉴权。
  平台容器本身**不接触** docker.sock。备选方案是受控 SSH 通道
  （`deploy/jk-zabbix-ops.sh` + `deploy/setup-ops-channel.sh`），但部署机无外网 DNS 时装不了 ssh 客户端，
  故默认走 broker。
- **共享配置卷的副作用**：平台与 Zabbix Server 共享 `zabbix-conf` 卷（平台读写 `/etc/zabbix`）。
  升级 Zabbix 镜像时，镜像内**新增**的 `zabbix_server_*.conf` 文件不会自动出现在卷里，
  需要把新文件从容器拷进卷，否则对应参数组会读取失败。
- **Zabbix 8.0 的超时只剩监控项级**：`hosts` / `interface` 表已无 `timeout`、`unreachable_period`、
  `unavailable_delay` 字段，超时统一在 `item.timeout`。
- **Zabbix 8.0 的宏统一为用户宏**：`globalmacro.get` / `hostmacro.get` 方法已移除，只有 `usermacro.get` / `usermacro.update`；
  宏挂在模板 / 主机上（`hostid` 即模板 ID）。
- **Zabbix 8.0 的 `script.execute` 必须绑定 `eventid`**，不能作为无事件的运维通道。
- 修改告警等级需要对相关触发器具备读写权限；添加设备需要账号具备主机创建及主机组/模板关联权限。若 Token 权限不足，Zabbix 会返回错误，界面会原样提示。
- 当 Token 失效时，读取接口会自动回退到演示数据并在页面顶部提示，写入接口仍会返回真实错误，便于定位。
- 告警的关闭、静默、维护期等操作仍在 Zabbix 中完成，平台只提供确认与等级调整。
- 建议通过反向代理加 HTTPS 访问，并限制 `8080` 端口的来源 IP。
- Zabbix 7.x 的接口字段与 6.x 基本兼容；若字段不兼容，可在 `lib/zabbix.js` 的 `normalizeHost` / `normalizeProblem` 中调整映射。
