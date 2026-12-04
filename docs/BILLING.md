# Billing (Stripe-owned)

Stripe owns subscriptions, invoices, renewals, dunning, and payment methods. This platform never
creates or cancels a subscription and never charges a card.

## Marketplace pricing

- HETIBANK is the merchant of record for this phase.
- Account creation is free.
- Each active MCP connection costs **$10/month** per agent and vendor.
- The agent holds one subscription with `quantity` = active connections.
- Typical agent with 2–3 vendors: **$20–$30/month**.
- Plugin creation requires at least one active vendor/MCP connection.

## What we store

`integrations` holds only:

- `stripe_customer_id`, `stripe_subscription_id` — references;
- `billing_status` — mirrored from the subscription (`active`, `past_due`, `canceled`, `incomplete`);
- `entitlement_active` — the single flag the marketplace reads;
- `last_event_id`, `last_webhook_at` — freshness.

## Webhook contract

`POST /stripe/webhook`, verified with `Stripe-Signature` against `STRIPE_WEBHOOK_SECRET`.

| Event | Effect |
|---|---|
| `customer.subscription.created` / `updated` | set `billing_status` from `status`; `entitlement_active = status === "active"` |
| `customer.subscription.deleted` | `billing_status = "canceled"`, `entitlement_active = false` |
| `invoice.payment_failed` | `billing_status = "past_due"`, `entitlement_active = false` |
| `invoice.paid` | no direct write; the subscription event is authoritative |

Every event is recorded once by `event.id`; a duplicate is ignored. Signature failure is `400` and
no write occurs.

## Live endpoint

| | |
|---|---|
| Stripe endpoint | `we_1UiTQD9Zu8dXYcrM1tytk0GZ` (enabled) |
| URL | `https://lvr-governance-control-plane.sparkling-sky-bb67.workers.dev/stripe/webhook` |
| Events | `customer.subscription.created|updated|deleted`, `invoice.payment_failed`, `invoice.paid` |

Verified with a signed synthetic `customer.subscription.updated`: the handler returned
`{"received": true}`, wrote `billing_events.evt_test_mcp_3`, and set
`integrations.last_event_id`.

The branded path `marketplace.hetibank.com/stripe/webhook` is not attached: the current API token
lacks Workers Routes permission on the `hetibank.com` zone. Move the endpoint there once a token
with that permission (or a dashboard route) is available.

## Test products

| Object | ID |
|---|---|
| Vendor product | `prod_VjxHC08xZWzJzZ` |
| $10/month price | `price_1UiTNJ9Zu8dXYcrMZLpJTyth` |
| Coupon | `freemls` (100% forever) |
| Promotion code | `FREEMLS` |
| Demo customer | `cus_VjxHYpTzStcSDX` |
| Demo subscription | `sub_1UiTNL9Zu8dXYcrMhfqe5rDN` (active, $0 paid) |

## Account ownership

The Stripe account `acct_1U0XAM9Zu8dXYcrM` is **Hetibank's vendor account** — the approved vendor for
MLS hosting, API, and MCP. For this demo the marketplace creates its products, coupons, customer, and
webhook endpoints inside that account.

| Secret | Owner | Used by |
|---|---|---|
| `STRIPE_SECRET_KEY` | Hetibank vendor | marketplace control plane and the vendor app |
| `STRIPE_WEBHOOK_SECRET` | Hetibank vendor | the vendor's own Stripe endpoint |
| `STRIPE_MARKETPLACE_WEBHOOK_SECRET` | marketplace | `lvr-governance-control-plane` |
| `STRIPE_PUBLISHABLE_KEY` | Hetibank vendor | storefront/dashboard (public) |

A second vendor would bring its own account; the marketplace should then key billing records by
`stripeAccountId`, which the vendor record now carries.
