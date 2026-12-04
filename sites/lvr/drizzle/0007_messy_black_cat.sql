CREATE TABLE `vendor_listing_selections` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`vendor_id` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `member_directory_publications` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`member_id` text DEFAULT '' NOT NULL,
	`member_revision` text DEFAULT '' NOT NULL,
	`visible` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `member_directory_visible_member` ON `member_directory_publications` (`visible`,`member_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_association_vendors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`category` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`website` text NOT NULL,
	`mcp_endpoint` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`auth_method` text DEFAULT 'bearer' NOT NULL,
	`capabilities` text DEFAULT '[]' NOT NULL,
	`trestle_metadata` text DEFAULT '{}' NOT NULL,
	`monthly_price_cents` integer DEFAULT 0 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_association_vendors`("id", "name", "name_key", "category", "description", "website", "mcp_endpoint", "status", "revision", "auth_method", "capabilities", "trestle_metadata", "monthly_price_cents", "created_by", "updated_by", "created_at", "updated_at") SELECT "id", "name", "name_key", "category", "description", "website", "mcp_endpoint", "status", "revision", "auth_method", "capabilities", '{}', "monthly_price_cents", "created_by", "updated_by", "created_at", "updated_at" FROM `association_vendors`;--> statement-breakpoint
DROP TABLE `association_vendors`;--> statement-breakpoint
ALTER TABLE `__new_association_vendors` RENAME TO `association_vendors`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `association_vendor_name` ON `association_vendors` (`name_key`);--> statement-breakpoint
ALTER TABLE `members` ADD `office_name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `vendor_connections` ADD `capability_status` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `vendor_connections` ADD `verification_revision` integer DEFAULT 0 NOT NULL;