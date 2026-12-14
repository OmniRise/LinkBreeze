-- Calendar links (v1.7 wave 1, feature 5): server-generated add-to-calendar
-- (ICS) actions. New link type "calendar" on the existing links table — the
-- event payload (start/end wall times, FIXED timezone, location) plus the
-- owner's display + click-behavior toggles live in this JSON config column,
-- same pattern as ab_config / vcard_config. NULL = no calendar config
-- (legacy rows, REST-created rows); every consumer parses defensively and
-- falls back, never crashes. Tables are untouched otherwise: calendar links
-- ride the same (section, order) flow, isActive and schedule fields as
-- every other link.
ALTER TABLE `links` ADD `calendar_config` text;
