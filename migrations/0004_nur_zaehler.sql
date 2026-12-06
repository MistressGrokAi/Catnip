-- Wer was gemacht hat: nur noch ein Zähler pro Person und Aufgabe (ohne Zeitpunkt), nichts davon in der App.
-- Protokoll (mit Zeitpunkten) entfällt; Einträge speichern keine Person mehr.

CREATE TABLE IF NOT EXISTS care_counts (
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, task_id)
);
-- bisherige Einträge einmalig in die Zähler übernehmen
INSERT OR IGNORE INTO care_counts (user_id, task_id, n)
  SELECT user_id, task_id, COUNT(*) FROM care_logs GROUP BY user_id, task_id;

-- Einträge ohne Person neu aufbauen
CREATE TABLE care_logs_neu (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  note TEXT,
  cats TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO care_logs_neu (id, task_id, at, day, note, cats, created_at, updated_at)
  SELECT id, task_id, at, day, note, cats, created_at, updated_at FROM care_logs;
DROP TABLE care_logs;
ALTER TABLE care_logs_neu RENAME TO care_logs;
CREATE INDEX IF NOT EXISTS idx_care_logs_day ON care_logs(day);
CREATE INDEX IF NOT EXISTS idx_care_logs_task_at ON care_logs(task_id, at);

DROP TABLE IF EXISTS care_audit;
UPDATE cats SET status_by = NULL;
