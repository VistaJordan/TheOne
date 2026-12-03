// "All unassigned jobs" (Elise, 2026-10-22): the third tab of Incoming Work
// Orders — every live work order nobody carries, whichever way it arrived
// and whether or not an acceptance task is open on it. One filter set over
// the ordinary /work-orders list, so the rule-8.5 scope applies as it does
// everywhere, and the same filter can be saved as a view or put on a card.
import type { WoFilterRule, WoFilterSet } from './index';

/** The Assignee seat — the catalogue key the scope rule keys on (0032). */
export const ASSIGNEE_FIELD_KEY = 'fields.Assignee';

/** Live work: not done, closed or cancelled. */
export const UNASSIGNED_STATUS_GROUPS: readonly string[] = ['open', 'active', 'pending'];

/** The page reads at most this many rows (the list's own cap is 500). */
export const UNASSIGNED_LIST_CAP = 500;

/** Assignee empty (`''` counts as empty since T9) AND a live status group. */
export function unassignedWorkFilter(): WoFilterSet {
  const rules: WoFilterRule[] = [
    { field: ASSIGNEE_FIELD_KEY, op: 'is_not_set' },
    { field: 'status_group', op: 'in', value: [...UNASSIGNED_STATUS_GROUPS], join: 'and' },
  ];
  return { match: 'all', rules };
}

/** Elise, 2026-12-03 · Move to Trash on the rows of Incoming Work Orders: OP
    Admin and up. Only for a work order still incoming (waiting to be accepted,
    or live with nobody assigned); any other needs the delete grant. */
export const INCOMING_TRASH_ROLES: readonly string[] = ['oa', 'atl', 'tl', 'am', 'admin'];

export function mayTrashIncoming(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (role != null && INCOMING_TRASH_ROLES.includes(role));
}

/** Elise, 2026-12-03 · the columns of both tables on Incoming Work Orders, in
    her order, after the WO # that opens the row. The FM is the Client (the same
    company; `22. FM` is ClickUp's copy and is not typed in OBI). */
export const INCOMING_COLUMNS = [
  { id: 'in_due', label: 'Due date', field: 'fields.Due Date' },
  { id: 'in_nte', label: 'NTE', field: 'fields.16. Client NTE 🔴' },
  { id: 'in_address', label: 'Address', field: 'fields.17. Address' },
  { id: 'in_store', label: 'Store', field: 'fields.Store' },
  { id: 'in_trade', label: 'Trade', field: 'fields.Trade' },
  { id: 'in_description', label: 'WO description', field: 'fields.35. WO Description' },
  { id: 'in_afm', label: 'Client AFM', field: 'fields.✅ Client AFM' },
  { id: 'in_splink', label: 'SP link', field: 'fields.28. Sharepoint Link' },
  { id: 'in_assignee', label: 'Assignee', field: ASSIGNEE_FIELD_KEY },
  { id: 'in_fm', label: 'FM', field: 'fields.Client' },
  { id: 'in_comp', label: 'Comp', field: 'fields.21. Comp' },
] as const;
export type IncomingColumn = (typeof INCOMING_COLUMNS)[number];
export type IncomingColumnId = IncomingColumn['id'];
