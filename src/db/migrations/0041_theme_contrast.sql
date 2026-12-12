-- Theme contrast pass: the Glassmorphism preset's bright translucent card
-- (rgba(255,255,255,0.12)) sat over a saturated mesh background, leaving
-- muted text between ~1.2:1 and ~2.1:1 depending on the mesh stop behind
-- each card (WCAG fail for body text). Flip its card to dark frosted glass
-- and lift the muted token; recomputed worst-case contrast is 5.2:1+ for
-- muted text and 7:1+ for titles on every mesh stop.
-- Frutiger Aero's muted token measured 3.0:1 on its brightest background
-- stop; the darker teal passes 4.9:1+ on both stops.
-- Preset source of truth: src/lib/theme-presets.ts (kept in the same commit).
UPDATE themes SET card_background = 'rgba(15,23,42,0.45)', muted_text_color = '#cbd5e1' WHERE name = 'Glassmorphism'
--> statement-breakpoint
UPDATE themes SET muted_text_color = '#1d4a63' WHERE name = 'Frutiger Aero'
