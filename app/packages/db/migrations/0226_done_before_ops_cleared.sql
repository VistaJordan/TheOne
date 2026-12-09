-- 0226 · Work orders in Done since before Ops Completed follow the new rules
-- too (Elise, 2026-12-09).
--
-- 0194 marked the work orders already in Done (`task.done_before_ops`): no
-- "Pending…" line, never moved by the automatic mover, billed from Done. The
-- mark went only with a status change somebody made by hand. Now every work
-- order in Done, BFI or Dispatcher Completed shows what Ops Completed still
-- needs, moves to Dispatcher Completed or Ops Completed by itself once it is
-- in, and is billed from Ops Completed like the rest.
--
-- The column and its trigger stay (nothing sets the mark again).

ALTER TABLE task DISABLE TRIGGER task_touch;
UPDATE task SET done_before_ops = false WHERE done_before_ops;
ALTER TABLE task ENABLE TRIGGER task_touch;
