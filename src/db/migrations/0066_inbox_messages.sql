-- Async messaging inbox (#10): visitor messages submitted through the public
-- message form element. One row per submission; replies ride the #130 SMTP
-- transport and are recorded on the row (replied_at / reply_body).
-- NOTE (renumber-at-merge): 0063 is claimed three ways on sibling campaign
-- branches (conversion-goals / smart-ordering / shortener) and 0064/0065 are
-- reserved for that renumber; this branch stacks on feat/email-layer-130
-- (which needs no migration), so 0066 is the next sequential number
-- campaign-wide.
CREATE TABLE `inbox_messages` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `page_id` integer NOT NULL,
  `name` text,
  `email` text NOT NULL,
  `body` text NOT NULL,
  `read_at` text,
  `replied_at` text,
  `reply_body` text,
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  CONSTRAINT `inbox_messages_page_id_pages_id_fk` FOREIGN KEY (`page_id`) REFERENCES `pages`(`id`) ON DELETE CASCADE
);
