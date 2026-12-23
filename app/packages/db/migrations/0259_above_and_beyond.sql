-- 0259 · Above and Beyond (Elise, 2026-12-23).
--
-- What we pulled off on a difficult work order, in the team's own words: one
-- long text, never required, on a card of its own on Overview. Anyone who can
-- open the work order fills it in (QC and the dispatchers mostly), so every
-- role gets view + edit on the field's own path, and the key is in
-- VIEW_LEVEL_FIELD_KEYS (shared managerFlags.ts): a save of only this field
-- needs `work_orders` view, which is all that QC and AR hold.
-- Internal: never client-safe until someone ticks it in Admin > Custom fields.
--
-- seed.ts carries the same row; role is not truncated by the seed, so the
-- grants live here only. KEEP IN STEP.

INSERT INTO field_def (container_id, key, label, type, type_config, position, client_safe)
SELECT c.id, 'Above and Beyond', 'Above and Beyond', 'long_text'::field_type, '{}'::jsonb,
       (SELECT COALESCE(max(position), 0) FROM field_def WHERE container_id = c.id) + 1,
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;

UPDATE field_def SET client_safe = false WHERE key = 'Above and Beyond';

UPDATE role
   SET permissions = COALESCE(permissions, '{}'::jsonb)
                     || jsonb_build_object(
                          'work_orders/fields/overview/fields.Above and Beyond',
                          COALESCE(permissions -> 'work_orders/fields/overview/fields.Above and Beyond', '{}'::jsonb)
                            || '{"view": true, "edit": true}'::jsonb)
 WHERE code <> 'service';
