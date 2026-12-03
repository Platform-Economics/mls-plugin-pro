# Association member-directory MCP

Read-only MCP server for the Las Vegas REALTORS member directory. It is the temporary bridge the
association can connect while the LVR control plane is being seeded.

## Endpoint and auth

- URL: `https://adyadrwazwtqajyojyqh.supabase.co/functions/v1/association-mcp`
- Transport: Streamable HTTP
- Auth: `Authorization: Bearer <API key>` (also accepts `x-api-key`)
- `verify_jwt = false`; the function checks a SHA-256 API-key hash itself.
- The key is read-only and only authorizes `search_members` and `get_member`.

## REST endpoints (website/server-side)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Liveness |
| `GET` | `/api/members?q=...&office=...&limit=...` | Search active members |
| `GET` | `/api/members/:member_id` | One active member |

Example: `GET https://adyadrwazwtqajyojyqh.supabase.co/functions/v1/association-mcp/api/members?q=Michael`
with `Authorization: Bearer <key>`. Full ChatGPT integration brief:
[`docs/ASSOCIATION-REST-INTEGRATION.md`](../../../docs/ASSOCIATION-REST-INTEGRATION.md).

## MCP tools

| Tool | Returns |
|---|---|
| `search_members` | Active members matching name/office: `member_id`, `name`, `office`, `member_type`, `status` |
| `get_member` | One active member by `member_id` |

No email, phone, mobile, marketing, write or governance operations are exposed. The database role is
granted `SELECT` only on `api.association_members_v1`, a view over active members with no contact
columns.

## Secrets

| Secret | Value |
|---|---|
| `ASSOCIATION_MCP_API_KEY_SHA256` | SHA-256 hex of the issued API key |
| `ASSOCIATION_DATABASE_URL` | Connection URL for `association_mcp_reader` (read-only view) |

Never put either value in git.

## Issue and store a key

```bash
node tools/issue_association_key.mjs
```

Writes `.cache/lvr-association-profile.json` and `.cache/association-mcp.env` with mode `0600`.
The profile contains the URL, bearer key and tool list; `.cache/` is ignored. Set the Supabase secret
from the emitted hash:

```bash
supabase secrets set ASSOCIATION_MCP_API_KEY_SHA256=<hash> --project-ref adyadrwazwtqajyojyqh
```

## Read-only database role

The role is provisioned once with a random password (not committed):

```sql
CREATE ROLE association_mcp_reader LOGIN PASSWORD '<generated>'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
GRANT CONNECT ON DATABASE postgres TO association_mcp_reader;
GRANT USAGE ON SCHEMA api TO association_mcp_reader;
CREATE OR REPLACE VIEW api.association_members_v1 AS
SELECT member_key, member_full_name, office_name, member_type, member_status
FROM public.members
WHERE member_status = 'Active' AND absent_from_feed_at IS NULL;
GRANT SELECT ON api.association_members_v1 TO association_mcp_reader;
```

The migration in `supabase/migrations/` creates the view and grants it when the role exists. It does
not create the role or store its password.

## Deploy and verify

```bash
supabase functions deploy association-mcp \
  --project-ref adyadrwazwtqajyojyqh --no-verify-jwt --yes
```

```bash
curl -sS -X POST "$ASSOCIATION_MCP_URL" \
  -H "authorization: Bearer $ASSOCIATION_MCP_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"search_members","arguments":{"q":"Michael","limit":2}}}'
```

## Harness config

Use a configuration-only DSH MCP bundle:

```yaml
- insert:
    - id: lvr-association-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: lvr_association
        transport: streamable-http
        url: https://adyadrwazwtqajyojyqh.supabase.co/functions/v1/association-mcp
        headers:
          Authorization: !!js '`Bearer ${process.env.ASSOCIATION_MCP_API_KEY}`'
        failOnStartupError: false
```

The profile's `mcp.serverName` is `lvr_association`; tools appear as
`mcp__lvr_association__search_members` and `mcp__lvr_association__get_member`.

## Tests

```bash
deno check --config supabase/functions/association-mcp/deno.json \
  supabase/functions/association-mcp/index.ts
deno test --allow-env --config supabase/functions/association-mcp/deno.json \
  supabase/functions/association-mcp/association_mcp_test.ts
```

The live endpoint has been exercised with the issued key: search, get, missing-key rejection and
no-contact-field projection.
