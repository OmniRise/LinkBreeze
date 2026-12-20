-- Re-run the 0049 backfill for rows the v1.6.5 window missed.
--
-- 0049 backfilled cta_slug_map from every link config that existed at
-- upgrade time. On v1.6.5 the standalone create-path sync swallowed the
-- transaction TypeError and createLink ignored the result, so links
-- CREATED while v1.6.5 was current (after 0049 had already run) carried a
-- vanity slug in their config with no map row, and /go/<slug> failed for
-- them. Same guarded INSERT OR IGNORE derivation as 0049: slugs already
-- claimed are skipped (first slug wins, matching restore semantics).
--
-- Two deviations from 0049's shape, both deliberate:
-- - json_each is called WITHOUT the '$[*]' path argument: one-argument
--   json_each iterates the top-level array, and the path form raises
--   "bad JSON path" at row-evaluation time on current SQLite builds
--   (3.54.1) — 0049's flat form only ever ran on older bundled SQLite.
-- - The validity guard sits in a MATERIALIZED CTE, not the WHERE clause:
--   json_each must never scan a corrupt config (it raises "malformed
--   JSON" before WHERE filtering can skip the row). MATERIALIZED stops
--   the optimizer from flattening the guard back into the join.
-- Unparseable configs are skipped fail-safe and the sync helper repairs
-- the map the next time that link is saved.
WITH configs AS MATERIALIZED (
  SELECT id, cta_config
  FROM links
  WHERE cta_config IS NOT NULL
    AND json_valid(cta_config)
    AND json_type(cta_config) = 'array'
)
INSERT OR IGNORE INTO `cta_slug_map` (`slug`, `link_id`, `button_id`)
SELECT json_extract(b.value, '$.slug'),
       s.id,
       json_extract(b.value, '$.id')
FROM configs s
CROSS JOIN json_each(s.cta_config) b
WHERE json_type(b.value) = 'object'
  AND typeof(json_extract(b.value, '$.slug')) = 'text'
  AND json_extract(b.value, '$.slug') != '';
