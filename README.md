# Association Marketplace

**Connect an association's verified members to the MCP vendors and plugins they choose.**

The marketplace is the product. An association brings its members and their rights. LVR is the first
Association Deployment; future associations use additional tenant deployments of the same product. A vendor brings
an MCP server and its data. An agent selects the vendors it needs, verifies association membership,
accepts the contracts, and pays for each active MCP connection. The marketplace then generates the
agent's plugin from the selected MCP servers and tools.

Governance is a layer inside the marketplace, not its identity.

## Surfaces

| Surface | URL | Purpose |
|---|---|---|
| Marketing | `https://mlsplugin.pro` | Marketplace overview, association entry, pricing |
| LVR deployment | `https://lvr.mlsplugin.pro` | First Association Deployment: LVR signup, verification, vendor selection, account |
| Control plane | Cloudflare Worker | Stripe webhook, entitlement, contract metadata, feed checks |
| Association MCP | separate host/key | Member lookup and verification only |
| HETIBANK | `https://www.hetibank.com` | Separate product; no shared host, cookie, key or database |

See [`docs/DOMAINS-AND-HOSTING.md`](docs/DOMAINS-AND-HOSTING.md).

## How it works

1. **Association joins** — `associations/<mls>/` records the MLS, members and policy.
2. **Agent registers** — the account is free. Membership is verified by a code sent to the
   registered email and phone; the agent enters either code.
3. **Agent selects vendors** — each active vendor/MCP connection is $10/month.
4. **Agent accepts contracts** — agent and vendor agreements are stored privately with SHA-256
   digests. Accepted versions are immutable.
5. **Agent subscribes** — one HETIBANK subscription per agent, with `quantity` equal to active MCP
   connections. Stripe owns payment methods, invoices, dunning and cancellation.
6. **Marketplace generates the plugin** — plugin creation requires at least one active vendor/MCP
   connection; the generated plugin merges the selected MCP servers and tools.

### Pricing

- Account creation: **free**
- Active MCP connection: **$10/month per agent and vendor**
- Typical agent with 2–3 vendors: **$20–$30/month**
- Plugin creation: requires **at least one active vendor/MCP connection**

HETIBANK is merchant of record for this phase. The association does not own or reuse HETIBANK's
application credentials.

## Architecture

```text
mlsplugin.pro
  └─ marketing site
lvr.mlsplugin.pro
  └─ LVR tenant site
       ├─ member signup / email+phone verification
       ├─ vendor selection / contracts
       ├─ Stripe Checkout + Customer Portal
       └─ plugin generation

Cloudflare control plane
  ├─ D1: agents, connections, integrations, billing events, contracts
  ├─ R2: private MLS contracts
  └─ Stripe webhook → entitlement_active

Association MCP (separate host/key)
  └─ member lookup + verification claims only
```

## Repository layout

```text
sites/home/                  platform home site (this repo) — serves mlsplugin.pro
associations/<mls>/          association context, membership, policy
associations/<mls>/site/     that association's site, a submodule of its own repo
vendors/<vendorId>/          vendor settings, MCP servers, pricing
agents/<agentId>/            agent setup: contracts, identity, status
integrations/<agentId>/      vendor subscriptions and quantity
connections/                 agent + vendor + MCP server connections (planned)
plugins/<agentId>/<id>/      generated plugin: merged MCP servers and tools
control-plane/               Cloudflare Worker, D1 migrations, R2 binding
supabase/functions/          association member MCP/API
schemas/                     agent, vendor, integration, plugin schemas
docs/                        billing, domains, storage, generation, boundaries
```

## Multi-repo structure

This repository is the **platform**, and it owns the home site at `sites/home/`
(`https://mlsplugin.pro`). Every association deployment is a **separate
repository**, mounted here as a git submodule so one clone reproduces the whole
tree at pinned commits:

| Child | Path | Repository |
|---|---|---|
| LVR association site | `associations/lvr/site` | `Platform-Economics/lvr-association` |

```bash
git clone --recurse-submodules https://github.com/Platform-Economics/mls-plugin-pro.git
# or, in an existing clone:
git submodule update --init --recursive
```

Each site deploys itself from its own directory; the parent is never required
at deploy time. See `associations/lvr/site/DEPLOY.md` for the association
pipeline and `sites/home/DEPLOY.md` for this one.

Because a submodule pins a commit, **update the pointer deliberately**: change
and push the child, then commit the new submodule pointer here.

## Security and boundaries

1. **No credentials in git.** Trestle, Stripe and MCP secrets are referenced by name only.
2. **Private contracts.** R2 objects are private; downloads are authorized and short-lived.
3. **No shared HETIBANK data.** No HETIBANK application database, keys, cookies or hostnames.
4. **Association MCP is member-only.** It is not the offer catalog, property/transaction API,
   AgentHouse, or an association plugin.
5. **Identity is not a directory lookup.** A member record is not proof; signup requires the
   email/phone code, association SSO, or a documented step-up verification.
6. **Stripe owns billing.** The app mirrors subscription state into D1 and checks
   `entitlement_active` at login; it does not handle card data.
7. **A generated plugin is reproducible** from its vendor set and MCP server list.

## Current status

- LVR signup, email/SMS verification, admin MCP connection, member search and exact MLS lookup are
  live in LVR v31.
- Real email/SMS delivery still needs a live test with a consenting member.
- Contract storage routes and the login entitlement read are planned, not implemented.
- Billing uses HETIBANK's existing Stripe account; association-owned billing is deferred.
- The LVR website is the first **Association Deployment**. It lives in its own repository
  (`Platform-Economics/lvr-association`) and is mounted here at `associations/lvr/site`.
- The platform home site at `sites/home` serves `mlsplugin.pro`.

## Operations

- Schema/domain check: `python3 tools/check.py`
- Apply D1 migrations:
  ```bash
  wrangler d1 migrations apply lvr-c6-governance --remote
  ```
- Deploy control plane:
  ```bash
  wrangler deploy
  ```
- Set secrets in Cloudflare/Stripe dashboards; never in this repo.

## Documentation

- [Domains and hosting](docs/DOMAINS-AND-HOSTING.md)
- [Billing](docs/BILLING.md)
- [Storage and Stripe handoff](docs/STORAGE-BILLING-HANDOFF.md)
- [Association MCP boundary](docs/ASSOCIATION-MCP-BOUNDARY.md)
- [Association REST integration](docs/ASSOCIATION-REST-INTEGRATION.md)
- [Feed access validation](docs/FEED-ACCESS.md)
- [Plugin generation](docs/GENERATION.md)
- [Control plane](control-plane/README.md)
- [Association member MCP](supabase/functions/association-mcp/README.md)
