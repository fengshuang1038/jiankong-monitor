#!/usr/bin/env node
/**
 * 导出当前 Zabbix 的配置，生成可在新环境导入的 XML 文件。
 *
 * 用法（项目根目录执行）：
 *   node tools/export_zabbix.js
 *
 * 输出：
 *   exports/raw/*.xml      分批导出的原始文件（模板过多时避免 API 超时）
 *   exports/zabbix_config.xml  合并后的完整导入文件
 *
 * 合并步骤由 merge_export.py 完成，脚本会自动调用。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const zabbix = require('../lib/zabbix');

const ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'exports', 'raw');
const OUTPUT = path.join(ROOT, 'exports', 'zabbix_config.xml');
const BATCH = 40;

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  for (const f of fs.readdirSync(RAW_DIR)) fs.unlinkSync(path.join(RAW_DIR, f));

  const [groups, hosts, maps, templates] = await Promise.all([
    zabbix.call('hostgroup.get', { output: ['groupid'] }),
    zabbix.call('host.get', { output: ['hostid'] }),
    zabbix.call('map.get', { output: ['sysmapid'] }),
    zabbix.call('template.get', { output: ['templateid'] })
  ]);

  console.log(`检测到：主机组 ${groups.length} · 主机 ${hosts.length} · 模板 ${templates.length} · 拓扑图 ${maps.length}`);

  const base = await zabbix.call('configuration.export', {
    options: {
      host_groups: groups.map((g) => g.groupid),
      hosts: hosts.map((h) => h.hostid),
      maps: maps.map((m) => m.sysmapid)
    },
    format: 'xml'
  });
  fs.writeFileSync(path.join(RAW_DIR, '00_base.xml'), base);

  let batchNo = 0;
  for (let i = 0; i < templates.length; i += BATCH) {
    const batch = templates.slice(i, i + BATCH);
    const xml = await zabbix.call('configuration.export', {
      options: { templates: batch.map((t) => t.templateid) },
      format: 'xml'
    });
    fs.writeFileSync(path.join(RAW_DIR, `tpl_${String(++batchNo).padStart(2, '0')}.xml`), xml);
    console.log(`  模板批次 ${batchNo}: ${batch.length} 个`);
  }

  execFileSync('python3', [
    path.join(__dirname, 'merge_export.py'),
    path.join(RAW_DIR, '*.xml'),
    OUTPUT
  ], { cwd: ROOT, stdio: 'inherit' });

  console.log(`\n导出完成：${OUTPUT}`);
  console.log('提示：新环境导入时如文件过大，可改用 exports/raw/ 下的分批文件逐个导入。');
}

main().catch((e) => {
  console.error('导出失败：', e.message);
  process.exit(1);
});
