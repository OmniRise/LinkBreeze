-- Block system foundation (v2 arc): the polymorphic `blocks` table becomes
-- the canonical page-content store. Backfill copies every existing page
-- element into blocks; link-family rows KEEP their links.id so analytics,
-- link tags, the CTA slug map and every printed /go/<id> URL keep working
-- untouched. Forms and section headers take synthetic ids above the link
-- id range. The `links` table is NOT dropped here (0061 is a cutover, not
-- a retirement; nothing reads it after this point).
CREATE TABLE `blocks` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `page_id` integer NOT NULL DEFAULT 1,
  `type` text NOT NULL,
  `content_json` text,
  `section_id` integer,
  `order_index` integer NOT NULL DEFAULT 0,
  `zone` text NOT NULL DEFAULT 'flow',
  `is_active` integer NOT NULL DEFAULT 1,
  `schedule_start` text,
  `schedule_end` text,
  `clicks_count` integer NOT NULL DEFAULT 0,
  `redirect_slug` text,
  `health_status` text,
  `health_checked_at` text,
  `health_changed` integer NOT NULL DEFAULT 0,
  `guardian_fallback` integer NOT NULL DEFAULT 0,
  `guardian_snapshot` text,
  `guardian_prev_snapshot` text,
  `cert_expires_at` text,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  CONSTRAINT `blocks_section_id_link_sections_id_fk` FOREIGN KEY (`section_id`) REFERENCES `link_sections`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `blocks_redirect_slug_unique` ON `blocks` (`redirect_slug`);
--> statement-breakpoint
CREATE INDEX `blocks_page_active_order_idx` ON `blocks` (`page_id`,`is_active`,`order_index`);
--> statement-breakpoint
CREATE INDEX `blocks_page_section_idx` ON `blocks` (`page_id`,`section_id`);
--> statement-breakpoint
-- Link-family backfill: one block per links row, SAME id. `type` maps to
-- the element contract: embed/divider/calendar lift to their own block
-- types, every other link kind becomes a 'link' block (the original kind
-- rides content_json.type). Queried/searched columns land as real block
-- columns; the display/config columns ride content_json under their exact
-- links column names (camelCase) so the LinkRow projection is a pure merge.
INSERT INTO `blocks` (`id`, `page_id`, `type`, `content_json`, `section_id`, `order_index`, `zone`, `is_active`, `schedule_start`, `schedule_end`, `clicks_count`, `redirect_slug`, `health_status`, `health_checked_at`, `health_changed`, `guardian_fallback`, `guardian_snapshot`, `guardian_prev_snapshot`, `cert_expires_at`, `created_at`)
SELECT `l`.`id`,
  `l`.`page_id`,
  CASE `l`.`type` WHEN 'embed' THEN 'embed' WHEN 'divider' THEN 'divider' WHEN 'calendar' THEN 'calendar' ELSE 'link' END,
  json_object(
    'type', `l`.`type`,
    'title', `l`.`title`,
    'description', `l`.`description`,
    'url', `l`.`url`,
    'icon', `l`.`icon`,
    'iconUrl', `l`.`icon_url`,
    'customIconUrl', `l`.`custom_icon_url`,
    'iconMode', `l`.`icon_mode`,
    'autoIcon', `l`.`auto_icon`,
    'imageUrl', `l`.`image_url`,
    'isHighlighted', `l`.`is_highlighted`,
    'cardStyle', `l`.`card_style`,
    'popupText', `l`.`popup_text`,
    'ctaLabel', `l`.`cta_label`,
    'popupFooterSource', `l`.`popup_footer_source`,
    'popupFooterText', `l`.`popup_footer_text`,
    'ctaScheduleStart', `l`.`cta_schedule_start`,
    'ctaScheduleEnd', `l`.`cta_schedule_end`,
    'ctaConfig', `l`.`cta_config`,
    'abConfig', `l`.`ab_config`,
    'vcardConfig', `l`.`vcard_config`,
    'calendarConfig', `l`.`calendar_config`
  ),
  `l`.`section_id`,
  `l`.`order_index`,
  'flow',
  `l`.`is_active`,
  `l`.`schedule_start`,
  `l`.`schedule_end`,
  `l`.`clicks_count`,
  `l`.`redirect_slug`,
  `l`.`health_status`,
  `l`.`health_checked_at`,
  `l`.`health_changed`,
  `l`.`guardian_fallback`,
  `l`.`guardian_snapshot`,
  `l`.`guardian_prev_snapshot`,
  `l`.`cert_expires_at`,
  `l`.`created_at`
FROM `links` `l`
WHERE NOT EXISTS (SELECT 1 FROM `blocks` `b` WHERE `b`.`id` = `l`.`id`);
--> statement-breakpoint
-- Forms backfill: one placement block per intake/subscribe form. The form
-- engine tables (forms, form_fields, form_submissions) stay canonical for
-- fields/submissions/notifications; the block owns ONLY the flow position
-- (section_id, order_index, zone from placement) and points at the engine
-- row via content_json.formId. Synthetic ids: max(links.id) + forms.id.
INSERT INTO `blocks` (`id`, `page_id`, `type`, `content_json`, `section_id`, `order_index`, `zone`, `is_active`, `created_at`)
SELECT (SELECT COALESCE(MAX(`id`), 0) FROM `links`) + `f`.`id`,
  `f`.`page_id`,
  CASE WHEN `f`.`kind` = 'subscribe' THEN 'subscribe_form' ELSE 'intake_form' END,
  json_object('formId', `f`.`id`, 'kind', `f`.`kind`),
  `f`.`section_id`,
  `f`.`order_index`,
  CASE WHEN `f`.`placement` = 'footer' THEN 'footer' ELSE 'flow' END,
  1,
  `f`.`created_at`
FROM `forms` `f`
WHERE NOT EXISTS (
  SELECT 1 FROM `blocks` `b`
  WHERE `b`.`type` IN ('intake_form', 'subscribe_form')
    AND json_extract(`b`.`content_json`, '$.formId') = `f`.`id`
);
--> statement-breakpoint
-- Section header backfill: one header block per section at order_index -1
-- inside its own section, exactly what the public adapter synthesizes
-- today. link_sections stays canonical for titles and group order.
-- Synthetic ids: MAX(blocks.id) at this point in the chain + sections.id
-- (always above the form range, which landed in the previous statement).
INSERT INTO `blocks` (`id`, `page_id`, `type`, `content_json`, `section_id`, `order_index`, `zone`, `is_active`, `created_at`)
SELECT (SELECT COALESCE(MAX(`id`), 0) FROM `blocks`) + `s`.`id`,
  `s`.`page_id`,
  'section_header',
  NULL,
  `s`.`id`,
  -1,
  'flow',
  1,
  `s`.`created_at`
FROM `link_sections` `s`
WHERE NOT EXISTS (
  SELECT 1 FROM `blocks` `b` WHERE `b`.`type` = 'section_header' AND `b`.`section_id` = `s`.`id`
);
--> statement-breakpoint
-- ─── Child FK rebuild: the three dependents repoint at blocks ───
-- The legacy FKs reference the retired links table; every block created
-- AFTER 0061 has no links row, so tag/CTA-map/click writes would fail the
-- FK check outright. Same rebuild recipe as 0001_remove_link_metadata: FKs
-- off, copy, drop, rename. Rows whose link_id blocks does not carry
-- (orphans on pre-FK databases) are dropped here — exactly what deleteLink
-- already does for clicks, so no live reference is lost.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `__new_analytics_clicks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`link_id` integer NOT NULL,
	`visitor_hash` text NOT NULL,
	`referrer` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`event_type` text DEFAULT 'click' NOT NULL,
	`variant` text,
	`cta_id` integer,
	FOREIGN KEY (`link_id`) REFERENCES `blocks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_analytics_clicks` ("id", "link_id", "visitor_hash", "referrer", "created_at", "event_type", "variant", "cta_id")
SELECT "id", "link_id", "visitor_hash", "referrer", "created_at", "event_type", "variant", "cta_id"
FROM `analytics_clicks`
WHERE "link_id" IN (SELECT id FROM `blocks`);
--> statement-breakpoint
DROP TABLE `analytics_clicks`;
--> statement-breakpoint
ALTER TABLE `__new_analytics_clicks` RENAME TO `analytics_clicks`;
--> statement-breakpoint
CREATE TABLE `__new_link_tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`link_id` integer NOT NULL,
	`tag` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `blocks`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_link_tags` ("id", "link_id", "tag", "created_at")
SELECT "id", "link_id", "tag", "created_at"
FROM `link_tags`
WHERE "link_id" IN (SELECT id FROM `blocks`);
--> statement-breakpoint
DROP TABLE `link_tags`;
--> statement-breakpoint
ALTER TABLE `__new_link_tags` RENAME TO `link_tags`;
--> statement-breakpoint
CREATE UNIQUE INDEX `link_tags_link_id_tag` ON `link_tags` (`link_id`,`tag`);
--> statement-breakpoint
CREATE INDEX `link_tags_tag_idx` ON `link_tags` (`tag`);
--> statement-breakpoint
CREATE TABLE `__new_cta_slug_map` (
	`slug` TEXT PRIMARY KEY NOT NULL,
	`link_id` INTEGER NOT NULL,
	`button_id` INTEGER NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `blocks`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_cta_slug_map` ("slug", "link_id", "button_id")
SELECT "slug", "link_id", "button_id"
FROM `cta_slug_map`
WHERE "link_id" IN (SELECT id FROM `blocks`);
--> statement-breakpoint
DROP TABLE `cta_slug_map`;
--> statement-breakpoint
ALTER TABLE `__new_cta_slug_map` RENAME TO `cta_slug_map`;
--> statement-breakpoint
CREATE INDEX `idx_cta_slug_map_link` ON `cta_slug_map` (`link_id`);
--> statement-breakpoint
PRAGMA foreign_keys=ON;
