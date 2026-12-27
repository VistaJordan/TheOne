// OBI's empty fields filled from ClickUp, ONCE (Elise, 2026-11-30).
//
// The work orders brought over from ClickUp left fields blank that the ClickUp
// task holds (WO Description, Client NTE, dates, …). A one-time run
// (scripts/clickup-fill-once.mts) hands each work order's task to
// `fillEmptyFromClickUp`; nothing calls it on a schedule. Every field mapped
// to ClickUp (the sync's own map, `resolveMap`) that is EMPTY in OBI takes
// ClickUp's value, plus the `extras` the run passes (the SharePoint Link, the
// PPR link):
//   * only empty fields: a value OBI holds is never overwritten (OBI is the
//     source of truth; the outbound sync owns the rest);
//   * each value is coerced and checked exactly as the field editor checks it
//     (`normalizeFieldValue`: a client on file, a dropdown option, a US state,
//     a real date…); a value that does not fit is left out and noted;
//   * never filled: people (Assignee, AM, TL… — assigning sends notices and
//     sign-off sheets), Cost and Total Invoiced (the system's), the visit
//     mirrors, computed and history fields, Parts Required (a POP request
//     would be posted back to ClickUp), the SharePoint Link (its own pass),
//     status, priority and the task name;
//   * the NTE of a work order that follows Ecotrak is Ecotrak's (skipped);
//   * written under the row lock, logged `via: 'clickup'` signed "ClickUp
//     sync", mirrors kept in step, City / State / Zip read off an Address it
//     filled (a part ClickUp gave wins); NO automations are dispatched — the
//     values were already true on ClickUp, so nothing new happened;
//   * the outbound sync is told the values are already on ClickUp
//     (`clickup_link.pushed`), so it sends nothing back.

import {
  ADDRESS_KEY,
  CLICKUP_OWNED_FIELD_KEYS,
  COMPUTED_KEYS,
  HISTORY_FIELD_KEYS,
  PARTS_REQUIRED_KEY,
  SYSTEM_MONEY_KEYS,
  TRADE_LOCKED_SENTENCE,
  VISIT_OWNED_KEYS,
  WO_TRADE_KEY,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { clickUpClientAlias, fromCuDate, fromCuFieldValue, isBlank, type CuTaskField } from '../lib/clickupValues.js';
import { fillFromAddress } from './addressFill.js';
import { getConfig, resolveMap, wants, wantSig, type ConfigRow, type Resolved, type TaskRow } from './clickup.js';
import { assertDateOrder } from './dataRules.js';
import { applyProfitFormula } from './money.js';
import { assertNteNotSynced } from './nteSync.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';
import { normalizeFieldValue } from './woFieldValues.js';
import { followTradeChange, isTradeLocked, notifyTradeRates, tradeBefore, type TradeRatesMoved } from './tradeChange.js';
import { resolveField } from './woFields.js';
import { MIRROR_BY_JSON_KEY } from './woMirrors.js';

/** Bump to read every work order's task once more for the fill. */

/** Bag keys the fill never writes (see the head of this file). */
export const CLICKUP_FILL_NEVER: ReadonlySet<string> = new Set([
  ...SYSTEM_MONEY_KEYS,
  ...VISIT_OWNED_KEYS,
  ...COMPUTED_KEYS,
  ...HISTORY_FIELD_KEYS,
  ...CLICKUP_OWNED_FIELD_KEYS,
  PARTS_REQUIRED_KEY,
  'Profit',
]);

const DESCRIPTION_KEY = '35. WO Description';

/** The ClickUp task as GET /task/{id} answers it — what the fill reads. */
export interface FillTask {
  id: string;
  name?: string;
  description?: string | null;
  text_content?: string | null;
  due_date?: string | number | null;
  start_date?: string | number | null;
  custom_fields?: CuTaskField[];
}

export interface FillOutcome {
  /** Bag keys written. */
  filled: string[];
  /** "Label: why" for values ClickUp had that did not fit. */
  skipped: string[];
  /** What was written, as the audit trail has it, and the fields' labels. */
  changes?: TaskChange[];
  labels?: string[];
}

interface Candidate {
  jsonKey: string;
  source: string;
  label: string;
  raw: unknown;
}

const blank = (v: unknown) => isBlank(v);

/** The map the fill reads: the sync's own, over the List's fields — or the
    task's own fields when no List was ever chosen (Space-level fields share
    their ids across Lists). */
export async function fillMap(task: FillTask, cfg?: ConfigRow): Promise<Resolved[]> {
  const c = cfg ?? (await getConfig());
  if (c.cu_fields?.length) return resolveMap(c);
  const fields = (task.custom_fields ?? []).map((f) => ({
    id: f.id,
    name: f.name ?? '',
    type: f.type ?? '',
    options: f.type_config?.options?.map((o) => ({ id: String(o.id), name: (o.name ?? o.label ?? '').trim() })),
  }));
  return resolveMap({ ...c, cu_fields: fields });
}

/** What ClickUp holds for each mapped field we may fill (pure over the map). */
export function fillCandidates(task: FillTask, map: Resolved[]): Candidate[] {
  const out = new Map<string, Candidate>();
  const add = (jsonKey: string, m: Resolved, raw: unknown) => {
    if (CLICKUP_FILL_NEVER.has(jsonKey) || blank(raw) || out.has(jsonKey)) return;
    out.set(jsonKey, { jsonKey, source: m.source, label: m.label, raw });
  };
  for (const m of map) {
    if (m.type === 'users') continue;
    if (m.target === 'description' && (m.source === 'description' || m.source === `fields.${DESCRIPTION_KEY}`)) {
      add(DESCRIPTION_KEY, m, (task.text_content ?? task.description ?? '').trim());
      continue;
    }
    if (!m.source.startsWith('fields.')) continue; // status, priority, name, our core columns
    const jsonKey = m.source.slice('fields.'.length);
    if (m.target === 'custom') {
      const f = (task.custom_fields ?? []).find((x) => x.id === m.cu_field_id);
      if (f) add(jsonKey, m, fromCuFieldValue(f, m.type));
    } else if (m.target === 'due_date' || m.target === 'start_date') {
      add(jsonKey, m, fromCuDate(m.target === 'due_date' ? task.due_date : task.start_date, m.type === 'datetime'));
    }
  }
  return [...out.values()];
}

/** The promoted column a bag key mirrors, as the row holds it. */
type MirrorRow = Record<string, unknown> & { fields: Record<string, unknown> | null };

function isEmptyOn(row: MirrorRow, jsonKey: string): boolean {
  if (!blank(row.fields?.[jsonKey])) return false;
  const mirror = MIRROR_BY_JSON_KEY[jsonKey];
  return !mirror || blank(row[mirror.column]);
}

function mirrorValue(cast: 'text' | 'numeric' | 'date', v: unknown): unknown {
  if (v === null) return null;
  if (cast === 'numeric') return typeof v === 'number' ? v : Number(v);
  return String(v);
}

let clientRecords: { at: number; rows: { name: string; is_active: boolean; clickup_name: string | null }[] } | null = null;
async function clients(): Promise<{ name: string; is_active: boolean; clickup_name: string | null }[]> {
  if (clientRecords && Date.now() - clientRecords.at < 60_000) return clientRecords.rows;
  const r = await query<{ name: string; is_active: boolean; clickup_name: string | null }>(`SELECT name, is_active, NULLIF(btrim(clickup_name), '') AS clickup_name FROM client`);
  clientRecords = { at: Date.now(), rows: r.rows };
  return r.rows;
}

/** Whether a stored value already says what ClickUp says (case, spacing and the
    way a number is written aside). Pure. */
export function sameFieldValue(held: unknown, value: unknown): boolean {
  if (blank(held) || blank(value)) return blank(held) && blank(value);
  if (typeof value === 'number') return Number(held) === value;
  const fold = (v: unknown) => (typeof v === 'object' ? JSON.stringify(v) : String(v)).trim().replace(/\s+/g, ' ').toLowerCase();
  return fold(held) === fold(value);
}

/** A stored value in the form the field editor would store it today, so an
    older spelling of the same date or option is not taken as a difference. */
async function asStored(f: Awaited<ReturnType<typeof resolveField>>, held: unknown): Promise<unknown> {
  if (blank(held)) return null;
  try {
    return await normalizeFieldValue(f, held);
  } catch {
    return held;
  }
}

const MIRROR_COLS = [...new Set(Object.values(MIRROR_BY_JSON_KEY).map((m) => m.column))];

/**
 * Fill the work order's empty fields from the ClickUp task already read.
 * Never throws: a failure is one skipped line.
 */
export async function fillEmptyFromClickUp(
  taskId: string,
  task: FillTask,
  actorId: string,
  map?: Resolved[],
  opts: {
    /** Say what would be filled; write nothing. */
    dryRun?: boolean;
    /** Values outside the map (the SharePoint Link, the PPR link), same rules. */
    extras?: { jsonKey: string; label: string; raw: unknown }[];
    /** Sync from ClickUp (2026-12-03): a value ClickUp holds replaces OBI's when
        they differ. A field empty on ClickUp is left as it is, and an `extras`
        value still only fills an empty field. */
    overwrite?: boolean;
    /** "Empty" is the FIELD alone, whatever its promoted column holds (City /
        State: the column was filled by imports while the field stayed
        empty, Elise 2026-12-01). ClickUp's value goes in only when the
        column is empty or says the same (case and spacing aside); when they
        differ nothing is written and the outcome says so. */
    fieldOnly?: boolean;
  } = {},
): Promise<FillOutcome> {
  const outcome: FillOutcome = { filled: [], skipped: [] };
  try {
    const m = map ?? (await fillMap(task));
    const candidates = fillCandidates(task, m);
    for (const x of opts.extras ?? []) {
      if (!blank(x.raw) && !candidates.some((c) => c.jsonKey === x.jsonKey)) candidates.push({ ...x, source: `fields.${x.jsonKey}` });
    }
    if (candidates.length === 0) return outcome;

    // Checked first, on the pool: only what is empty now and fits the field.
    const cur = await query<MirrorRow>(`SELECT fields, ${MIRROR_COLS.join(', ')} FROM task WHERE id = $1 AND deleted_at IS NULL`, [taskId]);
    if (!cur.rows[0]) return outcome;
    const checked: { jsonKey: string; value: unknown; label: string }[] = [];
    const extraKeys = new Set((opts.extras ?? []).map((x) => x.jsonKey));
    const replaces = (k: string) => Boolean(opts.overwrite) && !extraKeys.has(k);
    const emptyHere = (row: MirrorRow, k: string) => replaces(k) || (opts.fieldOnly ? blank(row.fields?.[k]) : isEmptyOn(row, k));
    for (const c of candidates) {
      if (!emptyHere(cur.rows[0], c.jsonKey)) continue;
      try {
        const f = await resolveField(`fields.${c.jsonKey}`);
        if (!f.custom) continue;
        let value: unknown;
        try {
          value = await normalizeFieldValue(f, c.raw);
        } catch (e) {
          // ClickUp's "22. FM" spells some clients its own way (Powerhouse = PH).
          const alias = c.jsonKey === 'Client' ? clickUpClientAlias(String(c.raw), await clients()) : null;
          if (!alias) throw e;
          value = await normalizeFieldValue(f, alias);
        }
        if (value === null || value === undefined) continue;
        if (replaces(c.jsonKey) && sameFieldValue(await asStored(f, cur.rows[0].fields?.[c.jsonKey]), value)) continue;
        if (opts.fieldOnly) {
          const col = MIRROR_BY_JSON_KEY[c.jsonKey]?.column;
          const held = col ? cur.rows[0][col] : null;
          const same = (a: unknown, b: unknown) => String(a).trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
          if (!blank(held) && !same(held, value)) {
            outcome.skipped.push(`${f.label}: differs — ClickUp "${String(value)}", OBI's list column "${String(held)}"`.slice(0, 200));
            continue;
          }
        }
        if (c.jsonKey === '16. Client NTE 🔴') await assertNteNotSynced([taskId], [c.jsonKey]);
        checked.push({ jsonKey: c.jsonKey, value, label: f.label });
      } catch (e) {
        outcome.skipped.push(`${c.label}: ${(e as Error).message}`.slice(0, 200));
      }
    }
    if (checked.length === 0) return outcome;
    if (opts.dryRun) {
      outcome.filled = checked.map((c) => c.jsonKey);
      return outcome;
    }

    const actor = actorId;
    let tradeRates: TradeRatesMoved | null = null;
    const written = await withTransaction(async (tx) => {
      const locked = await tx.query<MirrorRow>(
        `SELECT fields, ${MIRROR_COLS.join(', ')} FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
        [taskId],
      );
      const row = locked.rows[0];
      if (!row) return [] as TaskChange[];
      const fields = row.fields ?? {};
      const merged: Record<string, unknown> = { ...fields };
      const log: TaskChange[] = [];
      const mirrors = new Map<string, { cast: string; value: unknown }>();
      // Re-asked under the lock: someone may have typed it since.
      let take = checked.filter((c) => emptyHere(row, c.jsonKey));
      // Received on ≤ Due date: a pair ClickUp has the wrong way round is left out.
      try {
        assertDateOrder({ ...merged, ...Object.fromEntries(take.map((c) => [c.jsonKey, c.value])) }, take.map((c) => c.jsonKey));
      } catch (e) {
        const dates = new Set(['Date-Time Received', 'Due Date']);
        for (const c of take) if (dates.has(c.jsonKey)) outcome.skipped.push(`${c.label}: ${(e as Error).message}`.slice(0, 200));
        take = take.filter((c) => !dates.has(c.jsonKey));
      }
      // 2026-12-27: a submitted quote holds the Trade, ClickUp's included.
      if (take.some((c) => c.jsonKey === WO_TRADE_KEY) && (await isTradeLocked(taskId, tx))) {
        outcome.skipped.push(`Trade: ${TRADE_LOCKED_SENTENCE}`.slice(0, 200));
        take = take.filter((c) => c.jsonKey !== WO_TRADE_KEY);
      }
      const tradeWas = take.some((c) => c.jsonKey === WO_TRADE_KEY) ? await tradeBefore(tx, taskId) : null;
      for (const c of take) {
        merged[c.jsonKey] = c.value;
        log.push({ field: `fields.${c.jsonKey}`, before: fields[c.jsonKey] ?? null, after: c.value });
        const mirror = MIRROR_BY_JSON_KEY[c.jsonKey];
        if (mirror) mirrors.set(mirror.column, { cast: mirror.cast, value: mirrorValue(mirror.cast, c.value) });
      }
      if (log.length === 0) return log;
      const addressLog: TaskChange[] = [];
      if (take.some((c) => c.jsonKey === ADDRESS_KEY)) {
        for (const f of await fillFromAddress(merged, new Set(take.map((c) => c.jsonKey)), tx)) {
          addressLog.push({ field: `fields.${f.key}`, before: f.before, after: f.after });
          const mirror = MIRROR_BY_JSON_KEY[f.key];
          if (mirror) mirrors.set(mirror.column, { cast: mirror.cast, value: mirrorValue(mirror.cast, f.after) });
        }
      }
      // Profit follows Cost and Total Invoiced only, which the fill never
      // takes (CLICKUP_FILL_NEVER): recomputed only if one of them was filled.
      if (take.some((c) => c.jsonKey === '34. Cost' || c.jsonKey === 'Total Invoiced')) applyProfitFormula(merged);
      const sets = ['fields = $1::jsonb'];
      const params: unknown[] = [JSON.stringify(merged)];
      for (const [column, m2] of mirrors) {
        params.push(m2.value);
        sets.push(`${column} = $${params.length}::${m2.cast}`);
      }
      params.push(taskId);
      await tx.query(`UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
      if (tradeWas) tradeRates = await followTradeChange(tx, tradeWas, actor);
      await logTaskChanges(tx, actor, taskId, log, 'clickup');
      if (addressLog.length) await logTaskChanges(tx, actor, taskId, addressLog, 'address');
      return log;
    });
    await notifyTradeRates(tradeRates);
    outcome.filled = written.map((c) => c.field.slice('fields.'.length));
    outcome.changes = written;
    outcome.labels = outcome.filled.map((k) => checked.find((c) => c.jsonKey === k)?.label ?? k);
    if (outcome.filled.length) await markAlreadyOnClickUp(taskId, new Set(outcome.filled.map((k) => `fields.${k}`)), m);
  } catch (e) {
    outcome.skipped.push(`fill: ${(e as Error).message}`.slice(0, 200));
  }
  return outcome;
}

/** Tell the outbound sync the filled values are already on ClickUp, so the
    audit rows the fill wrote send nothing back. */
export async function markAlreadyOnClickUp(
  taskId: string,
  sources: Set<string>,
  map: Resolved[],
  /** Our people as ClickUp members: needed only when a people field is named. */
  people: Map<string, number> = new Map(),
): Promise<void> {
  try {
    const cfg = await getConfig();
    const r = await query<TaskRow>(
      `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at
         FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
      [taskId],
    );
    if (!r.rows[0]) return;
    if (sources.has(`fields.${DESCRIPTION_KEY}`)) sources.add('description');
    const patch: Record<string, string> = {};
    for (const w of wants(r.rows[0], map, cfg, people)) {
      if (w.value !== undefined && w.source && sources.has(w.source)) patch[w.key] = wantSig(w);
    }
    if (Object.keys(patch).length === 0) return;
    await query(`UPDATE clickup_link SET pushed = pushed || $2::jsonb WHERE task_id = $1`, [taskId, JSON.stringify(patch)]);
  } catch {
    /* the sync then sends the same value once: harmless */
  }
}
