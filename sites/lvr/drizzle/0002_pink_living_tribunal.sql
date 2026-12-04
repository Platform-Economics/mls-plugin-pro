CREATE TABLE `governance_active` (
	`id` text PRIMARY KEY NOT NULL,
	`publication_id` text NOT NULL,
	`version` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `governance_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`filename` text NOT NULL,
	`media_type` text NOT NULL,
	`byte_length` integer NOT NULL,
	`original_key` text NOT NULL,
	`source_hash` text DEFAULT '' NOT NULL,
	`extracted_key` text,
	`text_hash` text,
	`extraction_version` text,
	`status` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`page_count` integer DEFAULT 0 NOT NULL,
	`line_count` integer DEFAULT 0 NOT NULL,
	`error` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`provenance` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `governance_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`created_by` text NOT NULL,
	`status` text NOT NULL,
	`stage` text NOT NULL,
	`document_ids` text NOT NULL,
	`manifest_hash` text NOT NULL,
	`base_policy` text NOT NULL,
	`base_policy_hash` text NOT NULL,
	`expected_version` integer NOT NULL,
	`model` text NOT NULL,
	`next_chunk` integer DEFAULT 0 NOT NULL,
	`chunk_count` integer NOT NULL,
	`candidates` text DEFAULT '[]' NOT NULL,
	`coverage` text DEFAULT '[]' NOT NULL,
	`audit` text,
	`compilation` text,
	`response_ids` text DEFAULT '[]' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` text,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `governance_jobs_created` ON `governance_jobs` (`created_at`);--> statement-breakpoint
CREATE TABLE `governance_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`line_number` integer NOT NULL,
	`page_number` integer,
	`content` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `governance_document_line` ON `governance_lines` (`document_id`,`line_number`);--> statement-breakpoint
CREATE TABLE `governance_publications` (
	`id` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`job_id` text NOT NULL,
	`source_manifest` text NOT NULL,
	`manifest_hash` text NOT NULL,
	`bundle_hash` text NOT NULL,
	`policy` text NOT NULL,
	`rules` text NOT NULL,
	`terms_text` text NOT NULL,
	`validation` text NOT NULL,
	`published_by` text NOT NULL,
	`published_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `governance_publication_version` ON `governance_publications` (`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `governance_publication_job` ON `governance_publications` (`job_id`);--> statement-breakpoint
CREATE TABLE `association_member_syncs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`active_slot` text,
	`status` text NOT NULL,
	`next_offset` integer DEFAULT 0 NOT NULL,
	`projection_offset` integer DEFAULT 0 NOT NULL,
	`total` integer,
	`provisioned` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` text,
	`last_error` text,
	`started_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `association_sync_active` ON `association_member_syncs` (`active_slot`);--> statement-breakpoint
CREATE INDEX `association_sync_completed` ON `association_member_syncs` (`status`,`completed_at`);--> statement-breakpoint
CREATE TABLE `association_roster` (
	`id` text PRIMARY KEY NOT NULL,
	`sync_id` text NOT NULL,
	`source_key` text NOT NULL,
	`source_offset` integer NOT NULL,
	`member_id` text NOT NULL,
	`display_name` text NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`license_number` text DEFAULT '' NOT NULL,
	`office_id` text DEFAULT '' NOT NULL,
	`office_key` text DEFAULT '' NOT NULL,
	`office_name` text DEFAULT '' NOT NULL,
	`source_status` text DEFAULT '' NOT NULL,
	`source_type` text DEFAULT '' NOT NULL,
	`active` integer DEFAULT 0 NOT NULL,
	`source_updated_at` text,
	`source_synced_at` text,
	`eligible` integer DEFAULT 0 NOT NULL,
	`eligibility_reason` text DEFAULT 'Source verification is in progress.' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `association_roster_source` ON `association_roster` (`sync_id`,`source_key`);--> statement-breakpoint
CREATE INDEX `association_roster_member` ON `association_roster` (`sync_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `association_roster_email` ON `association_roster` (`sync_id`,`email`);--> statement-breakpoint
CREATE INDEX `association_roster_phone` ON `association_roster` (`sync_id`,`phone`);--> statement-breakpoint
CREATE TABLE `member_enrollment_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`source_key` text NOT NULL,
	`member_id` text NOT NULL,
	`display_name` text NOT NULL,
	`channel` text NOT NULL,
	`target` text NOT NULL,
	`source_revision` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`provider_id` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`submitted_at` text
);
--> statement-breakpoint
CREATE INDEX `member_enrollment_source` ON `member_enrollment_invitations` (`source_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `member_enrollment_owner` ON `member_enrollment_invitations` (`owner_id`,`created_at`);