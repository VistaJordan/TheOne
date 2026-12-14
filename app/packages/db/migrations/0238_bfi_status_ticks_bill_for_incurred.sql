-- 0238 · Work orders sitting in BFI get their Bill For Incurred box ticked
-- (Elise, 2026-12-14).
--
-- From today every move into the BFI status ticks the box (services/bfiTick.ts).
-- The work orders already in BFI got there before that, some with the box
-- empty: this ticks it on them. Not in the Trash; a box already ticked is left
-- alone. Each tick is an audit row signed "BFI status" with via 'bfi_status' —
-- NOT 'migration': the ClickUp sync skips a 'migration' change (rule 4), and
-- the tick should reach ClickUp like the ones people make.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'BFI status', 'service', 'BF'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'BFI status');

WITH hit AS (
  SELECT t.id, t.fields -> 'Bill For Incurred' AS was
    FROM task t
    JOIN status s ON s.id = t.status_id AND s.name = 'BFI'
   WHERE t.deleted_at IS NULL
     AND lower(COALESCE(t.fields ->> 'Bill For Incurred', '')) <> 'true'
), ticked AS (
  UPDATE task t
     SET fields = COALESCE(t.fields, '{}'::jsonb) || '{"Bill For Incurred": true}'::jsonb,
         updated_at = now()
    FROM hit
   WHERE t.id = hit.id
  RETURNING t.id
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'BFI status' LIMIT 1),
       'task', h.id::text, 'field_updated', 'fields.Bill For Incurred',
       jsonb_build_object('value', h.was),
       jsonb_build_object('value', true, 'via', 'bfi_status',
                          'reason', 'The work order is in BFI')
  FROM hit h JOIN ticked k ON k.id = h.id;
