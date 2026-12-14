-- Link tags (v1.7 wave 1). Free-form labels typed inline in the link dialog;
-- a tag row is created on first use and tags are instance-wide across all
-- pages (no managed tag list, no colors, no admin surface). The join table
-- (rather than a JSON column on links) keeps tag filtering and per-tag
-- counts queryable with plain indexes. Tables start empty: the feature is
-- opt-in per link and existing installs boot unchanged. Tags never render
-- on the public page.
CREATE TABLE `link_tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`link_id` integer NOT NULL,
	`tag` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `links`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `link_tags_link_id_tag` ON `link_tags` (`link_id`,`tag`);
--> statement-breakpoint
CREATE INDEX `link_tags_tag_idx` ON `link_tags` (`tag`);
