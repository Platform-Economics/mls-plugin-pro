# Vendor registry and governance rules

Two catalogues in one Cloudflare D1, served by one Worker:

1. **Vendor registry** — every MCP server found in the ChatGPT Real Estate Agent plugin ecosystem,
   in the same profile shape as the DeepSeek Marketplace plugin catalogue: company, title, summary,
   details, tags, verification, tools, rating {average, count}, review count.
2. **Governance rules** — one row per rule that changes what a plugin may design or display, plus
   the audits that test a given plugin against them.

| Item | Value |
|---|---|
| Worker | `mlsplugin-vendor-registry` |
| Host | <https://registry.mlsplugin.pro> |
| D1 | `mlsplugin-vendor-registry` (`e2ccd273-085e-4c9e-8e06-97edc31d8f7d`, WNAM) |
| Bindings | `DB` |

## Why ratings are derived

`mcp_servers` has no rating columns. `v_mcp_ratings` computes the average and count from `reviews`,
so an aggregate can never drift from the rows behind it. `reviews` has
`UNIQUE (mcp_id, author_id)` — one review per author per MCP, enforced by the database.

## Schema

| Table | Purpose |
|---|---|
| `companies` | Company name, category, source docs URL |
| `mcp_servers` | MCP title, summary, details, endpoint, transport, auth, availability, verification |
| `mcp_tools` | Tool names, flagged `observed` (returned by tools/list) or `documented` |
| `mcp_tags` | Category / availability / classification tags |
| `reviews`, `review_votes` | Ratings 1–5 with one-per-author rule; helpful votes |
| `rule_sources` | Where rules come from; contract sources are `pending` until the agreement is loaded |
| `governance_rules` | One row per rule: statement, must/must_not, category, scope, enforcement, audit method, severity, penalty |
| `audits`, `audit_findings` | A run against a subject, pass / fail / not_verifiable per rule |

Views: `v_mcp_ratings`, `v_reviews`, `v_mcp_catalog`, `v_audit_summary`, `v_design_rules`.

## Seed and deploy

Both seeds are generated from this repository, never hand-written:

```sh
node tools/seed-vendor-registry.mjs       # -> vendor-registry/seed/0001_registry.sql
node tools/seed-governance-rules.mjs      # -> vendor-registry/seed/0002_governance_rules.sql

cd vendor-registry
npx wrangler d1 execute mlsplugin-vendor-registry --remote --file migrations/0001_registry.sql --yes
npx wrangler d1 execute mlsplugin-vendor-registry --remote --file migrations/0002_governance_rules.sql --yes
npx wrangler d1 execute mlsplugin-vendor-registry --remote --file seed/0001_registry.sql --yes
npx wrangler d1 execute mlsplugin-vendor-registry --remote --file seed/0002_governance_rules.sql --yes
npx wrangler deploy
```

Both seeds are idempotent and produce byte-identical SQL on re-run (fixed source timestamp).
`mcp_tools` and `mcp_tags` are rebuilt from scratch because they are wholly derived. `reviews`,
`review_votes` and `audit_findings` are **never** touched by a seed — that is runtime data. Rules are
upserted and rules that disappear from the JSON are marked `retired`, never deleted, because
findings reference them.

**Do not put `BEGIN TRANSACTION` in a D1 SQL file** — D1 rejects it and already applies the file
atomically.

## API

| Route | Purpose |
|---|---|
| `GET /health` | Liveness + MCP count |
| `GET /api/v1/companies` | Companies with MCP counts |
| `GET /api/v1/mcps` | Search: `q`, `tag`, `sort=rating\|reviews\|installs\|title`, `limit`, `offset` |
| `GET /api/v1/mcps/:id` | Profile + tools + reviews |
| `POST /api/v1/mcps/:id/reviews` | Write a review (rating 1–5, one per author) |
| `POST /api/v1/reviews/:id/helpful` | Vote helpful (`x-voter-id` header) |
| `GET /api/v1/tags` | Tag inventory |
| `GET /api/v1/sources` | Rule sources, including `pending` ones |
| `GET /api/v1/rules` | Published rules: `category`, `scope`, `severity` |
| `GET /api/v1/guidelines` | The design/display/attribution subset |
| `GET /api/v1/audits` | Audit summaries with exposure |
| `POST /api/v1/audits` | Record an audit with per-rule findings |
| `GET /api/v1/audits/:id` | One audit with findings |

## The known gap

`rule_sources` contains `src-lvr-contract` with status **`pending`**. The association agreement that
would produce the contract-derived rules has not been supplied, and the R2 bucket
`lvr-governance-documents` is currently empty. The 20 published rules come from the platform
baseline that already enforces them in code. Contract rules are absent on purpose; they are not
guessed.
