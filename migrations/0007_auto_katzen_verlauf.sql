-- Katzen, die bei „Erledigt“ automatisch mit abgehakt werden
ALTER TABLE cats ADD COLUMN auto_tick INTEGER NOT NULL DEFAULT 0;
-- Wer einen Pflege-Eintrag gemacht hat (für den Verlauf einer Aufgabe; alte Einträge bleiben leer)
ALTER TABLE care_logs ADD COLUMN user_id TEXT;
