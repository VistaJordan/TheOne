// Finding a work order by its technician (Elise, 2026-12-27): the Tech Name and
// Tech Phone Number filters of the Work Orders list, and the top-bar search.
//
// The two fields mirror the LATEST visit only, so a technician who came earlier
// was never found. Here a work order answers for every technician on it: the
// mirrored field (imported work orders have no visit rows), every visit's
// technician and the others on the same visit (`extra_techs`), and the
// technicians hired on it who have not been released.
//
// Phones are compared by their digits, however either side was typed.

import { phoneSearchDigits, VISIT_MIRROR_KEYS } from '@theone/shared';
import { query } from '../db.js';

export type TechKind = 'name' | 'phone';

/** The bag keys these rules cover. */
export function techKindOf(jsonKey: string | null | undefined): TechKind | null {
  if (jsonKey === VISIT_MIRROR_KEYS.techName) return 'name';
  if (jsonKey === VISIT_MIRROR_KEYS.techPhone) return 'phone';
  return null;
}

interface Holes {
  add(value: unknown): string;
}

/** `%`, `_` and `\` are wildcards in ILIKE; a user typing them means them literally. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

/** A stored phone as its digits, a US leading 1 dropped. */
const digitsSql = (x: string) => `regexp_replace(regexp_replace(COALESCE(${x}, ''), '\\D', '', 'g'), '^1(\\d{10})$', '\\1')`;

/** The same with the usual punctuation dropped only: much cheaper than the
    regular expressions, and all that "contains" needs. */
const plainPhoneSql = (x: string) => `translate(COALESCE(${x}, ''), ' ()-.+', '')`;

type Cond = (expr: string) => string;

/** One rule's test on one name or phone; null when these rules do not cover the op. */
function condFor(kind: TechKind, op: string, value: unknown, p: Holes): { cond: Cond; negate: boolean } | null {
  const list = (Array.isArray(value) ? value : typeof value === 'string' && (op === 'in' || op === 'not_in') ? value.split(',') : [value])
    .map((v) => String(v ?? '').trim())
    .filter((v) => v !== '');
  switch (op) {
    case 'is_set':
    case 'is_not_set':
      return { cond: (x) => `btrim(COALESCE(${x}, '')) <> ''`, negate: op === 'is_not_set' };
    case 'eq':
    case 'in':
    case 'neq':
    case 'not_in': {
      const negate = op === 'neq' || op === 'not_in';
      const digits = kind === 'phone' ? list.map(phoneSearchDigits).filter((d): d is string => d !== null) : [];
      const texts = list.filter((v) => kind === 'name' || phoneSearchDigits(v) === null).map((v) => v.toLowerCase());
      const dh = digits.length ? p.add(digits) : null;
      const th = texts.length ? p.add(texts) : null;
      const cond: Cond = (x) =>
        [dh && `${digitsSql(x)} = ANY(${dh}::text[])`, th && `lower(btrim(COALESCE(${x}, ''))) = ANY(${th}::text[])`]
          .filter(Boolean)
          .join(' OR ') || 'FALSE';
      return { cond, negate };
    }
    case 'contains':
    case 'not_contains':
    case 'starts_with':
    case 'ends_with': {
      const raw = String(value ?? '');
      const digits = kind === 'phone' ? phoneSearchDigits(raw) : null;
      const s = digits ?? escapeLike(raw);
      const hole = p.add(op === 'starts_with' ? `${s}%` : op === 'ends_with' ? `%${s}` : `%${s}%`);
      return {
        cond: (x) => (digits ? `${op.endsWith('contains') ? plainPhoneSql(x) : digitsSql(x)} LIKE ${hole}` : `COALESCE(${x}, '') ILIKE ${hole}`),
        negate: op === 'not_contains',
      };
    }
    default:
      return null;
  }
}

/** Every technician of every work order but the mirrored field, as
    (task_id, name, phone, at): the visits, the others on them, the hired. */
const TECH_ROWS_SQL = `
  SELECT v.task_id, v.tech_name AS name, v.tech_phone AS phone, v.seq AS at FROM wo_visit v
  UNION ALL
  SELECT v.task_id, e->>'name', e->>'phone', v.seq
    FROM wo_visit v CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.extra_techs) = 'array' THEN v.extra_techs ELSE '[]'::jsonb END) e
  UNION ALL
  SELECT wt.task_id, vn.name, vp.display, 0
    FROM wo_technician wt
    JOIN vendor vn ON vn.id = wt.vendor_id AND vn.deleted_at IS NULL
    LEFT JOIN vendor_phone vp ON vp.vendor_id = vn.id
   WHERE wt.released_at IS NULL`;

/** `t` (task) has a technician passing the test. The subquery names no column
    of `t`, so Postgres reads it once per statement, not once per work order. */
function someTechSql(kind: TechKind, cond: Cond, p: Holes): string {
  const key = p.add(kind === 'name' ? VISIT_MIRROR_KEYS.techName : VISIT_MIRROR_KEYS.techPhone);
  return `((${cond(`(t.fields->>${key}::text)`)}) OR t.id IN (SELECT tr.task_id FROM (${TECH_ROWS_SQL}) tr WHERE ${cond(`tr.${kind}`)}))`;
}

/** A filter rule on Tech Name / Tech Phone Number, over every technician of
    the work order; null = the ordinary test applies. */
export function techRuleSql(kind: TechKind, op: string, value: unknown, p: Holes): string | null {
  const c = condFor(kind, op, value, p);
  if (!c) return null;
  const some = someTechSql(kind, c.cond, p);
  return c.negate ? `NOT ${some}` : some;
}

/** Fewer digits than this in the search box is a number of something else. */
export const PHONE_SEARCH_MIN = 7;

function searchKind(term: string): { kind: TechKind; value: string } {
  const digits = phoneSearchDigits(term);
  return digits !== null && digits.length >= PHONE_SEARCH_MIN ? { kind: 'phone', value: digits } : { kind: 'name', value: term };
}

/** The top-bar search: a technician's phone when the term reads as one, else
    part of a technician's name. */
export function techSearchSql(term: string, p: Holes): string {
  const s = searchKind(term);
  return techRuleSql(s.kind, 'contains', s.value, p) as string;
}

/** Which technician a search found on each of these work orders (the latest
    visit's first), so the result can say why it is there. */
export async function techMatchesFor(term: string, ids: readonly string[]): Promise<Map<string, { name: string | null; phone: string | null }>> {
  if (ids.length === 0) return new Map();
  const values: unknown[] = [];
  const p: Holes = { add: (v) => `$${values.push(v)}` };
  const s = searchKind(term);
  const c = condFor(s.kind, 'contains', s.value, p) as { cond: Cond };
  const idHole = p.add([...ids]);
  const nameKey = p.add(VISIT_MIRROR_KEYS.techName);
  const phoneKey = p.add(VISIT_MIRROR_KEYS.techPhone);
  const res = await query<{ task_id: string; name: string | null; phone: string | null }>(
    `SELECT DISTINCT ON (tr.task_id) tr.task_id, tr.name, tr.phone
       FROM (${TECH_ROWS_SQL}
             UNION ALL
             SELECT t.id, t.fields->>${nameKey}::text, t.fields->>${phoneKey}::text, -1 FROM task t WHERE t.id = ANY(${idHole}::uuid[])) tr
      WHERE tr.task_id = ANY(${idHole}::uuid[]) AND (${c.cond(`tr.${s.kind}`)})
      ORDER BY tr.task_id, tr.at DESC`,
    values,
  );
  return new Map(res.rows.map((r) => [r.task_id, { name: r.name, phone: r.phone }]));
}
