-- 0269 · 0268's back-fill set "last updated" on every quote it named (the
-- quote_touch trigger). Those rows carry 0268's own transaction time; each goes
-- back to the last thing done to the quote in the audit trail. A quote changed
-- since then is left alone.
ALTER TABLE quote DISABLE TRIGGER quote_touch;

UPDATE quote q
   SET updated_at = COALESCE(
         (SELECT max(a.created_at) FROM activity_log a
           WHERE a.entity_type = 'task' AND a.entity_id = q.task_id::text
             AND a.action LIKE 'quote\_%' AND a.created_at < q.updated_at),
         q.client_decided_at, q.sent_at, q.submitted_at, q.created_at)
 WHERE q.updated_at = (SELECT m.applied_at FROM _migrations m WHERE m.filename = '0268_quote_document_names.sql');

ALTER TABLE quote ENABLE TRIGGER quote_touch;
