#!/usr/bin/env node
/**
 * Build and deploy the platform home site.
 *
 * vinext emits dist/server/wrangler.json with the bundle entry, the
 * compatibility flags and the static asset directory. The Worker name and the
 * hostnames are ours, so this script writes them into the generated config and
 * hands it to wrangler. Nothing under dist/ is committed.
 *
 * Usage:
 *   node scripts/deploy.mjs              # build, then deploy
 *   node scripts/deploy.mjs --no-build   # deploy the existing dist/
 *   node scripts/deploy.mjs --dry-run    # build and show what would be deployed
 *
 * Requires CLOUDFLARE_API_TOKEN able to write Workers scripts and routes.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEPLOY } from "../deploy.config.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const shouldBuild = !args.includes("--no-build");
const dryRun = args.includes("--dry-run");
const configPath = path.join(projectRoot, "dist", "server", "wrangler.json");
const wranglerBin = path.join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");

function fail(message) {
  console.error(`\n[deploy] ${message}`);
  process.exit(1);
}

if (!process.env.CLOUDFLARE_API_TOKEN) {
  fail("CLOUDFLARE_API_TOKEN is not set. Export a token with Workers script and route write access.");
}
if (!existsSync(wranglerBin)) {
  fail("wrangler is not installed. Run `npm install` first.");
}

if (shouldBuild) {
  console.log("[deploy] building the home site");
  const build = spawnSync(process.execPath, [path.join(projectRoot, "node_modules", "vinext", "dist", "cli.js"), "build"], {
    cwd: projectRoot,
    stdio: "inherit",
  });
  if (build.error) fail(`build could not start: ${build.error.message}`);
  if (build.status !== 0) fail(`build exited with status ${build.status}`);
}

if (!existsSync(configPath)) {
  fail(`no generated Worker config at ${configPath}; run the build first`);
}

const config = JSON.parse(readFileSync(configPath, "utf8"));

config.name = DEPLOY.workerName;
if ("topLevelName" in config) config.topLevelName = DEPLOY.workerName;

// custom_domain makes Cloudflare create the DNS record and certificate, so the
// apex and www are attached rather than left as dangling CNAMEs.
config.routes = DEPLOY.hostnames.map((pattern) => ({ pattern, custom_domain: true }));

writeFileSync(configPath, `${JSON.stringify(config)}\n`, "utf8");
console.log(`[deploy] worker=${DEPLOY.workerName} hosts=${DEPLOY.hostnames.join(", ")}`);

const deployArgs = [wranglerBin, "deploy", "--config", configPath];
if (dryRun) deployArgs.push("--dry-run");

const deploy = spawnSync(process.execPath, deployArgs, { cwd: projectRoot, stdio: "inherit" });
if (deploy.error) fail(`wrangler could not start: ${deploy.error.message}`);
if (deploy.status !== 0) fail(`wrangler deploy exited with status ${deploy.status}`);
