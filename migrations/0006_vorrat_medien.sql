-- Pflege: Pause und Wechsel-Regel ("7 Tage an, 7 Tage aus"); Vorrat (Futter, Streu); Fotos und Videos pro Katze
ALTER TABLE care_tasks ADD COLUMN off_n INTEGER;                       -- Wechsel-Regel: Tage aus (interval_n = Tage an)
ALTER TABLE care_tasks ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;   -- 1 = zurzeit nicht nötig (z. B. keine Augentropfen)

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
