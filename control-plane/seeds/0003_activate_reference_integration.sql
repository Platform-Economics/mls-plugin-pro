-- The $10/month HETIBANK integration for Michael Bell, discounted to $0 by the FREEMLS coupon.
INSERT OR REPLACE INTO integrations
  (agent_id, vendor_id, monthly_usd, status, stripe_customer_id, stripe_subscription_id,
   billing_status, entitlement_active, current_period_end, last_event_id, last_webhook_at)
VALUES
  ('michael-bell', 'hetibank', 10, 'active', 'cus_VjxHYpTzStcSDX', 'sub_1UiTNL9Zu8dXYcrMhfqe5rDN',
   'active', 1, '2027-01-03T06:20:15Z', NULL, NULL);
