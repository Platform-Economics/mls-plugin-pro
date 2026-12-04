CREATE TABLE `dashboard_access` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`member_revision` text NOT NULL,
	`challenge_id` text NOT NULL,
	`verified_at` text NOT NULL,
	`expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `member_access_challenges` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`member_id` text NOT NULL,
	`channel` text NOT NULL,
	`target` text NOT NULL,
	`member_revision` text NOT NULL,
	`code_hash` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`provider_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `member_access_owner_created` ON `member_access_challenges` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `member_access_member_created` ON `member_access_challenges` (`member_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `member_access_target_created` ON `member_access_challenges` (`target`,`created_at`);--> statement-breakpoint
CREATE TABLE `member_bindings` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`member_revision` text NOT NULL,
	`verified_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_bindings_member_unique` ON `member_bindings` (`member_id`);--> statement-breakpoint
ALTER TABLE `members` ADD `phone` text DEFAULT '' NOT NULL;