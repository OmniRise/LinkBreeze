-- Link-Lock: encrypted copy of the plain gate secret so the admin can
-- reveal it (the Argon2id hash is one-way). See src/lib/lock.ts.
ALTER TABLE `links` ADD `lock_secret_enc` text;
