'use strict';

/**
 * 设备「参数采集来源」判定。
 *
 * 【为什么需要单独判定】
 *
 * 一批网络设备（华三 11 台 / 锐捷 ROS 3 台 / FutureMatrix 1 台）的 **SNMP 接口是通的**，
 * 但设备侧**不提供 CPU / 内存 MIB**：
 *   - 华三：只有自己的私有 MIB，华为子树不存在
 *   - 锐捷：私有 OID（1.3.6.1.4.1.8886.*）在这些机型上查不到，HR-MIB 完全不支持
 *   - FutureMatrix：VRP 侧 CPU/内存取不到
 *
 * 所以这些设备的 CPU / 内存是**用命令行采集**的，Zabbix 侧有三条通道：
 *
 *   | item type | 通道           | key 形态                                      |
 *   | --------- | -------------- | --------------------------------------------- |
 *   | 13        | Zabbix SSH agent | `ssh.run[cpu,<ip>,22,,<opts>]`              |
 *   | 14        | Zabbix Telnet agent | `telnet.run[cpu,<ip>,23]`               |
 *   | 10        | External check | `net-collect.sh[<ip>,<port>,<proto>,...]`     |
 *
 * 关键坑：
 *   1. **host.get 默认只返回真实主机**（实测 68 台，不含 392 个模板），
 *      所以模板上的 ssh.run 项（如 Juniper Mx / Hyper-V 模板）天然被排除。
 *   2. **模板继承项不能一律排除** —— 模板化之后（CLI 参数采集模板），
 *      采集项与契约项**就是**继承项（templateid ≠ 0），
 *      判据改成「这个项是否来自 CLI 采集模板」。
 *   3. 「参数来源」最直接的证据是 **calculated 契约项的桥接公式**
 *      （`system.cpu.util` 的 `params = last(//ssh.run[...])`），
 *      用它可以精确说出「哪些参数」来自命令行。
 *   4. External check 的 key 里第 3 段才是协议（ssh / telnet），
 *      不能一律当成 SSH；模板化后该段是宏 `{$CLI.PROTO}`，要查主机级宏。
 */

/** 会承载命令行采集的 item type */
const CLI_ITEM_TYPES = [10, 13, 14];

/** 平台认的契约 key（CPU / 内存使用率） */
const CONTRACT_KEYS = ['system.cpu.util', 'vm.memory.util'];

/**
 * CLI 采集模板的技术名（模板化后，采集项与契约项都是这些模板的继承项）。
 *
 * 与 lib/cli-template.js 的 TEMPLATE_KEYS 保持一致 —— 这里刻意写字面量，
 * 避免 collect-source → cli-template → zabbix 的加载期依赖链。
 */
const CLI_TEMPLATE_KEYS = [
  'CLI_PARAM_TPL_SSH',
  'CLI_PARAM_TPL_TELNET',
  'CLI_PARAM_TPL_EXTERNAL'
];

const CHANNEL_LABEL = {
  ssh: 'SSH',
  telnet: 'Telnet'
};

/** key 前缀 → 采集通道规则 */
const PREFIX_RULES = [
  { prefix: 'ssh.run[', channel: 'ssh', via: 'ssh-agent', viaLabel: 'SSH 采集项' },
  { prefix: 'telnet.run[', channel: 'telnet', via: 'telnet-agent', viaLabel: 'Telnet 采集项' },
  { prefix: 'net-collect.sh[', channel: null, via: 'external-check', viaLabel: '外部检查脚本' }
];

/**
 * 判定 key 属于哪条命令行通道。
 *
 * @param {string} key 监控项 key
 * @param {Object} [macroMap] 主机级宏（模板化后 external 的协议段是宏，需要它来解析）
 * @returns {Object|null} { channel, channelLabel, via, viaLabel } 或 null
 */
function channelOfKey(key, macroMap) {
  const text = String(key || '');
  for (const rule of PREFIX_RULES) {
    if (!text.startsWith(rule.prefix)) continue;
    if (rule.via !== 'external-check') {
      return {
        channel: rule.channel,
        channelLabel: CHANNEL_LABEL[rule.channel],
        via: rule.via,
        viaLabel: rule.viaLabel
      };
    }
    // External check：协议在 key 的第 3 段（可能是宏）
    const proto = resolveExternalProtocol(text, macroMap);
    if (!proto) return null;
    const label = CHANNEL_LABEL[proto] || proto.toUpperCase();
    return {
      channel: proto,
      channelLabel: label,
      via: rule.via,
      viaLabel: `外部检查脚本（${label}）`
    };
  }
  return null;
}

/**
 * 取 External check key 里的协议（ssh / telnet）。
 *
 * key 形态：`net-collect.sh[<ip>,<port>,<proto>,<user>,<pass>,<cmd>,<regex>]`
 * 前三段在引号外，可以安全按逗号切。
 *
 * ⚠️ **宏形态不做小写化** —— 模板化之后该段是宏 `{$CLI.PROTO}`，
 *    小写化会把它变成 `{$cli.proto}`，与主机宏表里的键对不上。
 *    字面量形态（ssh / telnet）仍小写返回。
 */
function externalProtocol(key) {
  const m = /^net-collect\.sh\[([^,\]]+),([^,\]]+),([^,\]]+)/.exec(String(key || ''));
  if (!m) return '';
  const seg = String(m[3]).trim();
  if (seg.startsWith('{$') && seg.endsWith('}')) return seg;   // 宏：原样返回
  return seg.toLowerCase();
}

/**
 * 解析外部脚本通道的实际协议。
 *
 * key 的第 3 段可能是：
 *   · 字面量 "ssh" / "telnet"          —— 逐台硬编码的旧形态
 *   · 宏 "{$CLI.PROTO}"                —— 模板化后的形态，取主机级宏的值
 *
 * 主机级宏取不到时**回退到模板默认值 'ssh'**（external 模板的 PROTO 默认值就是 ssh），
 * 避免因为主机没覆盖该宏就丢掉整台设备的标注。
 *
 * @param {string} key
 * @param {Object} macroMap 主机级宏 { '{$CLI.PROTO}': 'ssh' }
 */
function resolveExternalProtocol(key, macroMap) {
  const seg = externalProtocol(key);
  if (!seg) return '';
  if (seg.startsWith('{$') && seg.endsWith('}')) {
    const v = macroMap ? macroMap[seg] : undefined;
    if (v === undefined || v === null || String(v).trim() === '') return 'ssh';
    return String(v).trim().toLowerCase();
  }
  return seg.trim().toLowerCase();
}

/**
 * 从 calculated 契约项的桥接公式里取出被引用的原始 key。
 *
 * 形态：`last(//<完整 key>)`（Zabbix 8.0 实测；公式存 params 列）。
 *
 * ⚠️ 公式可能带运算前缀 —— Comware 7.x 的内存是 FreeRatio，要取反：
 *      `100 - last(//ssh.run[mem,...])`
 *    所以不能只匹配「整串就是 last(//...)」，要在整条公式里找 `last(//` 的位置。
 *
 * 取「最后一次出现的 last(//」+「到最后一个右括号」之间的内容：
 *   - `last(//a)`                       → a
 *   - `100 - last(//a)`                 → a
 *   - `last(/host/a)`                   → ''（不是 // 形态）
 *   - key 内含右括号时取最后一个右括号    → 不会截断
 */
function bridgeKey(params) {
  const text = String(params || '');
  const marker = 'last(//';
  const at = text.lastIndexOf(marker);
  if (at < 0) return '';
  const rest = text.slice(at + marker.length);
  const close = rest.lastIndexOf(')');
  if (close < 0) return '';
  return rest.slice(0, close);
}

/**
 * 由 CLI 采集项与契约项构建「主机 → 参数来源」索引。
 *
 * 判定顺序：
 *   1. **契约项的桥接公式** —— 最直接的证据，能说清「哪些参数」来自命令行；
 *   2. 契约项缺失时，退回按 CLI 采集项的 key 推断通道（保守只标通道）。
 *
 * ⚠️ 模板化之后（CLI 参数采集模板），CLI 项与契约项都是**模板继承项**
 *    （templateid ≠ 0），所以不能再一律排除继承项 ——
 *    判据改成「这个项是否来自 CLI 采集模板」，而不是「是否本机自有」。
 *
 * @param {Array} cliItems  type ∈ CLI_ITEM_TYPES 的监控项
 * @param {Array} contractItems  type=15 的 calculated 契约项
 * @param {string[]} hostIds  真实主机 id 集合（用来排除模板上的项）
 * @param {Set<string>|Array<string>} [cliTemplateItemIds] CLI 采集模板**内**的 itemid 集合
 *        继承项的 templateid 指向「模板里那个 item 的 id」→ 用它判定来源
 * @param {Map<string, Object>|Object} [macroByHost] 主机 id → 主机级宏表
 *        模板化后 external key 的协议段是宏，需要它解析实际协议
 * @returns {Map<string, Object>}
 */
function buildIndex(cliItems, contractItems, hostIds, cliTemplateItemIds, macroByHost) {
  const ids = new Set((hostIds || []).map(String));
  const tplItemIds = new Set((cliTemplateItemIds || []).map(String));

  const macroOf = (hostid) => {
    if (!macroByHost) return null;
    if (macroByHost instanceof Map) return macroByHost.get(String(hostid)) || null;
    return macroByHost[String(hostid)] || null;
  };

  // 继承项判定：templateid≠0 时，item.hostid 仍是**真实主机**，
  // templateid 指向模板内那个 item → 查它是否属于 CLI 采集模板
  const fromCli = (item) => {
    if (String(item.templateid) === '0') return true;    // 本机自有 → 保留
    if (!tplItemIds.size) return false;                   // 没有模板信息 → 保守排除
    return tplItemIds.has(String(item.templateid));
  };

  const cliByHost = new Map();
  for (const item of cliItems || []) {
    // 模板上的项（hostid 不在真实主机集合里）要排除
    if (!ids.has(String(item.hostid))) continue;
    if (!fromCli(item)) continue;
    const list = cliByHost.get(String(item.hostid)) || [];
    list.push(item);
    cliByHost.set(String(item.hostid), list);
  }

  const contractByHost = new Map();
  for (const item of contractItems || []) {
    if (!ids.has(String(item.hostid))) continue;
    if (!fromCli(item)) continue;
    const key = String(item.key_ || '');
    if (!CONTRACT_KEYS.includes(key)) continue;
    const list = contractByHost.get(String(item.hostid)) || [];
    list.push(item);
    contractByHost.set(String(item.hostid), list);
  }

  const index = new Map();
  for (const [hostid, items] of cliByHost) {
    const metrics = [];
    let picked = null;
    const macros = macroOf(hostid);

    for (const contract of contractByHost.get(hostid) || []) {
      const source = channelOfKey(bridgeKey(contract.params), macros);
      if (!source) continue;
      metrics.push({
        metric: contract.key_,
        label: contract.name || contract.key_,
        via: source.via,
        viaLabel: source.viaLabel
      });
      if (!picked) picked = source;
    }

    // 契约项没解析出来时，退回按 CLI 采集项推断（只知道通道，不知道哪些参数）
    if (!picked) {
      for (const item of items) {
        const source = channelOfKey(item.key_, macros);
        if (source) {
          picked = source;
          break;
        }
      }
    }
    if (!picked) continue;

    const metricLabels = metrics.map((m) => m.label).filter(Boolean);
    index.set(hostid, {
      channel: picked.channel,
      channelLabel: picked.channelLabel,
      via: picked.via,
      viaLabel: picked.viaLabel,
      metrics: metrics.map((m) => ({ metric: m.metric, label: m.label })),
      metricLabel: metricLabels.join('、'),
      // 「参数来源」的一句话说明
      detail: metricLabels.length
        ? `${metricLabels.join('、')} 由 ${picked.channelLabel} 命令行采集`
        : `${picked.channelLabel} 命令行采集`
    });
  }
  return index;
}

/* ---- 缓存 ---- */
const cache = { value: null, expires: 0 };

/**
 * 取全网「主机 → 参数采集来源」索引。
 *
 * @param {string[]} [hostIds] 真实主机 id；省略则自行 host.get
 * @param {boolean} [force] 忽略缓存
 */
async function fetchCliSourceIndex(hostIds, force) {
  // 延迟 require：避免与 zabbix.js 形成加载期循环依赖
  const zabbix = require('./zabbix');
  const ttl = (Number(zabbix.loadConfig().cacheTtl) || 30) * 1000;
  const now = Date.now();
  if (!force && cache.value && now < cache.expires) return cache.value;

  let ids = Array.isArray(hostIds) ? hostIds.map(String).filter(Boolean) : [];
  if (!ids.length) {
    const hosts = await zabbix.call('host.get', { output: ['hostid'] });
    ids = (hosts || []).map((h) => String(h.hostid));
  }

  let index = new Map();
  if (ids.length) {
    try {
      // 1) CLI 采集模板（按技术名识别）→ 模板内 itemid 集合
      //    模板化之后，采集项与契约项都是**继承项**，靠这个集合判定来源
      const tpls = await zabbix.call('template.get', {
        filter: { host: CLI_TEMPLATE_KEYS },
        output: ['templateid', 'host']
      }, { timeout: 60000 });
      const tplIds = (tpls || []).map((t) => String(t.templateid));
      let tplItemIds = [];
      if (tplIds.length) {
        const tplItems = await zabbix.call('item.get', {
          hostids: tplIds,
          output: ['itemid']
        }, { timeout: 60000 });
        tplItemIds = (tplItems || []).map((i) => String(i.itemid));
      }

      // 2) 主机级宏（模板化后 external 的协议段是宏，需要它解析实际协议）
      const hosts = await zabbix.call('host.get', {
        hostids: ids,
        output: ['hostid'],
        selectMacros: ['macro', 'value']
      }, { timeout: 60000 });
      const macroByHost = new Map();
      for (const h of hosts || []) {
        const map = {};
        for (const m of h.macros || []) {
          if (String(m.macro || '').startsWith('{$CLI.')) map[m.macro] = m.value;
        }
        macroByHost.set(String(h.hostid), map);
      }

      const [cliItems, contractItems] = await Promise.all([
        zabbix.call('item.get', {
          // 只查这批主机，避免把模板上的 ssh.run 项也拉回来
          hostids: ids,
          output: ['itemid', 'hostid', 'type', 'key_', 'name', 'status', 'templateid'],
          filter: { type: CLI_ITEM_TYPES }
        }, { timeout: 60000 }),
        // type=15 全网也只有几十项，直接全取再按 key 精确匹配（避开 search 语义坑）
        zabbix.call('item.get', {
          hostids: ids,
          output: ['itemid', 'hostid', 'type', 'key_', 'name', 'params', 'status', 'templateid'],
          filter: { type: 15 }
        }, { timeout: 60000 })
      ]);
      index = buildIndex(cliItems, contractItems, ids, tplItemIds, macroByHost);
    } catch (err) {
      // 取不到就退化成「没有命令行采集」，不影响其它功能
      console.error('[collect-source] 读取参数采集来源失败:', err.message);
      index = new Map();
    }
  }

  cache.value = index;
  cache.expires = now + ttl;
  return index;
}

/** 清空缓存（改配置 / 增删设备后调用） */
function clearCache() {
  cache.value = null;
  cache.expires = 0;
}

module.exports = {
  CLI_ITEM_TYPES,
  CONTRACT_KEYS,
  CLI_TEMPLATE_KEYS,
  CHANNEL_LABEL,
  PREFIX_RULES,
  channelOfKey,
  externalProtocol,
  resolveExternalProtocol,
  bridgeKey,
  buildIndex,
  fetchCliSourceIndex,
  clearCache
};
