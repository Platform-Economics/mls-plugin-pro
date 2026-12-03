#!/usr/bin/env node
/**
 * Issue a one-time API key for the association member-directory MCP server.
 *
 * Writes:
 *   .cache/lvr-association-profile.json  (URL + plaintext key; never commit)
 *   .cache/association-mcp.env           (key + SHA-256 hash; never commit)
 *
 * The Supabase secret to set is ASSOCIATION_MCP_API_KEY_SHA256=<hash>.
 */
import crypto from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const url = process.argv[2] || process.env.ASSOCIATION_MCP_URL
  || "https://adyadrwazwtqajyojyqh.supabase.co/functions/v1/association-mcp";
const key = crypto.randomBytes(32).toString("hex");
const hash = crypto.createHash("sha256").update(key).digest("hex");
const dir = join(root, ".cache");
mkdirSync(dir, { recursive: true });

const profile = {
  schemaVersion: "0.1.0",
  association: "Las Vegas REALTORS",
  profile: "lvr",
  mcp: {
    serverName: "lvr_association",
    url,
    transport: "streamable-http",
    auth: "bearer",
    apiKey: key,
    tools: ["search_members", "get_member"],
  },
  issuedAt: new Date().toISOString(),
};
const env = [
  `ASSOCIATION_MCP_URL=${url}`,
  `ASSOCIATION_MCP_API_KEY=${key}`,
  `ASSOCIATION_MCP_API_KEY_SHA256=${hash}`,
  "",
].join("\n");

const profilePath = join(dir, "lvr-association-profile.json");
const envPath = join(dir, "association-mcp.env");
writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", { mode: 0o600 });
writeFileSync(envPath, env, { mode: 0o600 });
chmodSync(profilePath, 0o600);
chmodSync(envPath, 0o600);
console.log(JSON.stringify({ profilePath, envPath, hash, url }, null, 2));
