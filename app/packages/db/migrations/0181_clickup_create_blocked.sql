-- 0181 · ClickUp sync, rule 3 (Elise, 2026-12-01): no duplicates, ever.
-- clickup_link.create_blocked holds why OBI will not create a ClickUp task for
-- a work order (NULL = it may): ClickUp already has a task under its number
-- that another work order is linked to, or its task was deleted in ClickUp.
-- Only Retry on the ClickUp panel clears it; a switch-on's baseline does not.
--
-- The 86 tasks OBI made on launch day (2026-11-30) that doubled an existing
-- task were deleted in ClickUp the same day. They leave OBI's copy of the
-- space, and any link still pointing at one is blocked, so nothing brings
-- them back. (No such row on a database that never ran that day: a no-op.)

ALTER TABLE clickup_link ADD COLUMN create_blocked text;

DELETE FROM clickup_recent_task WHERE cu_task_id = ANY (ARRAY[
    '17tvd0th6f4', '17tvd0th6f5', '17tvd0th6f6', '17tvd0th6f7', '17tvd0th6f8', '17tvd0th6fa', '17tvd0th6fb', '17tvd0th6fc',
    '17tvd0th6fd', '17tvd0th6fe', '17tvd0th6ff', '17tvd0th6fg', '17tvd0th6fh', '17tvd0th6fj', '17tvd0th6fm', '17tvd0th6fn',
    '17tvd0th6fp', '17tvd0th6fq', '17tvd0th6fr', '17tvd0th6fu', '17tvd0th6fv', '17tvd0th6gc', '17tvd0th6gd', '17tvd0th6ge',
    '17tvd0th6gf', '17tvd0th6gg', '17tvd0th6h4', '17tvd0th6h5', '17tvd0th6h6', '17tvd0th6h8', '17tvd0th6h9', '17tvd0th6ha',
    '17tvd0th6hb', '17tvd0th6hc', '17tvd0th6hd', '17tvd0th6he', '17tvd0th6hf', '17tvd0th6hg', '17tvd0th6hh', '17tvd0th6hj',
    '17tvd0th6hk', '17tvd0th6hm', '17tvd0th6jy', '17tvd0th6jz', '17tvd0th6k0', '17tvd0th6k1', '17tvd0th6k2', '17tvd0th6k3',
    '17tvd0th6k4', '17tvd0th6k7', '17tvd0th6k8', '17tvd0th6k9', '17tvd0th6kd', '17tvd0th6kf', '17tvd0th6mm', '17tvd0th6mx',
    '17tvd0th6my', '17tvd0th6mz', '17tvd0th6n0', '17tvd0th6n1', '17tvd0th6n2', '17tvd0th6n8', '17tvd0th6nc', '17tvd0th6nd',
    '17tvd0th6ne', '17tvd0th6nf', '17tvd0th6nm', '17tvd0th6nq', '17tvd0th6nt', '17tvd0th6qz', '17tvd0th6r8', '17tvd0th6ra',
    '17tvd0th6rb', '17tvd0th6uy', '17tvd0th6v2', '17tvd0th6vn', '17tvd0th6vp', '17tvd0th6wk', '17tvd0th6wm', '17tvd0th6wp',
    '17tvd0th6x7', '17tvd0th6x8', '17tvd0th6xg', '17tvd0th71e', '17tvd0th71f', '17tvd0th6v0'
  ]);

UPDATE clickup_link
   SET create_blocked = 'The ClickUp task OBI made for it on launch day was a duplicate and was deleted. OBI does not create it again (Retry creates it).',
       clickup_task_id = NULL, clickup_url = NULL, clickup_custom_id = NULL, pushed = '{}'::jsonb, dirty = false,
       last_error = NULL, attempts = 0, next_try_at = NULL
 WHERE clickup_task_id = ANY (ARRAY[
    '17tvd0th6f4', '17tvd0th6f5', '17tvd0th6f6', '17tvd0th6f7', '17tvd0th6f8', '17tvd0th6fa', '17tvd0th6fb', '17tvd0th6fc',
    '17tvd0th6fd', '17tvd0th6fe', '17tvd0th6ff', '17tvd0th6fg', '17tvd0th6fh', '17tvd0th6fj', '17tvd0th6fm', '17tvd0th6fn',
    '17tvd0th6fp', '17tvd0th6fq', '17tvd0th6fr', '17tvd0th6fu', '17tvd0th6fv', '17tvd0th6gc', '17tvd0th6gd', '17tvd0th6ge',
    '17tvd0th6gf', '17tvd0th6gg', '17tvd0th6h4', '17tvd0th6h5', '17tvd0th6h6', '17tvd0th6h8', '17tvd0th6h9', '17tvd0th6ha',
    '17tvd0th6hb', '17tvd0th6hc', '17tvd0th6hd', '17tvd0th6he', '17tvd0th6hf', '17tvd0th6hg', '17tvd0th6hh', '17tvd0th6hj',
    '17tvd0th6hk', '17tvd0th6hm', '17tvd0th6jy', '17tvd0th6jz', '17tvd0th6k0', '17tvd0th6k1', '17tvd0th6k2', '17tvd0th6k3',
    '17tvd0th6k4', '17tvd0th6k7', '17tvd0th6k8', '17tvd0th6k9', '17tvd0th6kd', '17tvd0th6kf', '17tvd0th6mm', '17tvd0th6mx',
    '17tvd0th6my', '17tvd0th6mz', '17tvd0th6n0', '17tvd0th6n1', '17tvd0th6n2', '17tvd0th6n8', '17tvd0th6nc', '17tvd0th6nd',
    '17tvd0th6ne', '17tvd0th6nf', '17tvd0th6nm', '17tvd0th6nq', '17tvd0th6nt', '17tvd0th6qz', '17tvd0th6r8', '17tvd0th6ra',
    '17tvd0th6rb', '17tvd0th6uy', '17tvd0th6v2', '17tvd0th6vn', '17tvd0th6vp', '17tvd0th6wk', '17tvd0th6wm', '17tvd0th6wp',
    '17tvd0th6x7', '17tvd0th6x8', '17tvd0th6xg', '17tvd0th71e', '17tvd0th71f', '17tvd0th6v0'
  ]);
