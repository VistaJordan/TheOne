-- 0198 · "No cost" on the Finances card, under Not fully paid (Elise, 2026-12-03).
--
-- Ticked, Ops Completed does not ask for a payment (technicianPaid in
-- packages/shared/src/statusGates.ts). Ticked by the dispatchers and the
-- managers above them; every other role only reads it. A field a role could
-- not see stays hidden. Change it in Admin › Roles or per person with Adjust.
-- seed.ts declares the same field — KEEP IN STEP. role is not truncated by the
-- seed: the grants live here only.

INSERT INTO field_def (container_id, key, label, type, position, client_safe)
SELECT c.id, 'No Cost', 'No cost', 'checkbox',
       (SELECT COALESCE(max(position), 0) + 1 FROM field_def WHERE container_id = c.id),
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object(
                          'work_orders/fields/finances/fields.No Cost',
                          CASE WHEN code IN ('om_probation', 'om', 'senior_om', 'atl', 'tl', 'am', 'admin')
                               THEN '{"view": true, "edit": true}'::jsonb
                               ELSE '{"edit": false}'::jsonb END)
 WHERE code <> 'service';
