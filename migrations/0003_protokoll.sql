-- Protokoll: wer hat was gemacht (eintragen, ändern, löschen, Status, Aufgaben)
CREATE TABLE IF NOT EXISTS care_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,                  -- wann (UTC)
  user_id TEXT NOT NULL,             -- wer
  action TEXT NOT NULL,              -- log_add | log_edit | log_delete | cat_status | cat_add | cat_edit | cat_delete | task_add | task_edit | task_delete
  task_id TEXT,
  log_id TEXT,
  cat_id TEXT,
  detail TEXT                        -- JSON: vorher/nachher bzw. gelöschter Eintrag
);
CREATE INDEX IF NOT EXISTS idx_care_audit_at ON care_audit(at);

ALTER TABLE care_logs ADD COLUMN updated_by TEXT;
