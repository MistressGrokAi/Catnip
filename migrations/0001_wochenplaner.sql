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
