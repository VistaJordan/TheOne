// Where Submit takes a quote (Elise, 2026-10-22): a dispatcher's quote is
// not asked for approval straight away — a manager corrects it first. So a
// dispatcher's Submit reads "Submit for correction" and lands the quote in
// `pending_correction`. Since 2026-10-27 (Elise: "1 dispatcher, then 1
// manager, then the client") a manager with the approve grant does not
// submit at all: they review it and click Send to client, which approves it
// on the way (since 2026-11-04 a submitted quote is locked, so a change is a
// Reject back to draft; quotes have no maker ≠ checker any more). "Submit for approval" (→ `pending_approval`) is left for
// someone who may edit quotes but not approve them. A dispatcher cannot
// press Submit while the quote waits for correction.
//
// 2026-12-03 (Elise): every Submit goes for correction, and marking a quote as
// correct and sending it to the client are two clicks (quotePath.ts).
//
// Pure: the API decides the transition with it and the builder draws the
// button's label from the `submit_target` it is handed on QuotePermissions.
import type { QuotePath } from './quotePath';

export type QuoteSubmitFrom = 'draft' | 'pending_correction';
export type QuoteSubmitTarget = 'pending_correction' | 'pending_approval';

/** The status Submit moves the quote to, or null when this person cannot
    submit from this status (a dispatcher while it waits for correction). */
export function quoteSubmitTarget(role: string | null | undefined, from: QuoteSubmitFrom): QuoteSubmitTarget | null {
  // 2026-12-03 (Elise): whoever submits it, a manager corrects it.
  void role;
  return from === 'draft' ? 'pending_correction' : null;
}

/** The button's label for each target. */
export const QUOTE_SUBMIT_LABEL: Record<QuoteSubmitTarget, string> = {
  pending_correction: 'Submit for correction',
  pending_approval: 'Submit for approval',
};

/** The activity_log action each submit logs. */
export const QUOTE_SUBMIT_ACTION: Record<QuoteSubmitTarget, string> = {
  pending_correction: 'quote_submitted_for_correction',
  pending_approval: 'quote_submitted',
};

/** 2026-10-27 (Elise): "when the client approved, all OA+ positions can
    edit the status to approved". Roles that record the client's decision
    without the quote-approve grant; the managers above OA hold that grant
    already. */
export const QUOTE_CLIENT_DECISION_ROLES: readonly string[] = ['oa'];

// ── Moving the work order to Approved IS the client's yes (2026-11-04) ──────
// Elise: "when the client approved, all OA+ positions can edit the status to
// approved, so the additional part moves to the incurred automatically". A
// person's move into Approved (`statusApprovalNeedsNote`) records the
// client's approval on the quote — the same act as Record client decision —
// approved: the option locks, becomes incurred work for any later round, and
// the NTE takes its price. OA moves there directly although it is otherwise
// request-mode; the managers already move statuses directly.

/** The roles that move a work order straight to Approved without holding
    the direct status grant (the managers above them hold it). */
export function mayMoveToApprovedDirectly(role: string | null | undefined): boolean {
  return QUOTE_CLIENT_DECISION_ROLES.includes(role ?? '');
}

/** What a move into Approved does to the work order's quote. */
export type ApprovedMovePlan =
  /** No quote, or the client already decided it: the status just moves. */
  | { kind: 'move' }
  /** A quote exists but has not reached the client: the move is refused. */
  | { kind: 'not_sent'; status: string }
  /** A sent quote: the move records the client's approval of the option(s) picked. */
  | { kind: 'record'; options: { id: string; label: string }[] };

export const QUOTE_NOT_SENT_CODE = 'QUOTE_NOT_SENT';
export const QUOTE_OPTION_REQUIRED_CODE = 'QUOTE_OPTION_REQUIRED';
export const QUOTE_NOT_SENT_TEXT =
  'The quote has not been sent to the client yet. Send it from the Quote tab first, then move the work order to Approved.';
export const QUOTE_OPTION_REQUIRED_TEXT = 'Pick the option the client approved (more than one if they approved several)';

/** Pure: the plan for a work order's quote (null = no quote). Options are
    the current round's, as Record client decision offers them. */
export function approvedMovePlan(
  quote: {
    status: string;
    /** Under the NTE the quote never goes to the client: the status just moves. */
    correction_path?: QuotePath | null;
    current_round: number;
    sections: readonly { id: string | null; kind: string; round: number; label: string; name?: string | null }[];
  } | null,
): ApprovedMovePlan {
  if (!quote || quote.status === 'client_approved' || quote.status === 'client_declined') return { kind: 'move' };
  if (quote.status === 'approved' && quote.correction_path === 'unte') return { kind: 'move' };
  if (quote.status !== 'sent') return { kind: 'not_sent', status: quote.status };
  const options = quote.sections
    .filter((s) => s.kind === 'option' && s.round === quote.current_round && s.id)
    .map((s) => ({ id: s.id as string, label: s.name ? `${s.label} · ${s.name}` : s.label }));
  return { kind: 'record', options };
}

/** Why a dispatcher's Submit is locked while the quote waits for correction. */
export const QUOTE_CORRECTION_PENDING_CODE = 'QUOTE_CORRECTION_PENDING';
export const QUOTE_CORRECTION_PENDING_TEXT =
  'A manager is correcting this quote: they mark it as correct, or send it back to you with a note';

/** 2026-10-29 (Elise): once a quote is submitted its sections are locked.
    2026-11-04 (Elise, UAT "quote edited after submission" — a quote raised
    from $280 to $5,080 while it waited, then sent): locked for EVERYONE,
    managers and super admins included; only a draft is edited. A manager
    who wants a change clicks Reject with note: the quote goes back to draft
    as a new revision and is changed there.
    2026-11-15 (Elise): a quote a dispatcher submitted FOR CORRECTION is
    edited by whoever may approve or reject it (`quotes` approve) — they
    correct it, then send it back to the dispatcher (Reject with note) or to
    the client (Send to client). A quote pending approval stays locked for
    everyone. */
export type QuoteEditStatus = 'draft' | 'pending_correction' | 'pending_approval' | string;
export const QUOTE_SUBMITTED_STATUSES: readonly string[] = ['pending_correction', 'pending_approval'];
/** The statuses a quote approver may still edit in, besides a draft. */
export const QUOTE_APPROVER_EDITABLE_STATUSES: readonly string[] = ['pending_correction'];
export function quoteEditableBy(status: QuoteEditStatus, canEdit: boolean, canApprove?: boolean): boolean {
  if (status === 'draft') return canEdit;
  return Boolean(canApprove) && QUOTE_APPROVER_EDITABLE_STATUSES.includes(status);
}
export const QUOTE_SUBMITTED_LOCKED_CODE = 'QUOTE_SUBMITTED_LOCKED';
export const QUOTE_SUBMITTED_LOCKED_TEXT =
  'This quote was submitted, so it is locked. A manager can correct it while it waits for correction, or reject it back to draft with a note.';

/** Elise, 2026-12-03 · the Money card's Total Cost is required before a quote is
    submitted or sent to the client: an amount, or TBD ticked. */
export const QUOTE_COST_REQUIRED_CODE = 'QUOTE_COST_REQUIRED';
export const QUOTE_COST_REQUIRED_TEXT = 'Fill in the Total Cost on the quote, or tick TBD, before submitting it';

// ── OP Admin sends quotes; managers unlock them (Elise, 2026-12-10) ─────────

/** Elise, 2026-12-10: ONLY OP Admin clicks Send to client (a super admin
    always may); managers mark the quote as correct and OA sends it. */
/** Elise, 2026-12-11: OA, TL, ATL and above send. */
export const QUOTE_SEND_ROLES: readonly string[] = ['oa', 'atl', 'tl', 'am', 'admin'];
export function maySendQuoteByRole(role: string | null | undefined): boolean {
  return QUOTE_SEND_ROLES.includes(role ?? '');
}
export function maySendQuote(role: string | null | undefined, isSuperAdmin = false): boolean {
  return isSuperAdmin || maySendQuoteByRole(role);
}
export const QUOTE_SEND_ONLY_OA_TEXT = 'Only the OP Admin, a TL, an ATL or above sends quotes to the client';

/** "TLs, ATLs and above": the roles that unlock a locked quote (a super admin
    always may). */
export const QUOTE_UNLOCK_ROLES: readonly string[] = ['atl', 'tl', 'am', 'admin'];
export function mayUnlockQuote(role: string | null | undefined, isSuperAdmin = false): boolean {
  return isSuperAdmin || QUOTE_UNLOCK_ROLES.includes(role ?? '');
}
/** The statuses Unlock takes a quote back to draft from: every one but a draft,
    which is open already unless a later round locked its incurred part
    (`can_unlock` says so) (Elise, 2026-12-16: "available always", a quote the
    client has answered included). */
export const QUOTE_UNLOCKABLE_STATUSES: readonly string[] = [
  'pending_correction',
  'pending_approval',
  'approved',
  'sent',
  'client_approved',
  'client_declined',
];
/** What the confirm says before the click, by the quote's status. */
export function quoteUnlockConfirmText(status: string, bfi = false): string {
  if (status === 'sent' && !bfi) {
    return 'Unlock this quote? It is withdrawn from the client and goes back to draft to edit.';
  }
  if (status === 'client_approved') {
    return 'Unlock this quote? The client already approved it. It goes back to draft to edit, and has to be submitted and marked as correct again. The client is not told, and the NTE stays as it is.';
  }
  if (status === 'draft') {
    return 'Unlock this quote? The incurred part can be edited again, together with the proposed work.';
  }
  return 'Unlock this quote? It goes back to draft to edit.';
}
export const QUOTE_UNLOCK_LABEL = 'Unlock quote';
export const QUOTE_UNLOCK_FORBIDDEN_TEXT = 'Only a TL, ATL, AM or Admin can unlock a quote';
