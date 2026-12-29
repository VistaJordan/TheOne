// 0078 · Our work-order values in the shapes ClickUp's API takes. Pure: the
// sync (services/clickup.ts) reads the row, this turns each mapped value into
// what one ClickUp call sends, and tests/clickup.test.ts pins the shapes.
//
// Our bag keeps the original ClickUp field names verbatim (field_def.key), so
// the automatic match is by name; `matchName` forgives case, spacing,
// punctuation and the emoji markers ("16. Client NTE 🔴").

import { CLICKUP_WRITABLE_TYPES, DONE_STATUS_NAME, clickUpFits, isOpsCompletedStatus, isOpsOrLaterStatus, isPreOpsStatus, type ClickUpFieldDef } from '@theone/shared';
import { wallToInstant } from './businessDays.js';

export const matchName = (s: string): string =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/#/g, ' number ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** A work-order number for comparing across systems: case, spaces and
    dashes do not count ("WOT 0452814" = "wot0452814"). Null when too short
    to trust (fewer than 4 characters). */
export function idKey(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const k = String(v).toLowerCase().replace(/[\s\-_.]/g, '');
  return k.length >= 4 ? k : null;
}

/** The same without ClickUp's ordering prefix ("32. Tech Name" → "tech name"),
    the second-chance match when no field carries the exact name. */
export const bareName = (s: string): string => matchName(s).replace(/^\d+ /, '');

/** A person's name for matching our display name to a ClickUp username. */
export const personKey = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z]/g, '');

/** People whose ClickUp account is under another name and email: our sign-in
    email → their ClickUp email. Asked before the email and name matches.
    Elise, 2026-12-02: Josh (TL) is Antonio Cavalli in ClickUp. */
export const CLICKUP_PERSON_ALIASES: Readonly<Record<string, string>> = {
  'josh@byblosvista.com': 'antonio@byblosvista.com',
  'josh@seamlessfm.com': 'antonio@byblosvista.com',
};

/** The OBI account a ClickUp assignee is: by email (an alias included), else by
    full name with a "Trainee" beside it ignored ("Roy Kent (Trainee)" is
    ClickUp's Roy Kent). A name two accounts share is not guessed. Pure. */
export function accountForClickUpPerson<T extends { display_name: string; email: string | null }>(
  person: { username?: string | null; email?: string | null },
  accounts: readonly T[],
): T | null {
  const email = (person.email ?? '').trim().toLowerCase();
  if (email) {
    const ourEmail = (a: T) => (a.email ?? '').trim().toLowerCase();
    const hit =
      accounts.find((a) => CLICKUP_PERSON_ALIASES[ourEmail(a)] === email) ?? accounts.find((a) => ourEmail(a) === email);
    if (hit) return hit;
  }
  const nameKey = (s: string | null | undefined) => personKey((s ?? '').replace(/\btrainee\b/gi, ''));
  const key = nameKey(person.username);
  if (!key) return null;
  const same = accounts.filter((a) => nameKey(a.display_name) === key);
  return same.length === 1 ? same[0]! : null;
}

export const WRITABLE_CU_TYPES = new Set(CLICKUP_WRITABLE_TYPES);

/** Empty in every sense the bag has: null, '', whitespace. */
export function isBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** A date / datetime value as ClickUp's epoch milliseconds, and whether the
    time of day is meaningful. Our stamps are Eastern wall time. */
export function toCuDate(v: unknown): { ms: number; time: boolean } | null {
  if (isBlank(v)) return null;
  const s = String(v).trim();
  const d = wallToInstant(s);
  if (!d) return null;
  // A day with no real time has always gone to ClickUp as midnight CENTRAL
  // (1 AM Eastern, the same day on both clocks). Kept on purpose: another
  // moment would make every date on file look changed and send it again.
  const dayOnly = /^\d{4}-\d{2}-\d{2}([T ]00:00(:00)?)?$/.test(s);
  return { ms: d.getTime() + (dayOnly ? 3_600_000 : 0), time: /\d{2}:\d{2}/.test(s) };
}

/** The Vista space's ClickUp status names → ours. The same table the seed
    reads ClickUp's export through (packages/db/src/seed.ts STATUS_ALIAS);
    keep the two in step. */
export const CLICKUP_STATUS_ALIASES: Record<string, string> = {
  emergency: 'Emergency',
  'assessment scheduled': 'Assessment Sched',
  'job scheduled': 'Job Sched',
  'pm scheduled': 'PM Sched',
  'assessment ongoing': 'On Site (Assessment)',
  'job ongoing': 'On Site (Job)',
  'return trip needed': 'Return Trip Needed',
  'waiting for quote': 'Waiting for Quote',
  'quote ready': 'Quote Ready',
  'waiting for parts': 'Waiting for Parts',
  'please order parts': 'Please Order Parts',
  '!! waiting for advice': 'Waiting for Advice',
  '!! waiting for approval': 'Waiting for Approval',
  approved: 'Approved',
  '!! approved': 'Approved',
  '!! ready to invoice': 'Ready to Invoice',
  'done/incurred': 'Done',
  '<< invoiced not paid >>': 'Invoiced Not Paid',
  invoiced: 'Invoiced',
  '!! canceled/postponed': 'Cancelled / Postponed',
  'canceled': 'Cancelled / Postponed',
};

/** Our statuses that are never sent as a ClickUp status. Invoiced: in the
    team's ClickUp an invoiced work order is told by "Total Invoiced" being
    filled (Elise, 2026-10-13), not by a status, and The One fills Total
    Invoiced on the move to Invoiced — so the task keeps its ClickUp status
    and the amount carries the news. */
export const CLICKUP_STATUS_NOT_SENT = new Set(['invoiced']);

export const statusSent = (ours: string): boolean => !CLICKUP_STATUS_NOT_SENT.has(ours.trim().toLowerCase());

/** Our status as the List spells it: through the alias table, else the same
    name give or take case and punctuation ("!! approved" = "Approved").
    Null when the List has nothing that fits. With no statuses known yet, our
    name lower-cased. */
export function toCuStatus(ours: string, cuStatuses: string[]): string | null {
  if (cuStatuses.length === 0) return ours.toLowerCase();
  // Ops Completed is ours alone: ClickUp stays at done/incurred (its flag says
  // it). So are BFI and Dispatcher Completed (0213).
  const want = matchName(isOpsCompletedStatus(ours) || isPreOpsStatus(ours) ? DONE_STATUS_NAME : ours);
  const hit =
    cuStatuses.find((s) => matchName(CLICKUP_STATUS_ALIASES[s.toLowerCase()] ?? '') === want) ??
    cuStatuses.find((s) => matchName(s) === want);
  return hit ?? null;
}

/** 2026-12-03 (Elise) · the one flag OBI touches: grey (ClickUp's "Low") when a
    work order reaches Ops Completed. Null = no flag. */
export const CLICKUP_GREY_FLAG = 4;

/** What the flag needs: 'grey' = turn it grey, 'clear' = take our grey off (the
    work order went back to work), null = leave it. Billed work stays grey.
    2026-12-29 (Elise): a work order moved back out of Ops Completed or a billing
    status (`wentBack`) loses the grey whoever set it. */
export function flagMove(statusName: string, weMadeItGrey: boolean, wentBack = false): 'grey' | 'clear' | null {
  if (isOpsCompletedStatus(statusName)) return weMadeItGrey ? null : 'grey';
  return (weMadeItGrey || wentBack) && !isOpsOrLaterStatus(statusName) ? 'clear' : null;
}

// ── The four rules of the sync (Elise, 2026-12-01, after the launch day) ─────
//
//  1. The flag is ClickUp's. OBI never sends a priority, on a new task or an
//     existing one (CLICKUP_NEVER_SENT_TARGETS).
//  2. A due date is never removed. An empty Due Date (or start date) in OBI
//     sends nothing: no native clear, no clear of a custom "Due Date" field
//     (CLICKUP_NEVER_CLEARED_TARGETS / _SOURCES). A real date is still sent.
//  3. No duplicates. A task is never created while ClickUp holds one with the
//     same name / custom id / Ecotrak ID, whoever it is linked to, and a task
//     deleted in ClickUp is not created again (services/clickup.ts).
//  4. Only what people do in OBI after the switch went on is sent. A work
//     order linked to a task that already existed starts from "everything is
//     already there"; a change written by a background sync (Ecotrak, the
//     ClickUp read-back, a migration) is never sent (backgroundSources).
//  5. ClickUp is never emptied on OBI's own account (Elise, 2026-12-04, after
//     a restore from Trash wiped a Client Quote). An empty field in OBI clears
//     ClickUp's only when a person emptied it in OBI (emptiedByPeople).

/** Native targets OBI never writes. */
export const CLICKUP_NEVER_SENT_TARGETS: ReadonlySet<string> = new Set(['priority']);

/** Native targets OBI sets but never empties. */
export const CLICKUP_NEVER_CLEARED_TARGETS: ReadonlySet<string> = new Set(['due_date', 'start_date']);

/** OBI fields that are never emptied in ClickUp, whatever they are mapped to. */
export const CLICKUP_NEVER_CLEARED_SOURCES: ReadonlySet<string> = new Set(['fields.Due Date', 'fields.28. Sharepoint Link']);

/** 2026-12-08 (Elise): what OBI sends when it links to a task that was already in
    ClickUp (rule 4 takes everything else as already there). The Ecotrak → ClickUp
    integration writes its own received time, with seconds; the ClickUp dashboard
    then leaves the task out of its day. OBI's time (the Teams / assigned one) goes. */
export const CLICKUP_SENT_ON_LINK_SOURCES: ReadonlySet<string> = new Set(['fields.Date-Time Received']);

/** 2026-12-10 (Elise) · a work order moved to the Trash in OBI cancels its ClickUp
    task (`toCuStatus` of the cancel status) and leaves a comment saying so. Only
    work orders trashed from `CLICKUP_TRASH_CANCEL_SINCE` on: the ones trashed
    before were left as they were. Done once per trashing (`pushed.__trashed`
    holds when); a restore sends OBI's status back as an ordinary change. */
export const CLICKUP_TRASH_CANCEL_SINCE = '2026-12-10T12:00:00Z';
export const CLICKUP_TRASH_COMMENT = 'Moved to trash in OBI';
export const CLICKUP_TRASH_STATUS_NAME = 'Cancelled / Postponed';

export function trashCancelDue(deletedAt: Date | string | null, pushedTrashed: unknown): boolean {
  if (!deletedAt) return false;
  const at = new Date(deletedAt);
  if (Number.isNaN(at.getTime()) || at.getTime() < Date.parse(CLICKUP_TRASH_CANCEL_SINCE)) return false;
  return pushedTrashed !== at.toISOString();
}

/** `via` stamps of writes no person made: never forwarded to ClickUp. */
export const CLICKUP_BACKGROUND_VIAS: ReadonlySet<string> = new Set(['ecotrak', 'clickup', 'migration']);

/** Rule 5: `via` stamps that never count as a person emptying a field. */
export const CLICKUP_NOT_A_PERSONS_CLEAR: ReadonlySet<string> = new Set([...CLICKUP_BACKGROUND_VIAS, 'automation', 'import']);

/** An audit row's field → the sync sources it feeds. */
export function sourcesOfAuditField(field: string): string[] {
  if (field === 'status_id' || field === 'status') return ['status'];
  if (field === 'fields.35. WO Description') return [field, 'description'];
  if (field === 'fields.Client WO #') return [field, 'ext_name'];
  return [field];
}

/** Rule 5: the sources whose LATEST change (rows oldest first) is a person
    emptying a field that held something. Only these may clear ClickUp's. */
export function emptiedByPeople(
  rows: readonly { field: string | null; via: string | null; had: boolean; has: boolean }[],
): Set<string> {
  const out = new Set<string>();
  for (const r of rows) {
    if (!r.field) continue;
    const emptied = r.had && !r.has && !CLICKUP_NOT_A_PERSONS_CLEAR.has(r.via ?? '');
    for (const s of sourcesOfAuditField(r.field)) {
      if (emptied) out.add(s);
      else out.delete(s);
    }
  }
  return out;
}

/** The sources whose LATEST change (rows oldest first) was written by a
    background sync: their value counts as already in ClickUp. A person's
    later change to the same field takes it out again. */
export function backgroundSources(rows: readonly { field: string | null; via: string | null }[]): Set<string> {
  const last = new Map<string, boolean>();
  for (const r of rows) {
    if (!r.field) continue;
    const background = r.via !== null && CLICKUP_BACKGROUND_VIAS.has(r.via);
    for (const s of sourcesOfAuditField(r.field)) last.set(s, background);
  }
  return new Set([...last].filter(([, b]) => b).map(([s]) => s));
}

/** The sources whose LATEST change (rows oldest first) was OBI's own — a
    person, a rule, OBI's SharePoint folder: anything but a background sync.
    A field missing from a link's baseline is still sent when it is here. */
export function foregroundSources(rows: readonly { field: string | null; via: string | null }[]): Set<string> {
  const last = new Map<string, boolean>();
  for (const r of rows) {
    if (!r.field) continue;
    const background = r.via !== null && CLICKUP_BACKGROUND_VIAS.has(r.via);
    for (const s of sourcesOfAuditField(r.field)) last.set(s, background);
  }
  return new Set([...last].filter(([, b]) => !b).map(([s]) => s));
}

/** 'urgent' | 'high' | 'normal' | 'low' → ClickUp's 1–4; anything else none. */
export function toCuPriority(v: unknown): number | null {
  const s = String(v ?? '').trim().toLowerCase();
  return ({ urgent: 1, high: 2, normal: 3, low: 4 } as Record<string, number>)[s] ?? null;
}

/** A person field holds display names, comma-joined. */
export function splitNames(v: unknown): string[] {
  if (isBlank(v)) return [];
  const parts = Array.isArray(v) ? v.map(String) : String(v).split(',');
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** People's ClickUp ids, from our names. `missing` lists names with no match. */
export function userIds(v: unknown, idByName: Map<string, number>): { ids: number[]; missing: string[] } {
  const ids: number[] = [];
  const missing: string[] = [];
  for (const n of splitNames(v)) {
    const id = idByName.get(n.toLowerCase());
    if (id === undefined) missing.push(n);
    else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, missing };
}

export type CuValue =
  | { kind: 'set'; value: unknown; options?: { time: boolean } }
  | { kind: 'clear' }
  | { kind: 'error'; message: string };

const optionName = (o: { name?: string; label?: string }) => (o.name ?? o.label ?? '').trim();

/** The option for one of our values: same name, else the same name behind
    ClickUp's ordering prefix ("1. Checked-in" for "Checked-in"). Only the
    ClickUp side loses its prefix, so "7-Eleven" never reads as "Eleven". */
export function findOption<O extends { name?: string; label?: string }>(options: O[], value: string): O | undefined {
  const want = matchName(value);
  const tight = (s: string) => s.replace(/ /g, '');
  return (
    options.find((o) => matchName(optionName(o)) === want) ??
    options.find((o) => bareName(optionName(o)) === want) ??
    // Spacing only: our "Sun Holdings" is ClickUp's "SunHoldings".
    options.find((o) => tight(matchName(optionName(o))) === tight(want))
  );
}

/** Our value → the ClickUp option it is, where the two spell the same thing
    differently. Keyed by the ClickUp field's name and our value, both
    through `matchName`. The FM list in ClickUp names the clients we keep in
    Client (Elise, 2026-11-10: in OBI Client and FM are the same; ClickUp's
    own "Client" field is filled by a ClickUp automation). */
export const CLICKUP_OPTION_ALIASES: Record<string, Record<string, string>> = {
  [matchName('22. FM')]: {
    [matchName('PH')]: 'Powerhouse',
    [matchName('7-11')]: '7-Eleven',
    [matchName('5Guys')]: 'FiveGuys',
    [matchName('Din Tai Fung')]: 'DinTai',
    [matchName('Extra Space Storage')]: 'Extra Space',
    [matchName('Green Thumb')]: 'GreenThumbIndustries',
    [matchName('Net Lease')]: 'NETLeaseCapital',
    [matchName('Outback Staekhouse')]: 'Outback Steakhouse',
    [matchName("Wendy's Corp")]: "Wendy's",
    [matchName('Flynn Group')]: 'Flynn',
    [matchName('23rd Group')]: '23rd Goup',
    [matchName('KFM')]: 'KFM24',
    [matchName('FSFS')]: 'FrontStreet',
    [matchName('SFS')]: 'FrontStreet',
    [matchName('Learning Experience')]: 'Learning',
    [matchName('RSM LEO')]: 'RSM365',
    [matchName('RSM')]: 'RSM365',
    [matchName('IRC')]: 'InnovativeRenalCare',
  },
  [matchName('Sales Owner')]: {
    [matchName('Rocio')]: 'Ro',
  },
};

/** 0216 (Elise, 2026-12-08) · each client record names its own ClickUp
    spelling (`client.clickup_name`, Clients › Edit › ClickUp FM name). The sync's
    `getConfig()` reloads this copy, so every pass that sends a Client to
    ClickUp's "22. FM" reads what the record says; the alias table above is
    only the fallback for a record with none. Keyed by `matchName(name)`. */
let clientClickUpNames = new Map<string, string>();
export function setClientClickUpNames(rows: readonly { name: string; clickup_name: string | null }[]): void {
  const next = new Map<string, string>();
  for (const r of rows) {
    const cu = (r.clickup_name ?? '').trim();
    if (cu) next.set(matchName(r.name), cu);
  }
  clientClickUpNames = next;
}
/** The ClickUp spelling of one of our clients: the record's, else the alias table's. */
export function clickUpNameForClient(name: string): string | undefined {
  return clientClickUpNames.get(matchName(name)) ?? CLICKUP_OPTION_ALIASES[matchName('22. FM')]?.[matchName(name)];
}

/** The client record a ClickUp spelling stands for: the record whose ClickUp
    name (0216) it is, else read backwards from the sync's own alias table
    (record name → ClickUp's "22. FM" option): an export's "7-Eleven" is our
    "7-11", "GreenThumbIndustries" our "Green Thumb". One list for both
    directions, so the two cannot drift. */
export function clickUpClientAlias(
  cell: string,
  records: readonly { name: string; is_active: boolean; clickup_name?: string | null }[],
): string | null {
  const aliases = CLICKUP_OPTION_ALIASES[matchName('22. FM')] ?? {};
  // Spaces dropped too: the export's Client column says "Innovative Renal
  // Care" where the FM option says "InnovativeRenalCare".
  const squash = (s: string) => matchName(s).replace(/ /g, '');
  const want = squash(cell);
  if (!want) return null;
  const named = records.filter((rec) => rec.is_active && (rec.clickup_name ?? '').trim() !== '' && squash(rec.clickup_name as string) === want);
  if (named.length === 1) return named[0].name;
  const hit = records.find((rec) => {
    if ((rec.clickup_name ?? '').trim() !== '') return false; // the record's own ClickUp name decides
    const alias = aliases[matchName(rec.name)];
    return rec.is_active && alias !== undefined && squash(alias) === want;
  });
  if (hit) return hit.name;
  // 2026-12-02 · the record's own name, spaces and punctuation dropped
  // ("Biscuitville" on ClickUp = our "Biscuit Ville"), when only one answers.
  const same = records.filter((rec) => rec.is_active && squash(rec.name) === want);
  return want && same.length === 1 ? same[0].name : null;
}

/** `findOption`, after the alias table for that field. */
export function findOptionFor<O extends { name?: string; label?: string }>(fieldName: string, options: O[], value: string): O | undefined {
  const alias = matchName(fieldName) === matchName('22. FM')
    ? clickUpNameForClient(value)
    : CLICKUP_OPTION_ALIASES[matchName(fieldName)]?.[matchName(value)];
  return (alias ? findOption(options, alias) : undefined) ?? findOption(options, value);
}

/** One of our values for one ClickUp custom field. Users fields return the
    full id list as `value`; the caller turns it into ClickUp's {add, rem}. */
export function toCuFieldValue(field: ClickUpFieldDef, v: unknown, idByName: Map<string, number>): CuValue {
  if (isBlank(v) || (field.type === 'labels' && splitNames(v).length === 0)) return { kind: 'clear' };
  switch (field.type) {
    case 'drop_down': {
      const opt = findOptionFor(field.name, field.options ?? [], String(v));
      return opt ? { kind: 'set', value: opt.id } : { kind: 'error', message: `"${String(v)}" is not an option of ClickUp's "${field.name}"` };
    }
    case 'labels': {
      const ids: string[] = [];
      for (const n of splitNames(v)) {
        const opt = findOptionFor(field.name, field.options ?? [], n);
        if (!opt) return { kind: 'error', message: `"${n}" is not a label of ClickUp's "${field.name}"` };
        ids.push(opt.id);
      }
      return { kind: 'set', value: ids };
    }
    case 'number':
    case 'currency':
    case 'emoji': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
      if (!Number.isFinite(n)) return { kind: 'error', message: `"${String(v)}" is not a number for ClickUp's "${field.name}"` };
      return { kind: 'set', value: field.type === 'emoji' ? Math.round(n) : n };
    }
    case 'date': {
      const d = toCuDate(v);
      return d ? { kind: 'set', value: d.ms, options: { time: d.time } } : { kind: 'error', message: `"${String(v)}" is not a date` };
    }
    case 'checkbox': {
      const s = String(v).toLowerCase();
      return { kind: 'set', value: v === true || ['true', 'yes', '1'].includes(s) };
    }
    case 'users': {
      const { ids, missing } = userIds(v, idByName);
      if (missing.length) return { kind: 'error', message: `No ClickUp member for ${missing.join(', ')} (matched by email or name)` };
      return { kind: 'set', value: ids };
    }
    default:
      return { kind: 'set', value: typeof v === 'object' ? JSON.stringify(v) : String(v) };
  }
}

export const fits = clickUpFits;

/** Stable comparison key for "did this value change since the last push". */
export function sig(v: unknown): string {
  if (v === undefined) return 'null';
  return JSON.stringify(v);
}

// ── ClickUp → OBI: a task's value in the shape our bag holds ─────────────────
// (Elise, 2026-11-30): the fill of OBI's EMPTY fields from the ClickUp
// task (services/clickupFill.ts). The other half of toCuFieldValue: a value
// as GET /task/{id} answers it, turned into what a person would have typed.

const EASTERN_WALL = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** ClickUp's epoch milliseconds as our Eastern wall time: 'YYYY-MM-DD' for a
    date field, 'YYYY-MM-DDTHH:MM' for a datetime one. */
export function fromCuDate(v: unknown, withTime: boolean): string | null {
  if (isBlank(v)) return null;
  const ms = Number(v);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const p = Object.fromEntries(EASTERN_WALL.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  return withTime ? `${day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}` : day;
}

export interface CuTaskField {
  id: string;
  name?: string;
  type?: string;
  value?: unknown;
  type_config?: { options?: Array<{ id: string; name?: string; label?: string; orderindex?: number | string }> };
}

/** One ClickUp custom field's value for one of our fields of type `ourType`
    (text | number | money | date | datetime | select | boolean | users …).
    Null = nothing to take: blank, an unticked box, people (never filled from
    ClickUp), or a shape we do not read. */
export function fromCuFieldValue(f: CuTaskField, ourType: string): unknown {
  if (ourType === 'users') return null;
  const v = f.value;
  const type = f.type ?? '';
  if (type === 'checkbox') return v === true || String(v).toLowerCase() === 'true' ? true : null;
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  const options = f.type_config?.options ?? [];
  const optName = (o: { name?: string; label?: string } | undefined) => (o ? (o.name ?? o.label ?? '').trim() || null : null);
  switch (type) {
    case 'drop_down':
      return optName(options.find((o) => String(o.id) === String(v)) ?? options.find((o) => o.orderindex !== undefined && Number(o.orderindex) === Number(v)));
    case 'labels': {
      if (!Array.isArray(v)) return null;
      const names = v
        .map((x) => optName(options.find((o) => String(o.id) === (x && typeof x === 'object' ? String((x as { id?: unknown }).id) : String(x)))))
        .filter((x): x is string => Boolean(x));
      return names.length ? names.join(', ') : null;
    }
    case 'number':
    case 'currency':
    case 'emoji': {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    case 'date':
      return fromCuDate(v, ourType === 'datetime');
    case 'location': {
      const a = v && typeof v === 'object' ? (v as { formatted_address?: unknown }).formatted_address : null;
      return typeof a === 'string' && a.trim() ? a.trim() : null;
    }
    case 'users':
    case 'tasks':
    case 'attachment':
      return null;
    default:
      if (typeof v === 'string') return v.trim();
      if (typeof v === 'number' || typeof v === 'boolean') return v;
      return null;
  }
}

/** Elise, 2026-12-15 · on a work order created from here on, OBI's assignee
    replaces whoever is on the ClickUp task (older ones keep the rule before:
    only the people OBI sent are taken off). */
export const CLICKUP_ASSIGNEE_WINS_FROM = '2026-12-15T17:50:00Z';

/** Who to put on the task and who to take off. `onTask` = the people on it
    now, when OBI's assignee replaces them; null = only OBI's own change. */
export function assigneeChange(now: number[], sent: number[], onTask: number[] | null): { add: number[]; rem: number[] } {
  const before = onTask ?? sent;
  return { add: now.filter((x) => !before.includes(x)), rem: before.filter((x) => !now.includes(x)) };
}

/** The people a task was last sent, out of its stored signature. Nobody is
    stored as "null"; a first push has none. Either way, an empty list. */
export function pushedPeople(sig: unknown): number[] {
  try {
    const v: unknown = JSON.parse(String(sig ?? '[]'));
    return Array.isArray(v) ? (v as number[]) : [];
  } catch {
    return [];
  }
}

/** ClickUp answers 401 both for a bad token and for one field or task the
    token may not change ("You do not have permission to do this action"). The
    second is about that value only: the rest of the run goes on. */
export function notPermitted(e: unknown): boolean {
  const x = e as { status?: unknown; message?: unknown } | null;
  return x?.status === 401 && /do not have permission/i.test(String(x.message ?? ''));
}
