-- Link-level conversion goals (v2 arc): mark a link as a funnel step
-- (primary | signup | purchase | newsletter) and aggregate click-through and
-- conversion rates per goal on the dashboard. A REAL blocks column — the
-- dashboard queries and the dialog transactionally write it (column-split
-- rule); NULL = no goal. The retired links table is unread since 0061 and
-- is not touched; the legacy model gains a type shadow only.
ALTER TABLE `blocks` ADD COLUMN `goal` text;
--> statement-breakpoint
CREATE INDEX `blocks_page_goal_idx` ON `blocks` (`page_id`, `goal`);
