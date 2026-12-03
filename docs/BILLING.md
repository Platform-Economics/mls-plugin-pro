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
