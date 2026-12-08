-- 0213 · BFI and Dispatcher Completed, between Done and Ops Completed
-- (Elise, 2026-12-07).
--
-- BFI: the client declined the quote and pays for the incurred work only. The
-- quote goes back to the dispatcher (proposed options off), and Ops Completed
-- from here asks for no payment and no after photo.
-- Dispatcher Completed: everything Ops Completed asks for is in, and the quote
-- is submitted for correction: the manager is the one holding the job now.
-- Both move by themselves (opsAuto.ts); a manager may also pick them, a
-- dispatcher may not request them ("Managers only").
--
-- The client's decline gains a third kind, "Send as quote".
-- seed.ts carries the same statuses and positions — KEEP IN STEP.

INSERT INTO status (status_set_id, name, status_group, color, position, is_archive, request_hidden)
SELECT s.status_set_id, v.name, s.status_group, v.color, v.pos, false, true
  FROM status s
 CROSS JOIN (VALUES ('BFI', '#c98a1b', 16), ('Dispatcher Completed', '#3f7fbf', 17)) AS v(name, color, pos)
 WHERE s.name = 'Done'
ON CONFLICT (status_set_id, name) DO NOTHING;

UPDATE status s
   SET position = v.pos
  FROM (VALUES
    ('Done',                  15),
    ('BFI',                   16),
    ('Dispatcher Completed',  17),
    ('Ops Completed',         18),
    ('Ready to Invoice',      19),
    ('Invoiced',              20),
    ('Invoiced Not Paid',     21),
    ('Cancelled / Postponed', 22),
    ('Cancelled',             23)
  ) AS v(name, pos)
 WHERE s.name = v.name;

ALTER TABLE quote DROP CONSTRAINT IF EXISTS quote_client_decline_kind_check;
ALTER TABLE quote ADD CONSTRAINT quote_client_decline_kind_check
  CHECK (client_decline_kind IS NULL OR client_decline_kind IN ('bfi', 'sent_as_quote', 'challenged'));
