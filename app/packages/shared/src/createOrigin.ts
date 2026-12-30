/* Who filled in a field of a new work order (Elise, 2026-12-30): the person,
 * or OBI. The form knows (it does the filling), so it sends one word per field
 * beside the values; what the API fills after that is OBI's too. Each filled
 * field becomes one row of the Logs, stamped `via: 'create'` with `how` and,
 * for OBI's own, `from`. */

import { ADDRESS_CITY_KEY, ADDRESS_STATE_KEY, ADDRESS_STREET_KEY, ADDRESS_ZIP_KEY } from './addressParts';
import { PORTAL_TYPE_KEY } from './clientCico';
import { CLIENT_TEAM_FIELDS, SALES_OWNER_KEY } from './clientTeams';
import { OA_SEAT_KEY } from './dataQuality';

/** chosen = a person typed or picked it · filled = OBI · template = a saved template. */
export const CREATE_ORIGINS = ['chosen', 'filled', 'template'] as const;
export type CreateOrigin = (typeof CREATE_ORIGINS)[number];
export type CreateOrigins = Record<string, CreateOrigin>;

export const CREATE_VIA = 'create';

const FROM_ADDRESS = new Set<string>([ADDRESS_CITY_KEY, ADDRESS_STATE_KEY, ADDRESS_STREET_KEY, ADDRESS_ZIP_KEY]);
const FROM_CLIENT = new Set<string>([
  ...CLIENT_TEAM_FIELDS.map((f) => f.key), OA_SEAT_KEY, SALES_OWNER_KEY, PORTAL_TYPE_KEY, '21. Comp',
]);

export type CreateFillFrom = 'address' | 'client' | 'clock';

/** What OBI reads a field it fills by itself from; null = not said. */
export function createFillFrom(key: string): CreateFillFrom | null {
  if (FROM_ADDRESS.has(key)) return 'address';
  if (FROM_CLIENT.has(key)) return 'client';
  return key === 'Date-Time Received' ? 'clock' : null;
}

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * The form's half. `touched` = the value a person last put in each box,
 * `templated` = the value a template last put there: a box still holding one
 * of them is theirs, and any other filled box was filled by OBI.
 */
export function originsOf(
  values: Record<string, string>,
  touched: Record<string, string>,
  templated: Record<string, string> = {},
): CreateOrigins {
  const out: CreateOrigins = {};
  for (const [k, v] of Object.entries(values)) {
    if (blank(v)) continue;
    out[k] = touched[k] === v ? 'chosen' : templated[k] === v ? 'template' : 'filled';
  }
  return out;
}

/** Marks no longer true: the box holds something else by now. Returns the
    same object when nothing changed (it is React state). */
export function dropStaleMarks(marks: Record<string, string>, values: Record<string, string>): Record<string, string> {
  const stale = Object.keys(marks).filter((k) => marks[k] !== (values[k] ?? ''));
  if (stale.length === 0) return marks;
  const next = { ...marks };
  for (const k of stale) delete next[k];
  return next;
}

/** One entry of a draft's record: how, and who (a principal id) chose it. */
export interface DraftOrigin {
  how: CreateOrigin;
  by: string | null;
}

/**
 * A draft's record after a save. A field whose value and mark did not change
 * keeps the person who chose it; a new or changed one is the saver's; a value
 * nobody said anything about has no entry.
 */
export function mergeDraftOrigins(
  cur: Record<string, DraftOrigin>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  sent: CreateOrigins,
  apiFilled: ReadonlySet<string>,
  by: string,
): Record<string, DraftOrigin> {
  const out: Record<string, DraftOrigin> = {};
  for (const [k, v] of Object.entries(after)) {
    if (blank(v)) continue;
    const how: CreateOrigin | undefined = apiFilled.has(k) ? 'filled' : sent[k];
    const same = String(before[k] ?? '') === String(v);
    if (same && cur[k] && (how === undefined || how === cur[k].how)) out[k] = cur[k];
    else if (how) out[k] = { how, by };
  }
  return out;
}

/** The system's own stamps: nobody's choice and nothing to explain. */
const NOT_LOGGED = new Set(['Date Created', 'Profit']);

export interface CreateFieldLog {
  field: string;
  before: null;
  after: unknown;
  stamp: Record<string, unknown>;
  /** The person who chose it, when not whoever created the work order. */
  by: string | null;
}

/**
 * One audit change per filled field. `submitted` = the keys that came in with
 * a value; anything else in the bag was filled by the API. A submitted field
 * with no mark (a browser tab from before this, an older draft) says only
 * that it was set on the way in.
 */
export function createFieldLogs(
  bag: Record<string, unknown>,
  submitted: ReadonlySet<string>,
  origins: Record<string, CreateOrigin | DraftOrigin> = {},
): CreateFieldLog[] {
  return Object.entries(bag)
    .filter(([k, v]) => !NOT_LOGGED.has(k) && !blank(v))
    .map(([k, v]) => {
      const o = submitted.has(k) ? origins[k] : 'filled';
      const how = typeof o === 'object' ? o.how : o;
      const from = how === 'filled' ? createFillFrom(k) : null;
      return {
        field: `fields.${k}`,
        before: null,
        after: v,
        stamp: { via: CREATE_VIA, ...(how ? { how } : {}), ...(from ? { from } : {}) },
        by: how === 'chosen' && typeof o === 'object' ? o.by : null,
      };
    });
}

/** How a row written at creation reads; null for any other row. `byObi` makes
    OBI the subject of the sentence. */
export function createOriginText(after: unknown): { byObi: boolean; text: string } | null {
  if (!after || typeof after !== 'object') return null;
  const a = after as Record<string, unknown>;
  if (a.via !== CREATE_VIA) return null;
  if (a.how === 'chosen') return { byObi: false, text: 'chosen by hand' };
  if (a.how === 'template') return { byObi: false, text: 'from a template' };
  if (a.how === 'filled') {
    const from =
      a.from === 'client' ? ' from the client' : a.from === 'address' ? ' from the address' : a.from === 'clock' ? ' with the time it was added' : '';
    return { byObi: true, text: `filled in automatically${from}` };
  }
  return { byObi: false, text: 'when added' };
}
