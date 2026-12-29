-- Link-Lock: optional access gate per link (password / code / age gate),
-- enforced at /go before the redirect. See src/lib/lock.ts.
ALTER TABLE `links` ADD `lock_mode` text; --> statement-breakpoint
ALTER TABLE `links` ADD `lock_secret_hash` text; --> statement-breakpoint
ALTER TABLE `links` ADD `lock_prompt` text;
