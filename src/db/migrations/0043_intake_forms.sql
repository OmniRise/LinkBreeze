-- Intake forms (#125). Forms are page-bound content blocks positioned in the
-- link flow via (section_id, order_index); fields are typed rows so ordering
-- and per-field config stay queryable. Submissions keep answers as JSON
-- (field id -> value) with file payloads on disk under the uploads dir;
-- visitor identity reuses the analytics hashing (no raw IPs). Tables start
-- empty: the feature is opt-in per page and existing installs boot unchanged.
CREATE TABLE `forms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`page_id` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`submit_label` text,
	`success_message` text,
	`section_id` integer,
	`order_index` integer DEFAULT 0 NOT NULL,
	`auto_prune_days` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `forms_page_id_idx` ON `forms` (`page_id`);
--> statement-breakpoint
CREATE TABLE `form_fields` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`form_id` integer NOT NULL,
	`type` text NOT NULL,
	`label` text NOT NULL,
	`placeholder` text,
	`help_text` text,
	`required` integer DEFAULT 0 NOT NULL,
	`options` text,
	`max_length` integer,
	`file_config` text,
	`order_index` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`form_id`) REFERENCES `forms`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `form_fields_form_id_idx` ON `form_fields` (`form_id`);
--> statement-breakpoint
CREATE TABLE `form_submissions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`form_id` integer NOT NULL,
	`data` text NOT NULL,
	`visitor_hash` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`form_id`) REFERENCES `forms`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `form_submissions_form_id_idx` ON `form_submissions` (`form_id`);
