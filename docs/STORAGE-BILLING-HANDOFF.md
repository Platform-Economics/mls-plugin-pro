# Storage and billing handoff plan

Status: **planning only.** No schema, Worker route, Stripe object or bucket policy is changed by this
document.

## 1. Scope

Finish the LVR association marketplace setup for:

1. Private R2 storage for MLS contracts — vendor and agent.
2. Stripe-owned customer, subscription and invoice management.
3. Webhook-driven entitlement checks used by signup/login.
4. A ChatGPT/implementation-agent handoff that can be executed without touching HETIBANK application
   code or AgentHouse.

The association marketplace remains separate from HETIBANK, AgentHouse and the association MCP.

## 2. Current state

Already present:

- Cloudflare Worker `lvr-governance-control-plane`.
- D1 `lvr-c6-governance` with `agents`, `integrations`, `billing_events`, `feed_access_checks` and
  `plugins`.
- R2 binding `GOVERNANCE_DOCS` → bucket `lvr-governance-documents`.
- Stripe webhook `POST /stripe/webhook` with signature verification and event-id dedupe.
- `integrations.entitlement_active` and billing status columns.
- Agent/vendor contract references (`objectKey`, `sha256`) in the agent schema.
- $10/month price in HETIBANK's vendor Stripe account.
- Live LVR signup verification by email/SMS and admin MCP connection.

Not finished:

- No R2 upload/download/presign routes.
- No contract metadata/acceptance table or UI.
- No login entitlement read endpoint.
- Stripe objects live in HETIBANK's vendor account; for this phase HETIBANK is the merchant of record
  and the association account is free.
- Billing is one row per `(agent_id, vendor_id)`, not explicitly per connection.
- Webhook events can arrive out of order; no event-created ordering or reconciliation.
- Real email/SMS delivery is still unverified.

## 3. Decisions to lock before coding

| Decision | Recommendation | Why |
|---|---|---|
| Stripe merchant | **HETIBANK vendor account for now** | HETIBANK bills the $10/MCP connection; the association account is free |
| Connection billing | One subscription per agent, with `quantity` equal to active MCP connections | 3 connections = $30/month; avoids a separate subscription per connection |
| Minimum to create a plugin | At least one active vendor/MCP connection | Account creation is free; plugin creation is gated on a vendor connection |
| Contract types | `agent` and `vendor` | Separate the participant agreement from the vendor/data-access agreement |
| Contract acceptance | Agent must accept both before plugin access | Billing alone does not create MLS/data-access permission |
| Storage | Private R2, server-generated keys, short-lived signed downloads | Do not make contract PDFs public |
| Retention | Version contracts; retain accepted versions for audit | Replacing a contract must not erase the accepted version |
| Entitlement source | D1 mirror; Stripe is authoritative for billing | Login must not call Stripe synchronously |

## 3.1 Domains and repo

- Marketing: `https://mlsplugin.pro`
- LVR deployment: `https://lvr.mlsplugin.pro`
- Repo: `Platform-Economics/association-marketplace` (LVR is the first Association Deployment)
- Control plane and association MCP remain separate hosts.

See [`DOMAINS-AND-HOSTING.md`](DOMAINS-AND-HOSTING.md). The LVR site belongs in this repo and its
source is pending import; add it under `sites/lvr/` before wiring custom domains.

## 4. Resources

### Stripe

Use HETIBANK's existing vendor account for now:

- Product/price: the existing $10/month MCP connection price.
- One subscription per agent; `quantity` = number of active MCP connections.
- Typical agent: 2–3 vendor connections → $20–$30/month.
- Customer Portal: payment methods, invoices, cancel/update quantity.
- Webhook endpoint: `https://<association-worker>/stripe/webhook`
- Events:
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.paid`
  - `invoice.payment_failed`
- Secrets:
  - `STRIPE_SECRET_KEY`
  - `STRIPE_WEBHOOK_SECRET`
  - `STRIPE_PORTAL_CONFIGURATION_ID` (optional)

Do not create an association-owned Stripe account for this phase. HETIBANK is merchant of record.

### Cloudflare

- R2 bucket: `lvr-governance-documents` (already bound as `GOVERNANCE_DOCS`)
- D1: `lvr-c6-governance`
- Worker: `lvr-governance-control-plane`
- Secrets:
  - `ADMIN_TOKEN` or Cloudflare Access policy for admin routes
  - `CONTRACT_SIGNING_SECRET` if using app-generated download tokens
- Custom domain for the association site; do not reuse a HETIBANK hostname.

## 5. Data model additions

### `contracts`

```sql
CREATE TABLE contracts (
  contract_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  vendor_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('agent','vendor')),
  object_key TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (sha256 LIKE 'sha256:%'),
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('uploaded','accepted','superseded','revoked')),
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  accepted_at TEXT,
  superseded_at TEXT,
  UNIQUE (agent_id, vendor_id, kind, version)
);
```

Rules:

- One current version per `(agent_id, vendor_id, kind)`.
- Accepted versions are immutable.
- Object key includes association, agent, vendor and kind, but never a user-supplied path.
- Store SHA-256 and size; verify digest after upload.

### `connections`

One row per agent + vendor + MCP server. This is the unit that costs $10/month.

```sql
CREATE TABLE connections (
  connection_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  vendor_id TEXT NOT NULL REFERENCES vendors(vendor_id),
  mcp_server_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','active','paused','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (agent_id, vendor_id, mcp_server_id)
);
```

### `subscriptions` / `integrations` additions

```sql
ALTER TABLE integrations ADD COLUMN stripe_price_id TEXT;
ALTER TABLE integrations ADD COLUMN quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE integrations ADD COLUMN last_event_created_at TEXT;
ALTER TABLE integrations ADD COLUMN last_reconciled_at TEXT;
```

`quantity` is the number of active connections on the agent's HETIBANK subscription. The agent's
account remains free at zero connections; plugin creation requires at least one active connection.

## 6. API contracts

### Contracts

All routes server-side; admin routes require admin auth; agent routes require the signed-in agent.

`POST /contracts`
- Multipart upload or JSON with base64; max 20 MB; PDF only.
- Server assigns object key, computes SHA-256, writes R2, inserts `contracts` row.
- Returns `{ contractId, objectKey, sha256, version, status }`.

`POST /contracts/:id/accept`
- Agent acknowledges the current version.
- Writes `status='accepted'`, `accepted_at`, audit event.
- Refuses if a newer version is current.

`GET /contracts/:id/download`
- Admin, or the owning agent.
- Returns a short-lived signed URL or streams the object.
- Never returns a public bucket URL.

`GET /contracts?agentId=&vendorId=`
- Admin only; metadata only, no file bytes.

### Billing

`POST /billing/checkout`
- Server creates or updates one subscription for the agent.
- `quantity` = number of active connections; `metadata.agent_id`/`association_id` identify the agent.
- Enabling a vendor/MCP connection increments quantity; disabling one decrements it.
- Returns the Stripe URL only.

`POST /billing/portal`
- Server creates a Customer Portal session for the Stripe customer.
- Returns the portal URL only.

`GET /entitlements/:agentId`
- Reads D1 only.
- Returns each connection with `billing_status`, `entitlement_active`, `contracts_accepted`,
  `current_period_end`, `last_webhook_at`.

Login/signup gate:

Account access is free. Allow **plugin creation/publishing** only when:

```text
membership verified
agent contract accepted
at least one active vendor/MCP connection
vendor contract accepted for each connected vendor
entitlement_active = 1 for that connection
billing_status in (active, trialing)
```

A 3-connection agent pays $30/month. Removing all connections returns the account to the free state
but blocks new plugin creation until a vendor is connected again.

## 7. Webhook changes

Keep signature verification and event dedupe.

Add:

- Store `event.created` as `last_event_created_at`; ignore an event older than the stored value.
- Map `client_reference_id`/metadata to `connection_id`; do not update every integration for a
  customer if multiple connections exist.
- On `customer.subscription.deleted`: `billing_status='canceled'`, entitlement false.
- On `invoice.payment_failed`: `past_due`, entitlement false (or a defined grace period).
- On `invoice.paid`: no direct entitlement write; subscription state is authoritative.
- Reconciliation job: daily pull subscriptions for customers with stale `last_webhook_at`, update D1.
- Log the Stripe event ID and object ID, never the full payload or card data.

## 8. Build sequence

### Phase 0 — decisions and resources (0.5 day)

- Confirm HETIBANK is merchant of record for this phase.
- Confirm one subscription per agent with quantity = active MCP connections.
- Create association Stripe product/price/webhook/portal.
- Confirm R2 bucket and admin auth.

### Phase 1 — contract storage (1–2 days)

- Add `contracts` table migration.
- Add upload, accept, download and list routes.
- Add admin upload UI and agent acceptance UI.
- Add digest/size verification and audit.
- Test: authorized upload, oversize, wrong type, digest mismatch, unauthorized download, superseded
  version, accepted version immutability.

### Phase 2 — billing (1–2 days)

- Add `connection_id`/quantity/event fields.
- Add checkout and portal routes.
- Update webhook mapping/ordering.
- Add reconciliation job.
- Test: checkout, active/past_due/canceled, duplicate event, out-of-order event, multiple connections.

### Phase 3 — login gate (0.5–1 day)

- Add entitlement read.
- Wire signup/login to memberships + contracts + entitlement.
- Test: missing contract, missing subscription, past_due, canceled, active.

### Phase 4 — live verification (0.5 day)

- Real member email + SMS code delivery.
- One Stripe test subscription; then a live $10 subscription.
- Upload/download a real contract.
- Confirm login allows only the fully complete account.

## 9. ChatGPT handoff prompt

Use this as the implementation instruction:

> Work only in the `Platform-Economics/association-marketplace` repository. Do not modify HETIBANK
> application code, HETIBANK data, AgentHouse, or the association MCP. The target is the association
> marketplace control plane and its Cloudflare resources. Billing uses HETIBANK's existing vendor
> Stripe account; do not create an association-owned account.
>
> Implement private R2 contract storage and Stripe-owned billing as described in
> `docs/STORAGE-BILLING-HANDOFF.md`.
>
> Constraints:
> - R2 bucket is private; no public URLs; server-side upload/download only.
> - Contract PDF max 20 MB; verify SHA-256; accepted versions immutable.
> - Stripe handles customers, payment methods, invoices, cancellation and portal. The app never
>   handles card data and never creates/cancels subscriptions directly.
> - Use HETIBANK's vendor Stripe account for now; do not create an association-owned account.
> - Webhook signature verification, event-id dedupe and event-created ordering are mandatory.
> - Login reads D1 entitlement; do not call Stripe synchronously.
> - Secrets stay in Cloudflare/Stripe; never in git, client code, logs or responses.
> - Do not add HETIBANK offer catalog, property, transaction or AgentHouse tools.
>
> Deliver:
> 1. D1 migration(s).
> 2. R2 contract routes and auth.
> 3. Stripe checkout/portal/webhook/reconciliation.
> 4. Entitlement read and login gate.
> 5. Tests listed in Phase 1–3.
> 6. Updated docs/BILLING.md and control-plane/README.md.
>
> Do not deploy or create live Stripe objects until the resource IDs and account ownership are
> confirmed.

## 10. Acceptance checklist

- [ ] HETIBANK merchant account confirmed.
- [ ] $10/month price and per-agent quantity subscription model confirmed.
- [ ] Account is free at zero connections; plugin creation blocked without a vendor.
- [ ] 1 / 2 / 3 connection invoices are $10 / $20 / $30.
- [ ] Webhook secret set; signature failure writes nothing.
- [ ] Contract upload/download works; no public object access.
- [ ] Accepted contract versions are immutable.
- [ ] Duplicate/out-of-order webhooks do not regress entitlement.
- [ ] Login gate requires membership + contracts + active entitlement.
- [ ] Past-due/canceled subscription removes access.
- [ ] Real email and SMS delivery verified with a consenting member.
- [ ] No HETIBANK application keys, tables or domains used; Stripe is explicitly the HETIBANK vendor account.
