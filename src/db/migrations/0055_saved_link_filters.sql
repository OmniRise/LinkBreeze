-- Saved link filters (v1.7 wave 1). PRIVATE per admin account: one row per
-- saved filter with a JSON query payload ({ tags: [...] } — the current tag
-- selection; extended in later waves if search/status filters arrive on the
-- links page). Never shared between accounts, never instance-wide. Tables
-- start empty: the feature is opt-in per account and existing installs boot
-- unchanged.
CREATE TABLE `saved_link_filters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`name` text NOT NULL,
	`query` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `saved_link_filters_user_id_idx` ON `saved_link_filters` (`user_id`);
