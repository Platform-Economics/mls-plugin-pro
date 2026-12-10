# Domains, hosting and repo map

## Public surfaces

| Surface | Host | Purpose |
|---|---|---|
| Marketing site | `https://mlsplugin.pro` | Marketplace overview, association entry, pricing |
| LVR deployment | `https://lvr.mlsplugin.pro` | First Association Deployment: signup, onboarding, account, plugin creation |
| Control plane | `https://<control-plane-worker>` | Stripe webhook, entitlement, contract metadata |
| Association MCP | `https://<association-mcp>` | Member lookup only; separate credential |
| HETIBANK | `https://www.hetibank.com` | Separate product; do not mix hosts or cookies |

## Repo

`https://github.com/Platform-Economics/association-marketplace`

Current `main` contains:

- `sites/home/` — the platform home site serving `mlsplugin.pro`
- `associations/lvr/site/` — the LVR site, a **git submodule** of
  `Platform-Economics/lvr-association`
- `control-plane/` — Cloudflare Worker, D1 and R2 bindings
- `supabase/functions/association-mcp/` — member-directory MCP/API
- `agents/`, `vendors/`, `associations/`, `schemas/`, `docs/`

Each association deployment is its **own repository**, mounted here as a
submodule pinned to a commit. The LVR site is the first Association
Deployment. `git submodule update --init` materialises it; updating the child
means pushing there and then committing the new pointer here.

## Hosting rules

- The marketing site and LVR deployment may share a Pages project or use separate projects, but the
  deployment must have its own hostname and cookies.
- Cookies for `lvr.mlsplugin.pro` are host-only. Do not set a `.mlsplugin.pro` cookie that the
  marketing site can read.
- CORS on the LVR API allows only `https://lvr.mlsplugin.pro`.
- Stripe webhooks go to the control-plane Worker, never to the Pages site.
- The association MCP remains on its own host and key; agents never receive that key.

## Stripe URLs

```text
success_url = https://lvr.mlsplugin.pro/onboarding/success
cancel_url  = https://lvr.mlsplugin.pro/onboarding/cancel
portal return = https://lvr.mlsplugin.pro/account
webhook = https://<control-plane-worker>/stripe/webhook
```

## Environment

```text
SITE_URL=https://lvr.mlsplugin.pro
ASSOCIATION_API_URL=https://<control-plane-worker>
ASSOCIATION_MCP_URL=https://<association-mcp>
STRIPE_PORTAL_RETURN_URL=https://lvr.mlsplugin.pro/account
```

No HETIBANK hostname, cookie, key or database belongs in these values.

## DNS checklist

- [ ] `mlsplugin.pro` apex → marketing site
- [ ] `lvr.mlsplugin.pro` → LVR tenant site
- [ ] control-plane Worker custom domain or workers.dev URL documented
- [ ] association MCP host documented separately
- [ ] TLS active on both public hosts
- [ ] tenant cookies host-only
- [ ] CORS restricted to the tenant origin
