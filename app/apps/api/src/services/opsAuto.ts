// The finished statuses move by themselves (Elise, 2026-12-03; 0213 2026-12-07).
//
//  · Done or BFI → Ops Completed once everything Ops Completed asks for is in
//    place. The list is opsPendingFor, the one the header's "Pending" line
//    shows, so nothing pending = it moves; the ClickUp sync then turns the
//    task's flag grey.
//  · Done or BFI → Dispatcher Completed once everything is in but the
//    manager's correction (the quote is submitted and waits for it) or, above
//    the NTE, the client's approval (Elise, 2026-12-27: the manager gets it; a
//    job whose quote was corrected first used to sit in Done). Then Dispatcher
//    Completed → Ops Completed once that is in. So the status says who holds
//    the job up: the dispatcher, or the manager.
//  · Dispatcher Completed → back to Done or BFI (whichever it came from) when
//    the quote is back in draft: the dispatcher took it back, a manager sent it
//    back, or the client declined it (declined as BFI: to BFI).
//
//  · On hold (0278, Elise 2026-12-29): nothing moves on while it is ticked, and
//    Dispatcher Completed goes back to Done or BFI; so does Ops Completed, where
//    only a manager can tick it. Unticked, the job moves on
//    if everything is in, also one a person had taken out of that status: taking
//    the hold off after that is the newer decision.
//
// Asked when a quote is submitted, corrected, taken back or sent back, when a
// work order lands in one of these statuses, and every minute for the rest
// (photos, sign-off, payments).
//
// Left alone: work orders in Done since before Ops Completed existed, and a
// work order a PERSON moved out of the status this would move it to (their
// decision is not undone every minute). Not so in BFI (Elise, 2026-12-16): it
// moves on as soon as it is ready, whatever status it was in before and
// whoever put it in BFI (WOT2022518: a Done → BFI request approved after the
// job had already reached Ops Completed kept it in BFI for five days). Nor in
// Done with Bill For Incurred ticked (Elise, 2026-12-18): that is a BFI job and
// follows BFI's rules; Done with the box unticked keeps Done's.

import {
  BFI_STATUS_NAME,
  DISPATCHER_COMPLETED_STATUS_NAME,
  DONE_STATUS_NAME,
  ON_HOLD_KEY,
  OPS_COMPLETED_STATUS_NAME,
  dispatcherCompletedReady,
  isBfiStatus,
  isDispatcherCompletedStatus,
  isDoneStatus,
  isOpsCompletedStatus,
  statusNameToday,
  type OpsGateCheck,
} from '@theone/shared';
import { query } from '../db.js';
import { serviceActorId } from './serviceActors.js';
import { opsPendingFor } from './statusGates.js';

export const OPS_AUTO_ACTOR_NAME = 'Ops completed';

export interface FinishedMove {
  taskId: string;
  to: string;
}

/** Where a work order in Dispatcher Completed goes back to: the status it
    entered Dispatcher Completed from, else BFI for a Bill For Incurred job,
    else Done. A quote the client declined as BFI makes it a BFI job, wherever
    it came from. Pure. */
export function statusBeforeDispatcherCompleted(enteredFrom: string | null | undefined, bfiTicked: boolean, declinedAsBfi = false): string {
  if (declinedAsBfi) return BFI_STATUS_NAME;
  const from = statusNameToday(enteredFrom ?? '');
  if (isBfiStatus(from)) return BFI_STATUS_NAME;
  if (isDoneStatus(from)) return DONE_STATUS_NAME;
  return bfiTicked ? BFI_STATUS_NAME : DONE_STATUS_NAME;
}

/** Which way one work order in Done, BFI or Dispatcher Completed moves, given
    what it still lacks. Null = it stays. Pure. */
export function finishedStatusTarget(state: {
  current: string;
  missing: readonly OpsGateCheck[];
  quoteStatus: string | null;
  /** The status a PERSON last moved it out of; this never moves it back there,
      unless the work order is in BFI, which always moves on. */
  personLeft: string | null;
  /** Where Dispatcher Completed goes back to. */
  backTo: string;
  /** A BFI job: a quote already sent also waits for the manager (2026-12-14). */
  bfi?: boolean;
  /** The Bill For Incurred box is ticked (2026-12-18: Done then moves on like BFI). */
  bfiTicked?: boolean;
}): string | null {
  const inOps = isOpsCompletedStatus(state.current);
  if (state.missing.includes('on_hold')) {
    return isDispatcherCompletedStatus(state.current) || inOps ? state.backTo : null;
  }
  if (inOps) return null;
  const left = (state.personLeft ?? '').trim().toLowerCase();
  const movesLikeBfi = isBfiStatus(state.current) || (isDoneStatus(state.current) && state.bfiTicked === true);
  const allowed = (target: string) => movesLikeBfi || left !== target.toLowerCase();
  if (state.missing.length === 0) return allowed(OPS_COMPLETED_STATUS_NAME) ? OPS_COMPLETED_STATUS_NAME : null;
  if (isDispatcherCompletedStatus(state.current)) {
    return (state.quoteStatus ?? 'draft') === 'draft' ? state.backTo : null;
  }
  if (dispatcherCompletedReady(state.missing, state.quoteStatus, state.bfi === true) && allowed(DISPATCHER_COMPLETED_STATUS_NAME)) {
    return DISPATCHER_COMPLETED_STATUS_NAME;
  }
  return null;
}

/** One work order, or every candidate. Never throws; answers what moved. */
export async function autoFinishedStatus(taskId?: string): Promise<FinishedMove[]> {
  const moves: FinishedMove[] = [];
  try {
    const rows = await query<{
      id: string;
      current: string;
      quote_status: string | null;
      decline_kind: string | null;
      bfi: unknown;
      person_left: string | null;
      entered_dc_from: string | null;
      entered_ops_from: string | null;
    }>(
      `SELECT t.id::text AS id, s.name AS current,
              (SELECT q.status FROM quote q WHERE q.task_id = t.id LIMIT 1) AS quote_status,
              (SELECT q.client_decline_kind FROM quote q WHERE q.task_id = t.id LIMIT 1) AS decline_kind,
              t.fields -> 'Bill For Incurred' AS bfi,
              (SELECT CASE WHEN a.after ->> 'via' IN ('ops_auto', 'quote', 'on_hold') THEN NULL
                           -- 0278 · the hold came off since: move on again.
                           WHEN EXISTS (SELECT 1 FROM activity_log h
                                         WHERE h.entity_type = 'task' AND h.entity_id = t.id::text
                                           AND h.field = $5 AND h.id > a.id) THEN NULL
                           ELSE a.before ->> 'status_name' END
                 FROM activity_log a
                WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                  AND a.action = 'status_changed'
                ORDER BY a.id DESC LIMIT 1) AS person_left,
              (SELECT a.before ->> 'status_name' FROM activity_log a
                WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                  AND a.action = 'status_changed' AND a.after ->> 'status_name' = $4
                ORDER BY a.id DESC LIMIT 1) AS entered_dc_from,
              (SELECT a.before ->> 'status_name' FROM activity_log a
                WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                  AND a.action = 'status_changed' AND a.after ->> 'status_name' = $6
                ORDER BY a.id DESC LIMIT 1) AS entered_ops_from
         FROM task t
         JOIN status s ON s.id = t.status_id
          -- Ops Completed only while it is on hold: it has to go back.
          AND (s.name IN ($1, $2, $4) OR (s.name = $6 AND t.fields ->> $7::text = 'true'))
        WHERE t.deleted_at IS NULL
          AND NOT (s.name = $1 AND t.done_before_ops)
          AND ($3::uuid IS NULL OR t.id = $3::uuid)
          -- Cheap reason nothing can move forward yet, so the list stays short:
          -- no approved sign-off (both proofs ask for one). Dispatcher Completed
          -- is always read: it may have to go back.
          AND (s.name IN ($4, $6)
               OR EXISTS (SELECT 1 FROM attachment a
                           WHERE a.task_id = t.id AND a.kind = 'signoff' AND a.review_status = 'approved'))
        ORDER BY t.updated_at DESC
        LIMIT 500`,
      [DONE_STATUS_NAME, BFI_STATUS_NAME, taskId ?? null, DISPATCHER_COMPLETED_STATUS_NAME, `fields.${ON_HOLD_KEY}`, OPS_COMPLETED_STATUS_NAME, ON_HOLD_KEY],
    );
    if (rows.rows.length === 0) return moves;
    const ids = await query<{ id: string; name: string }>(
      `SELECT id::text AS id, name FROM status WHERE name IN ($1, $2, $3, $4)`,
      [DONE_STATUS_NAME, BFI_STATUS_NAME, DISPATCHER_COMPLETED_STATUS_NAME, OPS_COMPLETED_STATUS_NAME],
    );
    const statusId = new Map(ids.rows.map((r) => [r.name, r.id]));
    for (const r of rows.rows) {
      try {
        const pending = await opsPendingFor({ query }, r.id);
        const bfiTicked = r.bfi === true || String(r.bfi ?? '').trim().toLowerCase() === 'true';
        // Into Ops Completed through Dispatcher Completed: back to what came before that.
        const cameFrom =
          isOpsCompletedStatus(r.current) && !isDispatcherCompletedStatus(r.entered_ops_from) ? r.entered_ops_from : r.entered_dc_from;
        const target = finishedStatusTarget({
          current: r.current,
          missing: pending.missing,
          quoteStatus: r.quote_status,
          personLeft: r.person_left,
          backTo: statusBeforeDispatcherCompleted(cameFrom, bfiTicked, r.decline_kind === 'bfi'),
          bfi: pending.bfi === true,
          bfiTicked,
        });
        const id = target ? statusId.get(target) : undefined;
        if (!target || !id || target === r.current) continue;
        const { changeStatus } = await import('./workOrders.js');
        await changeStatus(r.id, id, await serviceActorId(OPS_AUTO_ACTOR_NAME, 'OC'), undefined, pending.missing.includes('on_hold') ? 'on_hold' : 'ops_auto');
        moves.push({ taskId: r.id, to: target });
      } catch (e) {
        console.error('[ops-auto] could not move', r.id, e instanceof Error ? e.message : e);
      }
    }
  } catch (e) {
    console.error('[ops-auto] failed', e instanceof Error ? e.message : e);
  }
  return moves;
}

/** How many work orders moved (the cron's count). Never throws. */
export async function autoOpsCompleted(taskId?: string): Promise<number> {
  return (await autoFinishedStatus(taskId)).length;
}
