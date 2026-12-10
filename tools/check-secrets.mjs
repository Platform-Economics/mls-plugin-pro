#!/usr/bin/env node
/**
 * Fail-closed secret scan for a public repository.
 *
 * This repository is PUBLIC. A pushed credential cannot be un-published: it is
 * in every clone, every fork and every cache. This check therefore runs before
 * a commit can be created (see .githooks/pre-commit) and refuses to pass when it
 * recognises a credential-shaped literal.
 *
 * Usage:
 *   node tools/check-secrets.mjs              # scan staged files (pre-commit)
 *   node tools/check-secrets.mjs --all        # scan every tracked file
 *   node tools/check-secrets.mjs path ...     # scan the named files
 *
 * The scan never prints a full secret. A finding shows the path, the line and a
 * masked fragment, which is enough to find and remove it.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

/** Provider prefixes that identify a real credential by shape alone. */
const PREFIXES = [
  ["Cloudflare API token", /cfut_[A-Za-z0-9_-]{20,}/],
  ["Cloudflare temporary token", /cfat_[A-Za-z0-9_-]{20,}/],
  ["GitHub fine-grained PAT", /github_pat_[A-Za-z0-9_]{30,}/],
  ["GitHub classic PAT", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["OpenAI project key", /sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/],
  // Legacy OpenAI keys have no hyphenated words in the body; requiring a long
  // unbroken run keeps fixtures such as "sk-fixture-never-send-to-network" out.
  ["OpenAI-style key", /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{40,}/],
  ["Stripe live secret", /\bsk_live_(?!fixture)[A-Za-z0-9]{16,}/],
  ["Stripe live restricted key", /\brk_live_(?!fixture)[A-Za-z0-9]{16,}/],
  ["Stripe webhook secret", /\bwhsec_(?!fixture)[A-Za-z0-9]{16,}/],
  ["Supabase personal token", /\bsbp_[a-f0-9]{20,}/],
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["Private key block", /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
];

/** Filenames that must never be committed, whatever they contain. */
const FORBIDDEN_PATHS = [
  /(^|\/)\.env(\.[^/]*)?$/,
  /(^|\/)\.secrets\.env(\.[^/]*)?$/,
  /(^|\/)\.dev\.vars(\.[^/]*)?$/,
  /\.pem$/,
  /\.pfx$/,
  /\.p12$/,
  /(^|\/)id_rsa$/,
  /(^|\/)id_ed25519$/,
  /(^|\/)\.credentials\.ya?ml$/,
];

/**
 * A literal is allowed when the line says, in the file itself, that it is not a
 * credential. Keep this list tight: "sample" or "fake" would hide real leaks.
 */
const ALLOW_MARKERS = [
  "fixtureonlynotacredential",
  "placeholder",
  "redacted",
  "notacredential",
  "example.com",
  "never-send-to-network",
  "never-exported",
  "test-only",
];

/**
 * Test suites legitimately hold fixture credentials. The generic assignment
 * heuristic is therefore skipped for test files, while the provider-prefix rules
 * and the forbidden-path rules still apply to them unchanged.
 */
const TEST_PATH = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** Assignment of a long opaque literal to a secret-sounding name. */
const GENERIC_ASSIGNMENT =
  /(?:api[_-]?key|apikey|secret|password|passwd|auth[_-]?token|access[_-]?token|private[_-]?key)\s*[:=]\s*["'`]([A-Za-z0-9_\-+/=.]{24,})["'`]/i;

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function chooseFiles(argv) {
  const rest = argv.filter((a) => !a.startsWith("--"));
  if (rest.length > 0) return rest;
  if (argv.includes("--all")) {
    return git(["ls-files", "-z"]).split("\0").filter(Boolean);
  }
  return git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    .split("\0")
    .filter(Boolean);
}

function mask(value) {
  if (value.length <= 8) return `${value.slice(0, 2)}…`;
  return `${value.slice(0, 4)}…${value.slice(-2)} (len ${value.length})`;
}

function isAllowed(line) {
  const lower = line.toLowerCase();
  return ALLOW_MARKERS.some((marker) => lower.includes(marker));
}

const files = chooseFiles(process.argv.slice(2));
const findings = [];

for (const file of files) {
  for (const pattern of FORBIDDEN_PATHS) {
    if (pattern.test(file)) {
      findings.push({ file, line: 0, label: "forbidden file type", sample: mask(file) });
      break;
    }
  }

  let stat;
  try {
    stat = statSync(file);
  } catch {
    continue; // deleted between staging and scanning
  }
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;

  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue; // binary or unreadable
  }
  if (text.includes("\0")) continue;

  const inTestFile = TEST_PATH.test(file);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isAllowed(line)) continue;

    for (const [label, regex] of PREFIXES) {
      const match = regex.exec(line);
      if (match !== null) findings.push({ file, line: i + 1, label, sample: mask(match[0]) });
    }

    if (inTestFile) continue;
    const generic = GENERIC_ASSIGNMENT.exec(line);
    if (generic !== null && !line.includes("process.env") && !line.includes("env.")) {
      findings.push({ file, line: i + 1, label: "secret-named assignment", sample: mask(generic[1]) });
    }
  }
}

if (findings.length === 0) {
  console.log(`secret scan: clean (${files.length} file(s) checked)`);
  process.exit(0);
}

console.error(`\nsecret scan FAILED: ${findings.length} finding(s) in a PUBLIC repository.\n`);
for (const f of findings) {
  const where = f.line > 0 ? `${f.file}:${f.line}` : f.file;
  console.error(`  ${where}  ${f.label}  ${f.sample}`);
}
console.error(
  "\nRemove the value, rotate it at the provider, and commit again. If the value is a\n" +
    "deliberate fixture, mark the line with one of: " + ALLOW_MARKERS.join(", ") + ".\n",
);
process.exit(1);
