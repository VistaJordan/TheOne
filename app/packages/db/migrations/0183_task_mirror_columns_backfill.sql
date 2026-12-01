-- 0183 · Promoted columns filled from the fields they mirror (Elise, 2026-12-01).
--
-- The CSV import wrote a file's "21. Comp" (and Client, Trade, City, State,
-- Client NTE, WO Description) into task.fields only, leaving the promoted
-- columns (woMirrors.ts) empty. The quote reads task.billing_entity, so an SFM
-- work order imported that way carried no tax (PPH-825-064), found no price
-- card and numbered its quote "Q-". The import now fills the columns itself;
-- this fills the ones already on file. Only an EMPTY column is filled, from a
-- non-blank field value; nothing that holds a value changes. A mirror sync,
-- not a change anyone made: no activity row, updated_at untouched.

UPDATE task
   SET billing_entity = btrim(fields->>'21. Comp')
 WHERE coalesce(btrim(billing_entity), '') = ''
   AND coalesce(btrim(fields->>'21. Comp'), '') <> '';

UPDATE task
   SET client = btrim(fields->>'Client')
 WHERE coalesce(btrim(client), '') = ''
   AND coalesce(btrim(fields->>'Client'), '') <> '';

UPDATE task
   SET trade = btrim(fields->>'Trade')
 WHERE coalesce(btrim(trade), '') = ''
   AND coalesce(btrim(fields->>'Trade'), '') <> '';

UPDATE task
   SET city = btrim(fields->>'City')
 WHERE coalesce(btrim(city), '') = ''
   AND coalesce(btrim(fields->>'City'), '') <> '';

UPDATE task
   SET state = btrim(fields->>'State')
 WHERE coalesce(btrim(state), '') = ''
   AND coalesce(btrim(fields->>'State'), '') <> '';

UPDATE task
   SET description = fields->>'35. WO Description'
 WHERE coalesce(btrim(description), '') = ''
   AND coalesce(btrim(fields->>'35. WO Description'), '') <> '';

UPDATE task
   SET nte = (btrim(fields->>'16. Client NTE 🔴'))::numeric
 WHERE nte IS NULL
   AND btrim(fields->>'16. Client NTE 🔴') ~ '^-?[0-9]{1,7}(\.[0-9]+)?$';
