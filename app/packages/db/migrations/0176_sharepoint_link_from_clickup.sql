-- 0176 · The SharePoint Link comes back, read from ClickUp (Elise, 2026-11-30).
--
-- 0121 retired `28. Sharepoint Link`. It returns as a read-only field shown on
-- the work order's Drive tab, filled from ClickUp's own `28. Sharepoint Link`
-- by the ClickUp → OBI read (services/clickupInbound.ts): live when a
-- delivery or the ClickUp automation names the task, and a back-fill that
-- reads every work order's task once (`clickup_sharepoint_read`), again a day
-- later while ClickUp still had none. OBI never types it and never sends it
-- back (CLICKUP_OWNED_FIELD_KEYS, NOT_SENT_AUTO). seed.ts carries the field
-- row — KEEP IN STEP.

UPDATE field_def
   SET retired_at = NULL,
       label = 'SharePoint Link',
       type = 'url'::field_type,
       create_mode = 'off',
       client_safe = false
 WHERE key IN ('28. Sharepoint Link', 'Sharepoint Link') OR label = 'Sharepoint Link';

INSERT INTO field_def (container_id, key, label, type, type_config, position, client_safe)
SELECT c.id, '28. Sharepoint Link', 'SharePoint Link', 'url'::field_type, '{}'::jsonb,
       (SELECT COALESCE(max(position), 0) FROM field_def WHERE container_id = c.id) + 1,
       false
  FROM container c
 WHERE c.kind = 'space'
   AND NOT EXISTS (SELECT 1 FROM field_def f
                    WHERE f.container_id = c.id
                      AND (f.key IN ('28. Sharepoint Link', 'Sharepoint Link') OR f.label = 'SharePoint Link'))
ON CONFLICT (container_id, key) DO NOTHING;

-- One row per work order whose ClickUp task was read for the link.
CREATE TABLE IF NOT EXISTS clickup_sharepoint_read (
  task_id    uuid PRIMARY KEY REFERENCES task(id) ON DELETE CASCADE,
  cu_task_id text,
  found      boolean NOT NULL DEFAULT false,
  read_at    timestamptz NOT NULL DEFAULT now()
);
