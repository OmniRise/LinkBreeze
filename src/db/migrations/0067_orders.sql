-- Orders ledger (#17, "Product block and orders"): inbound provider webhook
-- events recorded append-only. Stripe checkout sessions today (the `source`
-- column names the driver so another provider can join without a new table).
-- event_id is UNIQUE so provider retries stay idempotent — a redelivered
-- event updates nothing.
-- NOTE (renumber-at-merge): 0063 is claimed three ways on sibling campaign
-- branches (conversion-goals / smart-ordering / shortener) and 0064/0065 are
-- reserved for that renumber; this branch cuts from develop (which carries
-- up to 0061), so 0067 is the next sequential number campaign-wide.
-- product_block_id is intentionally FK-less: the ledger must survive the
-- product block being deleted or moved (the reference is best-effort,
-- resolved at render time).
CREATE TABLE `orders` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `source` text NOT NULL DEFAULT 'stripe',
  `event_id` text,
  `session_id` text,
  `payment_link_id` text,
  `product_block_id` integer,
  `amount_total` integer,
  `currency` text,
  `payment_status` text,
  `email` text,
  `payload` text,
  `received_at` text NOT NULL DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_event_id_unique` ON `orders` (`event_id`);
--> statement-breakpoint
CREATE INDEX `orders_received_at_idx` ON `orders` (`received_at`);
