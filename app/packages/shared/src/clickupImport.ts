/* Import from ClickUp (Elise, 2026-12-02). On Incoming Work Orders, beside
   Add work order: type the work order's number as ClickUp has it (the task
   name = the client's WO #, or ClickUp's own "WO-41017"), click Sync, and the
   work order comes into OBI with every field the sync maps to ClickUp.
   Pure: who may, and the shapes the API and the page share. */

/** OP Admin, ATL, TL, AM and Admin; a super admin always may. */
export const CLICKUP_IMPORT_ROLES: readonly string[] = ['oa', 'atl', 'tl', 'am', 'admin'];

export function mayImportFromClickUp(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (role != null && CLICKUP_IMPORT_ROLES.includes(role));
}

export const CLICKUP_IMPORT_FORBIDDEN_SENTENCE =
  'Importing from ClickUp is for the OP Admin, ATL, TL, AM, Admin and super admins.';

/** The `created` row's source and the label the Logs draw for it. */
export const CLICKUP_IMPORT_SOURCE = 'clickup';

/** One ClickUp task that answers to what was typed. */
export interface ClickUpImportCandidate {
  clickup_task_id: string;
  name: string;
  custom_id: string | null;
  url: string | null;
}

export interface ClickUpImportResult {
  wo_number: string;
  task_id: string;
  /** Fields filled from the task (labels / keys). */
  filled: string[];
  /** "Field: why" for values ClickUp had that did not fit OBI. */
  left_out: string[];
  /** The status the task had on ClickUp, and the one OBI gave it. */
  clickup_status: string | null;
  status: string;
  /** The dispatcher assigned from ClickUp's assignees, if any. */
  assignee: string | null;
}

/** Sync from ClickUp (Elise, 2026-12-03): a work order already in OBI takes what
    its ClickUp task holds now. Same people as the import. */
export interface ClickUpSyncResult {
  wo_number: string;
  task_id: string;
  /** Labels of the fields that took ClickUp's value. */
  updated: string[];
  /** "Field: why" for values ClickUp had that were not taken. */
  left_out: string[];
  clickup_status: string | null;
  status: string;
  status_changed: boolean;
}

/** Error codes the page reads (`details.code`). */
export const CLICKUP_IMPORT_CODES = {
  notSetUp: 'CLICKUP_NOT_SET_UP',
  notFound: 'CLICKUP_TASK_NOT_FOUND',
  several: 'CLICKUP_SEVERAL_TASKS',
  already: 'CLICKUP_ALREADY_IN_OBI',
  notInObi: 'CLICKUP_NOT_IN_OBI',
} as const;
