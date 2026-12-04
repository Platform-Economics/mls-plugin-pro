CREATE TABLE `association_vendors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`category` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`website` text NOT NULL,
	`mcp_endpoint` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `association_vendor_name` ON `association_vendors` (`name_key`);--> statement-breakpoint
CREATE TABLE `association_benchmark_results` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`step_index` integer NOT NULL,
	`scenario_id` text NOT NULL,
	`stage_id` text NOT NULL,
	`lane` text NOT NULL,
	`status` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `association_benchmark_step` ON `association_benchmark_results` (`run_id`,`step_index`);--> statement-breakpoint
CREATE INDEX `association_benchmark_result_run` ON `association_benchmark_results` (`run_id`);--> statement-breakpoint
CREATE TABLE `association_benchmark_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`created_by` text NOT NULL,
	`status` text NOT NULL,
	`scenario_ids` text NOT NULL,
	`scenarios` text NOT NULL,
	`suite_version` text NOT NULL,
	`model` text NOT NULL,
	`policy_source` text NOT NULL,
	`policy_label` text NOT NULL,
	`policy_hash` text NOT NULL,
	`policy_snapshot` text NOT NULL,
	`compare_baseline` integer DEFAULT 1 NOT NULL,
	`completed` integer DEFAULT 0 NOT NULL,
	`total` integer NOT NULL,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` text,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `association_benchmark_runs_created` ON `association_benchmark_runs` (`created_at`);