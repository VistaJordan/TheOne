/* The work order's name (Elise, 2026-12-15): the Client WO # (`task.ext_name`),
   the big number in the header and the ClickUp task's name. OP Admin and above
   edit it in place; our own WO # is never edited. Pure: who may, and what a
   name must be. */

/** The number a work order is known by on screen: the client's own (the
    ClickUp task's name), ours only when they gave none. Links keep `wo_number`. */
export function shownWoNumber(extName: string | null | undefined, woNumber: string): string {
  return extName?.trim() || woNumber;
}

/** OP Admin, ATL, TL, AM and Admin; a super admin always may. */
export const WO_NAME_EDIT_ROLES: readonly string[] = ['oa', 'atl', 'tl', 'am', 'admin'];

export function mayEditWoName(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (role != null && WO_NAME_EDIT_ROLES.includes(role));
}

export const WO_NAME_FORBIDDEN_SENTENCE =
  'Only an OP Admin, ATL, TL, AM, Admin or super admin can change the Client WO #.';
export const WO_NAME_FORBIDDEN_CODE = 'WO_NAME_FORBIDDEN';
export const WO_NAME_TAKEN_CODE = 'WO_NAME_TAKEN';
export const WO_NAME_MAX = 120;

/** Spaces around it and runs inside it (a paste) are dropped. */
export function cleanWoName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/** Why this name cannot be saved, or null. */
export function woNameProblem(raw: string): string | null {
  const name = cleanWoName(raw);
  if (!name) return 'Type the Client WO #';
  if (name.length > WO_NAME_MAX) return `The Client WO # is at most ${WO_NAME_MAX} characters`;
  return null;
}
