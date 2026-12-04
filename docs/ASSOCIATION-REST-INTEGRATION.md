# ChatGPT integration brief — Association member directory REST API

Use this brief as the implementation instruction. The website must call a plain HTTPS REST API on its
server. **Do not use an MCP server or JSON-RPC for server-side communication.**

> **Scope:** this API is the association member directory only. Directory lookup is **not identity
> verification**; signup needs association SSO, an association-issued one-time code, or a documented
> step-up match that returns verification claims. It is not the HETIBANK offer catalog, a
> property/transaction API, or an association plugin. See
> [`ASSOCIATION-MCP-BOUNDARY.md`](ASSOCIATION-MCP-BOUNDARY.md).

## Task

Add a member-directory search to the website:

- Search active Las Vegas REALTORS members by name or office.
- Show a member card with name, office, member type and status.
- Link to a member detail view using `member_id`.
- Call the association API from the website server only.
- Never expose the API key to the browser.

## Environment

Set these on the website server (Vercel, Cloudflare, Node, etc.):

```bash
ASSOCIATION_API_URL=https://adyadrwazwtqajyojyqh.supabase.co/functions/v1/association-mcp
ASSOCIATION_API_KEY=<the issued bearer key>
```

Rules:

- `ASSOCIATION_API_KEY` is server-only. Never prefix it with `NEXT_PUBLIC_`, never put it in client
  JavaScript, HTML, source maps, logs or error messages.
- The browser calls your own server route. Your server calls the association API.
- Keep the association URL server-side too; it is configured, not hardcoded in client code.

## REST contract

All routes are `GET`; send the key as a bearer token.

### Health

```http
GET /api/health
Authorization: Bearer <key>
```

```json
{ "ok": true, "service": "association-member-directory", "version": "0.1.0" }
```

### Search

```http
GET /api/members?q=Michael&office=Henderson&limit=10
Authorization: Bearer <key>
```

| Parameter | Required | Rules |
|---|---|---|
| `q` | yes | 2–80 characters; name or office text |
| `office` | no | 2–80 characters; filters office name |
| `limit` | no | integer 1–25; default 10 |

`200`:

```json
{
  "members": [
    {
      "member_id": "2381900",
      "name": "Admin Assistant/Michael Reiss",
      "office": "Reiss Properties",
      "member_type": "MlsOnlyBroker",
      "status": "Active"
    }
  ],
  "count": 1
}
```

The API returns no email, phone, mobile number, marketing data or write operations.

### Member detail

```http
GET /api/members/2381900
Authorization: Bearer <key>
```

`200`:

```json
{
  "member": {
    "member_id": "2381900",
    "name": "Admin Assistant/Michael Reiss",
    "office": "Reiss Properties",
    "member_type": "MlsOnlyBroker",
    "status": "Active"
  }
}
```

`404` when the member is not found.

### Errors

```json
{ "error": { "code": "unauthorized", "message": "unauthorized" } }
```

| Status | Meaning |
|---|---|
| `400` | invalid query, office, limit or member_id |
| `401` | missing/invalid API key — configuration error, do not retry |
| `404` | unknown route or member not found |
| `503` | member directory temporarily unavailable — retry with backoff |

## Server implementation

Use a server-side fetch with a timeout. Example for a Node/Next.js server:

```ts
const BASE = process.env.ASSOCIATION_API_URL!;
const KEY = process.env.ASSOCIATION_API_KEY!;

export async function searchMembers(q: string, office?: string, limit = 10) {
  if (q.trim().length < 2) return { members: [], count: 0 };

  const url = new URL(`${BASE}/api/members`);
  url.searchParams.set("q", q.trim());
  if (office?.trim()) url.searchParams.set("office", office.trim());
  url.searchParams.set("limit", String(Math.min(Math.max(limit, 1), 25)));

  const response = await fetch(url, {
    headers: { authorization: `Bearer ${KEY}` },
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error?.code ?? `association_${response.status}`);
  }
  return response.json() as Promise<{
    members: Array<{
      member_id: string;
      name: string;
      office: string;
      member_type: string;
      status: string;
    }>;
    count: number;
  }>;
}
```

### Next.js App Router proxy

Create `app/api/members/search/route.ts`:

```ts
import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  const base = process.env.ASSOCIATION_API_URL;
  const key = process.env.ASSOCIATION_API_KEY;
  if (!base || !key) {
    return Response.json({ error: "association_not_configured" }, { status: 500 });
  }

  const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  const office = request.nextUrl.searchParams.get("office")?.trim() ?? "";
  const limit = Number(request.nextUrl.searchParams.get("limit") ?? 10);
  if (q.length < 2 || q.length > 80 || office.length > 80 ||
      !Number.isInteger(limit) || limit < 1 || limit > 25) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  const upstream = new URL(`${base}/api/members`);
  upstream.searchParams.set("q", q);
  if (office) upstream.searchParams.set("office", office);
  upstream.searchParams.set("limit", String(limit));

  let response: Response;
  try {
    response = await fetch(upstream, {
      headers: { authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return Response.json({ error: "association_unavailable" }, { status: 503 });
  }

  if (!response.ok) {
    return Response.json(
      { error: response.status === 401 ? "association_auth_failed" : "association_unavailable" },
      { status: response.status === 401 ? 500 : 503 },
    );
  }
  return Response.json(await response.json(), {
    headers: { "cache-control": "no-store" },
  });
}
```

The client calls `/api/members/search?q=...`; it never calls the association URL directly.

## UI mapping

- Search input: debounce 250–400 ms; require at least 2 characters.
- Show `name`, `office`, `member_type`, `status`.
- If `members` is empty, show “No members found” — never fabricate a member.
- Member detail route: URL-encode `member_id`.
- Do not display email/phone; the API does not provide them.
- Do not imply registration is an endorsement or availability.
- Handle `503` with a retry message; handle `401` as a server configuration problem.

## Acceptance checks

1. Search for a known name and an office; both return results.
2. `GET /api/members/<id>` returns the same member as the search result.
3. A missing key returns `401`; the browser never receives the key.
4. Invalid `q`/`limit` returns `400`.
5. Unknown member returns `404`.
6. No response includes email or phone.
7. The website still renders when the association API is down, with a clear error.

Do not add MCP, JSON-RPC, Supabase client keys or direct database access to the website for this
integration. The REST API above is the complete server-side contract.
