-- 0246 · A note per day on a multi-day quote (Elise, 2026-12-17).
--
-- Each day of a multi-day option has one optional text box saying why the day
-- is needed. day_notes is the list of them in day order (item 1 = Day 1, ''
-- = nothing written). They print beside "Day N" in the client text and on the
-- printed quote. Nothing on file changes: every section starts with none.

ALTER TABLE quote_section ADD COLUMN IF NOT EXISTS day_notes jsonb NOT NULL DEFAULT '[]'::jsonb;
