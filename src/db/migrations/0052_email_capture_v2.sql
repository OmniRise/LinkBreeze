-- Email capture V2: the footer email capture becomes a real intake form
-- (builder-editable) while the public page keeps the legacy EmailCapture
-- look. pages.email_capture stays the on/off switch; the legacy column and
-- the consentText setting are untouched (consentText seeds the new form's
-- description below).
-- forms.kind: 'standard' = regular intake form; 'subscribe' = the page's
--   footer subscribe form (kind-aware public rendering, one per page).
-- subscribers.source: which form produced the signup ("Title (#id)").
--   NULL = legacy capture path or pre-feature rows.
ALTER TABLE forms ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard', 'subscribe'));
--> statement-breakpoint
ALTER TABLE subscribers ADD COLUMN source TEXT;
--> statement-breakpoint
-- Auto-create the footer subscribe form for every capture-enabled page that
-- does not have one yet: single required email field with the opt-in flag,
-- inline footer rendering, description = current consentText when set.
INSERT INTO forms (page_id, title, description, submit_label, success_message, section_id, order_index, placement, display_mode, kind)
SELECT p.id,
  'Subscribe',
  NULLIF((SELECT value FROM settings WHERE key = 'consentText'), ''),
  NULL,
  NULL,
  NULL,
  0,
  'footer',
  'inline',
  'subscribe'
FROM pages p
WHERE p.email_capture = 1
  AND NOT EXISTS (
    SELECT 1 FROM forms f WHERE f.page_id = p.id AND f.kind = 'subscribe'
  );
--> statement-breakpoint
-- One required opt-in email field per subscribe form (also covers any
-- subscribe-kind row a future path creates without fields).
INSERT INTO form_fields (form_id, type, label, placeholder, help_text, required, options, max_length, file_config, subscribe_optin, order_index)
SELECT f.id, 'email', 'Email', 'your@email.com', NULL, 1, NULL, 320, NULL, 1, 0
FROM forms f
WHERE f.kind = 'subscribe'
  AND NOT EXISTS (SELECT 1 FROM form_fields ff WHERE ff.form_id = f.id);
