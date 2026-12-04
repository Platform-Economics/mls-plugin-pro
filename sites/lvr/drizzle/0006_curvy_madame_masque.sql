CREATE TABLE `billing_customers` (
	`owner_id` text NOT NULL,
	`mode` text NOT NULL,
	`customer_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_customer_owner_mode` ON `billing_customers` (`owner_id`,`mode`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_customer_remote` ON `billing_customers` (`customer_id`);--> statement-breakpoint
CREATE TABLE `billing_events` (
	`id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`status` text NOT NULL,
	`lease_until` text,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `billing_event_status` ON `billing_events` (`status`);--> statement-breakpoint
CREATE TABLE `vendor_checkouts` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`session_id` text,
	`url` text,
	`expires_at` text,
	`customer_id` text NOT NULL,
	`mode` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text DEFAULT 'usd' NOT NULL,
	`status` text DEFAULT 'creating' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_checkout_session` ON `vendor_checkouts` (`session_id`);--> statement-breakpoint
CREATE TABLE `vendor_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`vendor_id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`vendor_revision` integer NOT NULL,
	`endpoint` text DEFAULT '' NOT NULL,
	`secret_cipher` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'selected' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`tested_revision` integer,
	`last_checked_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_connection_owner_vendor` ON `vendor_connections` (`owner_id`,`vendor_id`);--> statement-breakpoint
CREATE TABLE `vendor_entitlements` (
	`connection_id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`invoice_id` text,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`valid_until` text,
	`cancel_at_period_end` integer DEFAULT 0 NOT NULL,
	`risk_hold` integer DEFAULT 0 NOT NULL,
	`last_event_created` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_entitlement_subscription` ON `vendor_entitlements` (`subscription_id`);--> statement-breakpoint
CREATE TABLE `association_journeys` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`input_hash` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`stage` text DEFAULT 'connect' NOT NULL,
	`auto_enabled` integer DEFAULT 1 NOT NULL,
	`paused` integer DEFAULT 0 NOT NULL,
	`generation_id` text,
	`benchmark_id` text,
	`provider_receipt` text DEFAULT '{}' NOT NULL,
	`published_version` integer,
	`error_code` text,
	`error` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` text,
	`background_heartbeat` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `association_vendors` ADD `auth_method` text DEFAULT 'bearer' NOT NULL;--> statement-breakpoint
ALTER TABLE `association_vendors` ADD `capabilities` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `association_vendors` ADD `monthly_price_cents` integer DEFAULT 1000 NOT NULL;--> statement-breakpoint
ALTER TABLE `association_benchmark_runs` ADD `pending_response` text;