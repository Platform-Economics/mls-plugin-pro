# Billing (Stripe-owned)

Stripe owns subscriptions, invoices, renewals, dunning, and payment methods. This platform never
creates or cancels a subscription and never charges a card.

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
