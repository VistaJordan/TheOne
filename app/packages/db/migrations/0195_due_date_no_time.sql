-- 0195 · Due Date is a day, with no time (Elise, 2026-12-03). The other date
-- fields keep theirs. Values on file are not rewritten: the screens show and
-- edit their day. seed.ts declares the same type — KEEP IN STEP.
UPDATE field_def SET type = 'date' WHERE key = 'Due Date' AND type = 'datetime';
