#!/usr/bin/env python3
"""合并分批导出的 Zabbix XML 为一份可导入文件（按名称/uuid 去重）。"""
import sys
import glob
import xml.etree.ElementTree as ET

# Zabbix 导出中顶层容器的推荐顺序
ORDER = ['version', 'template_groups', 'host_groups', 'hosts', 'templates',
         'triggers', 'graphs', 'screens', 'maps', 'media_types', 'images']


def identity(elem):
    """返回元素用于去重的唯一标识。"""
    for key in ('uuid', 'name'):
        val = elem.findtext(key)
        if val:
            return (key, val)
    return ('xml', ET.tostring(elem, encoding='unicode'))


def merge(files, output):
    containers = {}
    version = None
    for path in files:
        root = ET.parse(path).getroot()
        version = root.findtext('version') or version
        for child in root:
            if child.tag == 'version':
                continue
            bucket = containers.setdefault(child.tag, {})
            for node in list(child):
                bucket.setdefault(identity(node), node)

    root = ET.Element('zabbix_export')
    ET.SubElement(root, 'version').text = version or '8.0'
    tags = [t for t in ORDER if t in containers] + sorted(
        t for t in containers if t not in ORDER)
    for tag in tags:
        container = ET.SubElement(root, tag)
        for node in containers[tag].values():
            container.append(node)

    ET.indent(root, space='  ')
    tree = ET.ElementTree(root)
    tree.write(output, encoding='UTF-8', xml_declaration=True)

    total = 0
    for tag in tags:
        if tag != 'version':
            count = len(containers[tag])
            total += count
            print(f'  {tag:16s} {count}')
    print(f'合计 {total} 个对象 -> {output}')


if __name__ == '__main__':
    pattern = sys.argv[1] if len(sys.argv) > 1 else 'exports/raw/*.xml'
    output = sys.argv[2] if len(sys.argv) > 2 else 'exports/zabbix_config.xml'
    files = sorted(glob.glob(pattern))
    if not files:
        sys.exit(f'未找到匹配文件: {pattern}')
    print(f'合并 {len(files)} 个文件:')
    merge(files, output)
