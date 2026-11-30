// Fill from ClickUp (Elise, 2026-11-30). A ClickUp custom field's value, as
// the team / task endpoints answer it, turned into the value OBI's field
// would hold — the reverse of toCuFieldValue (clickupValues.ts). Pure: the
// service (services/clickupFill.ts) reads the tasks and writes the bag, this
// decides each value, and tests/clickup-fill.test.ts pins the shapes.
//
// What ClickUp answers on a read: a drop-down its option's orderindex (older
// answers: the option id), labels a list of option ids, people a list of
// {id, username, email}, a date epoch milliseconds as a string, numbers and
// currency often as strings, a location {formatted_address, location}, a
// checkbox true / "true".

import { CLICKUP_OPTION_ALIASES, findOption, matchName } from './clickupValues.js';
import { wallStamp } from './businessDays.js';

export interface CuOptionRead {
  id: string;
  name?: string;
  label?: string;
  orderindex?: number | string;
}

export interface CuFieldRead {
  id: string;
  name: string;
  type?: string;
  type_config?: { options?: CuOptionRead[] };
  value?: unknown;
}

/** What one ClickUp value becomes on our side. */
export type FillValue =
  | { kind: 'blank' }
  | { kind: 'value'; value: unknown; display: string }
  | { kind: 'skip'; reason: string; display: string };

const optionName = (o: CuOptionRead | undefined) => (o ? (o.name ?? o.label ?? '').trim() : '');

const CHICAGO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });

function optionFor(options: CuOptionRead[], v: unknown): CuOptionRead | undefined {
  return (
    options.find((o) => String(o.id) === String(v)) ??
    options.find((o) => o.orderindex !== undefined && o.orderindex !== null && Number(o.orderindex) === Number(v))
  );
}

/** ClickUp's option name → the spelling of one of our options: the same
    name (give or take case, punctuation, ClickUp's "1." prefix), else the
    alias table read backwards ("Powerhouse" → our "PH"). Null when our field
    has no such option. */
export function ourOption(cuFieldName: string, cuOption: string, ours: readonly string[]): string | null {
  const objs = ours.map((name) => ({ name }));
  const direct = findOption(objs, cuOption) ?? objs.find((o) => matchName(cuOption).replace(/^\d+ /, '') === matchName(o.name));
  if (direct) return direct.name;
  const aliases = CLICKUP_OPTION_ALIASES[matchName(cuFieldName)] ?? {};
  const squash = (s: string) => matchName(s).replace(/ /g, '');
  for (const o of ours) {
    const alias = aliases[matchName(o)];
    if (alias !== undefined && squash(alias) === squash(cuOption)) return o;
  }
  return null;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/**
 * One ClickUp value for one of our fields.
 * @param ourType  the sync's Source type: text | number | money | date | datetime | select | boolean | users
 * @param ourOptions the field's declared options (select), when it has any
 * @param nameById ClickUp user id → our display name (people matched by email, then name)
 */
export function fromCuValue(
  field: CuFieldRead,
  ourType: string,
  ourOptions: readonly string[] | undefined,
  nameById: ReadonlyMap<number, string>,
): FillValue {
  const v = field.value;
  const type = field.type ?? '';
  if (type === 'checkbox') {
    // An unticked box is no news: only a tick fills anything.
    const on = v === true || String(v).toLowerCase() === 'true';
    if (!on) return { kind: 'blank' };
    return ourType === 'boolean' ? { kind: 'value', value: true, display: 'Ticked' } : { kind: 'skip', reason: 'a checkbox in ClickUp', display: 'Ticked' };
  }
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) return { kind: 'blank' };
  const options = field.type_config?.options ?? [];

  switch (type) {
    case 'drop_down': {
      const name = optionName(optionFor(options, v));
      if (!name) return { kind: 'skip', reason: 'ClickUp’s option could not be read', display: String(v) };
      return pickText(field.name, name, ourType, ourOptions);
    }
    case 'labels': {
      const names = (v as unknown[])
        .map((x) => optionName(optionFor(options, x && typeof x === 'object' ? (x as { id?: unknown }).id : x)))
        .filter(Boolean);
      if (names.length === 0) return { kind: 'blank' };
      if (ourType === 'select' && ourOptions?.length) {
        const mapped = names.map((n) => ourOption(field.name, n, ourOptions));
        const missing = names.filter((_, i) => !mapped[i]);
        if (missing.length) return { kind: 'skip', reason: `not an option here: ${missing.join(', ')}`, display: names.join(', ') };
        return { kind: 'value', value: mapped.join(', '), display: mapped.join(', ') };
      }
      return { kind: 'value', value: names.join(', '), display: names.join(', ') };
    }
    case 'users': {
      const people = (v as unknown[]).map((p) => (p && typeof p === 'object' ? (p as { id?: unknown; username?: string | null; email?: string | null }) : { id: p }));
      const names: string[] = [];
      const missing: string[] = [];
      for (const p of people) {
        const n = nameById.get(Number(p.id));
        if (n) {
          if (!names.includes(n)) names.push(n);
        } else missing.push(String((p as { username?: string | null }).username ?? (p as { email?: string | null }).email ?? p.id));
      }
      const display = [...names, ...missing].join(', ');
      if (missing.length) return { kind: 'skip', reason: `no account here for ${missing.join(', ')}`, display };
      return { kind: 'value', value: names.join(', '), display };
    }
    case 'date': {
      const ms = Number(v);
      if (!Number.isFinite(ms)) return { kind: 'skip', reason: 'not a date', display: String(v) };
      const d = new Date(ms);
      if (ourType === 'date') {
        const day = CHICAGO_DAY.format(d);
        return { kind: 'value', value: day, display: day };
      }
      if (ourType === 'datetime') {
        const stamp = wallStamp(d);
        return { kind: 'value', value: stamp, display: stamp.replace('T', ' ') };
      }
      const day = CHICAGO_DAY.format(d);
      return ourType === 'text' ? { kind: 'value', value: day, display: day } : { kind: 'skip', reason: 'a date in ClickUp', display: day };
    }
    case 'number':
    case 'currency':
    case 'emoji': {
      const n = num(v);
      if (n === null) return { kind: 'skip', reason: 'not a number', display: String(v) };
      if (ourType === 'number' || ourType === 'money') return { kind: 'value', value: n, display: String(n) };
      return ourType === 'text' ? { kind: 'value', value: String(n), display: String(n) } : { kind: 'skip', reason: 'a number in ClickUp', display: String(n) };
    }
    case 'location': {
      const addr = v && typeof v === 'object' ? String((v as { formatted_address?: unknown }).formatted_address ?? '').trim() : String(v).trim();
      if (!addr) return { kind: 'blank' };
      return ourType === 'text' ? { kind: 'value', value: addr, display: addr } : { kind: 'skip', reason: 'an address in ClickUp', display: addr };
    }
    default: {
      // text, short_text, email, url, phone, and anything else plain.
      if (typeof v === 'object') return { kind: 'skip', reason: `ClickUp’s ${type || 'value'} cannot be read as text`, display: JSON.stringify(v).slice(0, 120) };
      const s = String(v).trim();
      if (!s) return { kind: 'blank' };
      if (ourType === 'number' || ourType === 'money') {
        const n = num(s);
        return n === null ? { kind: 'skip', reason: 'not a number', display: s } : { kind: 'value', value: n, display: String(n) };
      }
      return pickText(field.name, s, ourType, ourOptions);
    }
  }
}

/** A text from ClickUp for one of our fields: a select takes it only as one of its options. */
function pickText(cuFieldName: string, text: string, ourType: string, ourOptions: readonly string[] | undefined): FillValue {
  if (ourType === 'boolean') {
    const s = text.toLowerCase();
    if (['true', 'yes', '1'].includes(s)) return { kind: 'value', value: true, display: 'Ticked' };
    return { kind: 'skip', reason: 'not a yes / no', display: text };
  }
  if (ourType === 'select' && ourOptions && ourOptions.length) {
    const o = ourOption(cuFieldName, text, ourOptions);
    return o ? { kind: 'value', value: o, display: o } : { kind: 'skip', reason: 'not an option of this field here', display: text };
  }
  if (ourType === 'number' || ourType === 'money') {
    const n = num(text);
    return n === null ? { kind: 'skip', reason: 'not a number', display: text } : { kind: 'value', value: n, display: String(n) };
  }
  if (ourType === 'date' || ourType === 'datetime') return { kind: 'skip', reason: 'not a ClickUp date', display: text };
  return { kind: 'value', value: text, display: text };
}

/** Empty in every sense the bag has. */
export function emptyValue(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}
