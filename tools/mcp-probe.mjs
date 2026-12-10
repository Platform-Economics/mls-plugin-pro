#!/usr/bin/env node
/**
 * MCP discovery probe.
 *
 * Speaks the Model Context Protocol over Streamable HTTP to one endpoint and
 * records what the server actually said — nothing more. It performs the
 * standard handshake (initialize -> notifications/initialized -> tools/list)
 * and treats an authentication challenge as a first-class observation rather
 * than an error: "the endpoint exists and requires auth" is a useful finding,
 * and it is NOT tool discovery.
 *
 * It never sends credentials and never guesses. Run it only against endpoints
 * you have a documented reason to believe exist.
 *
 * Usage:
 *   node tools/mcp-probe.mjs https://mcp.example.com/mcp
 *   node tools/mcp-probe.mjs --json https://mcp.example.com/mcp ...
 *
 * Output: one JSON object per endpoint (or a JSON array with --json).
 */

const PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = 15_000;

/** Parse a Streamable-HTTP response body: JSON, or one or more SSE events. */
async function readPayload(response) {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const messages = [];
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("");
      if (!data) continue;
      try {
        messages.push(JSON.parse(data));
      } catch {
        /* non-JSON SSE frame */
      }
    }
    return { kind: "sse", text, messages };
  }
  try {
    return { kind: "json", text, messages: [JSON.parse(text)] };
  } catch {
    return { kind: "text", text, messages: [] };
  }
}

function summarizeMessages(messages) {
  const errors = [];
  const result = {};
  for (const message of messages) {
    if (message?.error) errors.push({ code: message.error.code ?? null, message: message.error.message ?? null });
    if (message?.result && typeof message.result === "object") {
      const r = message.result;
      if (r.protocolVersion) result.protocolVersion = r.protocolVersion;
      if (r.serverInfo) result.serverInfo = r.serverInfo;
      if (Array.isArray(r.tools)) result.tools = r.tools.map((tool) => tool.name).filter(Boolean);
      if (Array.isArray(r.capabilities) || (r.capabilities && typeof r.capabilities === "object")) {
        result.capabilities = Object.keys(r.capabilities ?? {});
      }
    }
  }
  return { result, errors };
}

async function postJson(url, body, sessionId) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response;
}

async function probe(url) {
  const startedAt = new Date().toISOString();
  const record = {
    url,
    probedAt: startedAt,
    reachable: false,
    initialize: { status: null, ok: false },
    tools: { status: null, ok: false, names: [] },
    authChallenge: null,
    serverInfo: null,
    protocolVersion: null,
    transport: null,
    notes: [],
  };

  let response;
  try {
    response = await postJson(url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "mlsplugin-discovery-probe", version: "0.1.0" },
      },
    });
  } catch (failure) {
    record.notes.push(`transport failure: ${failure?.message ?? String(failure)}`);
    return record;
  }

  record.reachable = true;
  record.initialize.status = response.status;
  const challenge = response.headers.get("www-authenticate");
  if (challenge) record.authChallenge = challenge;

  const payload = await readPayload(response);
  record.transport = payload.kind === "sse" ? "sse" : payload.kind === "json" ? "json" : "unknown";

  if (response.status === 401 || response.status === 403) {
    record.notes.push("endpoint exists but requires authentication; tools were NOT discovered");
    record.bodyPreview = payload.text.slice(0, 300);
    return record;
  }

  const init = summarizeMessages(payload.messages);
  record.initialize.ok = response.ok && init.errors.length === 0;
  record.protocolVersion = init.result.protocolVersion ?? null;
  record.serverInfo = init.result.serverInfo ?? null;
  if (init.errors.length > 0) record.initialize.errors = init.errors;
  if (!record.initialize.ok) {
    record.bodyPreview = payload.text.slice(0, 300);
    return record;
  }

  const sessionId = response.headers.get("mcp-session-id") ?? null;
  if (sessionId) record.sessionId = "present";

  // The spec requires this notification before further requests.
  try {
    await postJson(url, { jsonrpc: "2.0", method: "notifications/initialized", params: {} }, sessionId);
  } catch {
    record.notes.push("notifications/initialized did not complete; continuing to tools/list");
  }

  try {
    const toolsResponse = await postJson(url, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, sessionId);
    record.tools.status = toolsResponse.status;
    const toolsPayload = await readPayload(toolsResponse);
    const tools = summarizeMessages(toolsPayload.messages);
    record.tools.ok = toolsResponse.ok && tools.errors.length === 0 && Array.isArray(tools.result.tools);
    record.tools.names = tools.result.tools ?? [];
    if (tools.errors.length > 0) record.tools.errors = tools.errors;
    if (!record.tools.ok && record.tools.names.length === 0) {
      record.notes.push("tools/list did not return a tool list");
      record.tools.bodyPreview = toolsPayload.text.slice(0, 300);
    }
  } catch (failure) {
    record.notes.push(`tools/list transport failure: ${failure?.message ?? String(failure)}`);
  }

  return record;
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const urls = args.filter((a) => !a.startsWith("--"));

if (urls.length === 0) {
  console.error("usage: node tools/mcp-probe.mjs [--json] <mcp-url> [more-urls...]");
  process.exit(2);
}

const results = [];
for (const url of urls) {
  results.push(await probe(url));
}

if (asJson) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) {
    // A 401/403 is proof of an endpoint even when the server omits a
    // WWW-Authenticate header, so the label keys on the status too.
    const authRequired = r.initialize.status === 401 || r.initialize.status === 403;
    const state = authRequired ? "AUTH-REQUIRED" : r.initialize.ok ? "REACHABLE" : "UNREACHABLE";
    console.log(`${state.padEnd(14)} ${r.url}`);
    if (r.initialize.status !== null) console.log(`               initialize status: ${r.initialize.status}`);
    if (r.serverInfo) console.log(`               server: ${r.serverInfo.name ?? "?"} ${r.serverInfo.version ?? ""}`.trimEnd());
    if (r.transport) console.log(`               transport: ${r.transport}`);
    if (r.authChallenge) console.log(`               challenge: ${r.authChallenge}`);
    if (r.tools.names.length > 0) console.log(`               tools (${r.tools.names.length}): ${r.tools.names.join(", ")}`);
    for (const note of r.notes) console.log(`               note: ${note}`);
  }
}
