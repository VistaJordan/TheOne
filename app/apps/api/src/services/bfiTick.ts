// Elise, 2026-12-14 · a work order that enters the BFI status gets its Bill For
// Incurred box ticked in OBI, so everything that reads the box (Ops Completed's
// proof, the payment check, the invoice prefill, ClickUp) agrees with the
// status. Only ticks: leaving BFI never unticks it, and a box already ticked
// is left alone. Written as the person (or service) who moved the status,
// through the field path, so it is audited, mirrored and dispatched like any
// edit. After the move's commit; never throws, never undoes the move.

import { BFI_KEY, flagTicked, isBfiStatus } from '@theone/shared';
import { query } from '../db.js';
import type { AutomationEvent } from './automations.js';

/** Elise, 2026-12-30 · did this change make the work order bill for incurred:
    the box ticked, or the status moved to BFI? */
export function becameBfi(event: AutomationEvent): boolean {
  return (event.changes ?? []).some(
    (c) =>
      (c.field === `fields.${BFI_KEY}` && flagTicked(c.after)) ||
      (c.field === 'status_id' && isBfiStatus((c.after as { status_name?: string } | null)?.status_name)),
  );
}

/** The proposed part of the quote comes off the moment it does, whichever path
    did it (dispatchAutomations calls this after every write's commit). Never
    throws. */
export async function dropProposedOnBfi(event: AutomationEvent, fallbackActorId: string): Promise<void> {
  if (!becameBfi(event)) return;
  try {
    // Signed by whoever made the change: the newest audit row of the work order
    // on the box or the status.
    const by = await query<{ id: string }>(
      `SELECT actor_principal_id::text AS id FROM activity_log
        WHERE entity_type = 'task' AND entity_id = $1 AND field = ANY($2::text[])
        ORDER BY id DESC LIMIT 1`,
      [event.taskId, [`fields.${BFI_KEY}`, 'status_id']],
    );
    const { removeProposedOnBfi } = await import('./quotes.js');
    await removeProposedOnBfi(event.taskId, by.rows[0]?.id ?? fallbackActorId);
  } catch (err) {
    console.error('[bfi] could not remove the proposed part', {
      task_id: event.taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export function bfiTickDue(statusName: string | null | undefined, field: unknown): boolean {
  if (!isBfiStatus(statusName)) return false;
  return !(field === true || String(field ?? '').trim().toLowerCase() === 'true');
}

export async function tickBfiOnEntry(taskId: string, statusName: string, actorId: string): Promise<void> {
  try {
    if (!isBfiStatus(statusName)) return;
    const res = await query<{ bfi: unknown }>(`SELECT t.fields -> $2::text AS bfi FROM task t WHERE t.id = $1`, [taskId, BFI_KEY]);
    if (!res.rows[0] || !bfiTickDue(statusName, res.rows[0].bfi)) return;
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${BFI_KEY}`]: true }, actorId);
  } catch (err) {
    console.error('[bfi] could not tick Bill For Incurred', {
      task_id: taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
