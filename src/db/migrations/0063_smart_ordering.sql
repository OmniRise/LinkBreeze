-- 0063: smart ordering (roadmap "Next").
-- pages.smart_ordering: per-page automatic ordering mode. 'off' = manual
-- drag-and-drop only; 'clicks' = daily recompute of non-pinned, non-A/B
-- link positions by lifetime clicks (conversion-weighted mode follows the
-- conversion-goals/tags layer later).
ALTER TABLE pages ADD COLUMN smart_ordering TEXT NOT NULL DEFAULT 'off';
--> statement-breakpoint
-- blocks.rank_mode: whether a link participates in smart ordering. 'pinned'
-- keeps its manual slot (default — new links never jump); 'auto' joins the
-- ranking. Drags pin, enabling the feature flips the page's top-level links
-- to 'auto', disabling flips them back.
ALTER TABLE blocks ADD COLUMN rank_mode TEXT NOT NULL DEFAULT 'pinned';
