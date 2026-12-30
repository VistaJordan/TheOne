// Rules 11.2.1 / 11.2.2 — the "Quoting & Parts" gate (pausing the job) —
// and rules 11.3.1–11.3.4 — completion, split in two on 2026-12-03 (Elise).
//
// Statuses that cannot be entered empty-handed:
//   11.2.1  Quote Ready needs the work order's quote to carry data, and —
//           since 2026-10-22 (Elise) — the quote SUBMITTED for approval (it
//           has left draft) and at least one APPROVED picture on the work
//           order (an image that passed the 1.3.x review, on the Drive tab) —
//           since 2026-12-20 (Elise) an approved BEFORE picture.
//           (Waiting for Quote needs nothing — it is where the quote is
//           still owed.)
//   11.2.2  Waiting for Parts and Please Order Parts need the Parts Required
//           list, so the person is asked to type the parts before the move.
//   11.3.1  Done ("Done / Incurred" until 0194) needs a visit that checked in
//           AND out, nothing else.
//   11.3.x  Ops Completed (0194), after Done, needs everything else too: the
//           quote corrected by a manager, an APPROVED after photo and an
//           approved sign-off (Bill For Incurred: before photo and sign-off).
//           Payments are not asked about, as before.
//   billing Ready to Invoice, Invoiced Not Paid and Invoiced are entered from
//           Ops Completed (or each other). Work orders already in Done when
//           0194 ran (`task.done_before_ops`) go there from Done, as before.
//
// The check itself needs the database (apps/api/src/services/statusGates.ts,
// which every status-change path calls: the single move, the bulk move, a
// status-change REQUEST and its approval, and an automation's status action).
// This file is the vocabulary both sides share: which status opens which
// gate, what "filled" means, and the sentence the person reads.

import { completionProofMissing } from './attachments';

/** Bag key of rule 11.2.2's Parts_Required_List — a long-text field in the
    Overview section (migration 0035 / seed.ts). */
export const PARTS_REQUIRED_KEY = 'Parts Required';

/** Rule 11.2.1's target. Matched by name, like isQuoteOwed and the Ecotrak
    push table: the status vocabulary (0020) is the contract. */
export const QUOTE_READY_STATUS_NAME = 'Quote Ready';

/** Rule 11.2.2's targets. */
export const PARTS_GATED_STATUS_NAMES: readonly string[] = ['Waiting for Parts', 'Please Order Parts'];

/** Elise, 2026-12-02 · "Technician buys the materials": a checkbox on the
    Parts tab (migration 0190). Ticked, the work order may wait for parts with
    no parts request, because the technician is buying them; Please Order
    Parts still needs the request (we are the ones ordering). */
export const TECH_BUYS_PARTS_KEY = 'Tech Buys Materials';
export const TECH_BUYS_PARTS_LABEL = 'Technician buys the materials';
// 2026-12-02 · both parts statuses (Elise: the tech ordered, no POP request).
export const TECH_BUYS_OK_STATUS_NAMES: readonly string[] = ['Waiting for Parts', 'Please Order Parts'];

export function techBuysTicked(value: unknown): boolean {
  return value === true || String(value ?? '').trim().toLowerCase() === 'true';
}

/** The parts gate for `targetStatusName`: the parts request filled, or, for
    Waiting for Parts, the technician buying the materials. */
export function partsGateMet(targetStatusName: string | null | undefined, partsValue: unknown, techBuys: unknown): boolean {
  return partsRequiredFilled(partsValue) || (techBuysTicked(techBuys) && lowerIn(TECH_BUYS_OK_STATUS_NAMES, targetStatusName));
}

/** Rule 11.3.1's target: the technician has left. */
export const DONE_STATUS_NAME = 'Done';
/** What Done was called until 0194; audit rows from before still say it. */
export const LEGACY_DONE_STATUS_NAME = 'Done / Incurred';
/** 0194 · the dispatcher has filled everything; billing starts here. */
export const OPS_COMPLETED_STATUS_NAME = 'Ops Completed';
/** 0213 (Elise, 2026-12-07) · the client declined the quote and pays for the
    incurred work only. Ops Completed from here asks for no payment and no
    after photo (the BFI proof: a before photo and the sign-off). */
export const BFI_STATUS_NAME = 'BFI';
/** 0213 · everything Ops Completed asks for is in, the quote is submitted for
    correction and waits for a manager: the manager is the bottleneck now. */
export const DISPATCHER_COMPLETED_STATUS_NAME = 'Dispatcher Completed';

/** A status name out of the history, as the status is called today. */
export function statusNameToday(name: string): string {
  return name.trim().toLowerCase() === LEGACY_DONE_STATUS_NAME.toLowerCase() ? DONE_STATUS_NAME : name;
}

export function isDoneStatus(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === DONE_STATUS_NAME.toLowerCase();
}
export function isOpsCompletedStatus(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === OPS_COMPLETED_STATUS_NAME.toLowerCase();
}
/** Elise, 2026-12-30 · asked before a work order is marked Bill for incurred. */
export const BFI_CONFIRM_TITLE = 'Bill for incurred only?';
export const BFI_CONFIRM_TEXT =
  'When a work order is bill for incurred, only the work in the Incurred part of the quote is billed. The proposed part is removed from the quote as soon as you confirm.';

export function isBfiStatus(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === BFI_STATUS_NAME.toLowerCase();
}
export function isDispatcherCompletedStatus(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === DISPATCHER_COMPLETED_STATUS_NAME.toLowerCase();
}
/** The finished statuses before Ops Completed (0213): the work is done, but
    something is still to fill or to correct. Not billable, quote still open. */
export function isPreOpsStatus(name: string | null | undefined): boolean {
  return isDoneStatus(name) || isBfiStatus(name) || isDispatcherCompletedStatus(name);
}

/** A Bill For Incurred job, for what Ops Completed asks (Elise, 2026-12-09):
    the Bill For Incurred box ticked, OR the work order sits in BFI, OR it sits
    in Dispatcher Completed having come from BFI. The status alone counts: a
    manager may pick BFI by hand without the box, and the job must still be
    asked for no payment and no after photo. Pure. */
export function isBfiJob(state: {
  bfiField: unknown;
  currentStatus: string | null | undefined;
  enteredDispatcherCompletedFrom?: string | null;
}): boolean {
  const f = state.bfiField;
  if (f === true || String(f ?? '').trim().toLowerCase() === 'true') return true;
  if (isBfiStatus(state.currentStatus)) return true;
  return isDispatcherCompletedStatus(state.currentStatus) && isBfiStatus(state.enteredDispatcherCompletedFrom);
}

/** Bag key of rule 11.3.2's Final_Vendor_Cost: the work order's Cost — the
    same field rules 1.5.1 / 1.5.2 hold against the NTE. */
export const FINAL_COST_KEY = '34. Cost';

export type StatusGate = 'quote' | 'parts' | 'done' | 'ops' | 'billing';

/** The Quote Ready gate's checks (11.2.1, widened 2026-10-22), in order:
    the quote carries data, it was submitted (left draft), an approved
    BEFORE picture is on file (Elise, 2026-12-20: any approved picture
    until then). */
export type QuoteGateCheck = 'quote' | 'quote_submitted' | 'before_photo';
export const QUOTE_GATE_CHECKS: readonly QuoteGateCheck[] = ['quote', 'quote_submitted', 'before_photo'];

/** The Done gate's one check. */
export type DoneGateCheck = 'visit';
export const DONE_GATE_CHECKS: readonly DoneGateCheck[] = ['visit'];

/** The Ops Completed gate's checks, in the order they are listed. A BFI job
    has 'bfi_proof' in place of 'after_photo' and 'signoff'. */
export type OpsGateCheck = DoneGateCheck | 'on_hold' | 'quote' | 'quote_submitted' | 'quote_corrected' | 'quote_client_approved' | 'payment' | 'after_photo' | 'signoff' | 'bfi_proof';
export const OPS_GATE_CHECKS: readonly OpsGateCheck[] = ['visit', 'quote_corrected', 'payment', 'after_photo', 'signoff'];

/** Any check a gate can report missing (`details.missing` on the 409). */
export type GateCheck = OpsGateCheck | QuoteGateCheck | 'ops_completed';

/** GET /work-orders/:id/ops-pending — what stands between a work order and
    Ops Completed. */
export interface OpsPending {
  missing: OpsGateCheck[];
  /** In Done since before 0194: billed from Done, under the old rules. */
  done_before_ops: boolean;
  /** Elise, 2026-12-14 · a BFI job (isBfiJob): the client is not asked. */
  bfi?: boolean;
  /** 2026-12-24 · its last status change took it out of Ops Completed, so it
      does not move there by itself again (completedLock.ts). */
  taken_out?: boolean;
}

/** `details.code` on the 409 a refused move returns; `details.gate` says which. */
export const STATUS_GATE_ERROR_CODE = 'STATUS_GATE';

/** The billing statuses: entered from Ops Completed or from each other. */
export const INVOICING_GATED_STATUS_NAMES: readonly string[] = ['Ready to Invoice', 'Invoiced Not Paid', 'Invoiced'];

/** Elise, 2026-12-18 · statuses FILTERED under another group than the one
    they are stored in (lower-case name → group code): Ops Completed, Ready to
    Invoice and Invoiced under Closed, Invoiced Not Paid under Done. A filter
    `Status group is` (eq / in) lists such a status only when it names the
    group here, never under its stored group. The stored group is unchanged
    (gates and money rules read it), and "is not …" (not_in) keeps reading the
    stored group (the Sales board's "not Closed" still means not cancelled). */
export const STATUS_FILTER_GROUP: Readonly<Record<string, string>> = {
  [OPS_COMPLETED_STATUS_NAME.toLowerCase()]: 'closed',
  'ready to invoice': 'closed',
  invoiced: 'closed',
  'invoiced not paid': 'done',
};

/** The statuses of the Done and Invoiced phases (PHASE_BY_STATUS_NAME):
    "done or later". Listed here, not read from the phase map, so this file
    keeps no import of the barrel; tests/uat-wave-c.test.ts pins the two
    together. */
export const DONE_OR_LATER_STATUS_NAMES: readonly string[] = [
  'Ready to Invoice',
  'Done',
  'BFI',
  'Dispatcher Completed',
  'Ops Completed',
  'Invoiced Not Paid',
  'Invoiced',
];

const lowerIn = (list: readonly string[], name: string | null | undefined): boolean => {
  if (!name) return false;
  const n = name.trim().toLowerCase();
  return list.some((s) => s.toLowerCase() === n);
};

/** Is this status in the done group or later (Done / Invoiced phases)? */
export function isDoneOrLaterStatus(statusName: string | null | undefined): boolean {
  return lowerIn(DONE_OR_LATER_STATUS_NAMES, statusName);
}

/** Ops Completed or a billing status: everything has been filled. */
export function isOpsOrLaterStatus(statusName: string | null | undefined): boolean {
  return isDoneOrLaterStatus(statusName) && !isPreOpsStatus(statusName);
}

/** The same, as a list (the quotes a client's tax box leaves alone, 0245). */
export const OPS_OR_LATER_STATUS_NAMES: readonly string[] = DONE_OR_LATER_STATUS_NAMES.filter((n) => !isPreOpsStatus(n));

/** Which gate, if any, stands in front of a status. Names compare
    case-insensitively so a re-capitalised status keeps its rule.
    `currentStatusName` (when the caller knows it) opens the billing statuses
    to a work order in Ops Completed or already in one of them; the work orders
    0194 left in Done are the caller's to exempt (`done_before_ops`). */
export function statusGateFor(
  targetStatusName: string | null | undefined,
  currentStatusName?: string | null,
): StatusGate | null {
  if (!targetStatusName) return null;
  const n = targetStatusName.trim().toLowerCase();
  if (n === QUOTE_READY_STATUS_NAME.toLowerCase()) return 'quote';
  if (PARTS_GATED_STATUS_NAMES.some((s) => s.toLowerCase() === n)) return 'parts';
  if (isDoneStatus(n)) return 'done';
  if (isOpsCompletedStatus(n)) return lowerIn(INVOICING_GATED_STATUS_NAMES, currentStatusName) ? null : 'ops';
  if (lowerIn(INVOICING_GATED_STATUS_NAMES, n)) {
    return isOpsOrLaterStatus(currentStatusName) ? null : 'billing';
  }
  return null;
}

// ── M3 · a gated status holds its field ──────────────────────────────────────
// The gates above are checked on ENTRY. While the work order stays in the
// gated status, emptying what the gate asked for would leave it somewhere it
// could not have entered: Parts Required while it waits for parts, the Cost,
// and the quote from Ops Completed on, the quote in Quote Ready.

/** The gate that holds `jsonKey` while the work order sits in
    `currentStatusName`, when `nextValue` would empty it; null = the write is
    fine. Bag json keys (no `fields.` prefix). */
export function gateHoldingField(
  currentStatusName: string | null | undefined,
  jsonKey: string,
  nextValue: unknown,
  /** The bag as the save leaves it (2026-12-02: the tech-buys tick and the
      parts request stand in for each other in Waiting for Parts). */
  bagAfter?: Record<string, unknown> | null,
): StatusGate | null {
  if (jsonKey === PARTS_REQUIRED_KEY && lowerIn(PARTS_GATED_STATUS_NAMES, currentStatusName)) {
    return partsGateMet(currentStatusName, nextValue, bagAfter?.[TECH_BUYS_PARTS_KEY]) ? null : 'parts';
  }
  if (jsonKey === TECH_BUYS_PARTS_KEY && lowerIn(PARTS_GATED_STATUS_NAMES, currentStatusName)) {
    return partsGateMet(currentStatusName, bagAfter?.[PARTS_REQUIRED_KEY], nextValue) ? null : 'parts';
  }
  if (jsonKey === FINAL_COST_KEY && isOpsOrLaterStatus(currentStatusName)) {
    return costFilled(nextValue) ? null : 'ops';
  }
  return null;
}

/** Does this status require the quote to keep its data (11.2.1 / 11.3.3)? */
export function statusHoldsQuote(currentStatusName: string | null | undefined): boolean {
  if (!currentStatusName) return false;
  return currentStatusName.trim().toLowerCase() === QUOTE_READY_STATUS_NAME.toLowerCase() || isOpsOrLaterStatus(currentStatusName);
}

/** The sentence for a refused clear (409 STATUS_GATE, `details.held: true`). */
export function describeGateHold(what: string, statusName: string): string {
  return `${what} cannot be emptied while the work order is in ${statusName} — move it out of ${statusName} first.`;
}

/** "NOT NULL" for the cost (11.3.2): a number, or text that reads as one —
    "$1,610.00" counts, "" and "TBD" do not. Zero is a value: a job can cost
    nothing (a warranty visit) and still be done. */
export function costFilled(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === 'boolean') return false;
  if (typeof value === 'number') return Number.isFinite(value);
  const s = String(value).replace(/[$,\s]/g, '');
  return s !== '' && Number.isFinite(Number(s));
}

/** Which of the Ops Completed gate's checks fail, given what the caller knows:
    `visitComplete` = some visit has both stamps, `quoteFilled` =
    quoteSectionsHaveData, `quoteSubmitted` = the quote left draft,
    `quoteCorrected` = a manager has been through it, `proof` = the BFI
    checkbox and the kinds of the APPROVED files. Empty = the move may go ahead. */
export function opsGateMissing(state: {
  visitComplete: boolean;
  quoteFilled: boolean;
  quoteSubmitted: boolean;
  quoteCorrected: boolean;
  /** `quoteClientApprovalOwed` */
  clientApprovalOwed: boolean;
  /** `technicianPaid` */
  paid: boolean;
  proof: { bfi: unknown; approvedKinds: readonly string[] };
  /** 0278 · the On Hold tick. */
  onHold?: boolean;
}): OpsGateCheck[] {
  const missing: OpsGateCheck[] = [];
  if (state.onHold) missing.push('on_hold');
  if (!state.visitComplete) missing.push('visit');
  if (!state.quoteFilled) missing.push('quote');
  else if (!state.quoteSubmitted) missing.push('quote_submitted');
  else if (!state.quoteCorrected) missing.push('quote_corrected');
  else if (state.clientApprovalOwed) missing.push('quote_client_approved');
  if (!state.paid) missing.push('payment');
  missing.push(...completionProofMissing(state.proof.bfi, state.proof.approvedKinds));
  return missing;
}

/** 0213 · Dispatcher Completed: everything Ops Completed asks for is in but
    the manager's correction — the quote is submitted and waits for it — or
    (Elise, 2026-12-27) but the client's approval of a corrected quote, which
    the manager gets and records. */
export function dispatcherCompletedReady(
  missing: readonly OpsGateCheck[],
  quoteStatus: string | null | undefined,
  bfi = false,
): boolean {
  const s = (quoteStatus ?? '').trim().toLowerCase();
  // Elise, 2026-12-14 · on a BFI job a quote already sent to the client also
  // waits for the manager: it is corrected again as BFI, never decided there.
  const waiting = s === 'pending_correction' || s === 'pending_approval' || (bfi && s === 'sent');
  if (missing.length !== 1) return false;
  return (waiting && missing[0] === 'quote_corrected') || missing[0] === 'quote_client_approved';
}

/** "Submitted" for the Quote Ready gate: the quote has left draft —
    pending_correction (a dispatcher's Submit for correction), pending_approval,
    approved, sent, or decided by the client. A quote sent back to draft by
    an edit (Wave A #8) or a rejection counts as not submitted again. */
export function quoteSubmitted(status: string | null | undefined): boolean {
  return typeof status === 'string' && status.trim() !== '' && status.trim().toLowerCase() !== 'draft';
}

/** Corrected, for Ops Completed (Elise, 2026-12-03): a manager has been through
    the quote, so it is approved, sent or decided by the client. One still
    waiting for correction or for approval is not. */
export function quoteCorrected(status: string | null | undefined): boolean {
  return ['approved', 'sent', 'client_approved', 'client_declined'].includes((status ?? '').trim().toLowerCase());
}

/** Corrected, above the NTE, and the client has not answered yet (2026-12-03).
    A quote from before correction paths (null) is not asked. */
/** Corrected on a BFI job (Elise, 2026-12-14): the client is not asked, so the
    manager's Mark as correct is the last step — a quote that was SENT before
    the job became BFI is not corrected yet; the manager corrects it as BFI. */
export function quoteCorrectedForBfi(status: string | null | undefined): boolean {
  return ['approved', 'client_approved', 'client_declined'].includes((status ?? '').trim().toLowerCase());
}

export function quoteClientApprovalOwed(status: string | null | undefined, path: string | null | undefined): boolean {
  return (path === 'ios' || path === 'off_site') && (status === 'approved' || status === 'sent');
}

/** The Ops Completed payment check (Elise, 2026-12-03): a J payment approved or
    paid; none on a Bill For Incurred job (0213). "Not Fully Paid" ticked says
    the payment is known to be missing, "No Cost" ticked (0198) says there is
    nothing to pay, and a Cost with no payment request was paid outside OBI: all
    three pass. */
export const NOT_FULLY_PAID_KEY = '1. Not Fully Paid';
export const NO_COST_KEY = 'No Cost';
/** What the ClickUp task is told when it is ticked (Elise, 2026-12-15). */
export const NO_COST_CLICKUP_COMMENT = 'There is no cost on this work order';

/** 0278 (Elise, 2026-12-29) · On hold: more is still to be added to the job, so
    it does not move on by itself. Ticked, Ops Completed lists 'on_hold' as
    missing whatever else is in, and Dispatcher Completed goes back to Done or
    BFI (opsAuto.ts). It holds no other status. In Ops Completed only a manager
    or a super admin ticks it, and the job goes back the same way; a job already
    being invoiced is not held by anyone (Elise, 2026-12-29). */
export const ON_HOLD_KEY = 'On Hold';
export const ON_HOLD_NOTE_KEY = 'On Hold Note';
export const ON_HOLD_TOO_LATE_CODE = 'ON_HOLD_TOO_LATE';
export const ON_HOLD_OPS_ROLES = ['atl', 'tl', 'am', 'admin'] as const;
export const ON_HOLD_OPS_SENTENCE = 'The work order is already Ops Completed. Only an ATL, TL, AM or Admin can put it on hold now.';
export const ON_HOLD_BILLING_SENTENCE = 'The work order is already being invoiced, so it cannot be put on hold.';

/** Why this person may not put a work order in this status on hold, or null. Pure. */
export function onHoldProblem(statusName: string | null | undefined, roleCode: string | null | undefined, isSuperAdmin: boolean): string | null {
  if (!isOpsOrLaterStatus(statusName)) return null;
  if (!isOpsCompletedStatus(statusName)) return ON_HOLD_BILLING_SENTENCE;
  const may = isSuperAdmin || (!!roleCode && (ON_HOLD_OPS_ROLES as readonly string[]).includes(roleCode));
  return may ? null : ON_HOLD_OPS_SENTENCE;
}

/** 0228 (Elise, 2026-12-09) · "No Charge" on the Finances card: we do not
    charge the client. Ticked, no status waits for a quote — every quote step
    of the Quote Ready and Ops Completed gates passes (the photo, the visit, the
    payment and the sign-off are still asked), nothing reminds anyone that a
    quote is owed, and the Client Quote field reads "No Charge", which the
    ClickUp sync carries to ClickUp's Client Quote. */
export const NO_CHARGE_KEY = 'No Charge';
export const NO_CHARGE_LABEL = 'No charge';
/** What the Client Quote field reads while No Charge is ticked. */
export const NO_CHARGE_CLIENT_QUOTE = 'No Charge';
export const CLIENT_QUOTE_KEY = 'Client Quote';

export function noChargeTicked(value: unknown): boolean {
  return value === true || String(value ?? '').trim().toLowerCase() === 'true';
}

/** The Client Quote value a No Charge change brings, or undefined to leave it.
    Ticking writes "No Charge" (over whatever was there); unticking empties the
    field only while it still reads "No Charge", so a quote text written since
    is kept. A Client Quote the same save sets wins (`setInSave`). Pure. */
export function noChargeClientQuote(change: {
  before: unknown;
  after: unknown;
  clientQuote: unknown;
  setInSave: boolean;
}): string | null | undefined {
  if (change.setInSave) return undefined;
  const was = noChargeTicked(change.before);
  const is = noChargeTicked(change.after);
  if (was === is) return undefined;
  const current = String(change.clientQuote ?? '').trim();
  if (is) return current === NO_CHARGE_CLIENT_QUOTE ? undefined : NO_CHARGE_CLIENT_QUOTE;
  return current === NO_CHARGE_CLIENT_QUOTE ? null : undefined;
}
export function technicianPaid(f: {
  jobPayment: boolean;
  anyPayment: boolean;
  anyRequest: boolean;
  bfi: unknown;
  notFullyPaid: unknown;
  noCost: unknown;
  cost: unknown;
}): boolean {
  const ticked = (v: unknown) => v === true || String(v ?? '').trim().toLowerCase() === 'true';
  // 0213 (Elise, 2026-12-07): a Bill For Incurred job asks for no payment.
  if (f.jobPayment || ticked(f.bfi) || ticked(f.notFullyPaid) || ticked(f.noCost)) return true;
  return !f.anyRequest && Number(String(f.cost ?? '').replace(/[$,\s]/g, '')) > 0;
}

/** Which of the Quote Ready gate's checks fail (11.2.1 as widened on
    2026-10-22): `quoteFilled` = quoteSectionsHaveData, `quoteSubmitted` =
    the quote left draft, `approvedBeforePhotos` = how many files with a
    file behind them were APPROVED as Before (the Drive tab's Before group,
    since 2026-12-20; the uploader's own approval counts). A quote with no data
    reports only 'quote' — submitting is the next step, not a second fault.
    Empty = the move may go ahead. */
export function quoteGateMissing(state: {
  quoteFilled: boolean;
  quoteSubmitted: boolean;
  approvedBeforePhotos: number;
}): QuoteGateCheck[] {
  const missing: QuoteGateCheck[] = [];
  if (!state.quoteFilled) missing.push('quote');
  else if (!state.quoteSubmitted) missing.push('quote_submitted');
  if (!(state.approvedBeforePhotos > 0)) missing.push('before_photo');
  return missing;
}

/** "NOT NULL" for a hand-typed list: something other than whitespace. A
    value that arrived as an array (a future list widget) counts when any
    entry is non-blank. */
export function partsRequiredFilled(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((v) => String(v ?? '').trim() !== '');
  return String(value).trim() !== '';
}

/** What "the quote contains data" means (11.2.1): at least one line item, or
    at least one "Required is to…" scope line, in any section. An empty
    draft (the incurred section every quote opens with) is NOT data — it is
    what createQuote leaves behind before anyone types. The API asks the
    same question in SQL (services/statusGates.ts); the browser asks it of
    the Quote payload to tag the pick before the click. */
export function quoteSectionsHaveData(
  sections: readonly { lines?: readonly unknown[]; scope_lines?: readonly unknown[] }[] | null | undefined,
): boolean {
  if (!sections) return false;
  return sections.some(
    (s) => (s.lines?.length ?? 0) > 0 || (s.scope_lines?.some((l) => String(l ?? '').trim() !== '') ?? false),
  );
}

/** Short on purpose (Jack, 2026-11-16): "Must CICO", "Must add 1 after pic". */
const CHECK_TEXT: Record<GateCheck, string> = {
  visit: 'Must CICO',
  on_hold: 'Must remove the hold',
  quote: 'Must have a quote',
  quote_submitted: 'Must submit the quote',
  quote_corrected: 'Must have the quote corrected by a manager',
  quote_client_approved: 'Must have the quote approved by the client',
  payment: 'Must have an approved J payment',
  before_photo: 'Must add 1 approved before pic',
  after_photo: 'Must add 1 approved after pic',
  signoff: 'Must add the approved sign-off',
  bfi_proof: 'Must add 1 approved before pic',
  ops_completed: 'Must be Ops Completed first',
};

const CHECK_TAG: Record<GateCheck, string> = {
  visit: 'Needs check-out',
  on_hold: 'On hold',
  quote: 'Needs quote',
  quote_submitted: 'Needs quote submitted',
  quote_corrected: 'Needs quote corrected',
  quote_client_approved: 'Needs client approval',
  payment: 'Needs J payment',
  before_photo: 'Needs before photo',
  after_photo: 'Needs after photo',
  signoff: 'Needs sign-off',
  bfi_proof: 'Needs before photo',
  ops_completed: 'Needs Ops Completed',
};

/** One step as the person reads it ("Must CICO"). */
export function gateStepText(check: GateCheck): string {
  return CHECK_TEXT[check];
}

/** "Missing steps" (Elise / Jack, 2026-11-16): a refusal reads "Missing
    steps:" (or "Missing step:") and then one "- " line per step, which the
    web draws as a bulleted list (MessageLines). The status is not repeated:
    the person just picked it. */
export function missingStepsText(steps: readonly string[]): string {
  const clean = steps.map((s) => s.trim().replace(/\.$/, '')).filter((s) => s !== '');
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return `${clean.length === 1 ? 'Missing step' : 'Missing steps'}:\n${clean.map((s) => `- ${cap(s)}`).join('\n')}`;
}

const GATE_CHECKS: Record<Exclude<StatusGate, 'parts'>, readonly GateCheck[]> = {
  quote: QUOTE_GATE_CHECKS,
  done: DONE_GATE_CHECKS,
  ops: OPS_GATE_CHECKS,
  billing: ['ops_completed'],
};

/** The sentence the person sees when a move is refused. For every gate but
    the parts one, `missing` narrows it to what is actually absent (every
    check when unknown). */
export function describeStatusGate(
  gate: StatusGate,
  statusName: string,
  missing?: readonly GateCheck[],
): string {
  if (gate === 'parts') {
    // 2026-12-02 · say where: the parts request is the Parts tab.
    return missingStepsText([
      lowerIn(TECH_BUYS_OK_STATUS_NAMES, statusName)
        ? `Fill the parts request on the Parts tab, or tick "${TECH_BUYS_PARTS_LABEL}" there`
        : 'Fill the parts request on the Parts tab',
    ]);
  }
  const all = GATE_CHECKS[gate];
  const checks = missing && missing.length > 0 ? missing : all;
  return missingStepsText(checks.map((c) => CHECK_TEXT[c]));
}

/** The short tag the status menu draws on a pick the gate would refuse. */
export function statusGateTag(gate: StatusGate, missing?: readonly GateCheck[]): string {
  if (gate === 'parts') return 'Needs parts';
  if (missing && missing.length === 1) return CHECK_TAG[missing[0]];
  if (gate === 'quote' && !missing) return 'Needs quote';
  return 'Not ready';
}
