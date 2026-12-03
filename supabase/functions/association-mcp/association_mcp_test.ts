import {
  handleRequest,
  restPath,
  safeMemberKey,
  safeTerm,
  sha256Hex,
} from "./index.ts";

const KEY = "test-association-key";
Deno.env.set("ASSOCIATION_MCP_API_KEY_SHA256", await sha256Hex(KEY));

function call(body: unknown, key = KEY): Promise<Response> {
  return handleRequest(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

Deno.test("rejects missing API key", async () => {
  const response = await call(
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    "",
  );
  if (response.status !== 401) {
    throw new Error(`expected 401, got ${response.status}`);
  }
});

Deno.test("lists only the two read-only tools", async () => {
  const response = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const body = await response.json();
  const names = body.result.tools.map((tool: { name: string }) => tool.name);
  if (names.join(",") !== "search_members,get_member") {
    throw new Error(`unexpected tools: ${names}`);
  }
  for (const tool of body.result.tools) {
    if (!tool.description.includes("no email or phone")) {
      throw new Error("tool does not state the PII boundary");
    }
  }
});

Deno.test("rejects unsafe PostgREST-like input", () => {
  if (safeTerm("x&select=member_email") !== null) {
    throw new Error("unsafe term accepted");
  }
  if (safeTerm("a") !== null) throw new Error("short term accepted");
  if (safeTerm("Todey") !== "Todey") throw new Error("valid term rejected");
  if (safeMemberKey("x&select=member_email") !== null) {
    throw new Error("unsafe member key accepted");
  }
  if (safeMemberKey("mem_123") !== "mem_123") {
    throw new Error("valid member key rejected");
  }
});

Deno.test("rejects unknown methods", async () => {
  const response = await call({
    jsonrpc: "2.0",
    id: 5,
    method: "resources/list",
  });
  const body = await response.json();
  if (body.error?.code !== -32601) {
    throw new Error("unknown method did not fail closed");
  }
});

Deno.test("rejects unsafe tools/call arguments before DB access", async () => {
  const response = await call({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "get_member",
      arguments: { member_id: "x&select=member_email" },
    },
  });
  const body = await response.json() as { error?: { code?: number } };
  if (body.error?.code !== -32602) {
    throw new Error("unsafe key was not rejected");
  }
});

function get(path: string, key = KEY): Promise<Response> {
  return handleRequest(
    new Request(`http://localhost${path}`, {
      method: "GET",
      headers: key ? { authorization: `Bearer ${key}` } : {},
    }),
  );
}

Deno.test("maps the Supabase function path to REST", () => {
  if (
    restPath("/functions/v1/association-mcp/api/members") !== "/api/members"
  ) {
    throw new Error("function path was not mapped");
  }
  if (restPath("/api/members") !== "/api/members") {
    throw new Error("raw path was not mapped");
  }
  if (restPath("/functions/v1/association-mcp") !== null) {
    throw new Error("non-api path was mapped");
  }
});

Deno.test("REST health and auth behave", async () => {
  const health = await get("/api/health");
  if (health.status !== 200) throw new Error(`health ${health.status}`);
  const denied = await get("/api/members?q=Michael", "");
  if (denied.status !== 401) throw new Error(`unauthorized ${denied.status}`);
});

Deno.test("REST rejects unsafe member ids before DB access", async () => {
  const response = await get("/api/members/x%26select%3Dmember_email");
  if (response.status !== 400) throw new Error(`unsafe id ${response.status}`);
});
