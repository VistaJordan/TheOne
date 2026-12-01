-- 0182 · ClickUp sync, no duplicates (Elise, 2026-12-01).
--
-- OBI's copy of the ClickUp space (clickup_recent_task), which the duplicate
-- check reads, stopped at page 53 on launch day: ClickUp answered a page of 99
-- tasks, OBI read "fewer than 100" as the end, and about 25,000 older tasks
-- were never read (the copy began on 2026-08-23). The reading is fixed in
-- lib/clickupApi.ts (listIsLast); here the copy is marked incomplete so it is
-- read again from the start, a few pages a run, once ClickUp is switched on.
-- Until it is complete no task is created (updates to linked tasks go on).
UPDATE clickup_config SET index_complete = false, index_cursor_ms = 0, index_page = 0, index_pass_max_ms = NULL WHERE id = 1;

-- A person pressed Retry on a work order OBI would not create a task for (one
-- from before the switch, an Ecotrak one, one whose task was deleted): it may
-- be created — the duplicate checks still run first.
ALTER TABLE clickup_link ADD COLUMN retry_create boolean NOT NULL DEFAULT false;
