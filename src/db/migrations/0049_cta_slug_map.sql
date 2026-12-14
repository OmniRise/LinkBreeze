-- CTA vanity-slug lookup table (#152 follow-up).
--
-- findCtaButtonBySlug()/isCtaSlugTaken() used to linear-scan every row that
-- carries a cta_config JSON blob on each /go/<slug> hit. This map turns that
-- into an indexed lookup and gives the /go namespace a real UNIQUE constraint:
-- two concurrent saves can no longer both claim the same slug (the second
-- INSERT fails at the DB level instead of racing past the pre-check).
--
-- slug      : normalized button slug, PK = UNIQUE (the race backstop)
-- link_id   : owning link, cascaded on link delete
-- button_id : the button's stable id inside that link's cta_config
CREATE TABLE `cta_slug_map` (
	`slug` TEXT PRIMARY KEY NOT NULL,
	`link_id` INTEGER NOT NULL,
	`button_id` INTEGER NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `links`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `idx_cta_slug_map_link` ON `cta_slug_map` (`link_id`);
--> statement-breakpoint
-- Backfill from existing configs. json_valid() guards hand-edited or
-- corrupted rows: unparseable blobs are skipped (fail-safe), the sync helper
-- repairs the map the next time that link is saved.
INSERT OR IGNORE INTO `cta_slug_map` (`slug`, `link_id`, `button_id`)
SELECT json_extract(b.value, '$.slug'),
       l.id,
       json_extract(b.value, '$.id')
FROM links l, json_each(l.cta_config, '$[*]') b
WHERE l.cta_config IS NOT NULL
  AND json_valid(l.cta_config)
  AND json_type(l.cta_config) = 'array'
  AND json_type(b.value) = 'object'
  AND typeof(json_extract(b.value, '$.slug')) = 'text'
  AND json_extract(b.value, '$.slug') != '';
