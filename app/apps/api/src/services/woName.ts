// The pencil beside the work order's name (Elise, 2026-12-15): the Client WO #
// (`task.ext_name`). The ClickUp sync reads the audit row and renames the task.

import {
  WO_NAME_FORBIDDEN_CODE,
  WO_NAME_FORBIDDEN_SENTENCE,
  WO_NAME_TAKEN_CODE,
  cleanWoName,
  mayEditWoName,
  woNameProblem,
} from '@theone/shared';
import { withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import type { ActingPrincipal } from './activity.js';
import { dispatchAutomations } from './automations.js';
import { changed, logTaskChanges, type TaskChange } from './woAudit.js';
import { getWorkOrderDetail } from './workOrders.js';

/** `taskId` is already resolved, so inside the actor's scope. */
export async function renameWorkOrder(taskId: string, raw: string, actor: ActingPrincipal) {
  if (!mayEditWoName(actor.role, actor.isSuperAdmin)) {
    throw new ApiError('FORBIDDEN', WO_NAME_FORBIDDEN_SENTENCE, { code: WO_NAME_FORBIDDEN_CODE });
  }
  const problem = woNameProblem(raw);
  if (problem) throw new ApiError('BAD_REQUEST', problem, { code: 'VALIDATION', field: 'ext_name' });
  const name = cleanWoName(raw);

  const log: TaskChange[] = [];
  await withTransaction(async (tx) => {
    const cur = await tx.query<{ ext_name: string | null }>(
      `SELECT ext_name FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!cur.rows[0]) throw new ApiError('NOT_FOUND', 'Work order not found');
    const before = cur.rows[0].ext_name;
    if (!changed(before, name)) return;
    // Ecotrak and ClickUp find a work order by this number, so two live work
    // orders never share one.
    const other = await tx.query<{ wo_number: string }>(
      `SELECT wo_number FROM task
        WHERE id <> $1 AND deleted_at IS NULL
          AND (lower(btrim(ext_name)) = lower($2) OR lower(btrim(wo_number)) = lower($2))
        LIMIT 1`,
      [taskId, name],
    );
    if (other.rows[0]) {
      throw new ApiError('CONFLICT', `${name} is already on another work order (${other.rows[0].wo_number})`, {
        code: WO_NAME_TAKEN_CODE,
        wo_number: other.rows[0].wo_number,
      });
    }
    await tx.query(`UPDATE task SET ext_name = $2, updated_at = now() WHERE id = $1`, [taskId, name]);
    log.push({ field: 'ext_name', before, after: name });
    await logTaskChanges(tx, actor.id, taskId, log);
  });
  if (log.length > 0) await dispatchAutomations({ taskId, kind: 'changed', changes: log });
  return { changed: log.length, detail: await getWorkOrderDetail(taskId) };
}
