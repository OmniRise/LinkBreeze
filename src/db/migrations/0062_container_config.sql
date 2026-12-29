-- Container links (#container): JSON list of the buttons that live inside
-- a type="container" card: [{ id, label, url, scheduleStart, scheduleEnd,
-- slug }] (see src/lib/container-config.ts). NULL = not a container / no
-- items; the column is only written for container-type rows. Unlike
-- cta_config every item carries its own url (the card opens a dialog, it
-- does not navigate, so there is no link-url fallback).
ALTER TABLE `links` ADD COLUMN `container_config` text;
