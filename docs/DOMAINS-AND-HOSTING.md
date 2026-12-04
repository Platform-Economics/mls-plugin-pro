# Domains, hosting and repo map

## Public surfaces

| Surface | Host | Purpose |
|---|---|---|
| Marketing site | `https://mcpplugin.pro` | Product overview, association entry, pricing |
| LVR tenant site | `https://lvr.mcpplugin.pro` | LVR member signup, onboarding, account, plugin creation |
| Control plane | `https://<control-plane-worker>` | Stripe webhook, entitlement, contract metadata |
| Association MCP | `https://<association-mcp>` | Member lookup only; separate credential |
| HETIBANK | `https://www.hetibank.com` | Separate product; do not mix hosts or cookies |

## Repo

`https://github.com/Platform-Economics/association-marketplace`

Current `main` contains:

- `control-plane/` — Cloudflare Worker, D1 and R2 bindings
- `supabase/functions/association-mcp/` — member-directory MCP/API
- `agents/`, `vendors/`, `associations/`, `schemas/`, `docs/`

**Not present on `main`:** the website/Pages application source, `next.config`, a Pages
`wrangler.toml`, or a custom-domain configuration. If the site lives in this repo, it is on an
unmerged branch/workspace and needs to be pushed before hosting work starts.

## Hosting rules

- The marketing site and LVR tenant may share a Pages project or use separate projects, but the
  tenant must have its own hostname and cookies.
- Cookies for `lvr.mcpplugin.pro` are host-only. Do not set a `.mcpplugin.pro` cookie that the
  marketing site can read.
- CORS on the tenant API allows only `https://lvr.mcpplugin.pro`.
- Stripe webhooks go to the control-plane Worker, never to the Pages site.
- The association MCP remains on its own host and key; agents never receive that key.

## Stripe URLs

```text
success_url = https://lvr.mcpplugin.pro/onboarding/success
cancel_url  = https://lvr.mcpplugin.pro/onboarding/cancel
portal return = https://lvr.mcpplugin.pro/account
webhook = https://<control-plane-worker>/stripe/webhook
```

## Environment

```text
SITE_URL=https://lvr.mcpplugin.pro
ASSOCIATION_API_URL=https://<control-plane-worker>
ASSOCIATION_MCP_URL=https://<association-mcp>
STRIPE_PORTAL_RETURN_URL=https://lvr.mcpplugin.pro/account
```

No HETIBANK hostname, cookie, key or database belongs in these values.

## DNS checklist

- [ ] `mcpplugin.pro` apex → marketing site
- [ ] `lvr.mcpplugin.pro` → LVR tenant site
- [ ] control-plane Worker custom domain or workers.dev URL documented
- [ ] association MCP host documented separately
- [ ] TLS active on both public hosts
- [ ] tenant cookies host-only
- [ ] CORS restricted to the tenant origin
