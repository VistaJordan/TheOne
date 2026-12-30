// Rule 2.2.2 — a check-in moves the work order On Site.
//
//   IF Technician executes Check-In AND Visit_Type == "Assessment (A)",
//      THEN WO_Status = On Site (Assessment).
//   IF Technician executes Check-In AND Visit_Type == "Job (J)",
//      THEN WO_Status = On Site (Job).
//
// The visit log (0021) has a third type, Return trip: a tech on site for a
// return trip is on site for the job (2.7's own order goes Return Trip
// Needed → Job Sched → On Site (Job)), so it lands on On Site (Job) too. A
// visit type the vocabulary does not know (Admin › Custom fields can add
// one) moves nothing. Matched by prefix, case-insensitively, so the BRD's
// "Assessment (A)" / "Job (J)" spellings and ours both resolve.
//
// The move itself is services/visits.ts (moveOnSite); this is the vocabulary
// the API and the browser share.

import { isDispatcherRole } from './access';
import { isDoneOrLaterStatus } from './statusGates';

export const ON_SITE_ASSESSMENT_STATUS_NAME = 'On Site (Assessment)';
export const ON_SITE_JOB_STATUS_NAME = 'On Site (Job)';

/** The status a check-in on a visit of this type moves the work order to,
    or null when the type moves nothing. */
export function onSiteStatusNameForVisitType(visitType: string | null | undefined): string | null {
  const t = (visitType ?? '').trim().toLowerCase();
  if (t === '') return null;
  if (t.startsWith('assessment')) return ON_SITE_ASSESSMENT_STATUS_NAME;
  if (t.startsWith('job') || t.startsWith('return')) return ON_SITE_JOB_STATUS_NAME;
  return null;
}

// Elise, 2026-11-09: nobody asks for On Site without a check-in. A status
// request for either On Site status needs a visit of the matching type with a
// check-in stamp (checked out since or not). The request a real check-in
// raises (moveOnSite) runs after the visit is saved, so it always passes; a
// manager's direct move is not asked.
export const CHECK_IN_REQUIRED_CODE = 'CHECK_IN_REQUIRED';

/** True when a request for this status needs a check-in that none of these
    checked-in visit types provides. Any status but the two On Site ones: false. */
export function onSiteRequestLacksCheckIn(
  targetStatusName: string | null | undefined,
  checkedInVisitTypes: readonly (string | null | undefined)[],
): boolean {
  const target = (targetStatusName ?? '').trim().toLowerCase();
  if (target !== ON_SITE_ASSESSMENT_STATUS_NAME.toLowerCase() && target !== ON_SITE_JOB_STATUS_NAME.toLowerCase()) return false;
  return !checkedInVisitTypes.some((t) => onSiteStatusNameForVisitType(t)?.toLowerCase() === target);
}

export function describeCheckInRequired(statusName: string): string {
  const visit = statusName.trim().toLowerCase() === ON_SITE_ASSESSMENT_STATUS_NAME.toLowerCase() ? 'an Assessment visit' : 'a Job or Return trip visit';
  // Same shape as missingStepsText (statusGates.ts).
  return `Missing step:\n- Must check in on ${visit}`;
}

// Elise, 2026-11-30: a work order sits On Site exactly while a technician is
// checked in. Moving INTO On Site (Assessment) / On Site (Job) needs a visit
// of the matching type checked in and not yet checked out; moving anywhere
// else while a visit is still checked in needs its check-out first (the
// check-out moves the status itself). Everyone is asked — managers and super
// admins too — on a person's move, a status request and its approval, bulk
// edit and Cancel. The automatic moves are not: a check-in / check-out's own
// move, the quote's moves, automations, Reopen.
export const CHECK_OUT_REQUIRED_CODE = 'CHECK_OUT_REQUIRED';

export function isOnSiteStatusName(name: string | null | undefined): boolean {
  const n = (name ?? '').trim().toLowerCase();
  return n === ON_SITE_ASSESSMENT_STATUS_NAME.toLowerCase() || n === ON_SITE_JOB_STATUS_NAME.toLowerCase();
}

/** Elise, 2026-12-15 · "assessment ongoing" → "job ongoing" is free: the
    technician is already on site and goes straight on to the job. No approval
    (NO_APPROVAL_STATUS_MOVES), no Job check-in, no portal step order. One way
    only. */
export function isFreeOnSiteMove(from: string | null | undefined, to: string | null | undefined): boolean {
  return (
    (from ?? '').trim().toLowerCase() === ON_SITE_ASSESSMENT_STATUS_NAME.toLowerCase() &&
    (to ?? '').trim().toLowerCase() === ON_SITE_JOB_STATUS_NAME.toLowerCase()
  );
}

/** What a move to `targetStatusName` lacks, given the types of the visits
    checked in and NOT checked out: 'check_in', 'check_out' or null. */
export function onSiteMoveProblem(
  targetStatusName: string | null | undefined,
  openVisitTypes: readonly (string | null | undefined)[],
  fromStatusName?: string | null,
): 'check_in' | 'check_out' | null {
  if (isFreeOnSiteMove(fromStatusName, targetStatusName)) return null;
  const target = (targetStatusName ?? '').trim().toLowerCase();
  if (isOnSiteStatusName(target)) {
    return openVisitTypes.some((t) => onSiteStatusNameForVisitType(t)?.toLowerCase() === target) ? null : 'check_in';
  }
  return openVisitTypes.length > 0 ? 'check_out' : null;
}

/** Why the quote's own status move was skipped: a technician is on site. */
export const QUOTE_MOVE_WHILE_ON_SITE_REASON =
  'A technician is still checked in, so the status stays On Site — the check-out moves it';

export function describeCheckOutRequired(): string {
  return 'Missing step:\n- Must check out the visit still checked in';
}

/** The sentence for onSiteMoveProblem's answer (null when there is none). */
export function describeOnSiteMoveProblem(problem: 'check_in' | 'check_out' | null, targetStatusName: string): string | null {
  if (problem === 'check_in') return describeCheckInRequired(targetStatusName);
  if (problem === 'check_out') return describeCheckOutRequired();
  return null;
}

// ── Check-in / check-out requests and the check-out outcomes (Elise, 2026-11-18)
//
// A check-out says how the visit ended, and that decides where the work order
// goes: Completed → Done, Quote → Waiting for Quote, Return →
// Return Trip Needed, Parts → Waiting for Parts. Someone who must REQUEST
// status changes (work_orders/status create without edit) requests the
// check-in and the check-out too: the visit stays as it was, a status_change
// task carrying `visit` (VisitRequestDetail) waits under Approvals › Status
// change, and approving it stamps the visit with the time asked for, then
// moves the status. A check-out request is asked everything a status request
// for its target is asked (gates, Ecotrak, the portal's steps), the visit
// being checked out counting as the check-out the Done gate wants.

export const CHECK_OUT_OUTCOMES = ['completed', 'quote', 'return', 'parts'] as const;
export type CheckOutOutcome = (typeof CHECK_OUT_OUTCOMES)[number];

export const CHECK_OUT_OUTCOME_LABEL: Record<CheckOutOutcome, string> = {
  completed: 'Check out - Completed',
  quote: 'Check out - Quote',
  return: 'Check out - Return',
  parts: 'Check out - Parts',
};

/** The short word a checked-out visit wears ("Completed", "Quote"…). */
export const CHECK_OUT_OUTCOME_SHORT: Record<CheckOutOutcome, string> = {
  completed: 'Completed',
  quote: 'Quote',
  return: 'Return trip needed',
  parts: 'Parts',
};

export const CHECK_OUT_STATUS_NAME: Record<CheckOutOutcome, string> = {
  completed: 'Done',
  quote: 'Waiting for Quote',
  return: 'Return Trip Needed',
  parts: 'Waiting for Parts',
};

export function isCheckOutOutcome(v: unknown): v is CheckOutOutcome {
  return typeof v === 'string' && (CHECK_OUT_OUTCOMES as readonly string[]).includes(v);
}

/** The status a check-out with this outcome moves the work order to. */
export function checkOutStatusName(outcome: CheckOutOutcome | null | undefined): string | null {
  return outcome ? CHECK_OUT_STATUS_NAME[outcome] : null;
}

export const VISIT_OUTCOME_REQUIRED_CODE = 'VISIT_OUTCOME_REQUIRED';
export const VISIT_OUTCOME_REQUIRED_TEXT =
  'Pick how the visit ended: Check out - Completed, Quote, Return or Parts';

/** Elise, 2026-12-02 · a check-out says what happened on site: a note is
    required with every new check-out (the row's select, a typed check-out
    time, a request). Corrections to a visit already out are not asked. */
export const VISIT_NOTE_REQUIRED_CODE = 'VISIT_NOTE_REQUIRED';
export const VISIT_NOTE_REQUIRED_TEXT = 'Add a note to check out: what was done on this visit';
export const VISIT_NOTE_MAX = 2000;

/** Elise, 2026-12-03 · a check-in names the technician and their phone number
    (New visit, the row's select, a typed check-in time, a request). */
export const VISIT_TECH_REQUIRED_CODE = 'VISIT_TECH_REQUIRED';
export function visitTechMissingText(name: string | null | undefined, phone: string | null | undefined): string | null {
  const missing = [name?.trim() ? null : 'name', phone?.trim() ? null : 'phone number'].filter(Boolean);
  return missing.length === 0 ? null : `Add the technician’s ${missing.join(' and ')} to check in`;
}

// ── Several technicians on one visit (0200, Elise 2026-12-03) ────────────────

/** A technician beside the visit's first one (tech_name / tech_phone). */
export interface VisitTech {
  name: string;
  phone: string | null;
  /** The record they were picked from; null = typed by hand. */
  vendor_id?: string | null;
}

export const VISIT_EXTRA_TECHS_MAX = 10;

/** Every technician of a visit, the first one first. */
export function visitTechs(v: { tech_name: string | null; tech_phone: string | null; extra_techs?: readonly VisitTech[] | null }): VisitTech[] {
  const first = v.tech_name?.trim() ? [{ name: v.tech_name.trim(), phone: v.tech_phone }] : [];
  return [...first, ...(v.extra_techs ?? [])];
}

// ── What a dispatcher can no longer do to a visit (Elise, 2026-12-03) ────────
//
// A dispatcher's check-ins and check-outs are approved by a manager. Once the
// check-out is approved the visit is the manager's: no edit, no other type or
// status, no second request, no delete. A check-out needs a check-in, and a
// completed job needs Reopen before the next check-in. The API refuses with
// these sentences and the CICO card locks the same controls with them.

export interface VisitPerson {
  role: string | null | undefined;
  isSuperAdmin?: boolean;
}

export const VISIT_LOCKED_CODE = 'VISIT_LOCKED';
export const VISIT_NOT_CHECKED_IN_CODE = 'VISIT_NOT_CHECKED_IN';
export const VISIT_JOB_COMPLETED_CODE = 'VISIT_JOB_COMPLETED';

const held = (p: VisitPerson): boolean => !p.isSuperAdmin && isDispatcherRole(p.role);

/** Why this person cannot change or delete the visit, or null. */
export function visitLockedText(p: VisitPerson, v: { status: string }): string | null {
  return held(p) && v.status === 'checked_out'
    ? 'This check-out is approved. Ask a manager to change the visit'
    : null;
}

/** Why this person cannot change the visit's type, or null. */
export function visitTypeLockedText(p: VisitPerson, v: { status: string; pending_request?: unknown }): string | null {
  if (!held(p)) return null;
  if (v.status !== 'planned') return 'This visit is approved. Ask a manager to change its type';
  return v.pending_request ? 'A request on this visit is waiting for a manager' : null;
}

/** Why this person cannot check the visit out, or null. */
export function checkOutBlockedText(p: VisitPerson, status: string): string | null {
  return held(p) && status === 'planned' ? 'Check in first: this visit was never checked in' : null;
}

/** Why this person cannot check in again, or null: the job is completed. */
export function jobCompletedText(
  p: VisitPerson,
  woStatusName: string | null | undefined,
  visits: readonly { status: string; checkout_outcome: CheckOutOutcome | null }[],
): string | null {
  if (!held(p) || !woStatusName || !isDoneOrLaterStatus(woStatusName)) return null;
  return visits.some((v) => v.status === 'checked_out' && v.checkout_outcome === 'completed')
    ? 'This job is already completed. Ask a manager to reopen the work order first'
    : null;
}

export function checkOutNoteOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

export type VisitRequestAction = 'check_in' | 'check_out';

/** `detail.visit` on a status_change task raised by a check-in / check-out. */
export interface VisitRequestDetail {
  action: VisitRequestAction;
  visit_id: string;
  visit_seq: number;
  visit_type: string;
  /** The check-in stamp to write (check_in, or a check_out of a visit that
      was never checked in), UTC ISO to the second. */
  checked_in_at: string | null;
  /** check_out only. */
  checked_out_at: string | null;
  outcome: CheckOutOutcome | null;
  /** The check-in's or the check-out's note, written on the visit once approved. */
  note?: string | null;
  /** 2026-12-30 · its Teams message waits for the approval, and leaves from this
      person's account then. Absent = posted when the request was sent. */
  teams_held_by?: string | null;
}

/** 2026-12-30 · what the note of a waiting request is called. */
export function visitNoteLabel(action: VisitRequestAction): string {
  return action === 'check_in' ? 'Check-in note' : 'Check-out note';
}

/** How a request reads in a title, a chip, the inbox. */
export function visitRequestLabel(v: Pick<VisitRequestDetail, 'action' | 'outcome' | 'visit_seq' | 'visit_type'>): string {
  const what = v.action === 'check_in' ? 'Check in' : v.outcome ? CHECK_OUT_OUTCOME_LABEL[v.outcome] : 'Check out';
  return `${what} · Visit ${v.visit_seq} (${v.visit_type})`;
}

/** The open request on one visit, carried on the visit for the CICO card. */
export interface VisitPendingRequest {
  approval_task_id: string;
  action: VisitRequestAction;
  outcome: CheckOutOutcome | null;
  /** The note sent with it. */
  note?: string | null;
  /** The stamp asked for (check-in for check_in, check-out for check_out). */
  at: string | null;
  to_status_name: string | null;
  requested_by: string | null;
}

// ── A check-out scheduled ahead (0253, Elise 2026-12-21) ─────────────────────
//
// "Instead of remembering to check out after 2 hours": a checked-in visit gets
// a check-out time (an hour, or a duration from now), how it ends and its
// note. Until the time comes the schedule can be changed or cancelled; when it
// comes the check-out is sent as the person who scheduled it — a request for
// someone in request mode, a check-out for everyone else.

/** The schedule on a visit, carried on WoVisit (null when none). */
export interface ScheduledCheckOut {
  /** When the check-out is sent, UTC ISO to the second. */
  at: string;
  outcome: CheckOutOutcome;
  note: string;
  by: string | null;
  by_name: string | null;
  /** Why the run was refused; the schedule then waits for a change. */
  error: string | null;
}

/** What PUT /visits/:id/scheduled-checkout takes. */
export interface ScheduledCheckOutInput {
  at: string;
  outcome: CheckOutOutcome;
  note: string;
}

export const SCHEDULED_CHECKOUT_MAX_DAYS = 7;
/** The time must be at least this far ahead when it is set. */
export const SCHEDULED_CHECKOUT_MIN_AHEAD_MS = 60_000;
export const SCHEDULED_CHECKOUT_CODE = 'SCHEDULED_CHECKOUT';
export const SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND = 'scheduled_checkout_failed';

/** Why the visit cannot take a schedule at this time, or null. */
export function scheduledCheckOutProblem(
  v: { status: string; checked_in_at: string | null; pending_request?: unknown },
  atIso: string,
  nowMs: number,
): string | null {
  if (v.status !== 'checked_in') return 'Only a visit that is checked in can have its check-out scheduled';
  if (v.pending_request) return 'A request on this visit is waiting for a manager';
  const at = Date.parse(atIso);
  if (!Number.isFinite(at)) return 'Pick the date and time of the check-out';
  if (at < nowMs + SCHEDULED_CHECKOUT_MIN_AHEAD_MS) return 'Pick a time at least a minute from now';
  if (at > nowMs + SCHEDULED_CHECKOUT_MAX_DAYS * 86_400_000) {
    return `Pick a time within the next ${SCHEDULED_CHECKOUT_MAX_DAYS} days`;
  }
  const inAt = v.checked_in_at ? Date.parse(v.checked_in_at) : NaN;
  if (Number.isFinite(inAt) && at <= inAt) return 'The check-out must come after the check-in';
  return null;
}

/** "After 2 h 30 min" → the moment, from `nowMs`. Null for nothing or a negative. */
export function checkOutAfter(nowMs: number, hours: number, minutes: number): Date | null {
  const h = Number.isFinite(hours) ? hours : 0;
  const m = Number.isFinite(minutes) ? minutes : 0;
  if (h < 0 || m < 0) return null;
  const ms = (h * 60 + m) * 60_000;
  return ms > 0 ? new Date(nowMs + ms) : null;
}

/** Whether the schedule can still be changed: its time has not come (and it
    was not refused, which leaves it open to a change too). */
export function scheduledCheckOutEditable(s: ScheduledCheckOut | null, nowMs: number): boolean {
  if (!s) return false;
  return s.error !== null || Date.parse(s.at) > nowMs;
}
