ALTER TABLE links ADD COLUMN health_status TEXT;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN health_checked_at TEXT;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN health_changed INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN guardian_fallback INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN guardian_snapshot TEXT;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN guardian_prev_snapshot TEXT;
--> statement-breakpoint
ALTER TABLE links ADD COLUMN cert_expires_at TEXT;
