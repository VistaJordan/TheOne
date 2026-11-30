-- 0172 · Guided tour (Elise, 2026-11-30).
--
-- Admin › Settings › Guided tour switches it on. While it is on, a dispatcher
-- (OM Under Probation, OM, Senior OM), an ATL, a TL or an AM is walked through
-- the pages and work-order tabs their role can see the first time they open
-- OBI after it was switched on. Admins and super admins never get it.
--
-- tour_setting holds one row, key 'config': {enabled, since}. Turning it on
-- stamps `since`, so everyone sees it again. principal_tour remembers when
-- each person last finished or skipped it.
--
-- No FK to principal on tour_setting (the seed truncates principal … CASCADE
-- and the switch should survive a re-seed); principal_tour cascades with the
-- person, as their tour belongs to them.

CREATE TABLE IF NOT EXISTS tour_setting (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS principal_tour (
  principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  outcome      text NOT NULL CHECK (outcome IN ('finished', 'skipped')),
  step         integer,
  seen_at      timestamptz NOT NULL DEFAULT now()
);
