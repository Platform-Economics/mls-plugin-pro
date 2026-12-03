/**
 * Association Marketplace MCP server — read-only member directory.
 *
 * This is the temporary supply-side bridge until the LVR Association control plane owns the
 * server. It exposes only non-contact member directory fields; email, phone and mobile are never
 * selected or returned.
 *
 * Auth: a bearer API key whose SHA-256 hex is stored in ASSOCIATION_MCP_API_KEY_SHA256.
 * DB: read-only Postgres role over ASSOCIATION_DATABASE_URL, querying the
 *     api.association_members_v1 view (no contact columns).
 * Scope: read-only `search_members` and `get_member`; no writes, no auth claims, no member PII.
 */

import postgres from "postgres";

const SERVER_NAME = "lvr-association-mcp";
const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TERM = 80;
const MAX_LIMIT = 25;

const ERROR_CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unauthorized: -32001,
  unavailable: -32002,
} as const;

type JsonRpcId = string | number | null;
type JsonRpcReply =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string } };

type MemberRow = {
  member_key: string;
  member_full_name: string | null;
  office_name: string | null;
  member_type: string | null;
  member_status: string | null;
};

type Member = {
  member_id: string;
  name: string | null;
  office: string | null;
  member_type: string | null;
  status: string | null;
};

const TOOLS = [
  {
    name: "search_members",
    description:
      "Search active Las Vegas REALTORS members by name or office. Read-only; returns no email or phone. " +
      "Use get_member for one exact member_id.",
    inputSchema: {
      type: "object",
      required: ["q"],
      additionalProperties: false,
      properties: {
        q: { type: "string", minLength: 2, maxLength: MAX_TERM },
        office: { type: "string", maxLength: MAX_TERM },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
      },
    },
  },
  {
    name: "get_member",
    description:
      "Get one active member directory entry by member_id. Read-only; returns no email or phone.",
    inputSchema: {
      type: "object",
      required: ["member_id"],
      additionalProperties: false,
      properties: {
        member_id: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function success(id: JsonRpcId, result: unknown): JsonRpcReply {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcReply {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Keep PostgREST filter values to a safe identity-like subset. */
export function safeTerm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const term = value.replace(/\s+/g, " ").trim();
  if (term.length < 2 || term.length > MAX_TERM) return null;
  if (!/^[\p{L}\p{N} .'-]+$/u.test(term)) return null;
  return term;
}

export function safeMemberKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(key) ? key : null;
}

function project(row: MemberRow): Member {
  return {
    member_id: row.member_key,
    name: row.member_full_name,
    office: row.office_name,
    member_type: row.member_type,
    status: row.member_status,
  };
}

function dbUrl(): string {
  const url = Deno.env.get("ASSOCIATION_DATABASE_URL") ??
    Deno.env.get("SUPABASE_DB_URL");
  if (!url) throw new Error("MEMBER_DB_NOT_CONFIGURED");
  return url;
}

function dbClient() {
  return postgres(dbUrl(), {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 10,
  });
}

export async function searchMembers(
  input: { q: string; office?: string; limit?: number },
): Promise<Member[]> {
  const q = safeTerm(input.q);
  if (!q) throw new Error("INVALID_QUERY");
  const office = input.office === undefined ? null : safeTerm(input.office);
  if (input.office !== undefined && !office) throw new Error("INVALID_OFFICE");
  const limit = Math.min(Math.max(input.limit ?? 10, 1), MAX_LIMIT);
  const like = `%${q}%`;
  const sql = dbClient();
  try {
    const rows = office
      ? await sql<MemberRow[]>`
          SELECT member_key, member_full_name, office_name, member_type, member_status
          FROM api.association_members_v1
          WHERE office_name ILIKE ${`%${office}%`}
          ORDER BY member_full_name
          LIMIT ${limit}`
      : await sql<MemberRow[]>`
          SELECT member_key, member_full_name, office_name, member_type, member_status
          FROM api.association_members_v1
          WHERE (member_full_name ILIKE ${like} OR office_name ILIKE ${like})
          ORDER BY member_full_name
          LIMIT ${limit}`;
    return rows.map(project);
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

export async function getMember(memberId: string): Promise<Member | null> {
  const key = safeMemberKey(memberId);
  if (!key) throw new Error("INVALID_MEMBER_ID");
  const sql = dbClient();
  try {
    const rows = await sql<MemberRow[]>`
      SELECT member_key, member_full_name, office_name, member_type, member_status
      FROM api.association_members_v1
      WHERE member_key = ${key}
      LIMIT 1`;
    return rows[0] ? project(rows[0]) : null;
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)].map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function authorized(
  request: Request,
): Promise<"ok" | "unauthorized" | "unconfigured"> {
  const expected = Deno.env.get("ASSOCIATION_MCP_API_KEY_SHA256")?.trim()
    .toLowerCase();
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ")
    ? header.slice(7).trim()
    : "";
  const supplied = bearer || (request.headers.get("x-api-key") ?? "").trim();
  if (!supplied) return "unauthorized";
  return constantTimeEqual(await sha256Hex(supplied), expected)
    ? "ok"
    : "unauthorized";
}

function invalidParams(id: JsonRpcId, message: string): JsonRpcReply {
  return failure(id, ERROR_CODES.invalidParams, message);
}

async function dispatch(raw: unknown): Promise<JsonRpcReply | null> {
  if (Array.isArray(raw)) {
    return failure(
      null,
      ERROR_CODES.invalidRequest,
      "batch requests are not supported; send one JSON-RPC message per request",
    );
  }
  if (!isRecord(raw) || raw.jsonrpc !== "2.0") {
    return failure(
      null,
      ERROR_CODES.invalidRequest,
      'request body must be a JSON object with jsonrpc "2.0"',
    );
  }
  const method = raw.method;
  if (typeof method !== "string" || method.length === 0) {
    return failure(
      null,
      ERROR_CODES.invalidRequest,
      "method must be a non-empty string",
    );
  }
  const hasId = Object.prototype.hasOwnProperty.call(raw, "id");
  if (!hasId) return null;
  const id: JsonRpcId =
    typeof raw.id === "string" || typeof raw.id === "number" || raw.id === null
      ? raw.id
      : null;
  const params = raw.params;
  if (params !== undefined && !isRecord(params) && !Array.isArray(params)) {
    return invalidParams(id, "params must be an object or an array");
  }

  switch (method) {
    case "initialize": {
      if (params !== undefined && !isRecord(params)) {
        return invalidParams(id, "initialize params must be an object");
      }
      const requested = isRecord(params) ? params.protocolVersion : undefined;
      if (requested !== undefined && typeof requested !== "string") {
        return invalidParams(id, "protocolVersion must be a string");
      }
      const protocolVersion =
        typeof requested === "string" && PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
      return success(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          "Read-only Las Vegas REALTORS member directory. Search by name or office, then get one member " +
          "by member_id. No email, phone, marketing or write operations are exposed.",
      });
    }
    case "ping":
      return success(id, {});
    case "tools/list":
      return success(id, { tools: TOOLS });
    case "tools/call": {
      if (
        !isRecord(params) || typeof params.name !== "string" || !params.name
      ) {
        return invalidParams(id, "tools/call requires params.name");
      }
      const args = params.arguments;
      if (args !== undefined && !isRecord(args)) {
        return invalidParams(id, "arguments must be an object");
      }
      try {
        if (params.name === "search_members") {
          const input = args ?? {};
          if (typeof input.q !== "string") {
            return invalidParams(id, "search_members requires q");
          }
          const office = input.office === undefined
            ? undefined
            : String(input.office);
          const parsedLimit = input.limit === undefined
            ? undefined
            : Number(input.limit);
          if (
            parsedLimit !== undefined &&
            (!Number.isInteger(parsedLimit) || parsedLimit < 1 ||
              parsedLimit > MAX_LIMIT)
          ) {
            return invalidParams(id, `limit must be an integer 1-${MAX_LIMIT}`);
          }
          const members = await searchMembers({
            q: input.q,
            office,
            limit: parsedLimit,
          });
          return success(id, {
            content: [{
              type: "text",
              text: JSON.stringify({ members }, null, 2),
            }],
            isError: false,
          });
        }
        if (params.name === "get_member") {
          const input = args ?? {};
          if (typeof input.member_id !== "string") {
            return invalidParams(id, "get_member requires member_id");
          }
          const member = await getMember(input.member_id);
          return success(id, {
            content: [{
              type: "text",
              text: JSON.stringify({ member }, null, 2),
            }],
            isError: false,
          });
        }
        return invalidParams(id, `unknown tool: ${params.name}`);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (
          code === "INVALID_QUERY" || code === "INVALID_OFFICE" ||
          code === "INVALID_MEMBER_ID"
        ) {
          return invalidParams(id, "invalid member search input");
        }
        console.error("association-mcp member directory failure", code);
        return failure(
          id,
          ERROR_CODES.unavailable,
          "member directory is unavailable",
        );
      }
    }
    default:
      return failure(
        id,
        ERROR_CODES.methodNotFound,
        `unsupported method: ${method}`,
      );
  }
}

/** Accept both the raw function path and the Supabase `/functions/v1/<slug>/api/...` path. */
export function restPath(pathname: string): string | null {
  const marker = "/api/";
  const index = pathname.indexOf(marker);
  return index >= 0 ? pathname.slice(index) : null;
}

function restError(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

async function restAuth(request: Request): Promise<Response | null> {
  const auth = await authorized(request);
  if (auth === "unconfigured") {
    return restError(
      503,
      "server_unavailable",
      "server API key is not configured",
    );
  }
  if (auth !== "ok") return restError(401, "unauthorized", "unauthorized");
  return null;
}

async function handleRest(request: Request, path: string): Promise<Response> {
  const denied = await restAuth(request);
  if (denied) return denied;
  if (request.method !== "GET") {
    return restError(405, "method_not_allowed", "only GET is supported");
  }
  if (path === "/api/health") {
    return jsonResponse({
      ok: true,
      service: "association-member-directory",
      version: SERVER_VERSION,
    }, 200);
  }

  const url = new URL(request.url);
  if (path === "/api/members") {
    const q = url.searchParams.get("q");
    if (!q) return restError(400, "invalid_request", "q is required");
    const office = url.searchParams.has("office")
      ? url.searchParams.get("office") ?? ""
      : undefined;
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 10 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return restError(
        400,
        "invalid_request",
        `limit must be an integer 1-${MAX_LIMIT}`,
      );
    }
    try {
      const members = await searchMembers({ q, office, limit });
      return jsonResponse({ members, count: members.length }, 200);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "INVALID_QUERY" || code === "INVALID_OFFICE") {
        return restError(400, "invalid_request", "invalid member search input");
      }
      console.error("association-rest member search failure", code);
      return restError(
        503,
        "directory_unavailable",
        "member directory is unavailable",
      );
    }
  }

  const match = path.match(/^\/api\/members\/([^/]+)$/);
  if (match) {
    try {
      const member = await getMember(decodeURIComponent(match[1]));
      if (!member) return restError(404, "not_found", "member not found");
      return jsonResponse({ member }, 200);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "INVALID_MEMBER_ID") {
        return restError(400, "invalid_request", "invalid member_id");
      }
      console.error("association-rest member lookup failure", code);
      return restError(
        503,
        "directory_unavailable",
        "member directory is unavailable",
      );
    }
  }

  return restError(404, "not_found", "route not found");
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(JSON.stringify(body), { status, headers });
}

export async function handleRequest(request: Request): Promise<Response> {
  const apiPath = restPath(new URL(request.url).pathname);
  if (request.method === "GET" && apiPath) {
    return await handleRest(request, apiPath);
  }
  if (request.method !== "POST") {
    return jsonResponse(
      failure(null, ERROR_CODES.invalidRequest, "only POST is supported"),
      405,
      { allow: "POST" },
    );
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse(
      failure(
        null,
        ERROR_CODES.invalidRequest,
        "content-type must be application/json",
      ),
      415,
    );
  }
  const auth = await authorized(request);
  if (auth === "unconfigured") {
    return jsonResponse(
      failure(
        null,
        ERROR_CODES.unavailable,
        "server API key is not configured",
      ),
      503,
    );
  }
  if (auth !== "ok") {
    return jsonResponse(
      failure(null, ERROR_CODES.unauthorized, "unauthorized"),
      401,
    );
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) > MAX_BODY_BYTES) {
    return jsonResponse(
      failure(null, ERROR_CODES.invalidRequest, "request body is too large"),
      413,
    );
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return jsonResponse(
      failure(null, ERROR_CODES.parse, "could not read request body"),
      400,
    );
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return jsonResponse(
      failure(null, ERROR_CODES.invalidRequest, "request body is too large"),
      413,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return jsonResponse(
      failure(null, ERROR_CODES.parse, "invalid JSON body"),
      400,
    );
  }
  const reply = await dispatch(parsed);
  if (reply === null) {
    return new Response(null, {
      status: 202,
      headers: { "cache-control": "no-store" },
    });
  }
  return jsonResponse(reply, 200);
}

if (import.meta.main) {
  Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8000) }, handleRequest);
}
