-- 0163 · An NTE increase asked from site carries the estimated cost.
--
-- Elise, 2026-11-25: when someone requests an NTE increase on site (only
-- possible while a visit is checked in, 2026-11-19), they must also say what
-- the work is estimated to cost, so the manager deciding it in Approvals ›
-- NTE increase requests sees it beside the NTE asked for. The API requires it
-- on every new request; requests already on file keep NULL.

ALTER TABLE wo_nte_request
  ADD COLUMN IF NOT EXISTS estimated_cost numeric(12,2)
  CHECK (estimated_cost IS NULL OR estimated_cost >= 0);
