-- 0247 · Fexa and Woven join the portals (Elise, 2026-12-20).
--
-- Client Portal Type (the work-order dropdown) gains "Fexa" and "Woven" when
-- missing; an admin's own additions stay. The client record's Portal type
-- (CLIENT_PORTAL_TYPES in packages/shared/src/portfolio.ts) and the check-in
-- portal suggestions are code and carry the same two names.
--
-- seed.ts carries the same list — KEEP IN STEP.

UPDATE field_def f
   SET type_config = jsonb_set(
         COALESCE(f.type_config, '{}'::jsonb),
         '{options}',
         COALESCE(f.type_config -> 'options', '[]'::jsonb) || to_jsonb('Fexa'::text)
       )
 WHERE f.key = 'Client Portal Type'
   AND f.type = 'dropdown'
   AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(COALESCE(f.type_config -> 'options', '[]'::jsonb)) o
          WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) = 'fexa'
       );

UPDATE field_def f
   SET type_config = jsonb_set(
         COALESCE(f.type_config, '{}'::jsonb),
         '{options}',
         COALESCE(f.type_config -> 'options', '[]'::jsonb) || to_jsonb('Woven'::text)
       )
 WHERE f.key = 'Client Portal Type'
   AND f.type = 'dropdown'
   AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(COALESCE(f.type_config -> 'options', '[]'::jsonb)) o
          WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) = 'woven'
       );
