#!/usr/bin/env node
/**
 * 一次性任务：把导出的 Zabbix 配置导入当前实例。
 *
 * 由 docker compose --profile tools run --rm importer 调用，
 * 也可以在宿主机执行：IMPORT_DIR=./exports node deploy/import-config.js
 *
 * 【为什么分阶段导入】
 * Zabbix 导出包中各对象之间存在依赖：
 *   模板组 ← 模板 ← 主机（主机通过 <templates> 引用模板）
 *   主机组 ← 主机
 *   主机 ← 拓扑图
 * 若把「主机」和「模板」放在同一次导入里，主机引用的模板尚未创建就会报
 * `Template "..." for host "..." does not exist`。
 * 因此这里按对象类型分阶段，每阶段用 rules 限定只导入该阶段的类型。
 *
 * 导入顺序：
 *   1. 模板组 → 2. 主机组 → 3. 模板(含监控项/触发器/图形)
 *   → 4. 主机 → 5. 拓扑图 → 6. 图片
 *
 * 若没有 raw/ 目录，则回退导入 exports/zabbix_config.xml（同样按阶段拆分）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zabbix = require('../lib/zabbix');

const IMPORT_DIR = process.env.IMPORT_DIR || path.join(__dirname, '..', 'exports');

// 不包含 deleteMissing：导入只新增/更新，不删除目标环境已有对象
const CREATE = { createMissing: true, updateExisting: true };

// 各阶段：匹配导出包的顶层标签 + 该阶段允许导入的 API 对象类型
const PHASES = [
  { name: '模板组', tag: 'template_groups', rules: { template_groups: CREATE } },
  { name: '主机组', tag: 'host_groups', rules: { host_groups: CREATE } },
  {
    name: '模板',
    tag: 'templates',
    rules: {
      templates: CREATE,
      items: CREATE,
      discoveryRules: CREATE,
      triggers: CREATE,
      graphs: CREATE,
      httptests: CREATE,
      valueMaps: CREATE,
      templateLinkage: { createMissing: true }
    }
  },
  {
    name: '主机',
    tag: 'hosts',
    rules: {
      hosts: CREATE,
      items: CREATE,
      discoveryRules: CREATE,
      triggers: CREATE,
      graphs: CREATE,
      httptests: CREATE,
      valueMaps: CREATE,
      // 必须显式开启：主机与其模板的关联关系由 templateLinkage 规则处理，
      // 漏掉它会导致主机导入成功但模板关联全部丢失
      templateLinkage: { createMissing: true }
    }
  },
  { name: '拓扑图', tag: 'maps', rules: { maps: CREATE } },
  { name: '图片', tag: 'images', rules: { images: CREATE } }
];

/**
 * 扫描 XML 的顶层标签（只关心 <zabbix_export> 的直接子元素）。
 * 需要正确跳过 CDATA、注释与处理指令，否则宏值里的尖括号会干扰深度判断。
 */
function topLevelTags(xml) {
  const tags = new Set();
  const re = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m;
  let depth = 0;
  while ((m = re.exec(xml)) !== null) {
    if (m[2] === undefined) continue; // CDATA / 注释 / 处理指令
    const isClose = m[1] === '/';
    const isSelfClose = m[4] === '/';
    if (isClose) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 1) tags.add(m[2]);
    if (!isSelfClose) depth += 1;
  }
  return tags;
}

function collectFiles() {
  const rawDir = path.join(IMPORT_DIR, 'raw');
  if (fs.existsSync(rawDir)) {
    const files = fs.readdirSync(rawDir)
      .filter((name) => name.toLowerCase().endsWith('.xml'))
      .sort()
      .map((name) => path.join(rawDir, name));
    if (files.length) return files;
  }
  const merged = path.join(IMPORT_DIR, 'zabbix_config.xml');
  if (fs.existsSync(merged)) return [merged];
  return [];
}

async function importOnce(source, rules) {
  // 导入含 templateLinkage 的主机时需要为每台主机派生监控项与触发器，
  // 耗时远超普通 API 调用，默认 12s 超时会被打断
  return zabbix.call('configuration.import', {
    format: 'xml',
    source,
    rules,
    returnMissingObjects: true
  }, { timeout: 600000 });
}

async function main() {
  const files = collectFiles();
  if (!files.length) {
    console.error(`未找到可导入的配置：${IMPORT_DIR}`);
    process.exit(1);
  }
  console.log(`共 ${files.length} 个文件，开始导入 → ${process.env.ZABBIX_URL || '(未设置 ZABBIX_URL)'}`);

  // 先扫描每个文件包含哪些顶层对象
  const contents = new Map();
  const tagMap = new Map();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    contents.set(file, source);
    tagMap.set(file, topLevelTags(source));
  }

  let ok = 0;
  let failed = 0;

  for (const phase of PHASES) {
    const targets = files.filter((f) => tagMap.get(f).has(phase.tag));
    if (!targets.length) continue;
    console.log(`\n[${phase.name}] 处理 ${targets.length} 个文件`);
    for (const file of targets) {
      const name = path.basename(file);
      const size = (contents.get(file).length / 1024).toFixed(0);
      process.stdout.write(`  ${name} (${size} KB) ... `);
      try {
        const res = await importOnce(contents.get(file), phase.rules);
        const missing = (res && res.missingObjects) || [];
        console.log('OK' + (missing.length ? `，缺失引用 ${missing.length} 项` : ''));
        ok += 1;
      } catch (err) {
        console.log('失败：' + err.message);
        failed += 1;
      }
    }
  }

  console.log(`\n导入完成：成功 ${ok}，失败 ${failed}`);
  process.exit(failed ? 2 : 0);
}

main().catch((err) => {
  console.error('导入中断：', err.message);
  process.exit(1);
});
