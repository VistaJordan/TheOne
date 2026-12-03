// A work order in Done moves to Ops Completed by itself once everything Ops
// Completed asks for is in place (Elise, 2026-12-03). The list is opsPendingFor,
// the one the header's "Pending" line shows, so nothing pending = it moves; the
// ClickUp sync then turns the task's flag grey. Asked when a quote is corrected
// or approved and when a work order lands in Done, and every minute for the
// rest (photos, sign-off, payments).
//
// Left alone: work orders in Done since before Ops Completed existed, and one
// somebody moved back from Ops Completed to Done.

import { DONE_STATUS_NAME, OPS_COMPLETED_STATUS_NAME } from '@theone/shared';
import { query } from '../db.js';
import { serviceActorId } from './serviceActors.js';
import { opsPendingFor } from './statusGates.js';

export const OPS_AUTO_ACTOR_NAME = 'Ops completed';

/** One work order, or every candidate. Never throws; answers how many moved. */
export async function autoOpsCompleted(taskId?: string): Promise<number> {
  let moved = 0;
  try {
    const rows = await query<{ id: string; target: string }>(
      `SELECT t.id::text AS id, o.id::text AS target
         FROM task t
         JOIN status s ON s.id = t.status_id AND s.name = $1
         JOIN status o ON o.name = $2
        WHERE t.deleted_at IS NULL AND NOT t.done_before_ops
          AND ($3::uuid IS NULL OR t.id = $3::uuid)
          -- Cheap reasons it cannot be ready yet, so the list stays short.
          AND EXISTS (SELECT 1 FROM attachment a
                       WHERE a.task_id = t.id AND a.kind = 'signoff' AND a.review_status = 'approved')
          AND (NOT EXISTS (SELECT 1 FROM quote q WHERE q.task_id = t.id)
               OR EXISTS (SELECT 1 FROM quote q WHERE q.task_id = t.id
                           AND q.status IN ('approved', 'sent', 'client_approved', 'client_declined')))
          AND COALESCE((SELECT a.before ->> 'status_name' FROM activity_log a
                         WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                           AND a.action = 'status_changed'
                         ORDER BY a.id DESC LIMIT 1), '') <> $2
        ORDER BY t.updated_at DESC
        LIMIT 500`,
      [DONE_STATUS_NAME, OPS_COMPLETED_STATUS_NAME, taskId ?? null],
    );
    for (const r of rows.rows) {
      try {
        if ((await opsPendingFor({ query }, r.id)).missing.length > 0) continue;
        const { changeStatus } = await import('./workOrders.js');
        await changeStatus(r.id, r.target, await serviceActorId(OPS_AUTO_ACTOR_NAME, 'OC'), undefined, 'ops_auto');
        moved += 1;
      } catch (e) {
        console.error('[ops-auto] could not move', r.id, e instanceof Error ? e.message : e);
      }
    }
  } catch (e) {
    console.error('[ops-auto] failed', e instanceof Error ? e.message : e);
  }
  return moved;
}
