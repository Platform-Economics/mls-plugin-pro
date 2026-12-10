#!/usr/bin/env node
/**
 * Generate per-vendor MCP profiles from the discovery classification.
 *
 * Input:  docs/discovery/vendor-classification.json  (reviewed research output)
 * Output: vendors/<vendorId>/vendor.json   — conforms to schemas/vendor.schema.json
 *         vendors/<vendorId>/mcp.json      — server list, possibly empty
 *         vendors/<vendorId>/discovery.md  — the evidence, which the strict
 *                                            vendor schema has no room for
 *
 * Why two files: `schemas/vendor.schema.json` sets additionalProperties:false and
 * admits only id/url/transport/auth/tools per server. Evidence — source URLs,
 * probe results, why a vendor is classified the way it is — would be dropped by
 * that schema, so it lives in discovery.md rather than being flattened into the
 * contract or silently omitted.
 *
 * The validator below implements exactly the keywords this repository's schema
 * uses (type, required, additionalProperties, enum, const, pattern, minLength,
 * uniqueItems, format: date-time). It is a conformance check against this one
 * schema, not a general JSON Schema implementation — stated so nobody mistakes
 * it for one.
 *
 * Usage: node tools/vendor-profiles.mjs [--check]
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const classificationPath = path.join(repoRoot, "docs", "discovery", "vendor-classification.json");
const schemaPath = path.join(repoRoot, "schemas", "vendor.schema.json");
const checkOnly = process.argv.includes("--check");

/* ------------------------------------------------------------------ validate */

const typeOf = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
};

function validate(schema, value, at, errors) {
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    const numericOk = allowed.includes("number") && actual === "number";
    if (!allowed.includes(actual) && !numericOk) {
      errors.push(`${at}: expected ${allowed.join("|")}, got ${actual}`);
      return;
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${at}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push(`${at}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${at}: shorter than ${schema.minLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${at}: does not match ${schema.pattern}`);
    }
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) {
      errors.push(`${at}: not a date-time`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.uniqueItems === true) {
      const seen = new Set();
      for (const item of value) {
        const key = JSON.stringify(item);
        if (seen.has(key)) errors.push(`${at}: duplicate item ${key}`);
        seen.add(key);
      }
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => validate(schema.items, item, `${at}[${index}]`, errors));
    }
  }
  if (typeOf(value) === "object") {
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${at}: missing required "${key}"`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) errors.push(`${at}: unexpected property "${key}"`);
      }
    }
    for (const [key, subSchema] of Object.entries(properties)) {
      if (key in value) validate(subSchema, value[key], `${at}.${key}`, errors);
    }
  }
}

/* ------------------------------------------------------------------ generate */

function serverEntry(item) {
  // Observed tools win over documented ones; when only documentation exists the
  // list is still evidence-backed, and discovery.md says which it is.
  const tools = Array.isArray(item.toolsObserved) && item.toolsObserved.length > 0
    ? item.toolsObserved
    : Array.isArray(item.toolsDocumented)
      ? item.toolsDocumented
      : [];
  return {
    id: item.serverId ?? `${item.vendorId}-mcp`,
    url: item.mcpEndpoint,
    transport: item.transport ?? "streamable-http",
    auth: item.auth ?? "oauth",
    tools,
  };
}

function buildVendor(item) {
  const hasEndpoint = typeof item.mcpEndpoint === "string" && item.mcpEndpoint.startsWith("https://");
  return {
    schemaVersion: "0.1.0",
    vendorId: item.vendorId,
    name: item.vendorName,
    // Discovered is not approved. A human approves a vendor; this generator never does.
    status: "pending",
    approvedBy: null,
    approvedAt: null,
    evidenceDigest: null,
    pricing: { perIntegrationMonthlyUsd: 10 },
    mcpServers: hasEndpoint ? [serverEntry(item)] : [],
    // Left empty on purpose: data classes and permitted uses are an approval
    // decision about a specific association's data, not something discovery can grant.
    dataClasses: [],
    permittedUses: [],
  };
}

function discoveryMarkdown(item) {
  const endpoint = item.mcpEndpoint ?? "—";
  const probe = item.probe;
  const probeLines = probe
    ? [
        `| Probe status | ${probe.initializeStatus ?? "n/a"} |`,
        `| Auth challenge | ${probe.authChallenge ? `\`${probe.authChallenge}\`` : "none observed"} |`,
        `| Tools observed | ${probe.toolsObserved?.length ? probe.toolsObserved.join(", ") : "none (not discovered)"} |`,
      ]
    : ["| Probe | not attempted |", "| Auth challenge | — |", "| Tools observed | none |"];

  return `# ${item.vendorName} — MCP discovery

Generated by \`tools/vendor-profiles.mjs\`. Edit the classification, not this file.

| Field | Value |
|---|---|
| vendorId | \`${item.vendorId}\` |
| Category | ${item.category} |
| Classification | **${item.classification}** |
| MCP endpoint | ${endpoint === "—" ? "—" : `\`${endpoint}\``} |
| Transport | ${item.transport ?? "—"} |
| Auth | ${item.auth ?? "—"} |
| Availability | ${item.availability ?? "—"} |
| API docs | ${item.apiDocsUrl ? `<${item.apiDocsUrl}>` : "—"} |
${probeLines.join("\n")}

## Finding

${item.notes ?? "No note recorded."}

## Evidence

${(item.sources ?? []).map((source) => `- <${source}>`).join("\n") || "- none recorded"}

## What this profile does and does not assert

- It asserts the classification above, at the retrieval date recorded in the classification.
- A ${item.classification === "official-remote-mcp" ? "probe reaching the endpoint and receiving an auth challenge proves the endpoint exists. It does **not** prove tool names or behaviour, which require an authorized client." : "classification of \`" + item.classification + "\` means no public MCP endpoint was evidenced. That is a finding about discoverability, not a claim the vendor will never ship one."}
- \`dataClasses\` and \`permittedUses\` are empty: approving a vendor for an association's data is an association decision, not a discovery result.
`;
}

/* ------------------------------------------------------------------ main */

if (!existsSync(classificationPath)) {
  console.error(`missing ${path.relative(repoRoot, classificationPath)}`);
  process.exit(2);
}

const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const classification = JSON.parse(readFileSync(classificationPath, "utf8"));
const items = Array.isArray(classification) ? classification : classification.vendors;
if (!Array.isArray(items) || items.length === 0) {
  console.error("classification file has no vendor entries");
  process.exit(2);
}

const seen = new Set();
let failures = 0;

for (const item of items) {
  if (seen.has(item.vendorId)) {
    console.error(`duplicate vendorId: ${item.vendorId}`);
    failures += 1;
    continue;
  }
  seen.add(item.vendorId);

  const vendor = buildVendor(item);
  const errors = [];
  validate(schema, vendor, item.vendorId, errors);
  if (errors.length > 0) {
    failures += 1;
    console.error(`FAIL ${item.vendorId}`);
    for (const error of errors) console.error(`  ${error}`);
    continue;
  }

  if (checkOnly) {
    console.log(`ok   ${item.vendorId} (${item.classification})`);
    continue;
  }

  const dir = path.join(repoRoot, "vendors", item.vendorId);
  const existingPath = path.join(dir, "vendor.json");

  // Never clobber a record a human approved. Discovery only produces `pending`
  // profiles; approval is an association decision recorded elsewhere.
  if (existsSync(existingPath)) {
    let existing = null;
    try {
      existing = JSON.parse(readFileSync(existingPath, "utf8"));
    } catch {
      existing = null;
    }
    if (existing === null) {
      failures += 1;
      console.error(`FAIL ${item.vendorId}: existing vendor.json is not valid JSON; refusing to overwrite`);
      continue;
    }
    if (existing.status !== "pending") {
      failures += 1;
      console.error(
        `FAIL ${item.vendorId}: existing record has status "${existing.status}"; refusing to overwrite a decided vendor`,
      );
      continue;
    }
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "vendor.json"), `${JSON.stringify(vendor, null, 2)}\n`, "utf8");
  writeFileSync(
    path.join(dir, "mcp.json"),
    `${JSON.stringify({ servers: vendor.mcpServers }, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(path.join(dir, "discovery.md"), discoveryMarkdown(item), "utf8");
  console.log(`wrote ${path.relative(repoRoot, dir)} (${item.classification})`);
}

const withEndpoint = items.filter((i) => typeof i.mcpEndpoint === "string").length;
console.log(
  `\n${items.length} vendors, ${withEndpoint} with an evidenced MCP endpoint, ${failures} schema failure(s)`,
);
process.exit(failures === 0 ? 0 : 1);
