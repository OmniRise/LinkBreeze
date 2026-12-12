-- Legacy free-script analytics absorption (v1.7 wave 2): pages configured
-- through the old `analytics_script` textarea (b723592's escape hatch) move
-- onto the structured provider columns added by 0050, so the single Analytics
-- card renders them. The legacy TEXT column is kept untouched (no destructive
-- drop this wave) — the public page stops rendering it only when the provider
-- columns take over, and the privacy page's external-analytics flag falls
-- back to it. Runs ONLY for pages with a non-empty analytics_script whose
-- analytics_provider is still unset ('' = inherit): a page already on a
-- structured provider keeps its explicit selection.

-- 1. URL mode: the legacy value parses as an http(s) URL → the custom
-- provider's URL mode ({ scriptUrl }), byte-identical behavior to the
-- previous custom provider (canonical <script defer src> injection + the
-- URL's host appended to the CSP allowlist by the proxy).
UPDATE `pages`
SET analytics_provider = 'custom',
    analytics_provider_config = json_object('scriptUrl', analytics_script)
WHERE analytics_script IS NOT NULL
  AND trim(analytics_script) != ''
  AND (analytics_provider IS NULL OR analytics_provider = '')
  AND (substr(lower(trim(analytics_script)), 1, 8) = 'https://'
       OR substr(lower(trim(analytics_script)), 1, 7) = 'http://');
--> statement-breakpoint

-- 2. Snippet mode: everything else (script/HTML fragments, embed pastes) →
-- the custom provider's snippet mode ({ script }), stored verbatim and
-- injected server-side exactly the way the legacy analyticsScript render
-- worked (raw markup, no CSP additions — the operator's EXTRA_SCRIPT_SRC
-- covers the snippet's own hosts). json_object escapes the payload safely;
-- the stored JSON re-validates through parseStoredAnalyticsConfig on read.
UPDATE `pages`
SET analytics_provider = 'custom',
    analytics_provider_config = json_object('script', trim(analytics_script))
WHERE analytics_script IS NOT NULL
  AND trim(analytics_script) != ''
  AND (analytics_provider IS NULL OR analytics_provider = '');
