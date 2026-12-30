// The flag emptied in ClickUp (Elise, 2026-12-30).
//
// OBI turns a task's flag grey when its work order reaches Ops Completed. A
// person taking the flag off means the job is not finished: while
// "ClickUp → OBI" is on, OBI puts the work order On hold, with a note naming
// who took it off, and the hold takes it back to Done (or BFI) as it does for
// a manager (opsAuto.ts). Taken off hold in OBI, a ready job moves on to Ops
// Completed again and its flag turns grey again.
//
// Only an EMPTY flag counts: grey to blue, yellow or red changes nothing here.
// Only in Ops Completed: elsewhere the flag is ClickUp's own business.
// Nothing is written on ClickUp.

import { ON_HOLD_KEY, ON_HOLD_NOTE_KEY, clickUpFlagRemovedNote, flagTicked, isOpsCompletedStatus, type ClickUpFlagRemoved } from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';

export interface FlagRemovedResult {
  outcome: 'flag_removed' | 'ignored';
  detail: string | null;
}

const NOTHING: FlagRemovedResult = { outcome: 'ignored', detail: null };

async function statusOf(taskId: string): Promise<string | null> {
  const r = await query<{ name: string }>(
    `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [taskId],
  );
  return r.rows[0]?.name ?? null;
}

/** `flagNow` reads the flag ClickUp shows now (null = empty): asked only for a
    work order in Ops Completed, since every flag change of the space comes here. */
export async function takeFlagRemoved(
  taskId: string,
  removed: ClickUpFlagRemoved,
  flagNow: () => Promise<string | null>,
  actorId: string,
): Promise<FlagRemovedResult> {
  if (!isOpsCompletedStatus(await statusOf(taskId))) return NOTHING;
  if ((await flagNow()) !== null) return { outcome: 'ignored', detail: 'The flag has been set again since' };

  const changes = await withTransaction(async (tx) => {
    const t = await tx.query<{ fields: Record<string, unknown> | null; status_name: string; entered_at: Date | null }>(
      `SELECT t.fields, s.name AS status_name,
              (SELECT a.created_at FROM activity_log a
                WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'status_changed'
                ORDER BY a.id DESC LIMIT 1) AS entered_at
         FROM task t JOIN status s ON s.id = t.status_id
        WHERE t.id = $1 AND t.deleted_at IS NULL FOR NO KEY UPDATE OF t`,
      [taskId],
    );
    const row = t.rows[0];
    if (!row || !isOpsCompletedStatus(row.status_name)) return [] as TaskChange[];
    // Taken off before the job got here: news about an earlier round.
    if (row.entered_at && removed.at.getTime() < row.entered_at.getTime()) return [] as TaskChange[];
    const fields = row.fields ?? {};
    if (flagTicked(fields[ON_HOLD_KEY])) return [] as TaskChange[];
    const note = clickUpFlagRemovedNote(removed);
    const ch: TaskChange[] = [
      { field: `fields.${ON_HOLD_KEY}`, before: fields[ON_HOLD_KEY] ?? null, after: true },
      { field: `fields.${ON_HOLD_NOTE_KEY}`, before: fields[ON_HOLD_NOTE_KEY] ?? null, after: note },
    ];
    await tx.query(`UPDATE task SET fields = $1::jsonb, updated_at = now() WHERE id = $2`, [
      JSON.stringify({ ...fields, [ON_HOLD_KEY]: true, [ON_HOLD_NOTE_KEY]: note }),
      taskId,
    ]);
    await logTaskChanges(tx, actorId, taskId, ch, 'clickup');
    // The grey is gone from the task: the sync turns it grey again the next
    // time the job reaches Ops Completed.
    await tx.query(`UPDATE clickup_link SET pushed = pushed - '__flag' WHERE task_id = $1 AND pushed IS NOT NULL`, [taskId]);
    return ch;
  });
  if (changes.length === 0) return NOTHING;

  // The hold takes the job back to Done or BFI (dispatchAutomations asks
  // opsAuto; the minute cron would too).
  const { dispatchAutomations } = await import('./automations.js');
  await dispatchAutomations({ taskId, kind: 'changed', changes }).catch((e: unknown) => console.warn('[clickup flag] automations:', e));
  const now = await statusOf(taskId);
  return { outcome: 'flag_removed', detail: `${removed.by ?? 'Someone'} removed the flag · now ${now ?? 'unknown'}, on hold` };
}
