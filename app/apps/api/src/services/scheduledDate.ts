// The Scheduled Date asked by a move into Assessment Sched or Job Sched
// (Elise, 2026-12-17). The rule and its names are shared workflow.ts.
//
// The date belongs to the move, not to the Dates section: the dispatchers are
// view-only there, so it is checked here like the field editor checks it and
// written after the status moved, signed by whoever moved it (the approver,
// for a request).

import {
  SCHEDULED_DATE_KEY,
  SCHEDULED_DATE_REQUIRED_CODE,
  scheduledDateMessage,
  statusMoveNeedsScheduledDate,
} from '@theone/shared';
import { ApiError } from '../errors.js';

const FIELD = `fields.${SCHEDULED_DATE_KEY}`;

/** The date as the field stores it; null when this status does not ask for
    one. 400 when it does and the date is missing or not a real one. */
export async function scheduledDateForMove(statusName: string | null | undefined, raw: unknown): Promise<string | null> {
  if (!statusMoveNeedsScheduledDate(statusName)) return null;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ApiError('BAD_REQUEST', scheduledDateMessage(statusName as string), {
      code: SCHEDULED_DATE_REQUIRED_CODE,
      field: FIELD,
    });
  }
  const { resolveField } = await import('./woFields.js');
  const { normalizeFieldValue } = await import('./woFieldValues.js');
  return (await normalizeFieldValue(await resolveField(FIELD), raw)) as string;
}

/** After the move: an ordinary field write (audit row, automations, ClickUp). */
export async function writeScheduledDate(taskId: string, value: string, actorId: string): Promise<void> {
  const { updateWorkOrderFields } = await import('./woFieldValues.js');
  await updateWorkOrderFields(taskId, { [FIELD]: value }, actorId);
}
