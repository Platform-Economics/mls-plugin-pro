import { integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

// Every credential belongs to one account/vendor pair or the explicit association scope.
export const vendorConnections = sqliteTable('vendor_connections', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), vendorId: text('vendor_id').notNull(),
  revision: integer('revision').notNull().default(1), vendorRevision: integer('vendor_revision').notNull(),
  endpoint: text('endpoint').notNull().default(''), secretCipher: text('secret_cipher').notNull().default(''),
  status: text('status').notNull().default('selected'), enabled: integer('enabled').notNull().default(1),
  testedRevision: integer('tested_revision'), lastCheckedAt: text('last_checked_at'), lastError: text('last_error'),
  capabilityStatus: text('capability_status').notNull().default('{}'),
  verificationRevision: integer('verification_revision').notNull().default(0),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, t => [uniqueIndex('vendor_connection_owner_vendor').on(t.ownerId, t.vendorId)]);

// Listing routing is an explicit choice, never a first-row or provider fallback.
export const vendorListingSelections = sqliteTable('vendor_listing_selections', {
  ownerId: text('owner_id').primaryKey(), vendorId: text('vendor_id').notNull(), updatedAt: text('updated_at').notNull(),
});

export const billingCustomers = sqliteTable('billing_customers', {
  ownerId: text('owner_id').notNull(), mode: text('mode').notNull(), customerId: text('customer_id').notNull(),
  createdAt: text('created_at').notNull(),
}, t => [uniqueIndex('billing_customer_owner_mode').on(t.ownerId,t.mode), uniqueIndex('billing_customer_remote').on(t.customerId)]);

export const vendorCheckouts = sqliteTable('vendor_checkouts', {
  connectionId: text('connection_id').primaryKey(), attemptId: text('attempt_id').notNull(),
  sessionId: text('session_id'), url: text('url'), expiresAt: text('expires_at'),
  customerId: text('customer_id').notNull(), mode: text('mode').notNull(),
  amountCents: integer('amount_cents').notNull(), currency: text('currency').notNull().default('usd'),
  status: text('status').notNull().default('creating'), createdAt: text('created_at').notNull(),
}, t => [uniqueIndex('vendor_checkout_session').on(t.sessionId)]);

export const vendorEntitlements = sqliteTable('vendor_entitlements', {
  connectionId: text('connection_id').primaryKey(), customerId: text('customer_id').notNull(),
  subscriptionId: text('subscription_id').notNull(), invoiceId: text('invoice_id'),
  mode: text('mode').notNull(), status: text('status').notNull(), validUntil: text('valid_until'),
  cancelAtPeriodEnd: integer('cancel_at_period_end').notNull().default(0),
  riskHold: integer('risk_hold').notNull().default(0), lastEventCreated: integer('last_event_created').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
}, t => [uniqueIndex('vendor_entitlement_subscription').on(t.subscriptionId)]);

export const billingEvents = sqliteTable('billing_events', {
  id: text('id').primaryKey(), eventType: text('event_type').notNull(), status: text('status').notNull(),
  leaseUntil: text('lease_until'), error: text('error'), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, t => [index('billing_event_status').on(t.status)]);
