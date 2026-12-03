#!/usr/bin/env python3
"""Validate marketplace schemas, templates, and cross-record rules.

Exit: 0 pass, 1 finding, 2 environment unavailable. Read-only.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = ROOT / "schemas"
SCHEMA_NAMES = ["vendor", "agent", "integration", "plugin"]

try:
    from jsonschema import Draft202012Validator
except ImportError:
    print("ENV_UNAVAILABLE: python package 'jsonschema' is not installed")
    sys.exit(2)


def load_schemas():
    schemas = {}
    for name in SCHEMA_NAMES:
        path = SCHEMAS / f"{name}.schema.json"
        schemas[name] = json.loads(path.read_text())
    return schemas


def validate(schemas, failures):
    for name, schema in schemas.items():
        Draft202012Validator.check_schema(schema)
    templates = {
        "vendor": ROOT / "vendors" / "_template" / "vendor.json",
        "agent": ROOT / "agents" / "_template" / "agent.json",
        "integration": ROOT / "integrations" / "_template" / "integration.json",
        "plugin": ROOT / "plugins" / "_template" / "plugin.json",
    }
    for name, path in templates.items():
        if not path.exists():
            failures.append(f"{name}: template missing: {path}")
            continue
        errors = list(Draft202012Validator(schemas[name]).iter_errors(json.loads(path.read_text())))
        for error in errors:
            failures.append(f"{name} template: {error.message}")
    return templates


def cross_check(schemas, failures):
    vendor_paths = [p for p in (ROOT / "vendors").glob("*/vendor.json") if "_template" not in p.parts]
    agent_paths = [p for p in (ROOT / "agents").glob("*/agent.json") if "_template" not in p.parts]
    integration_paths = [
        p for p in (ROOT / "integrations").glob("*/*.json") if "_template" not in p.parts
    ]
    plugin_paths = [
        p for p in (ROOT / "plugins").glob("*/*/plugin.json") if "_template" not in p.parts
    ]

    vendors = {}
    for path in vendor_paths:
        record = json.loads(path.read_text())
        vendors[record["vendorId"]] = record
        if record["pricing"]["perIntegrationMonthlyUsd"] != 10:
            failures.append(f"{path}: price must be 10")

    agents = {}
    for path in agent_paths:
        record = json.loads(path.read_text())
        agents[record["agentId"]] = record

    for agent_id, record in agents.items():
        identity = record['identity']
        if identity['verified'] and not identity.get('verifiedAt'):
            failures.append(f'agent {agent_id}: verified without verifiedAt')
        if record['status'] in ('verified', 'active'):
            if not identity['verified']:
                failures.append(f'agent {agent_id}: status {record["status"]} requires verified identity')
            for name, ref in record['contracts'].items():
                if not ref.get('objectKey') or not ref.get('sha256'):
                    failures.append(f'agent {agent_id}: status {record["status"]} requires {name} objectKey and sha256')

    for path in integration_paths:
        record = json.loads(path.read_text())
        billing = record["billing"]
        if billing["provider"] != "stripe":
            failures.append(f"{path}: billing provider must be stripe")
        active = billing["status"] == "active"
        if active and (not billing.get("customerId") or not billing.get("subscriptionId")):
            failures.append(f"{path}: active billing requires customerId and subscriptionId")
        if billing["entitlementActive"] != active:
            failures.append(f"{path}: entitlementActive must equal billing.status == 'active'")
        if record["vendorId"] not in vendors:
            failures.append(f"{path}: unknown vendor {record['vendorId']}")
        if record["agentId"] not in agents:
            failures.append(f"{path}: unknown agent {record['agentId']}")

    for path in plugin_paths:
        record = json.loads(path.read_text())
        server_ids = {server["id"] for server in record["mcpServers"]}
        if len(server_ids) != len(record["mcpServers"]):
            failures.append(f"{path}: duplicate mcp server id")
        tool_names = [tool["name"] for tool in record["tools"]]
        if len(set(tool_names)) != len(tool_names):
            failures.append(f"{path}: duplicate tool name")
        vendor_ids = set(record["vendorIds"])
        for server in record["mcpServers"]:
            if server["vendorId"] not in vendor_ids:
                failures.append(f"{path}: server {server['id']} vendor not in vendorIds")
        for tool in record["tools"]:
            if tool["mcpServerId"] not in server_ids:
                failures.append(f"{path}: tool {tool['name']} references an unknown server")
            if tool["vendorId"] not in vendor_ids:
                failures.append(f"{path}: tool {tool['name']} vendor not in vendorIds")
        if record["status"] == "published" and not record.get("artifact"):
            failures.append(f"{path}: published plugin requires an artifact digest")


def main() -> int:
    failures: list[str] = []
    schemas = load_schemas()
    validate(schemas, failures)
    cross_check(schemas, failures)
    print(f"schemas={len(schemas)} failures={len(failures)}")
    for failure in failures:
        print(f"FAIL {failure}")
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main())
