-- 0253 · A check-out scheduled ahead (Elise, 2026-12-21). Instead of
-- remembering to check a visit out two hours later, the person sets the time
-- (an hour, or a duration from now), how the visit ends and its note. Until
-- that time the schedule can be changed or cancelled; when it comes, the
-- minute cron sends the check-out as the person who scheduled it — a request
-- for someone in request mode, a check-out for everyone else
-- (services/visits.ts runScheduledCheckOuts). A run that is refused keeps the
-- schedule with its reason (`scheduled_checkout_error`) and is not retried
-- until the person changes it.
--
-- `scheduled_checkout_by` is a plain uuid (no FK to principal): the seed
-- truncates principal … CASCADE, as the other actor columns added since 0060.
ALTER TABLE wo_visit
  ADD COLUMN IF NOT EXISTS scheduled_checkout_at timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_checkout_outcome text,
  ADD COLUMN IF NOT EXISTS scheduled_checkout_note text,
  ADD COLUMN IF NOT EXISTS scheduled_checkout_by uuid,
  ADD COLUMN IF NOT EXISTS scheduled_checkout_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS scheduled_checkout_error text;

ALTER TABLE wo_visit DROP CONSTRAINT IF EXISTS wo_visit_scheduled_checkout_outcome_check;
ALTER TABLE wo_visit ADD CONSTRAINT wo_visit_scheduled_checkout_outcome_check
  CHECK (scheduled_checkout_outcome IS NULL OR scheduled_checkout_outcome IN ('completed', 'quote', 'return', 'parts'));

-- The cron's question: what is due and not refused yet.
CREATE INDEX IF NOT EXISTS wo_visit_scheduled_checkout_due
  ON wo_visit (scheduled_checkout_at)
  WHERE scheduled_checkout_at IS NOT NULL AND scheduled_checkout_error IS NULL;
