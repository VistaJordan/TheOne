-- 0211 · Changes made in ClickUp (Elise, 2026-12-04). Who still works in
-- ClickUp instead of OBI: every change a person makes there, with the type of
-- change, the time and the name. ClickUp already sends OBI each change (the
-- 0169 webhook); only what it was used for was kept until now.
--
-- id = ClickUp's own history item id, so a delivery sent twice is one row.
-- No FK (the seed truncates neither this nor what it names); kept 180 days.

CREATE TABLE IF NOT EXISTS clickup_change (
  id          text PRIMARY KEY,
  changed_at  timestamptz NOT NULL,
  cu_task_id  text NOT NULL,
  kind        text NOT NULL,
  field       text NOT NULL,
  from_value  text,
  to_value    text,
  user_id     text NOT NULL,
  user_name   text NOT NULL,
  user_email  text,
  -- What ClickUp says about where the change came from (source, data).
  origin      jsonb
);
CREATE INDEX IF NOT EXISTS clickup_change_at_idx ON clickup_change (changed_at DESC);
CREATE INDEX IF NOT EXISTS clickup_change_user_idx ON clickup_change (user_id, changed_at DESC);
