// "Jordan changed your quote on WO-123" in Notifications (Elise, 2026-12-20).
//
// When someone who is not a dispatcher (a manager correcting the quote) saves
// a change to a quote a dispatcher made or submitted, that dispatcher is told.
// A dispatcher editing — their own quote or another dispatcher's — raises
// nothing. The builder autosaves, so the dedupe key holds it to one notice per
// manager per quote per half hour.
//
// Called by `updateQuote` after its commit, only when the snapshot changed.
// `notify` skips the editor and anyone disabled. Never throws.

import {
  QUOTE_DECIDED_NOTICE_KIND,
  QUOTE_EDITED_NOTICE_KIND,
  QUOTE_EDITED_NOTICE_WINDOW_MS,
  isDispatcherRole,
  quoteDecidedNoticeTitle,
  quoteEditedNoticeTitle,
} from '@theone/shared';
import { query } from '../db.js';
import { notify } from './notices.js';

export async function notifyQuoteEdited(
  quoteId: string,
  actor: { id: string; name?: string | null; role: string | null },
  now: number = Date.now(),
): Promise<void> {
  if (isDispatcherRole(actor.role)) return;
  try {
    const r = await query<{ wo_number: string; task_id: string; number: string | null; makers: { id: string; role: string | null }[] }>(
      `SELECT t.wo_number, t.id::text AS task_id, q.number,
              COALESCE((SELECT json_agg(json_build_object('id', p.id::text, 'role', p.role))
                          FROM principal p
                         WHERE p.id IN (q.created_by, q.submitted_by)), '[]'::json) AS makers
         FROM quote q JOIN task t ON t.id = q.task_id
        WHERE q.id = $1`,
      [quoteId],
    );
    const row = r.rows[0];
    if (!row) return;
    const to = row.makers.filter((m) => isDispatcherRole(m.role) && m.id !== actor.id).map((m) => m.id);
    if (to.length === 0) return;
    await notify(to, {
      kind: QUOTE_EDITED_NOTICE_KIND,
      title: quoteEditedNoticeTitle(row.wo_number, actor.name ?? null),
      body: row.number ? `Quote ${row.number} — open the Quote tab to see what changed.` : 'Open the Quote tab to see what changed.',
      link: `/work-orders/${encodeURIComponent(row.wo_number)}?tab=quotes`,
      actorId: actor.id,
      taskId: row.task_id,
      dedupeKey: `${QUOTE_EDITED_NOTICE_KIND}:${quoteId}:${actor.id}:${Math.floor(now / QUOTE_EDITED_NOTICE_WINDOW_MS)}`,
    });
  } catch (err) {
    console.error('[quoteEditNotices] could not raise the notice', (err as Error).message);
  }
}

/** The dispatchers who made or submitted the work order's quote. Read BEFORE
    a rejection, which clears `submitted_by`. Never throws (empty on error). */
export async function quoteDispatcherMakers(taskId: string): Promise<string[]> {
  try {
    const r = await query<{ id: string; role: string | null }>(
      `SELECT p.id::text AS id, p.role
         FROM quote q JOIN principal p ON p.id IN (q.created_by, q.submitted_by)
        WHERE q.task_id = $1`,
      [taskId],
    );
    return [...new Set(r.rows.filter((m) => isDispatcherRole(m.role)).map((m) => m.id))];
  } catch (err) {
    console.error('[quoteEditNotices] could not read the quote makers', (err as Error).message);
    return [];
  }
}

/**
 * "Jordan approved your quote on WO-123" / "Jordan rejected your quote on
 * WO-123" (Elise, 2026-12-20): Mark as correct and Send back to dispatcher
 * tell the dispatcher(s) who made or submitted the quote (`makers`, read
 * before the decision). The rejection's note is the body. Called after the
 * decision commits; `notify` skips the manager. Never throws.
 */
export async function notifyQuoteDecided(
  taskId: string,
  makers: string[],
  decision: 'approved' | 'rejected',
  note: string | null,
  actor: { id: string; name?: string | null },
): Promise<void> {
  if (makers.length === 0) return;
  try {
    const r = await query<{ wo_number: string; number: string | null }>(
      `SELECT t.wo_number, q.number FROM task t LEFT JOIN quote q ON q.task_id = t.id WHERE t.id = $1`,
      [taskId],
    );
    const row = r.rows[0];
    if (!row) return;
    const body = [row.number ? `Quote ${row.number}` : null, note?.trim() || null].filter(Boolean).join(' — ') || null;
    await notify(makers, {
      kind: QUOTE_DECIDED_NOTICE_KIND,
      title: quoteDecidedNoticeTitle(row.wo_number, decision, actor.name ?? null),
      body,
      link: `/work-orders/${encodeURIComponent(row.wo_number)}?tab=quotes`,
      actorId: actor.id,
      taskId,
    });
  } catch (err) {
    console.error('[quoteEditNotices] could not raise the decision notice', (err as Error).message);
  }
}
