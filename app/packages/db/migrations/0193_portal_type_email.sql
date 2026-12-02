-- 0193 · Client Portal Type offers Email, and follows the client record
-- (Elise, 2026-12-02).
--
-- Lids's record says Portal type = Email (Clients › Edit), yet a new Lids work
-- order kept Client Portal Type empty: the field filled only from the client's
-- check-in row (0113), and the dropdown had no "Email". From today the client
-- record's Portal type is asked first (`pickClientPortalType` in
-- packages/shared/src/clientCico.ts), then the check-in row, wherever the field
-- fills itself: Add work order, create, email intake, and an edit that changes
-- the Client or the Comp. This appends "Email" to the dropdown when missing; an
-- admin's own additions stay. Work orders on file are not back-filled.
--
-- seed.ts carries the same list — KEEP IN STEP.

UPDATE field_def f
   SET type_config = jsonb_set(
         COALESCE(f.type_config, '{}'::jsonb),
         '{options}',
         COALESCE(f.type_config -> 'options', '[]'::jsonb) || to_jsonb('Email'::text)
       )
 WHERE f.key = 'Client Portal Type'
   AND f.type = 'dropdown'
   AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(COALESCE(f.type_config -> 'options', '[]'::jsonb)) o
          WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) = 'email'
       );
