-- Attribution backfill: every page created between migration 0008 (which
-- added footer_text with DEFAULT '') and this migration shipped with an
-- empty footer, because the creation paths relied on a schema-level default
-- that never existed in the real table DDL. Backfill the default attribution
-- on pages where it is still empty; an operator who deliberately blanked it
-- can blank it again after updating.
UPDATE `pages` SET `footer_text` = 'Powered by LinkBreeze' WHERE `footer_text` = ''
