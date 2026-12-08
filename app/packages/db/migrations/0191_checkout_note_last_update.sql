-- 0191 · Elise, 2026-12-02.
--
-- 1. A check-out needs a note: what was done on the visit. `wo_visit.
--    checkout_note` holds it (services/visits.ts requireNote, 400
--    VISIT_NOTE_REQUIRED on a new check-out). Visits checked out before this
--    keep NULL.
ALTER TABLE wo_visit ADD COLUMN IF NOT EXISTS checkout_note text;

-- 2. "Last Update" takes several lines: the field becomes a long text, so the
--    editors draw a box that keeps line breaks and the screens show them.
--    seed.ts declares the same type — KEEP IN STEP.
UPDATE field_def SET type = 'long_text' WHERE key = '20. Last Update' AND type = 'short_text';
