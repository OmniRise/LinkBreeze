-- Structured analytics injection (v1.7 wave 1): per-page analytics provider
-- selection configured from the settings UI (no env vars). Follows the
-- pages-table config-column pattern (0008, qr_settings).

-- 1. Per-page provider columns.
-- analytics_provider: '' = inherit the instance-wide default (settings KV),
-- 'off' = explicitly disabled for this page, otherwise a provider id from
-- src/lib/analytics-providers.ts (ga4 | plausible | umami | fathom | matomo | custom).
ALTER TABLE `pages` ADD COLUMN `analytics_provider` text NOT NULL DEFAULT '';
--> statement-breakpoint
-- analytics_provider_config: JSON payload with the provider's required ids
-- (GA4 measurement id, Matomo site id + base URL, Umami website id + base URL,
-- Fathom site id, Plausible domain, custom script URL). NULL = none.
ALTER TABLE `pages` ADD COLUMN `analytics_provider_config` text;
