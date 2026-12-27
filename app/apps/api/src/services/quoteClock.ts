// The quote clock (Elise, 2026-12-27) — ONE clock for the Quote Due Date, the
// "Quote due" notices, the automatic Late Quote and the Pulse's quote_owed.
//
// It starts only at a check-out marked Quote, and only the LATEST check-out
// counts: a later Return, Completed or Parts check-out ends it. A status
// change (Waiting for Quote by hand, a quote sent back or declined, Done)
// never starts it. It stops for good once the quote was submitted, approved
// or sent since that visit's check-in (a dispatcher may submit it while still
// on site); the next clock is the next check-out marked Quote. Due =
// check-out + QUOTE_DUE_HOURS working hours, weekends and holidays skipped.

import {
  PHASE_BY_STATUS_NAME,
  QUOTE_CLOCK_STOP_ACTIONS,
  QUOTE_DUE_HOURS,
  QUOTE_DUE_KEY,
  QUOTE_ON_ITS_WAY_STATUSES,
  isQuoteOwed,
} from '@theone/shared';
import { withTransaction } from '../db.js';
import { addWorkingHours } from '../lib/businessDays.js';
import { holidayDays } from './holidays.js';
import { changed, logTaskChanges } from './woAudit.js';

const list = (xs: readonly string[]) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(', ');

/** The statuses in which a quote is still owed, as a SQL list. */
export const QUOTE_OWED_STATUS_SQL = list(
  Object.keys(PHASE_BY_STATUS_NAME).filter((n) => isQuoteOwed(n, PHASE_BY_STATUS_NAME[n])),
);

/** When the running clock of a work order started (timestamptz), NULL when
    none runs. `taskId` is a SQL expression of a task's uuid. */
export function quoteClockStartSql(taskId: string): string {
  return `(SELECT qc.checked_out_at
     FROM (SELECT v.checked_in_at, v.checked_out_at, v.checkout_outcome
             FROM wo_visit v
            WHERE v.task_id = ${taskId} AND v.status = 'checked_out' AND v.checked_out_at IS NOT NULL
            ORDER BY v.checked_out_at DESC, v.seq DESC
            LIMIT 1) qc
    WHERE qc.checkout_outcome = 'quote'
      AND NOT EXISTS (SELECT 1 FROM quote q WHERE q.task_id = ${taskId} AND q.status IN (${list(QUOTE_ON_ITS_WAY_STATUSES)}))
      AND NOT EXISTS (SELECT 1 FROM activity_log qa
                       WHERE qa.entity_type = 'task' AND qa.entity_id = (${taskId})::text
                         AND qa.action IN (${list(QUOTE_CLOCK_STOP_ACTIONS)})
                         AND qa.created_at >= COALESCE(qc.checked_in_at, qc.checked_out_at)))`;
}

type Q = { query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> };

/** The Quote Due Date the visits and the quote imply, or null. */
export async function quoteDueFor(q: Q, taskId: string): Promise<string | null> {
  const res = await q.query<{ start: Date | null }>(`SELECT ${quoteClockStartSql('$1::uuid')} AS start`, [taskId]);
  const start = res.rows[0]?.start;
  if (!start) return null;
  const due = addWorkingHours(new Date(start), QUOTE_DUE_HOURS, await holidayDays(q));
  // Same shape as the check-out stamps: ISO to the second, UTC.
  return due.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Rewrites the Quote Due Date when it no longer says what the clock says
    (the quote was just submitted). Returns true when it changed. */
export async function refreshQuoteDue(taskId: string, actorId: string, via: 'quote_clock' | 'migration' = 'quote_clock'): Promise<boolean> {
  return withTransaction(async (tx) => {
    const t = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!t.rows[0]) return false;
    const fields = { ...(t.rows[0].fields ?? {}) };
    const before = fields[QUOTE_DUE_KEY] ?? null;
    const after = await quoteDueFor(tx as Q, taskId);
    if (!changed(before, after)) return false;
    if (after === null) delete fields[QUOTE_DUE_KEY];
    else fields[QUOTE_DUE_KEY] = after;
    await tx.query(`UPDATE task SET fields = $1::jsonb${via === 'migration' ? '' : ', updated_at = now()'} WHERE id = $2`, [JSON.stringify(fields), taskId]);
    await logTaskChanges(tx, actorId, taskId, [{ field: `fields.${QUOTE_DUE_KEY}`, before, after }], via);
    return true;
  });
}
