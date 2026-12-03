-- 0203 · Put the requester back on open NTE requests (Elise, 2026-12-03).
--
-- An NTE request raised by a payment carries who asked, why, and the payment it
-- decides. A change of Cost made the rule rewrite the request and drop all
-- three (fixed in services/approvals.ts the same day). This restores them on
-- the requests still open whose payment is still waiting, from the audit row
-- that recorded the rewrite, with today's figures. Nothing else is touched.

INSERT INTO principal (kind, display_name, role, initials)
SELECT 'service', 'NTE request fix', 'service', 'NR'
 WHERE NOT EXISTS (SELECT 1 FROM principal WHERE kind = 'service' AND display_name = 'NTE request fix');

WITH lost AS (
  SELECT DISTINCT ON (a.id) a.id, a.task_id, a.title AS old_title, a.detail AS old_detail,
         l.before->'detail' AS kept
    FROM approval_task a
    JOIN activity_log l ON l.entity_type = 'task' AND l.entity_id = a.task_id::text
     AND l.action = 'approval_task_updated'
     AND l.before->>'approval_task_id' = a.id::text
     AND l.before->'detail'->>'payment_request_id' IS NOT NULL
   WHERE a.type = 'nte_override' AND a.status = 'open'
     AND a.detail->>'payment_request_id' IS NULL
     AND jsonb_typeof(a.detail->'cost') = 'number'
     AND jsonb_typeof(a.detail->'nte') = 'number'
   ORDER BY a.id, l.created_at DESC, l.id DESC
), figures AS (
  SELECT lost.*, pr.amount, COALESCE(v.name, pr.payee_name, 'the technician') AS payee,
         (old_detail->>'nte')::numeric AS nte,
         (old_detail->>'cost')::numeric + pr.amount
           + (SELECT COALESCE(sum(b.total), 0) FROM vendor_bill b
               WHERE b.task_id = lost.task_id AND b.status IN ('approved', 'paid')) AS projected
    FROM lost
    JOIN payment_request pr ON pr.id::text = lost.kept->>'payment_request_id'
     AND pr.deleted_at IS NULL AND pr.status IN ('requested', 'approved')
    LEFT JOIN vendor v ON v.id = pr.vendor_id
), fixed AS (
  UPDATE approval_task a
     SET title = 'Paying $' || to_char(f.amount, 'FM999,999,990.00') || ' to ' || f.payee
                 || ' would take Cost to $' || to_char(f.projected, 'FM999,999,990.00')
                 || ', over the client NTE $' || to_char(f.nte, 'FM999,999,990.00'),
         detail = f.kept || jsonb_build_object('cost', f.projected, 'nte', f.nte,
                    'over_by', f.projected - f.nte, 'covers', f.projected),
         updated_at = now()
    FROM figures f
   WHERE a.id = f.id
  RETURNING a.id, a.task_id, a.title, a.detail, f.old_title, f.old_detail
)
INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
SELECT (SELECT id FROM principal WHERE kind = 'service' AND display_name = 'NTE request fix' LIMIT 1),
       'task', task_id::text, 'approval_task_updated', 'approval_task.detail',
       jsonb_build_object('approval_task_id', id, 'type', 'nte_override', 'title', old_title, 'detail', old_detail),
       jsonb_build_object('approval_task_id', id, 'type', 'nte_override', 'title', title, 'detail', detail, 'via', 'migration')
  FROM fixed;
