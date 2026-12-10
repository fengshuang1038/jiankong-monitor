#!/usr/bin/env python3
"""国内网络设备接入辅助工具。

子命令:
  generate  根据 vendor_oids.json 生成可直接导入 Zabbix 的模板 XML
  probe     用 snmpwalk 实测某台设备的 OID 是否可用

示例:
  python3 tools/domestic_devices.py generate
  python3 tools/domestic_devices.py probe --host 10.20.0.1 --community public --vendor huawei
"""

import argparse
import json
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

BASE_DIR = Path(__file__).resolve().parent
OIDS_FILE = BASE_DIR / "vendor_oids.json"
OUTPUT_DIR = BASE_DIR / "templates"


def load_oids():
    with OIDS_FILE.open(encoding="utf-8") as handle:
        return json.load(handle)


def child(parent, tag, text):
    node = ET.SubElement(parent, tag)
    node.text = str(text)
    return node


def add_tags(parent, application):
    tags = ET.SubElement(parent, "tags")
    tag = ET.SubElement(tags, "tag")
    child(tag, "tag", "Application")
    child(tag, "value", application)


def add_item(container, name, key, oid, value_type="FLOAT", units="", delay="1m", application="系统"):
    item = ET.SubElement(container, "item" if container.tag == "items" else "item_prototype")
    child(item, "uuid", uuid.uuid4())
    child(item, "name", name)
    child(item, "type", "SNMP_AGENT")
    child(item, "key", key)
    child(item, "value_type", value_type)
    if units:
        child(item, "units", units)
    child(item, "delay", delay)
    child(item, "history", "7d")
    if value_type not in ("STR", "TEXT", "LOG"):
        child(item, "trends", "365d")
    child(item, "snmp_oid", oid)
    add_tags(item, application)
    return item


def add_trigger(container, name, expression, priority, prototype=False):
    tag = "trigger_prototype" if prototype else "trigger"
    trigger = ET.SubElement(container, tag)
    child(trigger, "uuid", uuid.uuid4())
    child(trigger, "expression", expression)
    child(trigger, "name", name)
    child(trigger, "priority", priority)
    child(trigger, "status", "0")


def build_template(vendor, standard):
    root = ET.Element("zabbix_export")
    child(root, "version", "6.0")
    child(root, "date", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))

    groups = ET.SubElement(root, "groups")
    group = ET.SubElement(groups, "group")
    child(group, "name", "Templates/Network devices")

    templates = ET.SubElement(root, "templates")
    template = ET.SubElement(templates, "template")
    template_name = f"Template {vendor['label']} SNMP"
    child(template, "uuid", uuid.uuid4())
    child(template, "template", template_name)
    child(template, "name", f"{vendor['label']} 网络设备 SNMP 模板")
    child(template, "description", "由简控平台生成，覆盖基础信息、性能与接口状态。导入后请按实际型号用 probe 校验 OID。")

    ttags = ET.SubElement(template, "tags")
    ttag = ET.SubElement(ttags, "tag")
    child(ttag, "tag", "device_type")
    child(ttag, "value", "network")

    tgroups = ET.SubElement(template, "groups")
    tgroup = ET.SubElement(tgroups, "group")
    child(tgroup, "name", "Templates/Network devices")

    items = ET.SubElement(template, "items")
    add_item(items, "设备名称", "sys.name", standard["sysName"], "STR")
    add_item(items, "设备描述", "sys.descr", standard["sysDescr"], "TEXT")
    add_item(items, "系统运行时间", "sys.uptime", standard["sysUpTime"], "UNSIGNED", "cs")

    vendor_oids = vendor.get("oids", {})
    for name, key, oid in (
        ("CPU 使用率", "vendor.cpu.usage", vendor_oids.get("cpu") or vendor_oids.get("cpu5s")),
        ("内存使用率", "vendor.memory.usage", vendor_oids.get("memory")),
        ("设备温度", "vendor.temperature", vendor_oids.get("temperature")),
    ):
        if oid:
            add_item(items, name, key, oid, "FLOAT", "%" if "温度" not in name else "C", application="性能")

    rules = ET.SubElement(template, "discovery_rules")
    rule = ET.SubElement(rules, "discovery_rule")
    child(rule, "uuid", uuid.uuid4())
    child(rule, "name", "网络接口发现")
    child(rule, "type", "SNMP_AGENT")
    child(rule, "key", "net.if.discovery")
    child(rule, "snmp_oid",
          "discovery[{#IFNAME},1.3.6.1.2.1.31.1.1.1.1,{#IFALIAS},1.3.6.1.2.1.31.1.1.1.18]")
    child(rule, "delay", "1h")

    prototypes = ET.SubElement(rule, "item_prototypes")
    add_item(prototypes, "接口 {#IFNAME} 入流量", "net.if.in[{#IFNAME}]",
             standard["ifHCInOctets"] + ".{#SNMPINDEX}", "FLOAT", "B/s", application="接口")
    add_item(prototypes, "接口 {#IFNAME} 出流量", "net.if.out[{#IFNAME}]",
             standard["ifHCOutOctets"] + ".{#SNMPINDEX}", "FLOAT", "B/s", application="接口")
    add_item(prototypes, "接口 {#IFNAME} 运行状态", "net.if.status[{#IFNAME}]",
             standard["ifOperStatus"] + ".{#SNMPINDEX}", "UNSIGNED", "", application="接口")
    add_item(prototypes, "接口 {#IFNAME} 入错误包", "net.if.inerrors[{#IFNAME}]",
             standard["ifInErrors"] + ".{#SNMPINDEX}", "UNSIGNED", "", application="接口")
    add_item(prototypes, "接口 {#IFNAME} 出错误包", "net.if.outerrors[{#IFNAME}]",
             standard["ifOutErrors"] + ".{#SNMPINDEX}", "UNSIGNED", "", application="接口")

    tprototypes = ET.SubElement(rule, "trigger_prototypes")
    add_trigger(tprototypes, "接口 {#IFNAME} 链路 Down",
                f"last(/{template_name}/net.if.status[{{#IFNAME}}])=2", "AVERAGE", prototype=True)

    triggers = ET.SubElement(template, "triggers")
    if vendor_oids.get("cpu") or vendor_oids.get("cpu5s"):
        add_trigger(triggers, "CPU 使用率高于 85%", f"last(/{template_name}/vendor.cpu.usage)>85", "HIGH")
    if vendor_oids.get("memory"):
        add_trigger(triggers, "内存使用率高于 85%", f"last(/{template_name}/vendor.memory.usage)>85", "HIGH")

    ET.indent(root, space="  ")
    return root


def command_generate(args):
    data = load_oids()
    standard = data.pop("standard")["oids"]
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    generated = []
    for key, vendor in data.items():
        if key.startswith("_"):
            continue
        tree = build_template(vendor, standard)
        target = OUTPUT_DIR / f"template_{key}.xml"
        ET.ElementTree(tree).write(target, encoding="UTF-8", xml_declaration=True)
        generated.append((vendor["label"], target))
    for label, target in generated:
        print(f"已生成 {label}: {target}")
    print("在 Zabbix 中依次进入 配置 → 模板 → 导入，选择对应 XML 文件。")
    print("注意: 同一台主机只关联一个厂商模板，避免监控项 key 冲突。")


def run_snmpwalk(host, community, oid, version, timeout, retries):
    command = ["snmpwalk", f"-v{version}", "-c", community]
    if version == "3":
        command = ["snmpwalk", "-v3", "-l", "authPriv", "-u", community,
                   "-a", "SHA", "-A", community, "-x", "AES", "-X", community]
    command += ["-t", str(timeout), "-r", str(retries), "-On", host, oid]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout * (retries + 2))
    except FileNotFoundError:
        print("未找到 snmpwalk，请先安装 net-snmp-utils（CentOS）或 snmp（Debian/Ubuntu）", file=sys.stderr)
        sys.exit(2)
    except subprocess.TimeoutExpired:
        return False, "超时"
    output = result.stdout.strip()
    if result.returncode != 0 or not output or "No Such Object" in result.stderr:
        return False, (result.stderr.strip() or "无响应")
    return True, output.splitlines()[0][:120]


def command_probe(args):
    data = load_oids()
    standard = data["standard"]["oids"]
    targets = [("设备名称", standard["sysName"]), ("设备描述", standard["sysDescr"]),
               ("运行时间", standard["sysUpTime"])]
    if args.vendor in data:
        for name, oid in data[args.vendor].get("oids", {}).items():
            targets.append((name, oid))
    if args.all:
        for name, oid in standard.items():
            if (name, oid) not in targets:
                targets.append((name, oid))

    print(f"探测 {args.host}（SNMP {args.version}），共 {len(targets)} 个 OID")
    ok = 0
    for name, oid in targets:
        success, detail = run_snmpwalk(args.host, args.community, oid, args.version, args.timeout, args.retries)
        ok += int(success)
        print(f"[{'OK ' if success else 'FAIL'}] {name:<12} {oid:<45} {detail}")
    print(f"结果: {ok}/{len(targets)} 个 OID 有响应")


def main():
    parser = argparse.ArgumentParser(description="国内网络设备接入辅助工具")
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser("generate", help="生成 Zabbix 模板 XML")
    gen.set_defaults(func=command_generate)

    probe = sub.add_parser("probe", help="使用 snmpwalk 实测设备 OID")
    probe.add_argument("--host", required=True, help="设备 IP")
    probe.add_argument("--community", default="public", help="SNMP v2c 团体名，v3 时为用户名")
    probe.add_argument("--version", default="2c", choices=["1", "2c", "3"])
    probe.add_argument("--vendor", default="standard", help="厂商标识: huawei / h3c / ruijie / zte / standard")
    probe.add_argument("--timeout", type=int, default=3)
    probe.add_argument("--retries", type=int, default=1)
    probe.add_argument("--all", action="store_true", help="同时探测所有标准 OID")
    probe.set_defaults(func=command_probe)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
