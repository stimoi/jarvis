CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  used_by INTEGER,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS attempts (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_key ON attempts(key, ts);
CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT
);
CREATE TABLE IF NOT EXISTS google_accounts (
  user_id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  refresh_enc TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- Avenox Account : liaison du compte, tickets de connexion à usage unique, historique visible dans Avenox.
CREATE TABLE IF NOT EXISTS avenox_links (
  user_id INTEGER PRIMARY KEY,
  sub TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT '',
  refresh_enc TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  linked_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS avenox_pending (
  ticket_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  sub TEXT NOT NULL,
  user_id INTEGER,
  scope TEXT NOT NULL DEFAULT '',
  refresh_enc TEXT,
  name TEXT,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS avenox_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  device TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS avenox_events_user ON avenox_events(user_id, id);
