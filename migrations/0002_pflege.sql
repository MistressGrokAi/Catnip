-- Pflege: Katzen, Pflege-Aufgaben (Futter, Katzenklo, Augen …) und Einträge
CREATE TABLE IF NOT EXISTS cats (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT,
  color TEXT,
  status_text TEXT,               -- z. B. "im Zimmer", "im Flur"
  status_by TEXT,
  status_at TEXT,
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
  user_id TEXT NOT NULL,
  note TEXT,
  cats TEXT,                         -- Katzen-IDs, kommagetrennt (+Feline)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_care_logs_day ON care_logs(day);
CREATE INDEX IF NOT EXISTS idx_care_logs_task_at ON care_logs(task_id, at);

ALTER TABLE fcm_tokens ADD COLUMN status INTEGER DEFAULT 1; -- Statusleiste auf diesem Gerät an/aus
