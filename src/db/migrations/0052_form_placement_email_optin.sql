-- #125 intake forms: placement + presentation + email opt-in.
-- forms.placement: 'flow' = positioned in the link flow (renders as a bar
--   that opens the form in a popup), 'footer' = rendered in the footer zone
--   (inline or popup per display_mode).
-- forms.display_mode: footer rendering choice ('popup' | 'inline').
--   Ignored for placement='flow' (always bar + popup).
-- form_fields.subscribe_optin: email fields only — submissions that fill an
--   opt-in email field also upsert into the subscribers table (email capture
--   integration). 0 = plain data collection.
ALTER TABLE forms ADD COLUMN placement TEXT NOT NULL DEFAULT 'flow' CHECK (placement IN ('flow', 'footer'));
--> statement-breakpoint
ALTER TABLE forms ADD COLUMN display_mode TEXT NOT NULL DEFAULT 'popup' CHECK (display_mode IN ('popup', 'inline'));
--> statement-breakpoint
ALTER TABLE form_fields ADD COLUMN subscribe_optin INTEGER NOT NULL DEFAULT 0;
