-- Katzen-Profile: Steckbrief, Foto, Geburtstag, eigene Status-Optionen, Gesundheit; Termine und Aufgaben pro Katze
ALTER TABLE cats ADD COLUMN birthday TEXT;          -- 'YYYY-MM-DD' (legt automatisch einen jährlichen Geburtstag im Kalender an)
ALTER TABLE cats ADD COLUMN photo_id TEXT;          -- Foto (KV, wie Chat-Bilder)
ALTER TABLE cats ADD COLUMN info TEXT;              -- JSON: Geschlecht, kastriert, Rasse, Chip, Tierarzt, Futter, Notizen
ALTER TABLE cats ADD COLUMN status_options TEXT;    -- JSON-Liste eigener Status-Optionen

ALTER TABLE events ADD COLUMN cat_id TEXT;          -- Termin gehört zu dieser Katze
ALTER TABLE events ADD COLUMN kind TEXT;            -- NULL | 'birthday' (automatisch verwaltet)

ALTER TABLE care_tasks ADD COLUMN cat_id TEXT;      -- Aufgabe nur für diese Katze (z. B. Augentropfen)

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
