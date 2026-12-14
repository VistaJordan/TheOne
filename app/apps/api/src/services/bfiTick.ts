// Elise, 2026-12-14 · a work order that enters the BFI status gets its Bill For
// Incurred box ticked in OBI, so everything that reads the box (Ops Completed's
// proof, the payment check, the invoice prefill, ClickUp) agrees with the
// status. Only ticks: leaving BFI never unticks it, and a box already ticked
// is left alone. Written as the person (or service) who moved the status,
// through the field path, so it is audited, mirrored and dispatched like any
// edit. After the move's commit; never throws, never undoes the move.

import { BFI_KEY, isBfiStatus } from '@theone/shared';
import { query } from '../db.js';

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
