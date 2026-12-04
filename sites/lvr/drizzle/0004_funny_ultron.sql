ALTER TABLE `governance_documents` ADD `deleted_at` text;--> statement-breakpoint
ALTER TABLE `governance_documents` ADD `deleted_by` text;--> statement-breakpoint
ALTER TABLE `governance_documents` ADD `replaces_id` text;--> statement-breakpoint
ALTER TABLE `governance_documents` ADD `replaced_by_id` text;