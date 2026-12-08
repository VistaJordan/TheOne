// Elise, 2026-12-04 · a notification that asks for something is read once the
// thing is done, whoever did it: what stays unread is what is left to do.
//
// Run on the reader's own inbox and badge reads, for that person's rows only.
// `settled_at` marks a row as already asked, so marking it unread by hand
// afterwards sticks. Each kind says how its subject is found: the id in the
// dedupe key, the work order, or the number its title starts with. Never throws.

import { DONE_STATUS_NAME, QUOTE_DUE_STATUS_NAME, QUOTE_ON_ITS_WAY_STATUSES } from '@theone/shared';
import { query } from '../db.js';

/** kind → SQL that is true while the thing is STILL waiting (n = the notice). */
const STILL_WAITING: Record<string, string> = {
  // Dedupe key `<kind>:<approval task id>:<when>`.
  status_requested: `EXISTS (SELECT 1 FROM approval_task a WHERE a.id::text = split_part(n.dedupe_key, ':', 2) AND a.status = 'open')`,
  rate_change_requested: `EXISTS (SELECT 1 FROM approval_task a WHERE a.id::text = split_part(n.dedupe_key, ':', 2) AND a.status = 'open')`,
  // `reminder:<id>:<when>`, the id being any of the five things a manager decides.
  approval_reminder: `(EXISTS (SELECT 1 FROM approval_task a WHERE a.id::text = split_part(n.dedupe_key, ':', 2) AND a.status = 'open')
      OR EXISTS (SELECT 1 FROM quote q WHERE q.id::text = split_part(n.dedupe_key, ':', 2) AND q.status IN ('pending_correction', 'pending_approval'))
      OR EXISTS (SELECT 1 FROM payment_request p WHERE p.id::text = split_part(n.dedupe_key, ':', 2) AND p.status = 'requested' AND p.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM wo_nte_request r WHERE r.id::text = split_part(n.dedupe_key, ':', 2) AND r.status = 'open')
      OR EXISTS (SELECT 1 FROM purchase_request r WHERE r.id::text = split_part(n.dedupe_key, ':', 2) AND r.status = 'submitted'))`,
  nte_increase: `EXISTS (SELECT 1 FROM wo_nte_request r WHERE r.task_id = n.task_id AND r.status = 'open')`,
  // Owed until a quote is on its way.
  quote_due: `(NOT EXISTS (SELECT 1 FROM quote q WHERE q.task_id = n.task_id AND q.status = ANY($2::text[]))
      AND EXISTS (SELECT 1 FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = n.task_id AND s.name = ANY($4::text[])))`,
  purchasing: `(n.title NOT LIKE '% needs approval'
      OR EXISTS (SELECT 1 FROM purchase_request r WHERE r.pr_number = split_part(n.title, ' ', 1) AND r.status = 'submitted'))`,
  work_permit: `(n.title NOT LIKE '% needs approval'
      OR EXISTS (SELECT 1 FROM work_permit w WHERE w.permit_number = split_part(n.title, ' ', 1) AND w.status = 'requested'))`,
  credit_note: `EXISTS (SELECT 1 FROM vendor_credit_note c WHERE c.credit_number = split_part(n.title, ' ', 1) AND c.status = 'pending')`,
  asset_request: `EXISTS (SELECT 1 FROM asset_request r WHERE r.status = 'open' AND r.requested_by = n.actor_id)`,
  vendor_review: `EXISTS (SELECT 1 FROM vendor_task v WHERE v.status = 'OPEN' AND n.title = left('To review: ' || v.title, 300))`,
  vendor_task: `EXISTS (SELECT 1 FROM vendor_task v WHERE v.status = 'OPEN' AND n.title = left('New task: ' || v.title, 300))`,
  vendor_onboarding: `EXISTS (SELECT 1 FROM vendor_onboarding v WHERE v.status = 'submitted' AND n.link = '/vendors/' || v.vendor_id::text)`,
};

/** The kinds a person clears by doing what they ask. */
export const SETTLED_NOTICE_KINDS = Object.keys(STILL_WAITING);

const WAITING_SQL = `CASE n.kind ${Object.entries(STILL_WAITING).map(([k, sql]) => `WHEN '${k}' THEN ${sql}`).join('\n      ')} ELSE true END`;

export async function settleNotices(principalId: string): Promise<void> {
  try {
    await query(
      `UPDATE app_notice n SET read_at = now(), settled_at = now()
        WHERE n.principal_id = $1 AND n.read_at IS NULL AND n.settled_at IS NULL
          AND n.kind = ANY($3::text[])
          AND NOT (${WAITING_SQL})`,
      [principalId, [...QUOTE_ON_ITS_WAY_STATUSES], SETTLED_NOTICE_KINDS, [QUOTE_DUE_STATUS_NAME, DONE_STATUS_NAME]],
    );
    // A Pulse ping is done once its clock has been answered.
    await query(
      `UPDATE notification n SET read_at = now(), settled_at = now()
         FROM obligation o
        WHERE o.id = n.obligation_id AND o.status = 'resolved'
          AND n.principal_id = $1 AND n.read_at IS NULL AND n.settled_at IS NULL`,
      [principalId],
    );
  } catch (err) {
    console.error('[notices] could not settle notifications', err);
  }
}
