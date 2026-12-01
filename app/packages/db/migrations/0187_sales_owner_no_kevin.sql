-- 0187 · Elise, 2026-12-01. Kevin is no longer a salesperson: he is taken off
-- the Sales Owner dropdown (the list Add work order and the Clients Sales
-- column read), and off the account teams that named him as their Sales,
-- so saving such a team does not put him back on the list
-- (services/clientTeams.ts `addSalesperson`). Work orders that already hold
-- "Kevin" keep it: stored values are never rewritten.
--
-- seed.ts carries the same list (SALES_OWNER_DEFAULT_OPTIONS in
-- packages/shared/src/clientTeams.ts) — KEEP IN STEP.

UPDATE field_def f
   SET type_config = jsonb_set(
         COALESCE(f.type_config, '{}'::jsonb),
         '{options}',
         COALESCE((
           SELECT jsonb_agg(o ORDER BY i)
             FROM jsonb_array_elements(COALESCE(f.type_config -> 'options', '[]'::jsonb)) WITH ORDINALITY AS e(o, i)
            WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) <> 'kevin'
         ), '[]'::jsonb)
       )
 WHERE f.key = 'Sales Owner'
   AND f.type = 'dropdown';

UPDATE client_team
   SET sales = NULL, updated_at = now()
 WHERE lower(btrim(COALESCE(sales, ''))) = 'kevin';
