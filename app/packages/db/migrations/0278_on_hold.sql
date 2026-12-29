-- 0278 · On hold (Elise, 2026-12-29).
--
-- More is still to be added to the job (the client is sending more photos), so
-- it must not move on by itself: while On Hold is ticked, Done and BFI stay
-- where they are and Dispatcher Completed goes back to Done or BFI. Unticked,
-- the automatic moves run as usual (services/opsAuto.ts, ON_HOLD_KEY in
-- packages/shared/src/statusGates.ts). The note says what is awaited.
--
-- Ticked and unticked by the dispatchers, OP Admin, ATL, TL, AM and Admin;
-- every other role reads it. seed.ts declares the same two fields — KEEP IN
-- STEP. role is not truncated by the seed: the grants live here only.

INSERT INTO field_def (container_id, key, label, type, type_config, position, client_safe)
SELECT c.id, v.key, v.label, v.type::field_type, '{}'::jsonb,
       (SELECT COALESCE(max(position), 0) FROM field_def WHERE container_id = c.id) + v.n,
       false
  FROM container c
 CROSS JOIN (VALUES ('On Hold', 'On hold', 'checkbox', 1),
                    ('On Hold Note', 'On hold note', 'long_text', 2)) AS v(key, label, type, n)
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

UPDATE field_def SET client_safe = false WHERE key IN ('On Hold', 'On Hold Note');

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object(
                          'work_orders/fields/overview/fields.On Hold', g.v,
                          'work_orders/fields/overview/fields.On Hold Note', g.v)
  FROM (SELECT r.id,
               CASE WHEN r.code IN ('om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin')
                    THEN '{"view": true, "edit": true}'::jsonb
                    ELSE '{"edit": false}'::jsonb END AS v
          FROM role r) g
 WHERE g.id = role.id AND role.code <> 'service';
