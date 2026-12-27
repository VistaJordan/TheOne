// ── A completed work order's status is locked (Elise, 2026-12-24) ────────────
//
// Once a work order is Dispatcher Completed, Ops Completed or in a billing
// status it counts as done, and people do not move it around any more: not the
// dispatchers (they cannot request it either), nor TL, ATL or OP Admin. Only
// whoever holds COMPLETED_STATUS_PERM_KEY edit does (0260: AM and Admin; super
// admins always). Reopen is offered to nobody there and no visit checks in.
//
// What still moves such a work order, on purpose: the automatic moves
// (opsAuto.ts), the ClickUp sync (clickupReopen.ts, clickupSync.ts) and the
// automation rules. Only the status is locked: fields, quote, payments,
// photos and messages are as they were.
//
// A cancel is the exception (Elise, 2026-12-27): OP Admin, TL, ATL, AM and
// Admin move one to Cancelled from here too (mayCancelFromAnyStatus).
//
// Dispatcher Completed and Ops Completed are reached automatically only:
// nobody picks them. One way back is kept: a work order somebody took out of
// Ops Completed to Done is not moved again by itself, so whoever may move
// completed work orders can pick Ops Completed for it (its gate is asked).

import { exactGrant, type PermissionSet } from './permissions';
import {
  DISPATCHER_COMPLETED_STATUS_NAME,
  INVOICING_GATED_STATUS_NAMES,
  OPS_COMPLETED_STATUS_NAME,
  isDispatcherCompletedStatus,
  isOpsCompletedStatus,
} from './statusGates';
import { isDispatcherRole } from './access';
import { jobCompletedText, type VisitPerson } from './visitStatus';
import { isCancelStatusName } from './workflow';

/** Read at this exact path, never inherited from `work_orders/status`: a role
    that changes statuses directly does not get this one with it. */
export const COMPLETED_STATUS_PERM_KEY = 'work_orders/status/completed';

export const COMPLETED_LOCK_STATUS_NAMES: readonly string[] = [
  DISPATCHER_COMPLETED_STATUS_NAME,
  OPS_COMPLETED_STATUS_NAME,
  ...INVOICING_GATED_STATUS_NAMES,
];

export const STATUS_LOCKED_CODE = 'STATUS_LOCKED';
export const STATUS_AUTOMATIC_CODE = 'STATUS_AUTOMATIC';

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export function isCompletedLockStatus(name: string | null | undefined): boolean {
  const n = norm(name);
  return n !== '' && COMPLETED_LOCK_STATUS_NAMES.some((s) => s.toLowerCase() === n);
}

/** The statuses a work order reaches by itself. */
export function isAutomaticStatus(name: string | null | undefined): boolean {
  return isDispatcherCompletedStatus(name) || isOpsCompletedStatus(name);
}

export function mayMoveCompleted(perms: PermissionSet | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || exactGrant(perms, COMPLETED_STATUS_PERM_KEY, 'edit') === true;
}

export interface HandMove {
  from: string | null | undefined;
  to: string | null | undefined;
  /** mayMoveCompleted of the person moving it. */
  mayMove: boolean;
  /** Its last status change took it out of Ops Completed. */
  takenOutOfOps?: boolean;
  /** mayCancelFromAnyStatus of the person moving it. */
  mayCancel?: boolean;
}

/** Why a person may not make this move, or null. Pure. */
export function handMoveProblem(m: HandMove): { code: string; message: string } | null {
  if (norm(m.from) === norm(m.to)) return null;
  if (m.mayCancel && isCancelStatusName(m.to)) return null;
  if (isCompletedLockStatus(m.from) && !m.mayMove) {
    return { code: STATUS_LOCKED_CODE, message: statusLockedText(m.from) };
  }
  if (isAutomaticStatus(m.to) && !(m.mayMove && m.takenOutOfOps === true && isOpsCompletedStatus(m.to))) {
    return {
      code: STATUS_AUTOMATIC_CODE,
      message: `A work order moves to ${(m.to ?? '').trim()} by itself once everything it needs is in. It cannot be picked.`,
    };
  }
  return null;
}

export function statusLockedText(name: string | null | undefined): string {
  return `This work order is ${(name ?? '').trim()}, so its status is locked. Ask an Account Manager or an Admin to change it.`;
}

/** Why no visit checks in on this work order, or null. Everyone is asked. */
export function checkInLockedText(statusName: string | null | undefined): string | null {
  return isCompletedLockStatus(statusName)
    ? `This work order is ${(statusName ?? '').trim()}, so nobody can check in on it`
    : null;
}

/** 2026-12-27 (Jack) · a dispatcher is not shown New visit on a completed job;
    the sentence beside it still says why. Managers keep the button. */
export function newVisitHidden(
  p: VisitPerson,
  woStatusName: string | null | undefined,
  visits: Parameters<typeof jobCompletedText>[2],
): boolean {
  return !p.isSuperAdmin && isDispatcherRole(p.role) && (checkInLockedText(woStatusName) ?? jobCompletedText(p, woStatusName, visits)) !== null;
}
