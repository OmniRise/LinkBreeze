-- Link-Lock: admin-controlled unlock persistence in minutes (NULL = 30, 0 = none).
ALTER TABLE `links` ADD `lock_ttl_min` integer;
