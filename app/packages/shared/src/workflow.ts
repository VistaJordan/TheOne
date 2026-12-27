// ── UAT round 1, Wave C (migration 0085): workflow ───────────────────────────
//
// The pure half of Wave C — what the API enforces and the web draws before
// the click. Nothing here opens a database. The decisions behind each block
// are #15 / #16 / M5 / M8 / M9 / M31 in docs/specs/uat-round-1.md; the gate
// half (#2, M3) lives beside the gates themselves in statusGates.ts.

import { permAllows, type PermissionSet } from './permissions';

// ── #15 / #16 · request mode ─────────────────────────────────────────────────

/** `work_orders/status` — edit = change it directly; create = ask a manager. */
const STATUS_KEY = 'work_orders/status';

/** A person who may only REQUEST a status change (rule 2.4.1): create
    without edit. Super admins never are. */
export function isStatusRequestMode(perms: PermissionSet, isSuperAdmin = false): boolean {
  if (isSuperAdmin) return false;
  return !permAllows(perms, STATUS_KEY, 'edit') && permAllows(perms, STATUS_KEY, 'create');
}

/** Statuses a request-mode person moves to DIRECTLY, no approval task
    (Elise, 2026-10-22): Quote Ready is internal — it changes nothing on the
    client's side, so a manager has nothing to decide. The API lets a
    `work_orders/status` create-only actor PATCH straight to one of these;
    the status menu skips the request for them. Matched by name, case
    folded; the gates (11.2.1: a quote with data) still apply. */
export const NO_APPROVAL_STATUS_NAMES = ['Quote Ready'] as const;

/** Moves a request-mode person makes DIRECTLY because they are the path
    most jobs take (Elise, 2026-11-15): Assessment Sched → On Site (Job)
    ("job ongoing"). Only this from → to pair; every other move into On Site
    (Job) is still a request. Matched by name, case folded; the gates, the
    status order and the Ecotrak check still apply.
    2026-12-15 (Elise): On Site (Assessment) → On Site (Job) too — the
    assessment turns into the job on the spot. That pair is free all the way
    (`isFreeOnSiteMove` in visitStatus.ts): no Job check-in and no portal step
    is asked of it either. */
export const NO_APPROVAL_STATUS_MOVES: readonly { from: string; to: string }[] = [
  { from: 'Assessment Sched', to: 'On Site (Job)' },
  { from: 'On Site (Assessment)', to: 'On Site (Job)' },
];

export function statusMoveNeedsNoApproval(
  statusName: string | null | undefined,
  fromStatusName?: string | null,
): boolean {
  if (typeof statusName !== 'string') return false;
  const n = statusName.trim().toLowerCase();
  if ((NO_APPROVAL_STATUS_NAMES as readonly string[]).some((s) => s.toLowerCase() === n)) return true;
  // (2026-12-03 to 2026-12-20 Ops Completed was a direct move here. Since 0250
  // it moves by itself and is Managers only: a request-mode person is neither
  // offered it nor moves there.)
  if (typeof fromStatusName !== 'string') return false;
  const f = fromStatusName.trim().toLowerCase();
  return NO_APPROVAL_STATUS_MOVES.some((m) => m.from.toLowerCase() === f && m.to.toLowerCase() === n);
}

// ── Approving a status request: a note only for these (Elise, 2026-10-27) ──
// Approving is one click with no note, except a move into a status named
// here: the work order moving to Approved says the client approved, so the
// manager writes how (the API refuses an empty note with a 400
// STATUS_APPROVAL_NOTE_REQUIRED; the inbox and the work-order header ask).
export const APPROVAL_NOTE_STATUS_NAMES = ['Approved'] as const;
export const STATUS_APPROVAL_NOTE_CODE = 'STATUS_APPROVAL_NOTE_REQUIRED';

export function statusApprovalNeedsNote(statusName: string | null | undefined): boolean {
  if (typeof statusName !== 'string') return false;
  const n = statusName.trim().toLowerCase();
  return (APPROVAL_NOTE_STATUS_NAMES as readonly string[]).some((s) => s.toLowerCase() === n);
}

// ── A move that asks why (Elise, 2026-12-10) ───────────────────────────────
// Moving a work order INTO one of these asks for the reason first: the status
// menu opens a box, the API refuses an empty one (400 STATUS_REASON_REQUIRED)
// and the reason rides on the status_changed audit row (`after.reason`).
export const REASON_STATUS_NAMES = ['Invoiced Not Paid'] as const;
export const STATUS_REASON_CODE = 'STATUS_REASON_REQUIRED';
export const STATUS_REASON_MIN = 3;

export function statusMoveNeedsReason(statusName: string | null | undefined): boolean {
  if (typeof statusName !== 'string') return false;
  const n = statusName.trim().toLowerCase();
  return (REASON_STATUS_NAMES as readonly string[]).some((s) => s.toLowerCase() === n);
}

export function statusReasonMessage(statusName: string): string {
  return `Give the reason for moving to ${statusName}.`;
}

// ── A move that asks when (Elise, 2026-12-17) ──────────────────────────────
// Moving a work order INTO one of these, or requesting it, asks for the
// Scheduled Date first: the status menu and the bulk bar open a box, the API
// refuses the move without one (400 SCHEDULED_DATE_REQUIRED) and the date
// fills the field once the status moved (on approval, for a request). Only a
// person's pick is asked: automations, imports and syncs are not.
export const SCHEDULED_DATE_STATUS_NAMES = ['Assessment Sched', 'Job Sched'] as const;
export const SCHEDULED_DATE_REQUIRED_CODE = 'SCHEDULED_DATE_REQUIRED';

export function statusMoveNeedsScheduledDate(statusName: string | null | undefined): boolean {
  if (typeof statusName !== 'string') return false;
  const n = statusName.trim().toLowerCase();
  return (SCHEDULED_DATE_STATUS_NAMES as readonly string[]).some((s) => s.toLowerCase() === n);
}

export function scheduledDateMessage(statusName: string): string {
  return `Give the Scheduled Date for moving to ${statusName}.`;
}

// ── Statuses a dispatcher may not even request (Elise, 2026-10-22) ──────────
// The statuses ClickUp marks "!!" are a manager's call, never a dispatcher's
// ask. `status.request_hidden` (migration 0091) carries the flag per status
// — the "Managers only" tick in Admin › Custom fields › Statuses — so a new
// manager-only status needs no deploy; these are the names 0091 and the
// seed tick. A request-mode person is not offered them in the status menu
// and the API refuses a request for one (409 STATUS_REQUEST_HIDDEN). The
// routes that move a work order there on their own — Send to client, the
// client's approval, a manager's direct move — are untouched.

export const REQUEST_HIDDEN_STATUS_NAMES = [
  'Approved',
  'Waiting for Advice',
  'Waiting for Approval',
  'Ready to Invoice',
  'Cancelled / Postponed',
  // 0201
  'Cancelled',
  // 0213: it moves by itself; a manager may pick it. (BFI was here too until
  // 0227, 2026-12-09: the dispatchers now request it like any status.)
  'Dispatcher Completed',
  // 0250 (Elise, 2026-12-20): it moves by itself too, so the dispatchers are
  // not offered it; a manager may still pick it.
  'Ops Completed',
] as const;

export const STATUS_REQUEST_HIDDEN_CODE = 'STATUS_REQUEST_HIDDEN';

/** The 409's sentence, and the menu's reason when a hidden status is the
    current one (drawn, as current, but never a pick). */
export function describeRequestHidden(statusName: string): string {
  return `${statusName} is a manager's call — it cannot be requested. Ask your manager to move the work order there.`;
}

/** What a request-mode person is offered: every status whose flag is off,
    plus the one the work order sits at (it is drawn as current, with its
    tick, and clicking it only closes the menu). A direct mover sees all. */
export function requestableStatuses<T extends { id: string; request_hidden?: boolean }>(
  statuses: readonly T[],
  currentId: string | null | undefined,
): T[] {
  return statuses.filter((s) => !s.request_hidden || s.id === currentId);
}

/** #15: Cancel, Reopen, Pause / Resume and Complete service on the record
    bar. Unset inherits `work_orders` edit; 0085 sets it off for every
    request-mode system role, so Admin › Roles can loosen it per role. */
export const LIFECYCLE_PERM_KEY = 'work_orders/lifecycle';

/** The roles 0085 puts in request mode (#16, D3) — the dispatchers (0085
    named ops_coord too; 0088 merged it into om_probation). */
export const REQUEST_MODE_DISPATCHER_ROLES = ['om_probation', 'om', 'senior_om'] as const;

/** The request-mode roles 0085 takes the record-bar lifecycle actions from:
    the dispatchers plus the two roles 0084 put in request mode. */
export const LIFECYCLE_LOCKED_ROLES = [...REQUEST_MODE_DISPATCHER_ROLES, 'vr_officer', 'oa'] as const;

/** #15: the fields 0085 makes view-only for the dispatchers (and the VR
    officer): the NTE, the SLA dates and the AR section. The Cost is already
    hidden from them by 0084 (M13). The OP Admin (`oa`) keeps them: intake
    and Add work order are where those fields are typed. */
export const DISPATCHER_LOCKED_FIELD_PATHS = [
  'work_orders/fields/header/nte',
  'work_orders/fields/finances/fields.16. Client NTE 🔴',
  'work_orders/fields/dates/fields.Due Date',
  'work_orders/fields/dates/fields.SLA Due Date',
  'work_orders/fields/dates/fields.🚨 SLA Requested',
  'work_orders/fields/dates/fields.🚨 SLA Updated',
  'work_orders/fields/ar',
] as const;
export const FIELD_LOCKED_ROLES = [...REQUEST_MODE_DISPATCHER_ROLES, 'vr_officer'] as const;

/** Elise, 2026-10-22 (migration 0093): an OM Under Probation does not change
    who the work order is for — the Client and the FM are view-only for that
    role. Its own list, apart from 0085's, because the wave-c test pins that
    list to 0085's file; Admin › Roles or Adjust can loosen it per person. */
export const PROBATION_LOCKED_FIELD_PATHS = [
  'work_orders/fields/client/fields.Client',
  'work_orders/fields/client/fields.22. FM',
] as const;
export const PROBATION_FIELD_LOCKED_ROLES = ['om_probation'] as const;

/** Elise, 2026-10-27 (migration 0097): no dispatcher changes the Client or
    the FM — OM and Senior OM join probation on the same two paths
    (PROBATION_LOCKED_FIELD_PATHS). Raising a work order is not changing it:
    Add work order lets anyone who may SEE these fields fill them
    (CREATE_FILLABLE_FIELD_KEYS, read by POST /work-orders), so the lock
    bites on the field editor, bulk edit and the import, not on creation. */
export const CLIENT_FM_LOCKED_ROLES = REQUEST_MODE_DISPATCHER_ROLES;
/** 2026-11-09 (0127): Client Portal Type joins them. The dispatchers cannot
    change it, but the Add work order form fills it from the client.
    2026-11-10 (0129): so do the fields DISPATCHER_INTAKE_LOCKED_FIELD_KEYS
    names — a dispatcher still types them when raising a work order. */
export const CREATE_FILLABLE_FIELD_KEYS = [
  'fields.Client',
  'fields.22. FM',
  'fields.Client Portal Type',
  'fields.35. WO Description',
  'fields.✅ Client AFM',
  'fields.Store',
  'fields.17. Address',
  'fields.Street Address',
  'fields.City',
  'fields.State',
  'fields.Zip Code',
  'fields.21. Comp',
  'fields.25. IVR Link',
  'fields.30. IVR Pin',
  // 2026-11-16 (0147): the account-team seats fill from the client's team as
  // the work order is raised, though only TL / ATL may change TL and ATL
  // afterwards and OM Under Probation changes no People field.
  'fields.AM',
  'fields.TL',
  'fields.ATL',
  'fields.OP Admin',
  'fields.Sales Owner',
  // 2026-11-16 (0151): OM Under Probation is view-only on the Dates, but
  // still types the three Add work order asks for when raising one.
  'fields.Date-Time Received',
  'fields.Due Date',
  'fields.SLA Due Date',
  // 2026-12-27 (0271): what the problem is, and whether it is a recall.
  'fields.Sub Category',
  'fields.Problem Type',
  'fields.Problem Type Other',
  'fields.Is Recall',
  'fields.Original WO',
] as const;

/** Elise, 2026-11-16 (migration 0147): only a TL or an ATL changes the TL and
    ATL seats on a work order (super admins always may). Paths are
    `fieldPermKey` of each key. */
export const TEAM_LEAD_FIELD_KEYS = ['fields.TL', 'fields.ATL'] as const;
export const TEAM_LEAD_FIELD_EDIT_ROLES = ['tl', 'atl'] as const;
/** 0147: OM Under Probation is view-only on the whole People section. */
export const PROBATION_PEOPLE_LOCK_PATH = 'work_orders/fields/people';
/** 2026-11-16 (0154): all three dispatcher tiers — OM, Senior OM, OM Under
    Probation — are view-only on the whole People section. */
export const PEOPLE_LOCKED_ROLES = REQUEST_MODE_DISPATCHER_ROLES;

/** Elise, 2026-11-10 (migration 0129): what the work order IS — its
    description, the client's AFM, the store, where it is (the address and
    its parts, which fill from it), the Comp and the IVR link and PIN — is
    view-only for the three dispatcher tiers (CLIENT_FM_LOCKED_ROLES) once the
    work order exists. Raising one still takes them (CREATE_FILLABLE_FIELD_KEYS).
    Paths are `fieldPermKey` of each key; the test pins them to 0129's file. */
export const DISPATCHER_INTAKE_LOCKED_FIELD_KEYS = [
  'fields.35. WO Description',
  'fields.✅ Client AFM',
  'fields.Store',
  'fields.17. Address',
  'fields.Street Address',
  'fields.City',
  'fields.State',
  'fields.Zip Code',
  'fields.21. Comp',
  'fields.25. IVR Link',
  'fields.30. IVR Pin',
] as const;

/** Elise, 2026-12-27 (migration 0271): the same for what the problem is and
    whether it is a recall. The Trade itself is `tradeRules.ts`. */
export const DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS = [
  'fields.Sub Category',
  'fields.Problem Type',
  'fields.Problem Type Other',
  'fields.Is Recall',
  'fields.Original WO',
] as const;

/** Elise, 2026-11-09 (migration 0127): the All-fields sections each group may
    only read. OP Admin: AR, QC, Payments, Invoicing, plus Not fully paid on
    its own (the rest of Finances stays), and it no longer requests payments.
    The dispatcher tiers: QC, Invoicing, Integrations. */
export const OP_ADMIN_LOCKED_FIELD_SECTIONS = ['ar', 'qc', 'payments', 'invoicing'] as const;
export const OP_ADMIN_LOCKED_FIELD_PATHS = ['work_orders/fields/finances/fields.1. Not Fully Paid'] as const;
export const DISPATCHER_LOCKED_FIELD_SECTIONS_0127 = ['qc', 'invoicing', 'integrations'] as const;
export function fillableOnCreate(catalogueKey: string): boolean {
  return (CREATE_FILLABLE_FIELD_KEYS as readonly string[]).includes(catalogueKey);
}

// ── M5 · the status follows the quote ────────────────────────────────────────
// The lifecycle (docs/lifecycle.ts): Quote Ready → Waiting for Approval when
// the quote goes to the client; → Approved when the client says yes. A
// decline sends the work order back to Waiting for Quote (Yoda: re-quote in a
// new round). Matched by name, and a status that does not exist is skipped.

export type QuoteEvent =
  | 'submitted_for_correction'
  | 'sent'
  | 'client_approved'
  | 'client_declined'
  | 'client_declined_bfi'
  | 'manager_rejected';

export const QUOTE_EVENT_STATUS_NAME: Record<QuoteEvent, string> = {
  // A dispatcher's Submit for correction puts the work order in Quote Ready
  // directly — no status request (Elise, 2026-11-16). The Quote Ready gate
  // still runs (a submitted quote with data and an approved photo).
  submitted_for_correction: 'Quote Ready',
  sent: 'Waiting for Approval',
  client_approved: 'Approved',
  // A challenged quote is re-quoted (Elise, 2026-10-29).
  client_declined: 'Waiting for Quote',
  // Bill for incurred only: the job ends at the incurred work, in its own
  // status (0213, Elise 2026-12-07; it was Done).
  client_declined_bfi: 'BFI',
  // A manager's Reject with note, or the dispatcher's Take back to edit
  // (2026-12-27), sends the quote back to draft, and the work
  // order back to Waiting for Quote (Elise, 2026-11-13).
  manager_rejected: 'Waiting for Quote',
};

/** Statuses a quote event may move the work order FROM. A work order that is
    already further along (scheduled, on site, done, cancelled) stays put:
    a late decision never pulls it backwards. */
const QUOTE_EVENT_FROM: Record<QuoteEvent, readonly string[]> = {
  submitted_for_correction: ['Open', 'Assessment Sched', 'On Site (Assessment)', 'Return Trip Needed', 'Waiting for Quote'],
  sent: ['Open', 'Assessment Sched', 'On Site (Assessment)', 'Return Trip Needed', 'Waiting for Quote', 'Quote Ready', 'Waiting for Advice'],
  client_approved: ['Waiting for Quote', 'Quote Ready', 'Waiting for Advice', 'Waiting for Approval'],
  client_declined: ['Quote Ready', 'Waiting for Advice', 'Waiting for Approval', 'Approved'],
  client_declined_bfi: ['Waiting for Quote', 'Quote Ready', 'Waiting for Advice', 'Waiting for Approval', 'Approved', 'Done'],
  manager_rejected: ['Quote Ready', 'Waiting for Advice', 'Waiting for Approval'],
};

/** The status a quote event moves the work order to, or null to leave it. */
export function quoteEventStatusName(event: QuoteEvent, currentStatusName: string | null | undefined): string | null {
  const target = QUOTE_EVENT_STATUS_NAME[event];
  const cur = (currentStatusName ?? '').trim().toLowerCase();
  if (cur === '' || cur === target.toLowerCase()) return null;
  return QUOTE_EVENT_FROM[event].some((s) => s.toLowerCase() === cur) ? target : null;
}

/** M6: recording the client's approval needs evidence — a note or a file. */
export const CLIENT_APPROVAL_EVIDENCE_CODE = 'CLIENT_APPROVAL_EVIDENCE';

// ── M8 · a visit's status follows its stamps ─────────────────────────────────

export type VisitStampStatus = 'planned' | 'checked_in' | 'checked_out';

export interface VisitStamps {
  status: VisitStampStatus;
  checked_in_at: string | null;
  checked_out_at: string | null;
}

/**
 * The visit after a write. Typed stamps are applied first; a status move then
 * fills only the stamp it needs that is still EMPTY (now) — a time somebody
 * typed is never overwritten. Moving back to checked in clears the
 * check-out, moving to planned clears both (that is what those moves mean).
 * The status is then read off the stamps: a check-out stamp is checked out,
 * a check-in stamp alone is checked in, neither is planned.
 */
export function nextVisitStamps(
  cur: VisitStamps,
  patch: { status?: VisitStampStatus; checked_in_at?: string | null; checked_out_at?: string | null },
  now: string,
): VisitStamps {
  let inAt = patch.checked_in_at !== undefined ? patch.checked_in_at : cur.checked_in_at;
  let outAt = patch.checked_out_at !== undefined ? patch.checked_out_at : cur.checked_out_at;
  if (patch.status !== undefined && patch.status !== cur.status) {
    if (patch.status === 'planned') {
      if (patch.checked_in_at === undefined) inAt = null;
      if (patch.checked_out_at === undefined) outAt = null;
    } else if (patch.status === 'checked_in') {
      inAt = inAt ?? now;
      if (patch.checked_out_at === undefined) outAt = null;
    } else {
      outAt = outAt ?? now;
    }
  }
  const status: VisitStampStatus = outAt ? 'checked_out' : inAt ? 'checked_in' : 'planned';
  return { status, checked_in_at: inAt, checked_out_at: outAt };
}

// ── M9 · honest progress, no cancel once billed ──────────────────────────────

export const CANCEL_BILLED_CODE = 'CANCEL_BILLED';

/** Why Cancel is refused, or null. An invoice sent or paid, or a vendor
    payment paid, means money moved: the work order is past cancelling. */
export function cancelBlockedReason(state: { invoiceStatuses: readonly string[]; paidPayments: number }): string | null {
  if (state.invoiceStatuses.some((s) => s === 'paid')) return 'The client invoice is paid — a billed work order cannot be cancelled.';
  if (state.invoiceStatuses.some((s) => s === 'sent')) return 'The client invoice has been sent — void it before cancelling the work order.';
  if (state.paidPayments > 0) return 'A vendor payment on this work order is paid — a paid work order cannot be cancelled.';
  return null;
}

// ── M31 · reopen ─────────────────────────────────────────────────────────────

/** A status whose name says cancelled ("Cancelled / Postponed"). The Cancel
    button moves there; so can the status menu, a rejected acceptance or an
    approved status request — none of which leave a cancel stamp. */
export function isCancelStatusName(name: string | null | undefined): boolean {
  return /^cancel/i.test((name ?? '').trim());
}

/** Statuses besides a Cancel… one that Reopen takes a work order out of
    (Elise, 2026-11-17): a finished job that has to be worked again. Since
    2026-12-24 (Elise) not Dispatcher Completed nor Ops Completed: a completed
    job is reopened in ClickUp and OBI follows (completedLock.ts). */
export const REOPEN_DONE_STATUS_NAMES: readonly string[] = ['Done', 'BFI'];

/** Reopen is offered (and accepted) for a work order in one of these. */
export function isReopenableStatusName(name: string | null | undefined): boolean {
  if (isCancelStatusName(name)) return true;
  const n = (name ?? '').trim().toLowerCase();
  return REOPEN_DONE_STATUS_NAMES.some((s) => s.toLowerCase() === n);
}

/** Where Reopen takes a work order (Elise, 2026-10-29): back to Open, the
    start of the workflow, whatever it was before the cancel. */
export const REOPEN_STATUS_NAME = 'Open';

/** A cancelled work order leaves its Cancel… status only through Reopen,
    which asks why. A plain status move out of it is refused with this code. */
export const REOPEN_REQUIRED_CODE = 'REOPEN_REQUIRED';
export const REOPEN_REQUIRED_MESSAGE =
  'This work order is cancelled. Reopen it with the Reopen button, which asks why — it goes back to Open.';

/** The status a reopen returns to: the one the cancel moved the work order
    out of. Null when it was never moved (no cancel status) or nothing says. */
export function statusBeforeCancel(
  rows: readonly { before?: { status_id?: string | null; status_name?: string | null } | null; after?: { status_name?: string | null } | null }[],
): { status_id: string; status_name: string | null } | null {
  for (const r of rows) {
    const to = r.after?.status_name ?? '';
    if (/^cancel/i.test(to.trim()) && r.before?.status_id) {
      return { status_id: r.before.status_id, status_name: r.before.status_name ?? null };
    }
  }
  return null;
}

// ── The client's decline, three kinds (0109; 0213, Elise 2026-12-07) ────────
// Whatever the kind, the quote comes back to the dispatcher as a draft to
// edit and submit for correction again.
// bfi           — bill for incurred only: the Incurred section stays, the
//                 round's proposed options come off the live quote (kept,
//                 restorable with "Restore removed options"), Bill For Incurred
//                 is ticked and the work order moves to BFI.
// sent_as_quote — usually the answer to an increase asked on site: back to
//                 Waiting for Quote.
// challenged    — the client pushes back: back to Waiting for Quote.
export type QuoteDeclineKind = 'bfi' | 'sent_as_quote' | 'challenged';
export const QUOTE_DECLINE_KINDS: readonly QuoteDeclineKind[] = ['bfi', 'sent_as_quote', 'challenged'];
export const QUOTE_DECLINE_KIND_LABEL: Record<QuoteDeclineKind, string> = {
  bfi: 'BFI',
  sent_as_quote: 'Send as quote',
  challenged: 'Quote challenged',
};
/** The work-order status event a decline of this kind follows. */
export function quoteDeclineEvent(kind: QuoteDeclineKind): QuoteEvent {
  return kind === 'bfi' ? 'client_declined_bfi' : 'client_declined';
}

// ── The status groups of the Work Orders list ────────────────────────────────

/** The order of the groups when a list is grouped by status (Elise,
    2026-12-03): what needs a dispatcher first. Statuses not named here follow,
    in their own order (status.position). Matched by name, case folded. */
export const STATUS_GROUPING_ORDER = [
  'Open',
  'Waiting for Quote',
  'Return Trip Needed',
  'Approved',
  'On Site (Assessment)',
  'On Site (Job)',
  'Assessment Sched',
  'Job Sched',
  'Waiting for Parts',
  'Waiting for Approval',
  'Waiting for Advice',
  'Quote Ready',
  'Done',
  'BFI',
  'Dispatcher Completed',
  'Ops Completed',
] as const;
