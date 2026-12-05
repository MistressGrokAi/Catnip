-- Catnip – Datenbank (Cloudflare D1 / SQLite)
-- Kann gefahrlos erneut ausgeführt werden. Alle Zeiten: ISO-String in UTC.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,            -- 'ich' | 'schwester'
  name TEXT NOT NULL,
  color TEXT,
  avatar TEXT,
  token_hash TEXT NOT NULL,       -- SHA-256 (hex) des Zugangscodes
  last_seen TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,            -- zeitlich sortierbar
  sender TEXT NOT NULL,
  body TEXT,
  image_id TEXT,
  reply_to TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,       -- für den Abgleich (neu/bearbeitet/gelöscht)
  edited_at TEXT,
  deleted INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_updated ON messages(updated_at);

CREATE TABLE IF NOT EXISTS reads (
  user_id TEXT PRIMARY KEY,
  last_read_message_id TEXT,
  last_read_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT,
  start_at TEXT NOT NULL,         -- UTC (ganztägig: 00:00 Ortszeit)
  end_at TEXT,
  all_day INTEGER DEFAULT 0,
  created_by TEXT NOT NULL,
  for_user TEXT,                  -- NULL = beide
  remind_minutes INTEGER,         -- NULL = keine Erinnerung
  next_remind_at TEXT,            -- nächster Erinnerungszeitpunkt (UTC), vom Cron abgearbeitet
  reminded_at TEXT,               -- letzte gesendete Erinnerung
  recurrence TEXT,                -- NULL | 'daily' | 'weekly' | 'monthly' | 'yearly'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_at);
CREATE INDEX IF NOT EXISTS idx_events_remind ON events(next_remind_at);

CREATE TABLE IF NOT EXISTS fcm_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webpush_subs (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);
