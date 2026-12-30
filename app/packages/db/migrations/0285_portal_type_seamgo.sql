-- 0285 · Client Portal Type offers SeamGo (Elise, 2026-12-30), so Portland
-- Leather and Riser Fitness, whose Portal is SeamGo, fill it on their work
-- orders. Appended when missing; an admin's own additions stay. Work orders on
-- file are not back-filled.
--
-- seed.ts carries the same list — KEEP IN STEP.

UPDATE field_def f
   SET type_config = jsonb_set(
         COALESCE(f.type_config, '{}'::jsonb),
         '{options}',
         COALESCE(f.type_config -> 'options', '[]'::jsonb) || to_jsonb('SeamGo'::text)
       )
 WHERE f.key = 'Client Portal Type'
   AND f.type = 'dropdown'
   AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(COALESCE(f.type_config -> 'options', '[]'::jsonb)) o
          WHERE lower(btrim(CASE WHEN jsonb_typeof(o) = 'string' THEN o #>> '{}' ELSE o ->> 'name' END)) = 'seamgo'
       );
