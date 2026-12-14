-- 0236 · Elise, 2026-12-14. "Tags" on the Parts tab: ClickUp's task tags
-- (sourcing parts, tech will order, vendor ordered…), several at once, stored
-- as the tag names joined by ", " (PARTS_TAGS_KEY / PARTS_TAG_OPTIONS in
-- packages/shared/src/partsTags.ts; the API refuses a name that is not one of
-- them). Overview section for permissions, beside Parts Required. The ClickUp
-- sync sends it to the task's own tags (target `tags`): a tag picked in OBI is
-- added, one unpicked is removed. Not client-safe. seed.ts declares the same
-- row — KEEP IN STEP.
INSERT INTO field_def (container_id, key, label, type, position, client_safe)
SELECT c.id,
       'Tags',
       'Tags',
       'short_text',
       (SELECT COALESCE(max(position), 0) + 1 FROM field_def WHERE container_id = c.id),
       false
  FROM container c
 WHERE c.kind = 'space'
ON CONFLICT (container_id, key) DO NOTHING;
