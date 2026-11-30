-- 0174 · ClickUp → OBI through a ClickUp automation (Elise, 2026-11-30).
--
-- The 0169 webhook is a workspace webhook: ClickUp has no per-field filter
-- on those, so it delivered EVERY change to every task in the space and OBI
-- threw nearly all of them away. Instead a ClickUp automation ("When 34. Cost
-- changes → Call webhook") calls OBI only when the cost changes. ClickUp does
-- not sign automation calls, so the address carries a key (32 characters,
-- shown once when made, kept here only as its sha256) — the Ecotrak 0114
-- pattern. A call is only a signal: OBI reads the task back with GETs.
CREATE TABLE IF NOT EXISTS clickup_automation_hook (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_hash   text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A task the automation named is re-read for Yoda's PPR comment for a few
-- minutes after the call: Yoda may post the comment just after it changes
-- the cost. No FK; rows go once a payment is filed or the window passes.
CREATE TABLE IF NOT EXISTS clickup_payment_watch (
  cu_task_id text PRIMARY KEY,
  task_id    uuid NOT NULL,
  until_at   timestamptz NOT NULL
);
