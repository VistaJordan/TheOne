// The database half of shared completedLock.ts (Elise, 2026-12-24): is this
// person's move of a work order's status refused because it is completed, or
// because the target is reached automatically only?
import {
  handMoveProblem,
  isCompletedLockStatus,
  isOpsCompletedStatus,
  mayCancelFromAnyStatus,
  mayMoveCompleted,
} from '@theone/shared';
import type { Queryable } from '../db.js';
import { ApiError } from '../errors.js';
import type { ActingPrincipal } from './activity.js';

export interface StatusStanding {
  id: string;
  wo_number: string;
  status_name: string;
  /** The last status change took it out of Ops Completed. */
  taken_out: boolean;
}

export async function statusStanding(q: Queryable, taskIds: readonly string[]): Promise<StatusStanding[]> {
  if (taskIds.length === 0) return [];
  const res = await q.query<{ id: string; wo_number: string; status_name: string; left: string | null }>(
    `SELECT t.id::text AS id, t.wo_number, s.name AS status_name,
            (SELECT a.before ->> 'status_name' FROM activity_log a
              WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'status_changed'
              ORDER BY a.id DESC LIMIT 1) AS "left"
       FROM task t JOIN status s ON s.id = t.status_id
      WHERE t.id = ANY($1::uuid[])`,
    [taskIds],
  );
  return res.rows.map((r) => ({
    id: r.id,
    wo_number: r.wo_number,
    status_name: r.status_name,
    taken_out: isOpsCompletedStatus(r.left),
  }));
}

/** 409 when this person may not move these work orders to `target`. A bulk
    edit is refused whole, naming the work orders. */
export async function assertHandMove(
  q: Queryable,
  taskIds: readonly string[],
  target: string | null | undefined,
  actor: Pick<ActingPrincipal, 'perms' | 'isSuperAdmin' | 'role'>,
): Promise<void> {
  const mayMove = mayMoveCompleted(actor.perms, actor.isSuperAdmin);
  const mayCancel = mayCancelFromAnyStatus(actor.role, actor.isSuperAdmin);
  const refused = (await statusStanding(q, taskIds))
    .map((r) => ({ r, problem: handMoveProblem({ from: r.status_name, to: target, mayMove, takenOutOfOps: r.taken_out, mayCancel }) }))
    .filter((x) => x.problem !== null);
  if (refused.length === 0) return;
  const { code, message } = refused[0].problem!;
  const names = refused.map((x) => x.r.wo_number);
  throw new ApiError('CONFLICT', taskIds.length === 1 ? message : `${message} (${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''})`, {
    code,
    status: target ?? null,
    wo_numbers: names,
  });
}

/** The work order's status name when it is locked, else null. */
export async function lockedStatusOf(q: Queryable, taskId: string): Promise<string | null> {
  const r = await q.query<{ name: string }>(
    `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1 LIMIT 1`,
    [taskId],
  );
  const name = r.rows[0]?.name ?? null;
  return isCompletedLockStatus(name) ? name : null;
}
