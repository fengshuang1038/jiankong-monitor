'use strict';

/**
 * 命令行参数采集 —— 通用模板与主机级宏管理。
 *
 * 【为什么需要这个模块】
 *
 * 一批网络设备（华三 11 台 / 锐捷 ROS 3 台 / FutureMatrix 1 台）的 SNMP 接口是通的，
 * 但设备侧**不提供 CPU / 内存 MIB**，所以 CPU / 内存走命令行采集。
 *
 * 改造前：每台设备**逐台硬编码**在主机上
 *   key 里写死 IP 与算法选项、params 写死命令、preprocessing 写死正则。
 *   → 加设备要改代码，厂商换输出格式要重写一遍，差异散落各处。
 *
 * 改造后：差异全部下沉为**用户宏**，模板只描述「怎么做」，主机只表达「我是什么」。
 *
 *   模板（3 个，按采集通道拆分）
 *     CLI 参数采集（SSH）      → 11 台 H3C
 *     CLI 参数采集（Telnet）   →  3 台锐捷 ROS
 *     CLI 参数采集（外部脚本） →  1 台 FutureMatrix
 *
 *   每个模板含 4 个监控项：CPU/内存两条 master + 两条契约桥接项
 *   （契约 key = system.cpu.util / vm.memory.util，平台只认这两个）。
 *
 * 【可配置项清单（= 宏契约，21 个）】
 *
 *   连接信息  {$CLI.HOST} {$CLI.PORT} {$CLI.USER} {$CLI.PASS} {$CLI.PROTO} {$CLI.SSH.OPTS}
 *   命令参数  {$CLI.CPU.CMD} {$CLI.MEM.CMD}
 *   返回解析  {$CLI.CPU.RE} {$CLI.MEM.RE} {$CLI.CPU.OUT} {$CLI.MEM.OUT}   ← SSH/Telnet
 *              {$CLI.CPU.ERE} {$CLI.MEM.ERE}                            ← 外部脚本
 *   数值语义  {$CLI.CPU.COEF} {$CLI.CPU.OFFSET} {$CLI.MEM.COEF} {$CLI.MEM.OFFSET}
 *   采集调度  {$CLI.CPU.DELAY} {$CLI.MEM.DELAY} {$CLI.BRIDGE.DELAY} {$CLI.TIMEOUT}
 *
 *   异常处理与默认值 → 见【异常处理怎么落地】
 *
 * 【★ 为什么解析宏分成 RE 与 ERE 两组（不是笔误）★】
 *
 * 三条通道的「返回解析」**语义根本不同**，共用一个宏必然出不来值：
 *
 *   SSH / Telnet  Zabbix 的 SSH/Telnet agent **返回原始文本**
 *                 → 由 Zabbix 的 REGSUB 预处理抠数
 *                 → 正则是**单段**，且必须有捕获组（\1 即数值）
 *                 → 宏：{$CLI.CPU.RE} + {$CLI.CPU.OUT}
 *
 *   外部脚本      net-collect.sh **自己 grep -E 抠数**，只返回纯数值
 *                 → 正则是**双段** "<行匹配ERE>|<数字提取ERE>"
 *                   （脚本用 LINE_RE 定位行，再用 NUM_RE 从该行提数）
 *                 → 宏：{$CLI.CPU.ERE}
 *
 * ⚠️ 实测踩坑：早期版本两条通道共用 {$CLI.CPU.RE}（单段 REGSUB 正则），
 *    external 脚本拿它去 grep -E **匹配不到** → 返回 ZBX_NOTSUPPORTED，
 *    Zabbix 报 "Value of type "string" is not suitable for value type
 *    "Numeric (float)". Value "ZBX_NOTSUPPORTED""。
 *    → 两条通道必须用**各自的**解析宏。
 *
 * 【Zabbix 8.0 实测结论（生产沙箱逐条验证，非推测）】
 *
 *   1. 模板内 item 的 key 可以带用户宏，运行时按主机解析 ✓
 *      实测：ssh.run[cpu,{$CLI.HOST},...] 在生产采到真实值
 *   2. item 的 params（命令）、username、password 都可以用宏 ✓
 *   3. **桥接公式里必须写宏形式**才能匹配带宏的 master：
 *        last(//ssh.run[cpu,{$CLI.HOST},...])   → 匹配成功
 *        last(//ssh.run[cpu,171.12.95.254,...]) → "item does not exist"
 *   4. 主机级宏**覆盖**模板级宏；主机未定义的用模板默认值 ✓
 *   5. preprocessing 的 REGSUB 正则与提取模板都可以用宏 ✓
 *   6. **公式里的宏必须在主机或模板上真实存在**，否则报
 *      "unknown user macro"（模板级定义即可，主机级可再覆盖）
 *   7. **公式不能以宏开头**：
 *        {$CLI.MEM.PREFIX}last(//x) → "incorrect expression starting from"
 *      → 数值换算改用「系数×值 + 偏移」形式：
 *        {$CLI.MEM.COEF} * last(//x) + {$CLI.MEM.OFFSET}
 *      实测 coef=1/off=0 → 直取；coef=-1/off=100 → 100-x（取反）✓
 *   8. **delay / timeout 支持宏**（Zabbix 文档确认：单个宏填满整个字段）✓
 *      ✅ **模板级定义也生效**（生产实测：模板内 item 的 delay 写成
 *         "{$CLI.CPU.DELAY}" 创建成功，继承到主机后仍为宏形式，
 *         且按主机级宏的值调度）
 *      ⚠️ 但**主机级宏会覆盖模板级宏** → 「每台不同相位」靠主机级宏实现，
 *         模板级只提供默认值。
 *   9. **被禁用的 master 会打断桥接项**（"item is disabled"）
 *      → 通道必须在**模板层**分开，不能靠主机层禁用来选
 *  10. external check 的 key **可以用宏**（生产实测），脚本名首段保持字面量即可
 *  11. external check 的 key 里**不能带换行**，多行命令要用 %0A 转义
 *  12. external check 的 item **必须写 delay**，否则 API 报
 *      "the parameter "delay" is missing"
 *  13. **template.update 的 macros 是整体替换**，不是合并！
 *      只传部分宏 → 其余宏被清空 → 依赖它们的项立刻报 "unknown user macro"
 *      → 每次更新模板必须传**全量**宏
 *  14. item.delete / host.delete 的 params 必须是**裸数组**：
 *      item.delete([123]) ✓ / item.delete({itemids:[123]}) ✗
 *      （本仓库 zabbix.js 的封装对 delete 方法做了特殊处理，见 deleteById）
 *   15. **external 通道的解析宏必须是「双段 ERE」**，与 SSH/Telnet 的单段 REGSUB 不同：
 *        脚本用 LINE_RE 定位输出行，再用 NUM_RE 从该行提数。
 *        用单段 REGSUB 正则去 grep -E **匹配不到** → 脚本返回 ZBX_NOTSUPPORTED，
 *        Zabbix 报 'Value of type "string" is not suitable for value type
 *        "Numeric (float)". Value "ZBX_NOTSUPPORTED"'。
 *        → 两条通道必须用各自的解析宏（RE / ERE）。
 *   16. **模板级 delay 宏可用**（生产实测：模板 item 的 delay 写成 "{$CLI.CPU.DELAY}"
 *        创建成功，继承到主机后仍为宏形式，并按**主机级宏**的值调度）→
 *        「每台不同相位」= 模板给默认相位 + 主机级宏覆盖。
 *
 * 【异常处理怎么落地】
 *
 * Zabbix 8.0 的 preprocessing 步骤**没有 error_msg 字段**（实测 API 拒绝：
 * "unexpected parameter "error_msg""），也没有 item 级 defaults 字段。
 * error_handler 只能取整数、不能是宏。
 *
 * → 所以「解析失败时的行为」用**平台侧**表达：
 *   · REGSUB 的 error_handler 固定为 0（丢弃该值）→ Zabbix 侧表现为「无值」
 *   · 平台 `lib/host-metrics.js` 对「无值」按契约显示「—」
 *   · 若某厂商需要「失败时回落到某个数值」，由平台侧按
 *     `{$CLI.CPU.DEFAULT}` / `{$CLI.MEM.DEFAULT}` 宏回落
 *   （宏仍然进 Zabbix 主机级，方便 Zabbix 侧排查与后续升级原生支持）
 */

const zabbix = require('./zabbix');

/** 平台认的契约 key —— 只有这两个能让 CPU / 内存指标显示出来 */
const CONTRACT_KEYS = {
  cpu: 'system.cpu.util',
  mem: 'vm.memory.util'
};

/** 模板技术名 → 展示名 */
const TEMPLATE_NAMES = {
  ssh: 'CLI 参数采集（SSH）',
  telnet: 'CLI 参数采集（Telnet）',
  external: 'CLI 参数采集（外部脚本）'
};

/** 模板技术名（存进 Zabbix 的 host 字段，不可改） */
const TEMPLATE_KEYS = {
  ssh: 'CLI_PARAM_TPL_SSH',
  telnet: 'CLI_PARAM_TPL_TELNET',
  external: 'CLI_PARAM_TPL_EXTERNAL'
};

/**
 * 老 Comware 只支持老算法，libssh 默认算法集直接协商失败。
 * 这是 H3C 全系的共同约束，作为模板默认值下发。
 */
const SSH_OPTS =
  'KexAlgorithms=diffie-hellman-group14-sha1,diffie-hellman-group-exchange-sha1;' +
  'HostkeyAlgorithms=ssh-rsa;Ciphers=aes128-cbc,3des-cbc;MACs=hmac-sha1';

/**
 * 模板级用户宏 = **默认值**。
 * 主机只覆盖自己不一样的部分 —— 这样模板承担通用默认，主机只表达差异。
 *
 * ⚠️ delay/timeout 虽然 Zabbix 支持宏，但实测**只有主机级定义才生效**，
 *    所以这两项在模板里也保留一份（作为文档与兜底），迁移时主机级会写实值。
 */
const TEMPLATE_MACROS = {
  // ── 连接信息 ──
  '{$CLI.HOST}': { value: '', description: '设备管理地址（必填，主机覆盖）' },
  '{$CLI.PORT}': { value: '22', description: '采集端口：SSH 22 / Telnet 23' },
  '{$CLI.USER}': { value: '', description: '登录用户名（必填，主机覆盖）' },
  '{$CLI.PASS}': { value: '', description: '登录口令（必填，主机覆盖）' },
  '{$CLI.PROTO}': { value: 'ssh', description: '外部脚本通道协议：ssh / telnet' },
  '{$CLI.SSH.OPTS}': { value: SSH_OPTS, description: 'SSH 算法协商选项（老设备必需）' },

  // ── 命令 / 参数 ──
  '{$CLI.CPU.CMD}': { value: 'display cpu', description: 'CPU 采集命令（external 通道用 %0A 表示换行）' },
  '{$CLI.MEM.CMD}': { value: 'display memory | include Used', description: '内存采集命令（external 通道用 %0A 表示换行）' },
  // 接口采集（CLI 通道）：设备不支持标准 SNMP 接口 MIB（如 Raisecom ROS）时，
  // 由 Telnet 主项执行该命令，原始输出交给依赖型 LLD 的 JavaScript 预处理解析
  '{$CLI.IF.CMD}': { value: 'terminal page-break disable\nshow interface', description: '接口采集命令（CLI，多行用换行分隔）' },

  // ── 返回解析 ──
  // SSH / Telnet：脚本返回原始文本，由 Zabbix REGSUB 抠数（单段正则，捕获组 \1 为数值）
  // external   ：脚本自己抠数并返回纯数值 → 正则是双段 "<行匹配ERE>|<数字提取ERE>"，不加 REGSUB
  '{$CLI.CPU.RE}': {
    value: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    description: 'CPU 输出正则（SSH/Telnet：REGSUB 单段，捕获组 \\1 为数值）'
  },
  '{$CLI.MEM.RE}': {
    value: 'Used Rate:[^\\r\\n]*?(\\d+)%',
    description: '内存输出正则（SSH/Telnet：REGSUB 单段，捕获组 \\1 为数值）'
  },
  '{$CLI.CPU.OUT}': { value: '\\1', description: 'CPU 提取模板（REGSUB 替换串，默认取捕获组 1）' },
  '{$CLI.MEM.OUT}': { value: '\\1', description: '内存提取模板（REGSUB 替换串，默认取捕获组 1）' },
  '{$CLI.CPU.ERE}': {
    value: '[0-9]+% in last 5 seconds|:[ ]*[0-9]+',
    description: 'CPU 外部脚本解析（双段 ERE：行匹配|数字提取）'
  },
  '{$CLI.MEM.ERE}': {
    value: 'Used Rate:[ ]*[0-9]+%|:[ ]*[0-9]+',
    description: '内存外部脚本解析（双段 ERE：行匹配|数字提取）'
  },

  // ── 数值语义：结果 = 系数 × 采集值 + 偏移 ──
  // 直取（设备给已用率）：系数 1 / 偏移 0
  // 取反（设备给空闲率）：系数 -1 / 偏移 100  →  100 - x
  '{$CLI.CPU.COEF}': { value: '1', description: 'CPU 系数：结果 = 系数 × 采集值 + 偏移' },
  '{$CLI.CPU.OFFSET}': { value: '0', description: 'CPU 偏移：结果 = 系数 × 采集值 + 偏移' },
  '{$CLI.MEM.COEF}': { value: '1', description: '内存系数：直取=1，取反（100-x）=-1' },
  '{$CLI.MEM.OFFSET}': { value: '0', description: '内存偏移：直取=0，取反（100-x）=100' },

  // ── 异常处理与默认值（平台侧回落；Zabbix 8.0 无原生 error_msg）──
  '{$CLI.CPU.DEFAULT}': { value: '0', description: 'CPU 采集失败时的回落默认值' },
  '{$CLI.MEM.DEFAULT}': { value: '0', description: '内存采集失败时的回落默认值' },

  // ── 调度 ──
  '{$CLI.CPU.DELAY}': { value: '0;m5-59/5', description: 'CPU 采集间隔（相位错开，避免并发顶掉）' },
  '{$CLI.MEM.DELAY}': { value: '0;m6-59/5', description: '内存采集间隔（必须与 CPU 不同余数）' },
  '{$CLI.IF.DELAY}': { value: '3m', description: '接口采集间隔（CLI，show interface）' },
  '{$CLI.BRIDGE.DELAY}': { value: '1m', description: '契约桥接项计算间隔' },
  '{$CLI.TIMEOUT}': { value: '60s', description: '单次采集超时' }
};

/**
 * 三通道定义。
 *
 * master key 里的宏顺序固定；**桥接公式必须与 key 逐字一致**（含宏形式）。
 *
 * 每条通道声明自己「怎么连、怎么解析」：
 *   · SSH / Telnet —— 命令走 params（可用宏），解析走 REGSUB 预处理（RE 宏）
 *   · external    —— 命令与解析都走 key（脚本自己抠数，ERE 双段宏）
 */
const CHANNELS = {
  ssh: {
    masterType: 13,
    masterKey: (kind) => `ssh.run[${kind},{$CLI.HOST},{$CLI.PORT},,"{$CLI.SSH.OPTS}"]`,
    /** 解析宏后缀：RE = REGSUB 单段；ERE = 外部脚本双段 */
    parseSuffix: 'RE',
    /** 命令是否放进 key（external 是） */
    cmdInKey: false
  },
  telnet: {
    masterType: 14,
    masterKey: (kind) => `telnet.run[${kind},{$CLI.HOST},{$CLI.PORT}]`,
    parseSuffix: 'RE',
    cmdInKey: false
  },
  external: {
    masterType: 10,
    // external check：脚本名首段必须字面量（Zabbix 按 key 首段找脚本），参数段可用宏
    // 命令与正则各占一段（带引号），多行命令用 %0A 转义
    masterKey: (kind) => {
      const K = kind.toUpperCase();
      return 'net-collect.sh[{$CLI.HOST},{$CLI.PORT},{$CLI.PROTO},{$CLI.USER},{$CLI.PASS},' +
        `"{$CLI.${K}.CMD}","{$CLI.${K}.ERE}"]`;
    },
    parseSuffix: 'ERE',
    cmdInKey: true
  }
};

/**
 * 厂商方言表 —— 「厂商/型号 → 命令 + 正则 + 数值语义」。
 *
 * 这些是**可在主机级覆盖的默认值**；新增厂商只需在此加一行。
 *
 * ⚠️ 三条通道的「返回解析」语义不同（生产实测，见文件头）：
 *   SSH / Telnet：脚本返回**原始文本**，由 Zabbix 的 REGSUB 预处理抠数
 *                 → cpuRe / memRe 是**单段**正则，捕获组 \1 即为数值
 *   external   ：脚本自己 grep -E 抠数，返回**纯数值**
 *                 → extCpuRe / extMemRe 是**双段** "<行匹配ERE>|<数字提取ERE>"
 *                   脚本用前半段定位输出行，再用后半段从该行提数
 *                 → 且不需要 REGSUB 预处理
 *
 * ⚠️ 双段 ERE 的两段都必须能在真实输出上命中，否则脚本返回 ZBX_NOTSUPPORTED。
 */
const VENDORS = {
  h3c520: {
    label: 'H3C Comware 5.20',
    cpuCmd: 'display cpu',
    memCmd: 'display memory | include Used',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Used Rate:[^\\r\\n]*?(\\d+)%',
    // 行匹配 "[0-9]+% in last 5 seconds"；数字提取 ":[ ]*[0-9]+"
    extCpuRe: '[0-9]+% in last 5 seconds|:[ ]*[0-9]+',
    extMemRe: 'Used Rate:[ ]*[0-9]+%|:[ ]*[0-9]+',
    memCoef: '1',
    memOffset: '0'
  },
  h3c520raw: {
    // 部分老 Comware（如 10836，Copyright 2004-2010）的 `| include` 过滤不生效，
    // 命令会把版权 banner 一起吐回一大坨文本；直接用不带管道的命令，输出只有 4 行。
    label: 'H3C Comware 5.20（不过滤）',
    cpuCmd: 'display cpu',
    memCmd: 'display memory',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Used Rate:[^\\r\\n]*?(\\d+)%',
    extCpuRe: '[0-9]+% in last 5 seconds|:[ ]*[0-9]+',
    extMemRe: 'Used Rate:[ ]*[0-9]+%|:[ ]*[0-9]+',
    memCoef: '1',
    memOffset: '0'
  },
  h3c7x: {
    // 7.x 只给 FreeRatio（空闲率）→ 已用率 = 100 - x
    label: 'H3C Comware 7.x',
    cpuCmd: 'display cpu',
    memCmd: 'display memory | include Mem:',
    cpuRe: '[^\\r\\n]*?(\\d+)% in last 5 seconds[^\\r\\n]*',
    memRe: 'Mem:[^\\r\\n]*?([\\d.]+)%',
    extCpuRe: '[0-9]+% in last 5 seconds|:[ ]*[0-9]+',
    extMemRe: 'Mem:[^%]*[0-9]+\\.[0-9]+%|:[ ]*[0-9]+\\.[0-9]+',
    memCoef: '-1',
    memOffset: '100'
  },
  ros: {
    // 锐捷 ROS：先关分页，否则非交互会话会被 --More-- 顶掉
    label: '锐捷 ROS',
    cpuCmd: 'terminal page-break disable\nshow cpu-utilization',
    memCmd: 'terminal page-break disable\nshow memory',
    cpuRe: 'Last 5 seconds CPU utilization:[^\\r\\n]*?(\\d+)%',
    memRe: 'memory utilization[ ]*:[^\\r\\n]*?([\\d.]+)%',
    extCpuRe: 'Last 5 seconds CPU utilization:[ ]*[0-9]+%|:[ ]*[0-9]+',
    extMemRe: 'memory utilization[ ]*:[ ]*[0-9]+\\.[0-9]+%|:[ ]*[0-9]+\\.[0-9]+',
    memCoef: '1',
    memOffset: '0'
  },
  vrp: {
    // 华为/未来 VRP：display cpu 输出很长，用更短的 display cpu-usage
    label: '华为 / FutureMatrix VRP',
    cpuCmd: 'display cpu-usage',
    memCmd: 'display memory | include Percentage',
    cpuRe: 'CPU Usage[ ]+:[ ]+(\\d+)%',
    memRe: 'Memory Using Percentage Is:[ ]+(\\d+)%',
    extCpuRe: 'CPU Usage[ ]+:[ ]+[0-9]+%|:[ ]*[0-9]+',
    extMemRe: 'Memory Using Percentage Is:[ ]*[0-9]+%|Is:[ ]*[0-9]+',
    memCoef: '1',
    memOffset: '0'
  }
};

/**
 * external check 的命令要放进 item key —— **key 里不能有换行**，
 * 多行命令用 %0A 转义（脚本内 printf '%b' 解码回真换行）。
 */
/* ────────────────────────────────────────────────────────────────────────────
 * CLI 接口采集（Telnet 主项 + 依赖型 LLD + JavaScript 预处理）
 *
 * 适用：设备不响应标准 SNMP 接口 MIB（如三台 Raisecom ROS 交换机），
 * 无法用 SNMP 采集接口状态 / 备注 / 速率 / 双工 / 流量，只能 Telnet 登录
 * 执行 `show interface`。
 *
 * 结构（全部挂在 Telnet 模板下，主机只提供连接宏）：
 *   telnet.run[ifaces,{$CLI.HOST},{$CLI.PORT}]  主项 type=14 value_type=4（原始文本）
 *        │
 *        ├─ net.if.cli.discovery  依赖型 LLD（type=18, delay=0）
 *        │     预处理 JavaScript(type=21)：把文本解析成 JSON 数组
 *        │     每个接口：{#IFNAME} {#IFALIAS} {#SNMPINDEX}(顺序号) {#IFSTATUS}
 *        │               {#IFSPEED} {#IFDUPLEX} {#IFIN} {#IFOUT} {#IFINERR} ...
 *        │
 *        └─ 9 个依赖型监控项原型（type=18, delay=0, master=主项）
 *               key / name 与 SNMP 模板保持一致（net.if.in[ifHCInOctets.N] 等），
 *               平台 host-detail 零改动即可识别；名称括号内即备注。
 *               每个原型用 JavaScript 预处理按 {#IFNAME} 从原始文本里取一个字段。
 *
 * Zabbix 8.0 实测结论（生产逐条验证）：
 *   · 预处理 type=21 是 JavaScript（type=10 是 Change per second，type=1 是乘数）
 *   · LLD 宏在监控项原型的预处理参数里会被替换（{#IFNAME} 可写进 JS 字符串）
 *   · 依赖型 LLD 规则创建时**不接受** value_type / history / trends 字段
 *   · itemprototype.create 用 ruleid 指定发现规则（discoveryid 不行）
 *   · 文本主项约 32KB，history 只留 1h（避免历史表膨胀）
 *   · 设备自报的 "last 300 sec input/output rate" 已是 bits/sec，直接取用，
 *     不必再算计数器差值（也避免设备重启计数器归零导致的跳变）
 *   · 解析只保留有 "MAU Type is ..." 的物理口，VLAN / loopback / NULL0 不进表
 *   · 双工实测值 full/half 才映射 2/1，其余（--- / 未知）一律 3=未知，不臆测
 * ──────────────────────────────────────────────────────────────────────────── */

/** 仅 Telnet 通道启用接口采集（Raisecom ROS 的 `show interface` 文本格式） */
const CLI_IF_CHANNEL = 'telnet';
const CLI_IF_MASTER_KEY = 'telnet.run[ifaces,{$CLI.HOST},{$CLI.PORT}]';
const CLI_IF_LLD_KEY = 'net.if.cli.discovery';

/** 依赖型 LLD 的 JavaScript 预处理：`show interface` 原始文本 → JSON 数组 */
const CLI_IF_LLD_JS = String.raw`
var t = String(value).replace(/\r/g, '');
var lines = t.split('\n');
var list = [];
var cur = null;
function flush() {
  if (!cur) return;
  if (cur.physical) {
    cur.index = list.length + 1;
    list.push(cur);
  }
  cur = null;
}
for (var i = 0; i < lines.length; i++) {
  var l = lines[i];
  var h = l.match(/^\s*([A-Za-z][A-Za-z0-9\/\.\-]*)\s+is\s+(UP|DOWN),\s+administrative status is\s+(UP|DOWN)\s*$/i);
  if (h) {
    flush();
    cur = {name: h[1], status: (h[2].toUpperCase() === 'UP' ? 1 : 2), alias: '', speed: 0, duplex: 3, inbps: 0, outbps: 0, inerr: 0, outerr: 0, indisc: 0, outdisc: 0, physical: false};
    continue;
  }
  if (!cur) continue;
  var m;
  if ((m = l.match(/^\s*Description is\s+"(.*)"\s*$/))) { cur.alias = m[1]; continue; }
  if ((m = l.match(/MAU Type is\s+\S+,\s*duplex\s+[A-Za-z]+\(([^)]*)\),\s*speed\s+([A-Za-z0-9]+)\(([^)]*)\)/i))) {
    cur.physical = true;
    var d = m[1].toLowerCase();
    cur.duplex = (d === 'full' ? 2 : (d === 'half' ? 1 : 3));
    var act = m[3].toUpperCase();
    var sm = act.match(/^(\d+(?:\.\d+)?)([MGT]?)$/);
    if (sm && sm[2]) {
      cur.speed = Math.round(parseFloat(sm[1]) * (sm[2] === 'G' ? 1000000000 : (sm[2] === 'M' ? 1000000 : 1000000000)));
    } else {
      var cfg = m[2].toUpperCase();
      if (/^\d+$/.test(cfg)) cur.speed = parseFloat(cfg) * 1000000;
    }
    continue;
  }
  if ((m = l.match(/last 300 sec input rate\s+(\d+)\s+bits\/sec/i))) { cur.inbps = parseFloat(m[1]); continue; }
  if ((m = l.match(/last 300 sec output rate\s+(\d+)\s+bits\/sec/i))) { cur.outbps = parseFloat(m[1]); continue; }
  if ((m = l.match(/^\s*(\d+)\s+drop,\s*(\d+)\s+crcerr/i))) { cur.indisc = parseFloat(m[1]); cur.inerr = parseFloat(m[2]); continue; }
  if ((m = l.match(/^\s*(\d+)\s+error,\s*(\d+)\s+discard/i))) { cur.outerr = parseFloat(m[1]); cur.outdisc = parseFloat(m[2]); continue; }
}
flush();
var out = [];
for (var j = 0; j < list.length; j++) {
  var x = list[j];
  var o = {};
  o['{#IFNAME}'] = x.name;
  o['{#IFALIAS}'] = x.alias;
  o['{#SNMPINDEX}'] = String(x.index);
  o['{#IFSTATUS}'] = String(x.status);
  o['{#IFSPEED}'] = String(x.speed);
  o['{#IFDUPLEX}'] = String(x.duplex);
  o['{#IFIN}'] = String(x.inbps);
  o['{#IFOUT}'] = String(x.outbps);
  o['{#IFINERR}'] = String(x.inerr);
  o['{#IFOUTERR}'] = String(x.outerr);
  o['{#IFINDISC}'] = String(x.indisc);
  o['{#IFOUTDISC}'] = String(x.outdisc);
  out.push(o);
}
return JSON.stringify(out);
`.trim();

/** 每个原型只取一个字段：按 {#IFNAME} 定位接口块后匹配对应行 */
const CLI_IF_FIELD_JS = {
  status: "if (on) { out = (h[2].toUpperCase() === 'UP' ? 1 : 2); break; }",
  inbps: "m = l.match(/last 300 sec input rate\\s+(\\d+)\\s+bits\\/sec/i); if (m) { out = parseFloat(m[1]); break; }",
  outbps: "m = l.match(/last 300 sec output rate\\s+(\\d+)\\s+bits\\/sec/i); if (m) { out = parseFloat(m[1]); break; }",
  speed: ("m = l.match(/MAU Type is\\s+\\S+,\\s*duplex\\s+[A-Za-z]+\\(([^)]*)\\),\\s*speed\\s+([A-Za-z0-9]+)\\(([^)]*)\\)/i);"
    + " if (m) { var act = m[3].toUpperCase(); var sm = act.match(/^(\\d+(?:\\.\\d+)?)([MGT]?)$/);"
    + " if (sm && sm[2]) { out = Math.round(parseFloat(sm[1]) * (sm[2] === 'G' ? 1000000000 : (sm[2] === 'M' ? 1000000 : 1000000000))); }"
    + " else { var cfg = m[2].toUpperCase(); if (/^\\d+$/.test(cfg)) out = parseFloat(cfg) * 1000000; } break; }"),
  duplex: ("m = l.match(/duplex\\s+[A-Za-z]+\\(([^)]*)\\)/i);"
    + " if (m) { var d = m[1].toLowerCase(); out = (d === 'full' ? 2 : (d === 'half' ? 1 : 3)); break; }"),
  inerr: "m = l.match(/^\\s*(\\d+)\\s+drop,\\s*(\\d+)\\s+crcerr/i); if (m) { out = parseFloat(m[2]); break; }",
  indisc: "m = l.match(/^\\s*(\\d+)\\s+drop,\\s*(\\d+)\\s+crcerr/i); if (m) { out = parseFloat(m[1]); break; }",
  outerr: "m = l.match(/^\\s*(\\d+)\\s+error,\\s*(\\d+)\\s+discard/i); if (m) { out = parseFloat(m[1]); break; }",
  outdisc: "m = l.match(/^\\s*(\\d+)\\s+error,\\s*(\\d+)\\s+discard/i); if (m) { out = parseFloat(m[2]); break; }"
};

/** 生成某个字段的 JavaScript 预处理脚本 */
function cliInterfaceProtoJs(kind) {
  const code = CLI_IF_FIELD_JS[kind];
  if (!code) throw new Error(`未知接口字段：${kind}`);
  return [
    'var name = "{#IFNAME}";',
    "var lines = String(value).replace(/\\r/g, '').split('\\n');",
    'var on = false, out = 0, m;',
    'for (var i = 0; i < lines.length; i++) {',
    '  var l = lines[i];',
    '  var h = l.match(/^\\s*([A-Za-z][A-Za-z0-9\\/\\.\\-]*)\\s+is\\s+(UP|DOWN),\\s+administrative status is\\s+(UP|DOWN)\\s*$/i);',
    `  if (h) { on = (h[1] === name); ${code} continue; }`,
    '  if (!on) continue;',
    `  ${code}`,
    '}',
    'return out;'
  ].join('\n');
}

/** 接口监控项原型清单（key / name 与 SNMP 模板一致，平台零改动识别） */
const CLI_IF_PROTOS = [
  { key: 'net.if.in[ifHCInOctets.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Bits received', units: 'bps', history: '31d', trends: '365d', kind: 'inbps' },
  { key: 'net.if.out[ifHCOutOctets.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Bits sent', units: 'bps', history: '31d', trends: '365d', kind: 'outbps' },
  { key: 'net.if.status[ifOperStatus.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Operational status', units: '', history: '31d', trends: '0', kind: 'status' },
  { key: 'net.if.speed[ifHighSpeed.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Speed', units: 'bps', history: '31d', trends: '0', kind: 'speed' },
  { key: 'net.if.duplex[dot3StatsDuplexStatus.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Duplex mode', units: '', history: '31d', trends: '0', kind: 'duplex' },
  { key: 'net.if.in.errors[ifInErrors.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Inbound packets with errors', units: '', history: '31d', trends: '365d', kind: 'inerr' },
  { key: 'net.if.out.errors[ifOutErrors.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Outbound packets with errors', units: '', history: '31d', trends: '365d', kind: 'outerr' },
  { key: 'net.if.in.discards[ifInDiscards.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Inbound packets discarded', units: '', history: '31d', trends: '365d', kind: 'indisc' },
  { key: 'net.if.out.discards[ifOutDiscards.{#SNMPINDEX}]', name: 'Interface {#IFNAME}({#IFALIAS}): Outbound packets discarded', units: '', history: '31d', trends: '365d', kind: 'outdisc' }
];

/** 接口采集主项（Telnet 登录执行 {$CLI.IF.CMD}，返回原始文本） */
function interfaceMasterSpec() {
  return {
    name: '接口采集主项（CLI）',
    key_: CLI_IF_MASTER_KEY,
    type: 14,
    value_type: 4,
    authtype: 0,
    username: '{$CLI.USER}',
    password: '{$CLI.PASS}',
    params: '{$CLI.IF.CMD}',
    delay: '{$CLI.IF.DELAY}',
    timeout: '{$CLI.TIMEOUT}',
    history: '1h',
    trends: '0',
    status: 0,
    description: 'Telnet 登录设备执行 {$CLI.IF.CMD}，原始输出供依赖型 LLD（net.if.cli.discovery）解析为接口监控项。适用于无 SNMP 接口 MIB 的设备（如 Raisecom ROS）。'
  };
}

/**
 * 在模板上创建 / 更新接口采集（主项 + 依赖型 LLD + 9 个原型）。
 * 仅 Telnet 通道调用（Raisecom ROS 文本格式）。
 */
async function ensureInterfaceCollection(templateid) {
  // 1) 主项
  const items = await zabbix.call('item.get', {
    hostids: [templateid],
    output: ['itemid', 'key_'],
    search: { key_: 'telnet.run[ifaces' }
  }, { timeout: 60000 });
  const masterSpec = interfaceMasterSpec();
  let masterId = items && items[0] ? items[0].itemid : null;
  if (masterId) {
    await zabbix.call('item.update', Object.assign({ itemid: Number(masterId) }, {
      name: masterSpec.name, type: masterSpec.type, value_type: masterSpec.value_type,
      username: masterSpec.username, password: masterSpec.password, params: masterSpec.params,
      delay: masterSpec.delay, timeout: masterSpec.timeout, history: masterSpec.history,
      trends: masterSpec.trends, status: masterSpec.status, description: masterSpec.description
    }), { timeout: 60000 });
  } else {
    const r = await zabbix.call('item.create', Object.assign({ hostid: templateid }, masterSpec), { timeout: 60000 });
    masterId = r.itemids[0];
  }

  // 2) 依赖型 LLD 规则（⚠️ 创建时不接受 value_type / history / trends）
  const rules = await zabbix.call('discoveryrule.get', {
    hostids: [templateid],
    output: ['itemid', 'key_'],
    filter: { key_: CLI_IF_LLD_KEY }
  }, { timeout: 60000 });
  const lldBody = {
    name: '发现网络接口（CLI）',
    type: 18,
    master_itemid: Number(masterId),
    delay: '0',
    lifetime: '7d',
    status: 0,
    preprocessing: [{ type: 21, params: CLI_IF_LLD_JS, error_handler: 0, error_handler_params: '' }]
  };
  let lldId;
  if (rules && rules[0]) {
    lldId = rules[0].itemid;
    await zabbix.call('discoveryrule.update', Object.assign({ itemid: Number(lldId) }, lldBody), { timeout: 60000 });
  } else {
    const r = await zabbix.call('discoveryrule.create', Object.assign({ hostid: templateid, key_: CLI_IF_LLD_KEY }, lldBody), { timeout: 60000 });
    lldId = r.itemids[0];
  }

  // 3) 接口监控项原型
  const existing = await zabbix.call('itemprototype.get', {
    discoveryids: [lldId],
    output: ['itemid', 'key_']
  }, { timeout: 60000 });
  const byKey = new Map((existing || []).map((p) => [String(p.key_), p.itemid]));
  for (const p of CLI_IF_PROTOS) {
    const body = {
      hostid: templateid,
      name: p.name,
      key_: p.key,
      type: 18,
      master_itemid: Number(masterId),
      value_type: 3,
      units: p.units,
      delay: '0',
      history: p.history,
      trends: p.trends,
      status: 0,
      preprocessing: [{ type: 21, params: cliInterfaceProtoJs(p.kind), error_handler: 0, error_handler_params: '' }]
    };
    if (byKey.has(p.key)) {
      await zabbix.call('itemprototype.update', Object.assign({ itemid: Number(byKey.get(p.key)) }, body), { timeout: 60000 });
    } else {
      await zabbix.call('itemprototype.create', Object.assign({ ruleid: lldId }, body), { timeout: 60000 });
    }
  }
  return { master: String(masterId), lld: String(lldId), protos: CLI_IF_PROTOS.length };
}

function encodeExternalCmd(cmd) {
  return String(cmd || '').replace(/\r?\n/g, '%0A');
}

/** 宏 → 分类（供界面分组展示） */
const MACRO_GROUPS = [
  { key: 'connection', label: '连接信息', macros: ['{$CLI.HOST}', '{$CLI.PORT}', '{$CLI.USER}', '{$CLI.PASS}', '{$CLI.PROTO}', '{$CLI.SSH.OPTS}'] },
  { key: 'command', label: '命令 / 参数', macros: ['{$CLI.CPU.CMD}', '{$CLI.MEM.CMD}', '{$CLI.IF.CMD}'] },
  { key: 'parse', label: '返回解析（SSH/Telnet）', macros: ['{$CLI.CPU.RE}', '{$CLI.MEM.RE}', '{$CLI.CPU.OUT}', '{$CLI.MEM.OUT}'] },
  { key: 'parse-ext', label: '返回解析（外部脚本）', macros: ['{$CLI.CPU.ERE}', '{$CLI.MEM.ERE}'] },
  { key: 'semantics', label: '数值语义', macros: ['{$CLI.CPU.COEF}', '{$CLI.CPU.OFFSET}', '{$CLI.MEM.COEF}', '{$CLI.MEM.OFFSET}'] },
  { key: 'error', label: '异常处理与默认值', macros: ['{$CLI.CPU.DEFAULT}', '{$CLI.MEM.DEFAULT}'] },
  { key: 'schedule', label: '采集调度', macros: ['{$CLI.CPU.DELAY}', '{$CLI.MEM.DELAY}', '{$CLI.IF.DELAY}', '{$CLI.BRIDGE.DELAY}', '{$CLI.TIMEOUT}'] }
];

/* ────────────────────────────────────────────────────────────────────────────
 * 工具
 * ──────────────────────────────────────────────────────────────────────────── */

/** 该通道的 master key（external 通道同样用宏） */
function masterKeyOf(channel, kind) {
  const ch = CHANNELS[channel];
  return ch ? ch.masterKey(kind) : '';
}

/**
 * 桥接公式：结果 = 系数 × 采集值 + 偏移。
 *
 * 为什么用「系数+偏移」而不是「前缀宏」：
 *   Zabbix 公式**不能以宏开头**（实测 "incorrect expression starting from"），
 *   而「系数×值+偏移」把换算语义参数化，且直取(1,0)/取反(-1,100)统一表达。
 *
 * ⚠️ **为什么始终用仿射式，不用「直取时省略系数」的简写**：
 *   模板是**多台设备共享**的，公式写死成 `last(//x)` 就无法按主机切换换算语义。
 *   而 Comware 7.x 的内存是 FreeRatio（需 100−x），与 5.20 的 Used Rate（直取）不同。
 *   → 公式恒为 `{$CLI.*.COEF} * last(//x) + {$CLI.*.OFFSET}`，
 *     系数/偏移在主机级宏里，直取的主机写 1/0（等价于直取），
 *     需要取反的主机写 -1/100。
 *
 * @param {string} channel
 * @param {string} kind      cpu | mem
 * @param {string} masterKey master 项的 key（宏形式）
 * @param {Object} [opts]    { coef, offset }（仅用于测试与文档说明，公式本身恒为仿射式）
 */
function buildBridgeFormula(channel, kind, masterKey, opts) {
  const K = kind.toUpperCase();
  return `{$CLI.${K}.COEF} * last(//${masterKey}) + {$CLI.${K}.OFFSET}`;
}

/**
 * 构造该设备的**主机级宏**清单。
 *
 * 只写与模板默认值不同的部分 —— 模板承担通用默认，主机只表达差异。
 *
 * ⚠️ 解析宏按通道分开写：
 *   SSH / Telnet → {$CLI.*.RE}（单段 REGSUB）
 *   external    → {$CLI.*.ERE}（双段 ERE）
 *   写错通道 → 脚本 grep 不到 → ZBX_NOTSUPPORTED（生产实测踩过）。
 *
 * ⚠️ delay / timeout 即使与模板默认相同也**必须写**：
 *    主机级宏会覆盖模板级宏，是「每台不同相位」的唯一生效点。
 */
function buildHostMacros(profile, ip) {
  const v = VENDORS[profile.vendor];
  if (!v) throw new Error(`未知厂商方言：${profile.vendor}`);
  const channel = profile.channel;
  const ch = CHANNELS[channel];
  if (!ch) throw new Error(`未知采集通道：${channel}`);
  const isExternal = channel === 'external';
  const macros = [];

  const put = (name, value) => {
    if (value === undefined || value === null || value === '') return;
    const def = TEMPLATE_MACROS[name];
    if (def && def.value === value) return;   // 与模板默认一致 → 不写
    macros.push({ macro: name, value: String(value), type: 0 });
  };

  // 连接信息（每台都要给）
  macros.push({ macro: '{$CLI.HOST}', value: ip, type: 0 });
  macros.push({ macro: '{$CLI.USER}', value: profile.user, type: 0 });
  macros.push({ macro: '{$CLI.PASS}', value: profile.pass, type: 0 });

  if (profile.port) put('{$CLI.PORT}', profile.port);
  // ⚠️ external 通道的 PROTO **必须主机级写**：
  //   ① 协议是设备属性（同一模板下可能 ssh / telnet 不同）
  //   ② 平台的「参数来源」标注靠主机级宏解析 external key 第 3 段的协议
  //      （模板级宏不在 hostmacro 表里，取不到 → 标注会漏掉该设备）
  if (isExternal) {
    macros.push({ macro: '{$CLI.PROTO}', value: String(profile.proto || 'ssh'), type: 0 });
  }

  // 命令：external 通道的命令要放进 key，不能含换行 → 用 %0A 转义
  const cpuCmd = isExternal ? encodeExternalCmd(v.cpuCmd) : v.cpuCmd;
  const memCmd = isExternal ? encodeExternalCmd(v.memCmd) : v.memCmd;
  put('{$CLI.CPU.CMD}', cpuCmd);
  put('{$CLI.MEM.CMD}', memCmd);

  // 返回解析：external 用双段 ERE，其余用 REGSUB 单段
  const K = kind => kind.toUpperCase();
  put(`{$CLI.${K('cpu')}.${ch.parseSuffix}}`, isExternal ? v.extCpuRe : v.cpuRe);
  put(`{$CLI.${K('mem')}.${ch.parseSuffix}}`, isExternal ? v.extMemRe : v.memRe);

  // 数值语义：直取(1,0) / 取反(-1,100)
  // ⚠️ 桥接公式**恒为仿射式**（模板多机共享，不能按主机改公式形态），
  //    所以系数/偏移必须由**主机级宏**决定 —— 模板默认是 1/0（直取）。
  put('{$CLI.MEM.COEF}', v.memCoef);
  put('{$CLI.MEM.OFFSET}', v.memOffset);
  if (v.cpuCoef !== undefined) put('{$CLI.CPU.COEF}', v.cpuCoef);
  if (v.cpuOffset !== undefined) put('{$CLI.CPU.OFFSET}', v.cpuOffset);

  // 异常处理：默认值
  if (profile.defaults) {
    put('{$CLI.CPU.DEFAULT}', profile.defaults.cpu);
    put('{$CLI.MEM.DEFAULT}', profile.defaults.mem);
  }

  // 调度：delay/timeout **必须主机级**（主机级宏覆盖模板级）
  if (profile.delay) {
    macros.push({ macro: '{$CLI.CPU.DELAY}', value: String(profile.delay.cpu), type: 0 });
    macros.push({ macro: '{$CLI.MEM.DELAY}', value: String(profile.delay.mem), type: 0 });
  }
  macros.push({ macro: '{$CLI.TIMEOUT}', value: String(profile.timeout || '60s'), type: 0 });
  macros.push({ macro: '{$CLI.BRIDGE.DELAY}', value: String(profile.bridgeDelay || '1m'), type: 0 });

  return macros;
}

/* ────────────────────────────────────────────────────────────────────────────
 * 模板读写
 * ──────────────────────────────────────────────────────────────────────────── */

/** 找模板（按技术名） */
async function findTemplate(channel) {
  const tech = TEMPLATE_KEYS[channel];
  if (!tech) return null;
  const r = await zabbix.call('template.get', {
    filter: { host: tech },
    output: ['templateid', 'host', 'name']
  }, { timeout: 60000 });
  const list = Array.isArray(r) ? r : Object.values(r || {});
  return list[0] || null;
}

/** 模板内的 master item 定义 */
function masterItemSpec(channel, kind) {
  const ch = CHANNELS[channel];
  const key = masterKeyOf(channel, kind);
  const cmdMacro = `{$CLI.${kind.toUpperCase()}.CMD}`;

  const spec = {
    name: `${kind === 'cpu' ? 'CPU' : '内存'} 采集主项`,
    key_: key,
    type: ch.masterType,
    value_type: 0,
    units: '%',
    status: 0,
    // delay 一律走宏：模板级给默认值，主机级覆盖 → 每台可错开相位
    delay: `{$CLI.${kind.toUpperCase()}.DELAY}`
  };
  if (ch.masterType === 13 || ch.masterType === 14) {
    // SSH / Telnet agent：命令放 params，凭据放 username / password
    spec.authtype = 0;
    spec.username = '{$CLI.USER}';
    spec.password = '{$CLI.PASS}';
    spec.params = cmdMacro;
    spec.timeout = '{$CLI.TIMEOUT}';
  } else {
    // external check：命令与解析规则都在 key 里（脚本自己抠数，返回纯数值）
    spec.params = '';
    spec.timeout = '{$CLI.TIMEOUT}';
  }
  return spec;
}

/** 模板内的桥接项（契约）定义 */
function bridgeItemSpec(channel, kind, masterKey) {
  return {
    name: kind === 'cpu' ? 'CPU 使用率' : '内存使用率',
    key_: CONTRACT_KEYS[kind],
    type: 15,
    params: buildBridgeFormula(channel, kind, masterKey),
    value_type: 0,
    units: '%',
    status: 0,
    delay: '{$CLI.BRIDGE.DELAY}'
  };
}

/**
 * 创建 / 更新某通道的模板。
 *
 * ⚠️ template.update 的 macros 是**整体替换** → 必须传全量。
 *
 * @param {string} channel  ssh | telnet | external
 */
async function ensureTemplate(channel) {
  const existing = await findTemplate(channel);
  const macros = Object.entries(TEMPLATE_MACROS).map(([macro, def]) => ({
    macro, value: def.value, description: def.description, type: 0
  }));

  let templateid;
  if (existing) {
    templateid = existing.templateid;
    await zabbix.call('template.update', {
      templateid: Number(templateid),
      name: TEMPLATE_NAMES[channel],
      macros
    }, { timeout: 60000 });
  } else {
    const r = await zabbix.call('template.create', {
      host: TEMPLATE_KEYS[channel],
      name: TEMPLATE_NAMES[channel],
      groups: [{ groupid: '1' }],
      macros
    }, { timeout: 60000 });
    templateid = r.templateids[0];
  }

  // 写入 4 个监控项（2 master + 2 桥接）
  const items = await zabbix.call('item.get', {
    hostids: [templateid],
    output: ['itemid', 'key_', 'type']
  }, { timeout: 60000 });
  const byKey = new Map((items || []).map((i) => [String(i.key_), i]));

  for (const kind of ['cpu', 'mem']) {
    const master = masterItemSpec(channel, kind);
    const key = master.key_;

    let itemid = byKey.get(key) ? byKey.get(key).itemid : null;
    if (itemid) {
      await zabbix.call('item.update', {
        itemid: Number(itemid),
        name: master.name,
        type: master.type,
        authtype: master.authtype,
        username: master.username,
        password: master.password,
        params: master.params,
        delay: master.delay,
        timeout: master.timeout,
        value_type: master.value_type,
        units: master.units,
        status: master.status
      }, { timeout: 60000 });
    } else {
      const r = await zabbix.call('item.create', Object.assign({ hostid: templateid }, master), { timeout: 60000 });
      itemid = r.itemids[0];
      byKey.set(key, { itemid, key_: key });
    }

    // 返回解析：
    //   SSH / Telnet —— 脚本返回原始文本，用 REGSUB 预处理抠数（正则与提取串都走宏）
    //   external   —— 脚本自己抠数并返回纯数值，不需要预处理
    if (channel !== 'external') {
      const reMacro = `{$CLI.${kind.toUpperCase()}.RE}`;
      const outMacro = `{$CLI.${kind.toUpperCase()}.OUT}`;
      await zabbix.call('item.update', {
        itemid: Number(itemid),
        preprocessing: [{ type: 5, params: `${reMacro}\n${outMacro}`, error_handler: 0 }]
      }, { timeout: 60000 });
    }
    // 桥接项（契约）
    const bridge = bridgeItemSpec(channel, kind, key);
    const bExisting = byKey.get(bridge.key_);
    if (bExisting) {
      await zabbix.call('item.update', {
        itemid: Number(bExisting.itemid),
        name: bridge.name,
        params: bridge.params,
        delay: bridge.delay,
        value_type: bridge.value_type,
        units: bridge.units,
        status: bridge.status
      }, { timeout: 60000 });
    } else {
      await zabbix.call('item.create', Object.assign({ hostid: templateid }, bridge), { timeout: 60000 });
    }
  }

  // 接口采集（仅 Telnet 通道）：主项 + 依赖型 LLD + 9 个接口原型。
  // 设备不支持 SNMP 接口 MIB 时（Raisecom ROS 等），用 CLI 登录补齐接口监控。
  let interfaces = null;
  if (channel === CLI_IF_CHANNEL) {
    interfaces = await ensureInterfaceCollection(templateid);
  }

  return { templateid, name: TEMPLATE_NAMES[channel], techName: TEMPLATE_KEYS[channel], interfaces };
}

/**
 * 把某台主机迁移为「关联模板 + 主机级宏」。
 *
 * @param {string} hostid
 * @param {Object} profile  { channel, vendor, user, pass, port, delay, timeout }
 * @param {Object} templateIds  { ssh, telnet, external } → templateid
 *        兼容两种形态：字符串 id，或 ensureTemplate() 返回的 { templateid, name, techName }
 */
async function migrateHost(hostid, profile, templateIds) {
  const h = await zabbix.call('host.get', {
    hostids: [hostid],
    output: ['hostid', 'host', 'name'],
    selectInterfaces: ['interfaceid', 'type', 'ip', 'port', 'main']
  }, { timeout: 60000 });
  const host = (Array.isArray(h) ? h : Object.values(h || {}))[0];
  if (!host) throw new Error(`主机 ${hostid} 不存在`);
  const ifaces = host.interfaces || [];
  const main = ifaces.find((i) => Number(i.main) === 1) || ifaces[0];
  if (!main || !main.ip) throw new Error(`主机 ${hostid} ${host.name} 没有可用接口`);

  const channel = profile.channel;
  const raw = templateIds ? templateIds[channel] : null;
  // 兼容 {templateid:...} 对象与裸字符串 id
  const templateid = raw && typeof raw === 'object' ? raw.templateid : raw;
  if (!templateid) throw new Error(`通道 ${channel} 的模板尚未创建`);

  // 1) 删除逐台硬编码的 CLI 主项与契约项（否则与模板项 key 冲突）
  const removed = await removeLegacyItems(hostid);

  // 2) 写主机级宏
  //
  // ⚠️ host.update 的 macros 是**全量替换** —— 只传 CLI 宏会把主机上
  //    其它用户宏（如 {$SNMP_COMMUNITY}）一起抹掉。
  //    所以先读现有主机级宏，把非 CLI 的保留下来，再与 CLI 宏合并写入。
  //    （同名以 CLI 宏为准 —— 它是本次迁移的权威值）
  const cliMacros = buildHostMacros(profile, main.ip);
  const existing = await zabbix.call('host.get', {
    hostids: [hostid],
    output: ['hostid'],
    selectHostMacros: ['hostmacroid', 'macro', 'value', 'type']
  }, { timeout: 60000 });
  const curMacros = (Array.isArray(existing) ? existing : Object.values(existing || {}))[0] || {};
  const keep = (curMacros.macros || []).filter((m) =>
    !String(m.macro || '').startsWith('{$CLI.') &&
    !cliMacros.some((c) => c.macro === m.macro)
  );
  const macros = keep.concat(cliMacros);
  await zabbix.call('host.update', {
    hostid: String(hostid),
    macros
  }, { timeout: 60000 });

  // 3) 关联模板
  const cur = await zabbix.call('host.get', {
    hostids: [hostid],
    output: ['hostid'],
    selectParentTemplates: ['templateid', 'host']
  }, { timeout: 60000 });
  const linked = (cur[0].parentTemplates || []).some((t) => String(t.templateid) === String(templateid));
  if (!linked) {
    await zabbix.call('host.update', {
      hostid: String(hostid),
      // ⚠️ templates 里的 templateid 必须是**字符串**（数字会被 Zabbix 拒绝：
      //    "Invalid parameter "/1/templates/1/templateid": a number is expected"）
      templates: [{ templateid: String(templateid) }]
    }, { timeout: 60000 });
  }

  return { hostid, name: host.name, ip: main.ip, channel, removed, macros: macros.length, linked: true };
}

/**
 * 删掉主机上**逐台硬编码**的 CLI 采集项与契约项。
 *
 * ⚠️ Zabbix 8.0 的 delete 方法 params 必须是**裸数组**
 *    （item.delete([123]) ✓；item.delete({itemids:[123]}) ✗）
 */
async function removeLegacyItems(hostid) {
  const items = await zabbix.call('item.get', {
    hostids: [hostid],
    output: ['itemid', 'key_', 'type', 'templateid']
  }, { timeout: 60000 });
  const removed = [];
  for (const it of items || []) {
    if (String(it.templateid) !== '0') continue;   // 模板继承项不动
    const key = String(it.key_ || '');
    const isCliMaster = /^(ssh\.run\[|telnet\.run\[|net-collect\.sh\[)/.test(key);
    const isContract = (key === CONTRACT_KEYS.cpu || key === CONTRACT_KEYS.mem) && String(it.type) === '15';
    if (!isCliMaster && !isContract) continue;
    try {
      await zabbix.call('item.delete', [String(it.itemid)], { timeout: 60000 });
      removed.push(`${it.itemid} ${key.slice(0, 70)}`);
    } catch (err) {
      console.warn(`   ⚠ 删除 ${it.itemid} 失败：${err.message}`);
    }
  }
  return removed;
}

/** 读取某主机当前生效的 CLI 采集来源（供界面展示） */
async function fetchHostCliConfig(hostid) {
  const h = await zabbix.call('host.get', {
    hostids: [hostid],
    output: ['hostid', 'host', 'name'],
    selectParentTemplates: ['templateid', 'host', 'name'],
    selectMacros: ['macro', 'value', 'hostmacroid']
  }, { timeout: 60000 });
  const host = (Array.isArray(h) ? h : Object.values(h || {}))[0];
  if (!host) return null;

  const tpl = (host.parentTemplates || []).find((t) => String(t.host).startsWith('CLI_PARAM_TPL_'));
  const channel = tpl ? Object.keys(TEMPLATE_KEYS).find((c) => TEMPLATE_KEYS[c] === tpl.host) : null;

  const macroMap = {};
  for (const m of host.macros || []) {
    if (String(m.macro || '').startsWith('{$CLI.')) macroMap[m.macro] = m.value;
  }
  return {
    hostid: String(hostid),
    name: host.name,
    channel,
    channelLabel: channel ? TEMPLATE_NAMES[channel] : null,
    templateid: tpl ? tpl.templateid : null,
    templateName: tpl ? (tpl.name || tpl.host) : null,
    macros: macroMap
  };
}

module.exports = {
  zabbix,
  CONTRACT_KEYS,
  TEMPLATE_NAMES,
  TEMPLATE_KEYS,
  TEMPLATE_MACROS,
  MACRO_GROUPS,
  CHANNELS,
  VENDORS,
  SSH_OPTS,
  masterKeyOf,
  buildBridgeFormula,
  buildHostMacros,
  findTemplate,
  ensureTemplate,
  ensureInterfaceCollection,
  interfaceMasterSpec,
  cliInterfaceLldJs: () => CLI_IF_LLD_JS,
  cliInterfaceProtoJs,
  CLI_IF_CHANNEL,
  CLI_IF_MASTER_KEY,
  CLI_IF_LLD_KEY,
  CLI_IF_PROTOS,
  migrateHost,
  removeLegacyItems,
  fetchHostCliConfig
};
