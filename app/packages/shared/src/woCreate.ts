/**
 * The manual create form — "Add work order" (0041).
 *
 * The form is CONFIGURATION, not code: `field_def.create_mode` says, per
 * field, whether it appears and whether it may be left empty. An admin adds a
 * field in Admin › Custom fields, switches it to "on the form", and it is on
 * the form — no deploy.
 *
 *   off       not offered
 *   optional  offered, may be left empty
 *   required  offered, and Create refuses while it is empty
 *
 * WO # is the exception: it is `task.wo_number` (NOT NULL UNIQUE by schema),
 * not a field_def, so it is always shown and always required. It is also the
 * work order's identity, which is why a repeat is refused outright rather
 * than warned about — see `WO_NUMBER_TAKEN` below.
 *
 * Creation is deliberately lighter than assignment. Rule 11.1.1 still demands
 * its 13 fields (intakeGate.ts) before a work order can be assigned or
 * accepted, so a coordinator can raise one from a phone call with the number
 * alone and it simply cannot reach a dispatcher until the rest is in.
 */
import { CLIENT_FILLED_FIELD_KEYS, CLIENT_PORTAL_TYPE_KEY, clientMessageTarget } from './messaging';

/** The three settings a field can carry on the create form. */
export const WO_CREATE_MODES = ['off', 'optional', 'required'] as const;
export type WoCreateMode = (typeof WO_CREATE_MODES)[number];

export function isWoCreateMode(v: unknown): v is WoCreateMode {
  return typeof v === 'string' && (WO_CREATE_MODES as readonly string[]).includes(v);
}

/** 2026-11-03 (Elise, migration 0121): fields RETIRED from the app — out of
    the catalogue, Admin › Custom fields, Add work order, the import and the
    ClickUp push, yet still resolvable so a saved view or an automation that
    names one keeps loading. By label; 0121 and 0128 (PPR Link, 2026-11-09)
    match these and their keys. Sharepoint Link came back in 0176 (Elise,
    2026-11-30), read from ClickUp and shown on the Drive tab. */
export const RETIRED_FIELD_LABELS: readonly string[] = [
  'Today', 'Yoda Link', 'GTG', 'MOD Date', 'Show in CA',
  'MoD Call', 'MoD Call Notes', 'Tech Quote', 'Tech Map', 'Work Permit Needed', 'Supplier Type',
  'PPR Link',
];

/** Same day: kept and still written (the Ecotrak sync stores it, ClickUp
    matches and pushes it) but never drawn — left out of the field catalogue. */
export const SCREEN_HIDDEN_FIELD_KEYS: readonly string[] = ['fields.Ecotrak ID'];

/** How the Admin › Custom fields control names each setting. */
export const WO_CREATE_MODE_LABELS: Record<WoCreateMode, string> = {
  off: 'Not on the form',
  optional: 'On the form',
  required: 'Required',
};

/**
 * The form as it ships: identity, where, what, when, then money and people.
 * Kept in step with `migrations/0041_wo_create_form.sql` AND `seed.ts` — all
 * three carry the same list on purpose.
 */
export const WO_CREATE_DEFAULT_KEYS: readonly string[] = [
  'Client Portal Type',
  'Client',
  'Store',
  '17. Address',
  'Street Address',
  'City',
  'State',
  'Zip Code',
  'Trade',
  'Sub Category',
  'Problem Type',
  // 0205 (Elise, 2026-12-04) · what the problem is when the type is Other.
  'Problem Type Other',
  '35. WO Description',
  'Date-Time Received',
  'Due Date',
  'SLA Due Date',
  '16. Client NTE 🔴',
  // 2026-10-27 (Elise): FM is the Client under another spelling — off the
  // form (0103); it stays on the record for ClickUp and the check-in fallback.
  '21. Comp',
  'AM',
  // 0096 · the account team, filled from the client's team for its Comp.
  'TL',
  'ATL',
  // 0243 (Elise, 2026-12-16) · the client's Operations Admins, the same way.
  'OP Admin',
  'Assignee',
  // 0104 (Elise, 2026-10-27) · the salesperson, filled from the account team,
  // and the two flags, ticked at intake.
  'Sales Owner',
  'Emergency',
  'Escalated',
  // 0130 (Elise, 2026-11-10) · is this a recall, and of which work order.
  'Is Recall',
  'Original WO',
];

/**
 * 0102 (Elise, 2026-10-27): the fields Create refuses without — who the job
 * is for, where it is, what is wrong, when it came in and the NTE. Still
 * configuration: Admin › Custom fields › "Add work order" turns any of them
 * back to "On the form" (or any other field to "Required"). Kept in step with
 * `migrations/0102_quote_flow_create_required.sql` AND `seed.ts`. Due date
 * and SLA stay optional: they are often not known when the call comes in
 * (rule 11.1.1 still asks for them before assignment).
 */
export const WO_CREATE_REQUIRED_KEYS: readonly string[] = [
  '21. Comp',
  'Client',
  'Store',
  '17. Address',
  'City',
  'State',
  'Zip Code',
  'Trade',
  '35. WO Description',
  'Date-Time Received',
  // 0134 (Elise, 2026-11-13): the due date is asked at entry.
  'Due Date',
  '16. Client NTE 🔴',
];

/**
 * The order the form draws its sections in. A field whose key is listed here
 * lands in that section; anything else an admin switches on lands in "More
 * details" at the foot, so a new field is never invisible.
 */
export interface WoCreateSection {
  id: string;
  title: string;
  /** Why this section exists, shown under its heading (none = no line). */
  hint?: string;
  keys: readonly string[];
}

export const WO_CREATE_SECTIONS: readonly WoCreateSection[] = [
  {
    id: 'identity',
    title: 'Client',
    // 2026-10-27 · Comp first, then the Client it narrows, then its portal.
    // FM left the form the same day (0103): it named the Client again.
    // 2026-11-02 · Store moved here from Where (Elise).
    keys: ['21. Comp', 'Client', 'Client Portal Type', 'Store'],
  },
  {
    id: 'where',
    title: 'Where',
    // 2026-11-02 · Street Address after Address, filled from it like the rest.
    keys: ['17. Address', 'Street Address', 'City', 'State', 'Zip Code'],
  },
  {
    id: 'what',
    title: 'What is wrong',
    keys: ['Trade', 'Sub Category', 'Problem Type', 'Problem Type Other', '35. WO Description', 'Is Recall', 'Original WO'],
  },
  {
    id: 'when',
    title: 'When it is due',
    // 2026-12-03 (Elise) · created (when an admin puts it on the form), received, due.
    keys: ['Date Created', 'Date-Time Received', 'Due Date', 'SLA Due Date'],
  },
  {
    id: 'flags',
    title: 'Flags',
    keys: ['Emergency', 'Escalated'],
  },
  {
    id: 'money',
    title: 'Money',
    keys: ['16. Client NTE 🔴'],
  },
  {
    id: 'people',
    title: 'People',
    keys: ['AM', 'TL', 'ATL', 'OP Admin', 'Sales Owner', 'Assignee'],
  },
];

export const WO_CREATE_MORE_SECTION: WoCreateSection = {
  id: 'more',
  title: 'More details',
  hint: 'Fields your admin added to the form.',
  keys: [],
};

/** One row of the form, as the API hands it to the browser. */
export interface WoCreateField {
  key: string;
  label: string;
  /** field_def.type — the editor picks its control from this. */
  type: string;
  /** Dropdown vocabulary; empty for every other type. */
  options: string[];
  mode: Exclude<WoCreateMode, 'off'>;
  /** Which `WO_CREATE_SECTIONS` id it belongs under. */
  section: string;
}

export interface WoCreateForm {
  fields: WoCreateField[];
  /** 0063 · the sub-categories each trade offers, keyed by the trade in
      lower case. Absent on an older API. */
  subcategories?: Record<string, string[]>;
  /** 0064 · the layouts that change the form for a client and / or a trade
      (`pickFormLayout` / `applyFormLayout` in woRecord.ts). */
  layouts?: import('./woRecord').WoFormLayout[];
  /** 0064 · false = no file store is connected, so the form offers no files. */
  storage_ready?: boolean;
  /** 0096 · every client's account team per Comp, names as stored. */
  client_teams?: import('./clientTeams').ClientTeamForForm[];
  /** 2026-10-30 · each client + Comp's Client Portal Type, from its check-in row. */
  client_portal_types?: import('./clientCico').ClientPortalTypeForForm[];
}

/** 0063 · bag keys the form treats specially. */
export const WO_SUBCATEGORY_KEY = 'Sub Category';
export const WO_TRADE_KEY = 'Trade';

/** The fields a picked site fills in, form key → which part of the site. */
export const WO_SITE_AUTOFILL: readonly { key: string; from: 'client' | 'store_number' | 'address1' | 'city' | 'state' | 'zip' }[] = [
  { key: 'Client', from: 'client' },
  { key: 'Store', from: 'store_number' },
  { key: '17. Address', from: 'address1' },
  { key: 'City', from: 'city' },
  { key: 'State', from: 'state' },
  { key: 'Zip Code', from: 'zip' },
];

/** The sub-categories on offer for a trade; every one of them when no trade
 *  is picked yet. Order kept, duplicates dropped. */
export function subcategoriesFor(map: Record<string, string[]> | undefined, trade: string | null | undefined): string[] {
  if (!map) return [];
  const t = (trade ?? '').trim().toLowerCase();
  if (t !== '') return map[t] ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of Object.values(map)) {
    for (const s of list) {
      if (seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/** 2026-12-21 (Elise): the Sub Category is one of its Trade's sub-categories
 *  (Admin › Settings › Sub-categories), never free text. A trade with none on
 *  file takes no sub-category; no trade picked = no sub-category either.
 *  Unlike `subcategoriesFor`, a blank trade offers nothing. */
export function subcategoriesOfTrade(map: Record<string, string[]> | undefined, trade: string | null | undefined): string[] {
  const t = (trade ?? '').trim().toLowerCase();
  if (!map || t === '') return [];
  return map[t] ?? [];
}

/** Where to add more, quoted by every refusal. */
export const SUBCATEGORY_ADMIN_HINT = 'an admin adds sub-categories in Admin › Settings › Sub-categories';

/**
 * Checks a typed Sub Category against the trade's list. A blank value is
 * always fine (`ok`, null). Otherwise answers the list's own spelling, or the
 * sentence that refuses it.
 */
export function subcategoryCheck(
  subs: readonly string[],
  trade: string | null | undefined,
  value: unknown,
): { ok: true; value: string | null } | { ok: false; message: string } {
  const v = String(value ?? '').trim();
  if (v === '') return { ok: true, value: null };
  const t = String(trade ?? '').trim();
  if (t === '') return { ok: false, message: `Pick the Trade before the Sub Category` };
  if (subs.length === 0) {
    return { ok: false, message: `${t} has no sub-categories, so leave Sub Category empty (${SUBCATEGORY_ADMIN_HINT})` };
  }
  const hit = subs.find((s) => s.trim().toLowerCase() === v.toLowerCase());
  if (!hit) return { ok: false, message: `"${v}" is not a sub-category of ${t}: pick one from the list (${SUBCATEGORY_ADMIN_HINT})` };
  return { ok: true, value: hit };
}

/** A saved set of values that pre-fills the form (0063). */
export interface WoCreateTemplate {
  id: string;
  name: string;
  description: string | null;
  fields: Record<string, unknown>;
  site: { id: string; name: string } | null;
  shared: boolean;
  /** The viewer made it (and may delete it). */
  mine: boolean;
  owner: string | null;
}

export interface WoCreateTemplateInput {
  name: string;
  description?: string | null;
  fields: Record<string, unknown>;
  site_id?: string | null;
  shared?: boolean;
}

export interface WoSubcategoryRow {
  id: string;
  trade: string;
  name: string;
  position: number;
  is_active: boolean;
}

/** POST /api/work-orders. */
export interface WoCreateInput {
  wo_number: string;
  /** Keyed like `task.fields`; only keys that are on the form are accepted. */
  fields: Record<string, unknown>;
  /** 0063 · the site record and, optionally, one of its assets. */
  site_id?: string | null;
  asset_id?: string | null;
  /** 2026-12-30 · who filled in each field, for the Logs (createOrigin.ts). */
  origins?: Record<string, 'chosen' | 'filled' | 'template'>;
}

/** `details.code` on the 409 a repeated WO # returns. */
export const WO_NUMBER_TAKEN_CODE = 'WO_NUMBER_TAKEN';
/** `details.code` on the 409 an incomplete form returns. */
export const WO_CREATE_MISSING_CODE = 'WO_CREATE_MISSING';

/** How far back a near-match is worth mentioning. */
export const WO_NEAR_DUPLICATE_DAYS = 30;

/** One work order the check found — enough to draw a link to it. */
export interface WoDuplicateHit {
  wo_number: string;
  title: string;
  client: string | null;
  store: string | null;
  trade: string | null;
  status: string;
  /** Set when the row is in the trash: the number is still taken. */
  deleted: boolean;
  created_at: string;
  /** 0063 · why a near-match was offered: the same store and trade (the
      original rule), the same site record, or the very same asset. */
  why?: 'store_trade' | 'site' | 'asset';
}

/** GET /api/work-orders/check. */
export interface WoNumberCheck {
  wo_number: string;
  /** True = this number is already a work order. Create is refused. */
  taken: boolean;
  /** The work order holding the number, when one does. */
  existing: WoDuplicateHit | null;
  /** Open work orders on the same store and trade inside the window — shown
      as a warning, never a block: a store really can break twice. */
  near: WoDuplicateHit[];
}

/**
 * The identity of a work order, compared loosely enough that "wo 12345",
 * "WO-12345 " and "wo-12345" are one number. Stored as typed — only the
 * comparison is normalized (the API keeps a normalized copy to match on).
 */
export function normalizeWoNumber(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^WO/, '');
}

/**
 * The same two steps in SQL, so the browser's live check and the API's refusal
 * agree on what "already exists" means. Used against `task.wo_number`.
 */
export const WO_NUMBER_NORMALIZED_SQL =
  "regexp_replace(regexp_replace(upper(%s), '[^A-Z0-9]', '', 'g'), '^WO', '')";

/** Labels of the required fields still empty, in form order. */
export function woCreateMissing(
  form: WoCreateForm,
  values: Record<string, unknown>,
  woNumber: string,
): string[] {
  const missing: string[] = [];
  if (woNumber.trim().length === 0) missing.push('WO #');
  for (const f of form.fields) {
    if (f.mode !== 'required') continue;
    // 2026-12-30: nobody can type it, so a client with no portal never blocks Create.
    if (CLIENT_FILLED_FIELD_KEYS.includes(f.key)) continue;
    if (!woCreateValueFilled(values[f.key])) missing.push(f.label);
  }
  return missing;
}

/** 0130 (Elise, 2026-11-10) · "Is this WO a recall?" on Add work order. Ticked,
    the `Original WO` field appears and is required: the WO # of a work order
    already on file (the API checks it exists and stores it in that record's
    spelling, 400 ORIGINAL_WO_NOT_FOUND). Unticked, Original WO is not on the
    form and is never written. */
export const RECALL_KEY = 'Is Recall';
export const ORIGINAL_WO_KEY = 'Original WO';
export const ORIGINAL_WO_NOT_FOUND_CODE = 'ORIGINAL_WO_NOT_FOUND';

export function recallTicked(v: unknown): boolean {
  return v === true || v === 'true';
}

/** The form with the recall rule laid over it: Original WO required while the
    recall box is ticked, gone while it is not. */
export function applyRecallRule(form: WoCreateForm, recall: boolean): WoCreateForm {
  if (!form.fields.some((f) => f.key === ORIGINAL_WO_KEY)) return form;
  const fields = form.fields.flatMap((f): WoCreateField[] => {
    if (f.key !== ORIGINAL_WO_KEY) return [f];
    return recall ? [{ ...f, mode: 'required' }] : [];
  });
  return { ...form, fields };
}

/** 0205 (Elise, 2026-12-04) · Problem Type "Other" asks what it is: the box
    shows on Add work order only then, and is required. Any other type drops it
    from the form, so nothing left in it is written. */
export const PROBLEM_TYPE_KEY = 'Problem Type';
export const PROBLEM_TYPE_OTHER_KEY = 'Problem Type Other';

export function problemTypeIsOther(v: unknown): boolean {
  return typeof v === 'string' && v.trim().toLowerCase() === 'other';
}

export function applyProblemTypeRule(form: WoCreateForm, values: Record<string, unknown>): WoCreateForm {
  if (!form.fields.some((f) => f.key === PROBLEM_TYPE_OTHER_KEY)) return form;
  const other = problemTypeIsOther(values[PROBLEM_TYPE_KEY]);
  return {
    ...form,
    fields: form.fields.flatMap((f): WoCreateField[] =>
      f.key !== PROBLEM_TYPE_OTHER_KEY ? [f] : other ? [{ ...f, mode: 'required' }] : [],
    ),
  };
}

/** 2026-11-16 (Elise) · the SLA is a Corrigo client's only, as the assignment
    gate asks it (`intakeFieldAsked`): on Add work order SLA Due Date is
    required while Client Portal Type reads Corrigo (Dispatcher picked or
    not), and never required otherwise — even when Admin › Custom fields or a
    form layout set it to "Required". Only when the field is on the form
    (Admin › Custom fields can switch it off). */
export const SLA_DUE_DATE_KEY = 'SLA Due Date';

export function applyCorrigoSlaRule(form: WoCreateForm, values: Record<string, unknown>): WoCreateForm {
  const corrigo =
    clientMessageTarget(typeof values[CLIENT_PORTAL_TYPE_KEY] === 'string' ? (values[CLIENT_PORTAL_TYPE_KEY] as string) : null) === 'corrigo';
  return {
    ...form,
    fields: form.fields.map((f) =>
      f.key === SLA_DUE_DATE_KEY ? { ...f, mode: corrigo ? 'required' : 'optional' } : f,
    ),
  };
}

/** Empty means empty: `false` is an answer, `''` and `[]` are not. */
export function woCreateValueFilled(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** "Received on, Trade and FM" — the sentence the 409 and the button use. */
export function describeMissing(missing: string[]): string {
  if (missing.length === 0) return '';
  if (missing.length === 1) return missing[0];
  return `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
}
