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
  recurrence TEXT,                -- NULL | 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly'
  cat_id TEXT,                    -- Termin gehört zu dieser Katze
  kind TEXT,                      -- NULL | 'birthday' (automatisch verwaltet)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_at);
CREATE INDEX IF NOT EXISTS idx_events_remind ON events(next_remind_at);

CREATE TABLE IF NOT EXISTS fcm_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT,
  status INTEGER DEFAULT 1,       -- Statusleiste auf diesem Gerät an/aus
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

-- Wochenplaner: Strichlisten (z. B. Augen, Pilz, Futter) und Wochenlisten
CREATE TABLE IF NOT EXISTS tracker_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracker_marks (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  day TEXT NOT NULL,              -- 'YYYY-MM-DD' (Ortszeit)
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_marks_day ON tracker_marks(day);

CREATE TABLE IF NOT EXISTS week_items (
  id TEXT PRIMARY KEY,
  week TEXT NOT NULL,             -- Montag der Woche 'YYYY-MM-DD'
  kind TEXT NOT NULL,             -- 'goal' | 'task' | 'call'
  text TEXT NOT NULL,
  done INTEGER DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_week_items_week ON week_items(week);

-- Pflege: Katzen, Pflege-Aufgaben (Futter, Katzenklo, Augen …) und Einträge
CREATE TABLE IF NOT EXISTS cats (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT,
  color TEXT,
  status_text TEXT,               -- z. B. "im Zimmer", "im Flur"
  status_at TEXT,
  birthday TEXT,                  -- 'YYYY-MM-DD' (jährlicher Geburtstag im Kalender)
  photo_id TEXT,                  -- Foto (KV)
  info TEXT,                      -- JSON: Geschlecht, kastriert, Rasse, Chip, Tierarzt, Futter, Notizen
  status_options TEXT,            -- JSON-Liste eigener Status-Optionen
  auto_tick INTEGER NOT NULL DEFAULT 0, -- bei „Erledigt“ automatisch mit abhaken
  sort INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS care_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  kind TEXT NOT NULL DEFAULT 'task', -- 'task' | 'litter'
  times_per_day INTEGER DEFAULT 1,   -- so oft am Tag "offen" (0 = ohne Zähler)
  recurrence TEXT DEFAULT 'daily',   -- daily | weekly | biweekly | monthly | every_n_days
  interval_n INTEGER DEFAULT 1,      -- für every_n_days
  weekdays TEXT,                     -- "1,3,5" (Mo=1) für weekly/biweekly
  start_date TEXT,                   -- 'YYYY-MM-DD'
  warn_h REAL,                       -- gelb ab … Stunden seit dem letzten Mal
  alarm_h REAL,                      -- rot ab …
  critical_h REAL,                   -- schwarz ab …
  quiet_start TEXT,                  -- '22:00' – in der Ruhezeit keine Meldungen (auch nicht nachträglich)
  quiet_end TEXT,                    -- '10:00'
  cat_id TEXT,                       -- nur für diese Katze (optional)
  off_n INTEGER,                     -- Wechsel-Regel (on_off): Tage aus; interval_n = Tage an
  paused INTEGER NOT NULL DEFAULT 0, -- 1 = zurzeit nicht nötig
  last_at TEXT,                      -- letzter Eintrag (UTC), vom Server gepflegt
  alert_level INTEGER DEFAULT 0,     -- zuletzt erreichte Ampelstufe (für Meldungen)
  sort INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS care_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  at TEXT NOT NULL,                  -- wann erledigt (UTC)
  day TEXT NOT NULL,                 -- 'YYYY-MM-DD' (Ortszeit)
  note TEXT,
  cats TEXT,                         -- Katzen-IDs, kommagetrennt (+Feline)
  user_id TEXT,                      -- wer eingetragen hat (Verlauf; alte Einträge leer)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_care_logs_day ON care_logs(day);
CREATE INDEX IF NOT EXISTS idx_care_logs_task_at ON care_logs(task_id, at);

-- Wer welche Aufgabe wie oft erledigt hat: nur ein Zähler (ohne Zeitpunkt), nur im Backend
CREATE TABLE IF NOT EXISTS care_counts (
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, task_id)
);

CREATE TABLE IF NOT EXISTS cat_records (
  id TEXT PRIMARY KEY,
  cat_id TEXT NOT NULL,
  kind TEXT NOT NULL,              -- illness | medication | allergy | vaccination | vet | weight | note
  title TEXT NOT NULL,
  value REAL,                      -- z. B. Gewicht in kg
  start_date TEXT,                 -- 'YYYY-MM-DD'
  end_date TEXT,                   -- leer = läuft noch
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cat_records_cat ON cat_records(cat_id, start_date);

CREATE TABLE IF NOT EXISTS stock (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT,
  unit TEXT,                          -- z. B. Dosen, Beutel, kg
  amount REAL NOT NULL DEFAULT 0,     -- Stand beim letzten Zählen/Nachkaufen (bzw. laufend bei Kopplung an eine Aufgabe)
  amount_at TEXT,                     -- wann amount gesetzt wurde (für Verbrauch pro Tag)
  task_id TEXT,                       -- jeder Eintrag dieser Aufgabe verbraucht per_use
  per_use REAL,
  per_day REAL,                       -- ohne Aufgabe: geschätzter Verbrauch pro Tag
  low_at REAL,                        -- ab hier "knapp" (Push)
  low_notified INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cat_media (
  id TEXT PRIMARY KEY,
  cat_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- image | video
  image_id TEXT,                      -- Foto (KV img:…)
  poster_id TEXT,                     -- Vorschaubild eines Videos (KV img:…)
  mime TEXT,
  size INTEGER,
  chunks INTEGER,                     -- Video in Stücken (KV vid:<id>:<n>)
  duration REAL,
  ready INTEGER NOT NULL DEFAULT 0,
  caption TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cat_media_cat ON cat_media(cat_id, created_at);
