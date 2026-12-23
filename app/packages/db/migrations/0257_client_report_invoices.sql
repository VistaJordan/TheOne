-- 0257 · Time to invoice on the client dashboards (Elise, 2026-12-23).
--
-- The invoice of each reported work order as Ecotrak names it, with its whole
-- history. submitted_at = our Add Invoice; ready_at = the completion it bills
-- (the last one before it was submitted: a job reopened and finished again
-- counts from the second finish). checked_at NULL = not asked yet.
ALTER TABLE client_report_wo
  ADD COLUMN invoice              jsonb,
  ADD COLUMN invoice_history      jsonb,
  ADD COLUMN invoice_status       text,
  ADD COLUMN invoice_submitted_at timestamptz,
  ADD COLUMN invoice_ready_at     timestamptz,
  ADD COLUMN invoice_checked_at   timestamptz;
