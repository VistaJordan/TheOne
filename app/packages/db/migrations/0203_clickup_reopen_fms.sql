-- 0203 · Which FMs' reopened ClickUp tasks come back to OBI (Elise, 2026-12-03).
--
-- Admin › Integrations › ClickUp → OBI lists ClickUp's "22. FM" options, all
-- ticked. Only the UNTICKED ones are kept here (option ids; 'none' = a task
-- with no FM), so an FM added to ClickUp later starts ticked. Read by
-- takeReopenedTask in apps/api/src/services/clickupReopen.ts. The seed does not
-- truncate this table.
ALTER TABLE clickup_config ADD COLUMN reopen_fms_off jsonb NOT NULL DEFAULT '[]'::jsonb;
