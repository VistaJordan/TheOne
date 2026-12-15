-- 0242 · ClickUp is told when a work order has no cost (Elise, 2026-12-15).
--
-- Ticking No cost queues the comment "There is no cost on this work order" in
-- clickup_comment (0166), which so far only held parts requests.

ALTER TABLE clickup_comment DROP CONSTRAINT IF EXISTS clickup_comment_kind_check;
ALTER TABLE clickup_comment ADD CONSTRAINT clickup_comment_kind_check
  CHECK (kind IN ('pop_request', 'no_cost'));
