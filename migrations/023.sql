-- Reservations survive cold starts and serialize quotas across API instances.
CREATE TABLE IF NOT EXISTS upload_reservations (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, purpose TEXT NOT NULL,
 bytes_size INTEGER NOT NULL, created INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS upload_reservations_user ON upload_reservations(user_id,created);
