-- 0165 · ClickUp: every work order, not only the new ones (Elise, 2026-11-30).
--
-- Before: only work orders created after the switch first went on were sent
-- to ClickUp, and those created while it was off were skipped for good.
-- Now, when the switch goes on, EVERY work order gets a baseline: its values
-- as they stand count as already in ClickUp (nothing changed while it was off
-- is sent). From then on a change to any work order sends the fields that
-- changed. A work order that existed before (`legacy`) has no ClickUp task
-- linked yet: on its first change the sync finds its task — ClickUp's Task
-- Custom ID = our WO #, else Task Name = Client WO #, else "Ecotrak ID" — in
-- a copy of every task in the space (`clickup_recent_task`, now kept whole),
-- and creates the task when there is none.
--
-- `baseline` keeps the values at switch-on, so the sync monitor checks only
-- the fields of a legacy work order that changed since.

ALTER TABLE clickup_link
  ADD COLUMN legacy   boolean NOT NULL DEFAULT false,
  ADD COLUMN baseline jsonb;

-- The copy of every task in the space: read page by page across runs.
ALTER TABLE clickup_recent_task ADD COLUMN custom_key text;
CREATE INDEX clickup_recent_task_custom_idx ON clickup_recent_task(custom_key);

ALTER TABLE clickup_config
  ADD COLUMN index_cursor_ms   bigint NOT NULL DEFAULT 0,
  ADD COLUMN index_page        int NOT NULL DEFAULT 0,
  ADD COLUMN index_pass_max_ms bigint,
  ADD COLUMN index_complete    boolean NOT NULL DEFAULT false,
  -- Give every work order with no link (or a skipped one) its baseline link
  -- on the next run: set here so a database where ClickUp is already on
  -- catches up, without touching the links that already have a task.
  ADD COLUMN legacy_pending    boolean NOT NULL DEFAULT true;
