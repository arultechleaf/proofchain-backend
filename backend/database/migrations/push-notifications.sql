-- MySQL migration: browsers and phones that receive push notifications (Firebase Cloud Messaging).
-- Run once on a database where DB_SYNCHRONIZE=false (e.g. Railway) BEFORE deploying the code that uses it.
-- Locally (DB_SYNCHRONIZE=true) the app creates it by itself.

CREATE TABLE IF NOT EXISTS `device_tokens` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `token` varchar(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `platform` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL,
  `last_used_at` datetime NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `UQ_device_tokens_token` (`token`),
  KEY `IDX_device_tokens_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
