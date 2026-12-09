-- 0228 · "No Charge" on the Finances card, under No cost (Elise, 2026-12-09).
--
-- Ticked, we do not charge the client: no status waits for a quote (the quote
-- steps of Quote Ready and Ops Completed pass, NO_CHARGE_KEY in
-- packages/shared/src/statusGates.ts), the quote-due reminders and Late Quote
-- leave the work order alone, and the Client Quote field reads "No Charge",
-- which the ClickUp sync carries to ClickUp's Client Quote.
--
-- Not charging the client is a manager's call: ATL, TL, AM and Admin tick it,
-- every other role only reads it (super admins always may). Change it in
-- Admin › Roles or per person with Adjust. seed.ts declares the same field —
-- KEEP IN STEP. role is not truncated by the seed: the grants live here only.

INSERT INTO field_def (container_id, key, label, type, position, client_safe)
SELECT c.id, 'No Charge', 'No charge', 'checkbox',
       (SELECT COALESCE(max(position), 0) + 1 FROM field_def WHERE container_id = c.id),
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object(
                          'work_orders/fields/finances/fields.No Charge',
                          CASE WHEN code IN ('atl', 'tl', 'am', 'admin')
                               THEN '{"view": true, "edit": true}'::jsonb
                               ELSE '{"edit": false}'::jsonb END)
 WHERE code <> 'service';
