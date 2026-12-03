# Control plane

Cloudflare Worker `lvr-governance-control-plane`.

| Binding | Kind | Resource |
|---|---|---|
| `DB` | D1 | `lvr-c6-governance` |
| `GOVERNANCE_DOCS` | R2 | `lvr-governance-documents` |

## Routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness |
| POST | `/stripe/webhook` | Stripe subscription status → `integrations.entitlement_active` |
| POST | `/agents/:id/feed-access` | run the daily check on demand |

## Cron

`0 6 * * *` — one feed-access check per agent with a credential reference.

## Secrets (set in the dashboard, never in git)

`TRESTLE_CLIENT_ID`, `TRESTLE_CLIENT_SECRET`, `STRIPE_WEBHOOK_SECRET`.

## Deploy

```
wrangler d1 migrations apply lvr-c6-governance --remote
wrangler deploy
```
