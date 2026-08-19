-- Migration: Add attendance and holiday tracking columns to treatment_sessions table
-- Added in v2.6.0 for Attendance Command Center & Holiday feature

ALTER TABLE treatment_sessions 
ADD COLUMN IF NOT EXISTS no_show INTEGER NOT NULL DEFAULT 0;

ALTER TABLE treatment_sessions 
ADD COLUMN IF NOT EXISTS is_holiday INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS treatment_sessions_no_show_idx 
ON treatment_sessions(no_show);

CREATE INDEX IF NOT EXISTS treatment_sessions_is_holiday_idx 
ON treatment_sessions(is_holiday);

-- Backfill legacy holiday sentinel rows (session_number = -1)
UPDATE treatment_sessions 
SET is_holiday = 1 
WHERE session_number = -1 AND is_holiday = 0;
