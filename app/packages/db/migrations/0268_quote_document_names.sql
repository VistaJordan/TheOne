-- 0268 · what a quote is called when the client gets it (Elise, 2026-12-27):
-- "Proposal 1" or "Onsite Increase 1", the number going up each time one is
-- sent, the two counted apart per work order. The rules are in
-- packages/shared/src/quoteDocument.ts.
--   doc_kind        kept from the submit, so an increase stays one after the
--                   technician checks out. NULL = never submitted.
--   doc_number      the number of the send the quote stands on; NULL while the
--                   quote is not sent (it then shows the next one).
--   proposals_sent, increases_sent   the sends so far.
ALTER TABLE quote
  ADD COLUMN IF NOT EXISTS doc_kind text
    CONSTRAINT quote_doc_kind_check CHECK (doc_kind IN ('proposal', 'increase')),
  ADD COLUMN IF NOT EXISTS doc_number integer,
  ADD COLUMN IF NOT EXISTS proposals_sent integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS increases_sent integer NOT NULL DEFAULT 0;

-- Back-fill from the sends in the audit trail. A send was an increase when a
-- technician was on site then, or at the submit before it (increases on site
-- exist since 2026-12-03).
CREATE TEMP TABLE quote_doc_step ON COMMIT DROP AS
SELECT q.id AS quote_id, a.id AS log_id, a.action,
       (a.created_at >= '2026-12-03'
        AND EXISTS (SELECT 1 FROM wo_visit v
                     WHERE v.task_id = q.task_id
                       AND v.checked_in_at <= a.created_at
                       AND (v.checked_out_at IS NULL OR v.checked_out_at > a.created_at))) AS on_site
  FROM quote q
  JOIN activity_log a ON a.entity_type = 'task' AND a.entity_id = q.task_id::text
 WHERE a.action IN ('quote_submitted', 'quote_submitted_for_correction', 'quote_approved', 'quote_sent');

CREATE TEMP TABLE quote_doc_kind ON COMMIT DROP AS
SELECT s.quote_id, s.log_id, s.action,
       CASE WHEN EXISTS (
              SELECT 1 FROM quote_doc_step p
               WHERE p.quote_id = s.quote_id AND p.log_id <= s.log_id AND p.on_site
                 AND p.log_id >= COALESCE((SELECT max(x.log_id) FROM quote_doc_step x
                                            WHERE x.quote_id = s.quote_id AND x.log_id <= s.log_id
                                              AND x.action IN ('quote_submitted', 'quote_submitted_for_correction')), s.log_id))
            THEN 'increase' ELSE 'proposal' END AS kind
  FROM quote_doc_step s;

UPDATE quote q
   SET proposals_sent = c.proposals, increases_sent = c.increases
  FROM (SELECT quote_id,
               count(*) FILTER (WHERE kind = 'proposal')::int AS proposals,
               count(*) FILTER (WHERE kind = 'increase')::int AS increases
          FROM quote_doc_kind WHERE action = 'quote_sent' GROUP BY quote_id) c
 WHERE c.quote_id = q.id;

-- The kind a quote past its draft stands on: its last step's.
UPDATE quote q
   SET doc_kind = COALESCE(
         CASE WHEN q.correction_path = 'ios' THEN 'increase'
              WHEN q.correction_path = 'unte' THEN 'proposal' END,
         (SELECT k.kind FROM quote_doc_kind k WHERE k.quote_id = q.id ORDER BY k.log_id DESC LIMIT 1),
         'proposal')
 WHERE q.status <> 'draft';

-- A quote with the client, or decided by them, stands on its last send.
UPDATE quote q
   SET doc_kind = COALESCE((SELECT k.kind FROM quote_doc_kind k
                             WHERE k.quote_id = q.id AND k.action = 'quote_sent'
                             ORDER BY k.log_id DESC LIMIT 1), q.doc_kind)
 WHERE q.status IN ('sent', 'client_approved', 'client_declined');

-- Sent with no row in the audit trail (loaded data): its first.
UPDATE quote SET proposals_sent = 1
 WHERE status IN ('sent', 'client_approved', 'client_declined') AND doc_kind = 'proposal' AND proposals_sent = 0;
UPDATE quote SET increases_sent = 1
 WHERE status IN ('sent', 'client_approved', 'client_declined') AND doc_kind = 'increase' AND increases_sent = 0;

UPDATE quote
   SET doc_number = CASE WHEN doc_kind = 'increase' THEN increases_sent ELSE proposals_sent END
 WHERE status IN ('sent', 'client_approved', 'client_declined');
