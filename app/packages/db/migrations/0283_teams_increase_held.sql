-- 0283 · Elise, 2026-12-30 · an NTE increase asked by someone whose Teams
-- messages go out once approved: who asked, kept on the quote until a manager
-- marks it as correct (then it is posted from their account) or sends it back
-- (then it is forgotten). NULL = nothing waits to be posted. No foreign key: a
-- removed account must not hold the quote.

ALTER TABLE quote ADD COLUMN IF NOT EXISTS teams_increase_held_by uuid;
