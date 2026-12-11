-- vCard blocks (contact card 2.0): page-level EXTRA entries that append
-- to the existing vcard_* scalar columns (the scalars stay the standard
-- rows; vcard_extra carries the "+ add field" rows — labeled phones,
-- emails, addresses, urls and socials). JSON, parsed defensively; NULL =
-- no extras (scalar-only card, byte-compatible with 1.6.x).
ALTER TABLE `pages` ADD `vcard_extra` text;
