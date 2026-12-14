-- Intake forms (#125) notification wiring on the per-page webhook configs.
-- form_notify_each = per-submission immediate webhook toggle (0/1, default
-- off so spam bursts never fire a webhook storm). form_submissions_threshold
-- = milestone threshold on the page's total submission count (NULL = never).
ALTER TABLE `notification_configs` ADD `form_notify_each` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `notification_configs` ADD `form_submissions_threshold` integer;
