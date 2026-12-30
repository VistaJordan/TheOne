-- 0281 · The 19 Ops Completed work orders whose flag was emptied in ClickUp
-- (Elise, 2026-12-30).
--
-- From today an emptied flag puts an Ops Completed work order on hold, back in
-- Done (services/clickupFlag.ts). These were emptied before that: checked one
-- by one in ClickUp on 2026-12-30. Only the hold and its note are written
-- here; the minute job (services/opsAuto.ts) then takes each back to Done or
-- BFI like any other hold. One that has left Ops Completed since, is already on
-- hold or is in the Trash is left alone, so running this again changes nothing.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'ClickUp sync', 'service', 'CU'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'ClickUp sync');

WITH listed (wo_number, note) AS (VALUES
  ('WO-44576', 'Grey flag removed in ClickUp by Tony Hawk on Dec 10, 2026'),
  ('WO-48348', 'Flag removed in ClickUp'),
  ('WO-47700', 'Grey flag removed in ClickUp by Hector Morales on Dec 11, 2026'),
  ('WO-48383', 'Grey flag removed in ClickUp by Elise Anderson on Dec 11, 2026'),
  ('WO-44960', 'Grey flag removed in ClickUp by Ella Finch on Dec 16, 2026'),
  ('WO-44908', 'Grey flag removed in ClickUp by Ella Finch on Dec 17, 2026'),
  ('WO-42323', 'Grey flag removed in ClickUp by Ella Finch on Dec 17, 2026'),
  ('WO-43831', 'Grey flag removed in ClickUp by Ella Finch on Dec 17, 2026'),
  ('ECO-8160971', 'Grey flag removed in ClickUp by Tony Hawk on Dec 18, 2026'),
  ('CBC-0314-005', 'Grey flag removed in ClickUp by Tony Hawk on Dec 18, 2026'),
  ('WOT2118616', 'Grey flag removed in ClickUp by Ella Finch on Dec 18, 2026'),
  ('WO-48414', 'Grey flag removed in ClickUp by Ella Finch on Dec 18, 2026'),
  ('WO-48297', 'Grey flag removed in ClickUp by Ella Finch on Dec 18, 2026'),
  ('WO-42489', 'Grey flag removed in ClickUp by Ella Finch on Dec 22, 2026'),
  ('ECO-8204402', 'Grey flag removed in ClickUp by Maya Keaton on Dec 23, 2026'),
  ('374420070', 'Grey flag removed in ClickUp by Ella Finch on Dec 28, 2026'),
  ('WO-45051', 'Grey flag removed in ClickUp by Ella Finch on Dec 28, 2026'),
  ('WO-45066', 'Grey flag removed in ClickUp by Ella Finch on Dec 28, 2026'),
  ('WO-45484', 'Grey flag removed in ClickUp by Ella Finch on Dec 28, 2026')
), hit AS (
  SELECT t.id, l.note, t.fields -> 'On Hold' AS was, t.fields -> 'On Hold Note' AS was_note
    FROM listed l
    JOIN task t ON t.wo_number = l.wo_number AND t.deleted_at IS NULL
    JOIN status s ON s.id = t.status_id AND s.name = 'Ops Completed'
   WHERE lower(COALESCE(t.fields ->> 'On Hold', '')) <> 'true'
     FOR NO KEY UPDATE OF t
), held AS (
  UPDATE task t
     SET fields = COALESCE(t.fields, '{}'::jsonb) || jsonb_build_object('On Hold', true, 'On Hold Note', h.note),
         updated_at = now()
    FROM hit h
   WHERE t.id = h.id
  RETURNING t.id
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'ClickUp sync' LIMIT 1),
       'task', h.id::text, 'field_updated', v.field,
       jsonb_build_object('value', v.before),
       jsonb_build_object('value', v.after, 'via', 'clickup')
  FROM hit h
  JOIN held k ON k.id = h.id
 CROSS JOIN LATERAL (VALUES ('fields.On Hold', h.was, to_jsonb(true)),
                            ('fields.On Hold Note', h.was_note, to_jsonb(h.note))) AS v(field, before, after);
