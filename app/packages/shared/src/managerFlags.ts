// Two things a manager records on a work order (Elise, 2026-10-22):
//
//  · A PROFITABILITY EXCEPTION on the Finances section — the margin on this
//    job is accepted as it is, and why (the manager's notes). Two custom
//    fields in the Finances section: a checkbox and a long text.
//
//  · PENALTIES, a section of their own on All fields: what went wrong on the
//    job (Bad quote — the field that already existed under AR —, Penalty,
//    Late quote, Missed ETA, Recall) and the manager's description.
//
// They are ordinary custom fields (field_def rows, migration 0094 and the
// seed in step), so Admin › Custom fields, the list columns, filters,
// automations, the PDF layouts and the permission tree all know them with
// no code of their own. The dispatcher tiers, the VR Officer and the OP
// Admin are view-only on all of them (0094): they are a manager's call.
//
// Keys here are the JSON keys inside task.fields; the catalogue key is
// `fields.<key>`.

import { isDispatcherRole } from './access';
import { NOT_FULLY_PAID_KEY } from './statusGates';

export const PROFITABILITY_EXCEPTION_KEY = 'Profitability Exception';
export const PROFITABILITY_NOTES_KEY = 'Profitability Exception Notes';

export const PENALTIES_SECTION_SLUG = 'penalties';
export const PENALTIES_SECTION_TITLE = 'Penalties';

export interface ManagerFlagField {
  key: string;
  label: string;
  type: 'checkbox' | 'long_text';
}

/** The Finances section's two rows. */
export const PROFITABILITY_FIELDS: readonly ManagerFlagField[] = [
  { key: PROFITABILITY_EXCEPTION_KEY, label: 'Profitability Exception', type: 'checkbox' },
  { key: PROFITABILITY_NOTES_KEY, label: 'Manager Notes', type: 'long_text' },
];

/** The Penalties section, in the order it is drawn. `12. Bad quote` is the
    old AR field moved here, so it is not inserted again. */
export const PENALTY_FIELDS: readonly ManagerFlagField[] = [
  { key: '12. Bad quote', label: 'Bad Quote', type: 'checkbox' },
  { key: 'Penalty', label: 'Penalty', type: 'checkbox' },
  { key: 'Late Quote', label: 'Late Quote', type: 'checkbox' },
  { key: 'Missed ETA', label: 'Missed ETA', type: 'checkbox' },
  { key: 'Recall', label: 'Recall', type: 'checkbox' },
  { key: 'Penalty Description', label: 'Manager Description', type: 'long_text' },
];

/** The rows 0094 and the seed both insert (everything above that is new). */
export const MANAGER_FLAG_NEW_FIELDS: readonly ManagerFlagField[] = [
  ...PROFITABILITY_FIELDS,
  ...PENALTY_FIELDS.filter((f) => f.key !== '12. Bad quote'),
];

/** The catalogue keys of the Penalties section. */
export const PENALTIES_SECTION_KEYS: readonly string[] = PENALTY_FIELDS.map((f) => `fields.${f.key}`);

/** The roles 0094 makes view-only on the section and the two Finances rows. */
export const MANAGER_FLAG_LOCKED_ROLES = ['om_probation', 'om', 'senior_om', 'vr_officer', 'oa'] as const;

// ── The two header flags (Elise, 2026-11-03, migration 0120) ────────────────
//
// The Emergency and Escalation buttons in the work-order header are
// everyone's: 0120 grants view + edit on both fields to every role, and a save
// that writes ONLY these two needs `work_orders` view, not edit. One limit:
// clearing an escalation is a manager's call — the dispatchers (and anyone
// else) may raise one, only a TL, an ATL or an AM takes it down (Admin and
// super admins too). A rule's or the system's own write is not asked.

export const EMERGENCY_KEY = 'Emergency';
export const ESCALATED_KEY = 'Escalated';
export const HEADER_FLAG_KEYS = [EMERGENCY_KEY, ESCALATED_KEY] as const;

/** True when every catalogue key of a save is one of the two header flags. */
export function onlyHeaderFlags(catalogueKeys: readonly string[]): boolean {
  return (
    catalogueKeys.length > 0 &&
    catalogueKeys.every((k) => (HEADER_FLAG_KEYS as readonly string[]).includes(k.replace(/^fields\./, '')))
  );
}

// ── QC Date is the QC person's (Elise, 2026-11-13, migration 0133) ──────────
//
// Role `qc` sees the work orders (view, no edit) and fills QC Date; 0133 sets
// QC Date edit false for every other role (super admins always may). Like the
// header flags, a save of ONLY QC-owned fields needs `work_orders` view — the
// field's own grant decides who writes it.

export const QC_ROLE_CODE = 'qc';
export const QC_DATE_KEY = 'QC Date';
export const QC_OWNED_FIELD_KEYS = [QC_DATE_KEY] as const;

// 0240 (Elise, 2026-12-15) · role `ar` only views work orders and writes this
// comment; 0239 / 0240 set the field's grant for every role.
export const INVOICES_NOT_PAID_COMMENT_KEY = 'Invoices Not Paid Comment';

// 0259 (Elise, 2026-12-23) · what we pulled off on a difficult work order; an
// optional text on Overview that anyone who can open the work order fills in.
export const ABOVE_AND_BEYOND_KEY = 'Above and Beyond';

/** Fields a person with only `work_orders` view may still write when the
    field's own grant allows it: the header flags, the QC-owned fields, the
    Invoices Not Paid Comment and Above and Beyond. */
export const VIEW_LEVEL_FIELD_KEYS: readonly string[] = [
  ...HEADER_FLAG_KEYS,
  ...QC_OWNED_FIELD_KEYS,
  INVOICES_NOT_PAID_COMMENT_KEY,
  ABOVE_AND_BEYOND_KEY,
];

export function isViewLevelField(catalogueKey: string): boolean {
  return VIEW_LEVEL_FIELD_KEYS.includes(catalogueKey.replace(/^fields\./, ''));
}

/** True when every catalogue key of a save is a view-level field. */
export function onlyViewLevelFields(catalogueKeys: readonly string[]): boolean {
  return catalogueKeys.length > 0 && catalogueKeys.every(isViewLevelField);
}

// OP Admin joined the list on 2026-11-16 (Elise): OA raises and clears both
// header flags. (Emergency: OA is not a dispatcher, so it already clears it.)
export const ESCALATION_CLEAR_ROLES = ['tl', 'atl', 'am', 'admin', 'oa'] as const;
export const ESCALATION_CLEAR_CODE = 'ESCALATION_CLEAR_FORBIDDEN';
export const ESCALATION_CLEAR_SENTENCE = 'Only a TL, ATL, AM or OP Admin can clear an escalation.';

export function mayClearEscalation(roleCode: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (!!roleCode && (ESCALATION_CLEAR_ROLES as readonly string[]).includes(roleCode));
}

// Elise, 2026-11-17: the header's More menu is gone; Reopen is its own header
// button on a cancelled work order, for OP Admin, TL, ATL, AM, Admin and super
// admins only (the API asks the same in reopenWo).
export const REOPEN_ROLES = ['oa', 'tl', 'atl', 'am', 'admin'] as const;
export const REOPEN_FORBIDDEN_SENTENCE = 'Only an OP Admin, TL, ATL, AM or Admin can reopen a work order.';

export function mayReopenWorkOrder(roleCode: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (!!roleCode && (REOPEN_ROLES as readonly string[]).includes(roleCode));
}

// Elise, 2026-12-27: OP Admin and up cancel a work order from any status: the
// portal's step order and the completed lock do not hold a cancel back for
// them. A technician still checked in does (2026-11-30): check them out first.
export const CANCEL_ANY_STATUS_ROLES = ['oa', 'tl', 'atl', 'am', 'admin'] as const;

export function mayCancelFromAnyStatus(roleCode: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (!!roleCode && (CANCEL_ANY_STATUS_ROLES as readonly string[]).includes(roleCode));
}

// Elise, 2026-11-12: the dispatchers (OM, Senior OM, OM Under Probation) may
// turn Emergency ON but not off; anyone else who may edit the field clears it.
export const EMERGENCY_CLEAR_CODE = 'EMERGENCY_CLEAR_FORBIDDEN';
export const EMERGENCY_CLEAR_SENTENCE = 'A dispatcher can raise an emergency but not clear it — ask a TL, ATL or AM.';

export function mayClearEmergency(roleCode: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || !isDispatcherRole(roleCode);
}

// Elise, 2026-12-04: the same for "Is this WO a recall?" — a dispatcher may
// tick it, only someone else takes the tick off.
export const RECALL_CLEAR_CODE = 'RECALL_CLEAR_FORBIDDEN';
export const RECALL_CLEAR_SENTENCE = 'A dispatcher cannot remove the recall tick — ask a TL, ATL or AM.';

export function mayClearRecall(roleCode: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || !isDispatcherRole(roleCode);
}

/** A checkbox value that reads as ticked (stored true, or typed in bulk / CSV). */
export function flagTicked(v: unknown): boolean {
  if (v === true || v === 1) return true;
  return typeof v === 'string' && ['true', 'yes', '1', 'y'].includes(v.trim().toLowerCase());
}

// ── A penalty needs its explanation (Elise, 2026-11-13) ─────────────────────
//
// Ticking any Penalties flag (Bad quote, Penalty, Late quote, Missed ETA,
// Recall) needs the Manager description, and the description cannot be
// emptied while a flag stays ticked. Asked against the bag as the save leaves
// it, only when the save touches one of these keys — work orders already on
// file are not re-checked until someone edits their penalties.

export const PENALTY_DESCRIPTION_KEY = 'Penalty Description';
export const PENALTY_FLAG_KEYS: readonly string[] = PENALTY_FIELDS.filter((f) => f.type === 'checkbox').map((f) => f.key);

/** The sentence a refused save carries, or null when the save is fine. */
export function penaltyDescriptionProblem(bag: Record<string, unknown>, touched: readonly string[]): string | null {
  const keys = [...PENALTY_FLAG_KEYS, PENALTY_DESCRIPTION_KEY];
  if (!touched.some((k) => keys.includes(k.replace(/^fields\./, '')))) return null;
  if (!PENALTY_FLAG_KEYS.some((k) => flagTicked(bag[k]))) return null;
  const d = bag[PENALTY_DESCRIPTION_KEY];
  if (typeof d === 'string' ? d.trim() !== '' : d != null && String(d).trim() !== '') return null;
  return 'A penalty needs its explanation: write the Manager description.';
}

// ── Not Fully Paid needs its comment (Elise, 2026-12-15) ────────────────────
//
// Ticking Not Fully Paid needs the Invoices Not Paid Comment, and the comment
// cannot be emptied while the tick stays. Changing the comment is always fine.
// Asked like a penalty: only of a save that touches one of the two keys.

/** The sentence a refused save carries, or null when the save is fine. */
export function notFullyPaidProblem(bag: Record<string, unknown>, touched: readonly string[]): string | null {
  const keys = [NOT_FULLY_PAID_KEY, INVOICES_NOT_PAID_COMMENT_KEY];
  if (!touched.some((k) => keys.includes(k.replace(/^fields\./, '')))) return null;
  if (!flagTicked(bag[NOT_FULLY_PAID_KEY])) return null;
  if (String(bag[INVOICES_NOT_PAID_COMMENT_KEY] ?? '').trim() !== '') return null;
  return 'Not Fully Paid needs its comment: write the Invoices Not Paid Comment.';
}
