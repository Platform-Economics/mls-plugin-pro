#!/usr/bin/env node
/**
 * Build and deploy the LVR association deployment.
 *
 * `vinext build` emits dist/server/wrangler.json with the bundle entry, the D1
 * and R2 bindings, and the static asset directory. Two things it cannot know
 * are the Worker name we own and the hostname to attach, so this script writes
 * those into the generated config and then hands the file to wrangler. The
 * build output stays the Cloudflare-generated artifact; nothing under dist/ is
 * ever committed.
 *
 * Usage:
 *   node scripts/deploy.mjs              # build, then deploy
 *   node scripts/deploy.mjs --no-build   # deploy the existing dist/
 *   node scripts/deploy.mjs --dry-run    # build and show what would be deployed
 *
 * Requires CLOUDFLARE_API_TOKEN in the environment (see README). The token must
 * be able to write Workers scripts and Workers routes for the account.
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

if (process.env.CLOUDFLARE_API_TOKEN === undefined || process.env.CLOUDFLARE_API_TOKEN === "") {
  fail("CLOUDFLARE_API_TOKEN is not set. Export a token with Workers script and route write access.");
}

if (!existsSync(wranglerBin)) {
  fail("wrangler is not installed. Run `npm run install:ci` first.");
}

if (shouldBuild) {
  console.log("[deploy] building with the project's own vinext toolchain");
  const build = spawnSync(process.execPath, [path.join(projectRoot, "scripts", "run-framework.mjs"), "build"], {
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

// Own the identity: the starter's name would deploy over an unrelated Worker.
config.name = DEPLOY.workerName;
if ("topLevelName" in config) config.topLevelName = DEPLOY.workerName;

// Attach the public hostname. custom_domain makes Cloudflare create the DNS
// record and certificate, so no dangling CNAME is left behind.
config.routes = [{ pattern: DEPLOY.hostname, custom_domain: true }];

// Assert the bindings we depend on are the real resources, not starter placeholders.
const d1 = (config.d1_databases ?? [])[0];
const r2 = (config.r2_buckets ?? [])[0];
if (d1 === undefined || d1.database_id !== DEPLOY.d1.databaseId) {
  fail(`dist/server/wrangler.json does not bind ${DEPLOY.d1.binding} to ${DEPLOY.d1.databaseName} (${DEPLOY.d1.databaseId})`);
}
if (r2 === undefined || r2.bucket_name !== DEPLOY.r2.bucketName) {
  fail(`dist/server/wrangler.json does not bind ${DEPLOY.r2.binding} to ${DEPLOY.r2.bucketName}`);
}

writeFileSync(configPath, `${JSON.stringify(config)}\n`, "utf8");
console.log(`[deploy] worker=${DEPLOY.workerName} host=${DEPLOY.hostname} d1=${DEPLOY.d1.databaseName} r2=${DEPLOY.r2.bucketName}`);

const deployArgs = [wranglerBin, "deploy", "--config", configPath];
if (dryRun) deployArgs.push("--dry-run");

const deploy = spawnSync(process.execPath, deployArgs, { cwd: projectRoot, stdio: "inherit" });
if (deploy.error) fail(`wrangler could not start: ${deploy.error.message}`);
if (deploy.status !== 0) fail(`wrangler deploy exited with status ${deploy.status}`);
