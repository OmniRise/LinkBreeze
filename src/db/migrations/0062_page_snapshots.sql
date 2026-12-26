-- Page versioning (v2 arc): automatic snapshots before major edits with
-- one-click restore. One row per captured page state; the payload JSON
-- carries the full content snapshot (page content columns, sections,
-- blocks of every type, forms + form_fields) so a restore reconstructs
-- the page exactly as captured. Snapshot rows are engine-internal state
-- (same-instance by construction), which is why the payload keeps raw
-- row shapes instead of the dual-format backup wire format.
CREATE TABLE `page_snapshots` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `page_id` integer NOT NULL,
  `reason` text NOT NULL DEFAULT 'manual',
  `label` text,
  `created_by` integer,
  `payload` text NOT NULL,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `page_snapshots_page_id_idx` ON `page_snapshots` (`page_id`, `id`);
