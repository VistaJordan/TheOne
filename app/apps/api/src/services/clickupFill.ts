// Fill from ClickUp (Elise, 2026-11-30): "for the work orders already in
// OBI, sync them now from ClickUp — when I imported them I missed a few
// fields." A ONE-TIME pull, started by an administrator, never on a timer.
//
//   * Every task in the ClickUp space is read, 100 a page, a few pages per
//     request; the browser asks for the next page until there is none, so no
//     request runs long (Vercel) and a rate-limit pause is just a retry.
//   * A task is the work order linked to it, else the work order whose WO #
//     is its Task Custom ID (the ClickUp import made them so), else the one
//     whose Client WO # is its name.
//   * Each field the sync maps (Admin › Integrations › ClickUp › Fields) is
//     read back the other way (lib/clickupFill.ts). ONLY AN EMPTY FIELD THAT
//     NO PERSON EVER CHANGED IN OBI IS FILLED (Elise): a value in OBI stays,
//     and so does a field someone emptied on purpose (any audit row on it
//     signed by a person). Each value is checked the way
//     the field editor checks it; one that does not fit is left out and shown.
//   * Check (apply = false) writes nothing; Fill writes the fields the person
//     ticked, one work order per transaction under the row lock, logged
//     `via: 'clickup'` and signed by the person. No automations run: these are
//     old values arriving late, not things happening now.
//   * The work order is linked to its ClickUp task (task id, custom id — the
//     YODA link), and the sync is told the filled values are already in
//     ClickUp (`pushed`, `baseline`), so nothing is sent back.
// READ ONLY on ClickUp's side: GETs only (tests/clickup-fill.test.ts pins it).

import {
  COMPUTED_KEYS,
  HISTORY_FIELD_KEYS,
  INTEGRATIONS_PERM_KEY,
  SYSTEM_MONEY_KEYS,
  VISIT_OWNED_KEYS,
  type ClickUpFillField,
  type ClickUpFillStep,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import { ClickUpError, ClickUpRateLimited, clickUpToken, getMembers, getTasksCreatedPage, type CuTaskSummary } from '../lib/clickupApi.js';
import { emptyValue, fromCuValue, type CuFieldRead, type FillValue } from '../lib/clickupFill.js';
import { clickUpClientAlias, idKey, isBlank } from '../lib/clickupValues.js';
import { logAdminEvent } from './adminAudit.js';
import { getConfig, peopleMap, resolveMap, wantSig, wants, type Resolved, type TaskRow } from './clickup.js';
import { requirePerm, type PermissionBearer } from './permissions.js';
import { resolveField, type ResolvedField } from './woFields.js';
import { checkWriteValue } from './woFieldValues.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';
import { MIRROR_BY_JSON_KEY } from './woMirrors.js';

/** Pages (100 tasks each) read per request. */
export const FILL_PAGES_PER_STEP = 3;
const SAMPLES = 4;

/** Keys the system keeps: never filled from ClickUp (Cost and Total Invoiced
    follow the money records, the visit mirrors the visit log, …). */
export const FILL_NEVER_KEYS = new Set<string>([...SYSTEM_MONEY_KEYS, ...VISIT_OWNED_KEYS, ...COMPUTED_KEYS, ...HISTORY_FIELD_KEYS, 'Profit']);

type Admin = PermissionBearer & { id: string };

interface CuTask extends CuTaskSummary {
  custom_fields?: CuFieldRead[];
  assignees?: Array<{ id: number | string; username?: string | null; email?: string | null }>;
  due_date?: string | number | null;
}

/** One mapped field read back: where it comes from on the task. */
interface Reader {
  source: string;
  jsonKey: string;
  label: string;
  type: string;
  options?: string[];
  /** 'cf:<id>' | 'assignees' | 'due_date' — the sync's own want key. */
  key: string;
  cuName: string;
  read: (task: CuTask) => CuFieldRead | null;
}

function readersFor(map: Resolved[], cuFields: { id: string; name: string; type: string }[]): Reader[] {
  const out: Reader[] = [];
  for (const m of map) {
    if (!m.source.startsWith('fields.')) continue;
    const jsonKey = m.source.slice('fields.'.length);
    if (FILL_NEVER_KEYS.has(jsonKey)) continue;
    const base = { source: m.source, jsonKey, label: m.label, type: m.type, options: m.options };
    if (m.target === 'custom' && m.cu_field_id) {
      const def = cuFields.find((f) => f.id === m.cu_field_id);
      if (!def) continue;
      out.push({ ...base, key: `cf:${def.id}`, cuName: def.name, read: (t) => (t.custom_fields ?? []).find((c) => c.id === def.id) ?? null });
    } else if (m.target === 'assignees') {
      out.push({ ...base, key: 'assignees', cuName: 'Assignees', read: (t) => ({ id: 'assignees', name: 'Assignees', type: 'users', value: t.assignees ?? [] }) });
    } else if (m.target === 'due_date') {
      out.push({ ...base, key: 'due_date', cuName: 'Due date', read: (t) => ({ id: 'due_date', name: 'Due date', type: 'date', value: t.due_date ?? null }) });
    }
  }
  return out;
}

interface WoRow {
  id: string;
  wo_number: string;
  ext_name: string | null;
  fields: Record<string, unknown> | null;
  linked_task: string | null;
  link_custom: string | null;
  mirrors: Record<string, unknown>;
}

const MIRROR_COLS = [...new Set(Object.values(MIRROR_BY_JSON_KEY).map((m) => m.column))];

/** The work orders these tasks are: by link, then WO # = custom id, then Client WO # = name. */
async function matchWorkOrders(tasks: CuTask[]): Promise<Map<string, WoRow>> {
  const ids = tasks.map((t) => t.id);
  const customs = tasks.map((t) => idKey(t.custom_id)).filter((k): k is string => Boolean(k));
  const names = tasks.map((t) => idKey(t.name)).filter((k): k is string => Boolean(k));
  const keyOf = (col: string) => `lower(regexp_replace(COALESCE(${col}, ''), '[[:space:]_.-]', '', 'g'))`;
  const r = await query<WoRow & { k_wo: string; k_ext: string }>(
    `SELECT t.id, t.wo_number, t.ext_name, t.fields, l.clickup_task_id AS linked_task, l.clickup_custom_id AS link_custom,
            jsonb_build_object(${MIRROR_COLS.map((c) => `'${c}', t.${c}`).join(', ')}) AS mirrors,
            ${keyOf('t.wo_number')} AS k_wo, ${keyOf('t.ext_name')} AS k_ext
       FROM task t LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE t.deleted_at IS NULL
        AND (l.clickup_task_id = ANY($1::text[]) OR ${keyOf('t.wo_number')} = ANY($2::text[]) OR ${keyOf('t.ext_name')} = ANY($3::text[]))`,
    [ids, customs, names],
  );
  const byLink = new Map<string, WoRow>();
  const byWo = new Map<string, WoRow[]>();
  const byExt = new Map<string, WoRow[]>();
  for (const w of r.rows) {
    if (w.linked_task) byLink.set(w.linked_task, w);
    (byWo.get(w.k_wo) ?? byWo.set(w.k_wo, []).get(w.k_wo)!).push(w);
    if (w.k_ext) (byExt.get(w.k_ext) ?? byExt.set(w.k_ext, []).get(w.k_ext)!).push(w);
  }
  const out = new Map<string, WoRow>();
  const used = new Set<string>();
  // A work order linked to ANOTHER task is never taken for this one.
  const free = (w: WoRow, taskId: string) => !used.has(w.id) && (!w.linked_task || w.linked_task === taskId);
  for (const t of tasks) {
    const linked = byLink.get(t.id);
    if (linked && !used.has(linked.id)) {
      out.set(t.id, linked);
      used.add(linked.id);
    }
  }
  for (const t of tasks) {
    if (out.has(t.id)) continue;
    const ck = idKey(t.custom_id);
    const hits = (ck ? byWo.get(ck) ?? [] : []).filter((w) => free(w, t.id));
    if (hits.length === 1) {
      out.set(t.id, hits[0]);
      used.add(hits[0].id);
    }
  }
  for (const t of tasks) {
    if (out.has(t.id)) continue;
    const nk = idKey(t.name);
    const hits = (nk ? byExt.get(nk) ?? [] : []).filter((w) => free(w, t.id));
    if (hits.length === 1) {
      out.set(t.id, hits[0]);
      used.add(hits[0].id);
    }
  }
  return out;
}

/** Fields a PERSON changed on these work orders (any time): never filled. */
async function touchedByPeople(taskIds: string[]): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set();
  const r = await query<{ entity_id: string; field: string }>(
    `SELECT DISTINCT a.entity_id, a.field
       FROM activity_log a JOIN principal p ON p.id = a.actor_principal_id
      WHERE a.entity_type = 'task' AND a.entity_id = ANY($1::text[])
        AND a.action = 'field_updated' AND a.field LIKE 'fields.%' AND p.kind = 'human'
        -- A person's own edit or bulk edit; the import and the system's
        -- derived writes (address, account team, visit, payment…) do not count.
        AND COALESCE(a.after->>'via', 'bulk') = 'bulk'`,
    [taskIds],
  );
  return new Set(r.rows.map((x) => `${x.entity_id}\u0000${x.field}`));
}

/** Empty in OBI: the bag key, and its promoted column when it has one. */
function emptyHere(w: WoRow, jsonKey: string, touched?: Set<string>): boolean {
  if (touched?.has(`${w.id}\u0000fields.${jsonKey}`)) return false;
  if (!emptyValue(w.fields?.[jsonKey])) return false;
  const mirror = MIRROR_BY_JSON_KEY[jsonKey];
  return !mirror || emptyValue(w.mirrors?.[mirror.column]);
}

function blankStep(): ClickUpFillStep {
  return { next_page: null, tasks_read: 0, matched: 0, fields: [], unmapped: [], work_orders_filled: 0, values_filled: 0, linked: 0 };
}

/**
 * Read `FILL_PAGES_PER_STEP` pages from `page` on; with `apply`, fill the
 * empty fields named in `sources` (none named = every field).
 */
export async function clickUpFillStep(
  user: Admin,
  opts: { page: number; apply: boolean; sources?: string[] },
): Promise<ClickUpFillStep> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  if (!clickUpToken()) throw new ApiError('CONFLICT', 'CLICKUP_API_TOKEN is not set on the server yet', { code: 'CLICKUP_NO_TOKEN' });
  const cfg = await getConfig();
  if (!cfg.list_id) throw new ApiError('CONFLICT', 'Choose the ClickUp List first (Admin › Integrations › ClickUp).');
  let teamId = cfg.team_id;
  if (!teamId) {
    teamId = (await getMembers().catch(() => ({ teamId: null }))).teamId;
    if (!teamId) throw new ApiError('CONFLICT', 'ClickUp did not say which workspace the token belongs to.');
    await query(`UPDATE clickup_config SET team_id = $1 WHERE id = 1`, [teamId]);
  }

  const [map, people] = await Promise.all([resolveMap(cfg), peopleMap(cfg.cu_members)]);
  const readers = readersFor(map, cfg.cu_fields);
  const wanted = opts.sources?.length ? new Set(opts.sources) : null;
  const mappedIds = new Set(map.filter((m) => m.target === 'custom' && m.cu_field_id).map((m) => m.cu_field_id as string));

  // ── Read the pages ──
  const tasks: CuTask[] = [];
  let next: number | null = opts.page;
  try {
    for (let i = 0; i < FILL_PAGES_PER_STEP && next !== null; i++) {
      const r = await getTasksCreatedPage(teamId, cfg.space_id, 0, next, 90_000);
      tasks.push(...(r.tasks as CuTask[]));
      next = r.last ? null : next + 1;
    }
  } catch (e) {
    if (e instanceof ClickUpRateLimited) throw new ApiError('CONFLICT', 'ClickUp asked us to slow down; it goes on in a minute.', { code: 'CLICKUP_RATE_LIMITED' });
    if (e instanceof ClickUpError) throw new ApiError('CONFLICT', e.status === 401 ? 'ClickUp refused the API token' : e.message, { code: 'CLICKUP_ERROR' });
    throw e;
  }

  const step = blankStep();
  step.next_page = next;
  step.tasks_read = tasks.length;
  const matched = await matchWorkOrders(tasks);
  step.matched = matched.size;
  const touched = await touchedByPeople([...matched.values()].map((w) => w.id));

  const fieldStats = new Map<string, ClickUpFillField>();
  const stat = (rd: Reader) =>
    fieldStats.get(rd.source) ??
    fieldStats
      .set(rd.source, { source: rd.source, label: rd.label, cu_name: rd.cuName, fill: 0, left_out: 0, samples: [], left_out_samples: [] })
      .get(rd.source)!;

  // ClickUp fields with values that no OBI field reads (what the import could not take either).
  const unmapped = new Map<string, number>();
  for (const t of tasks) {
    for (const f of t.custom_fields ?? []) {
      if (mappedIds.has(f.id)) continue;
      const v = fromCuValue(f, 'text', undefined, new Map());
      if (v.kind === 'blank') continue;
      unmapped.set(f.name, (unmapped.get(f.name) ?? 0) + 1);
    }
  }
  step.unmapped = [...unmapped.entries()].map(([cu_name, tasks_with_value]) => ({ cu_name, tasks_with_value }));

  // Client records, for ClickUp's spellings of them ("Powerhouse" = PH).
  const clients = (await query<{ name: string; is_active: boolean }>(`SELECT name, is_active FROM client`).catch(() => ({ rows: [] }))).rows;
  const fieldCache = new Map<string, ResolvedField | null>();
  const checkCache = new Map<string, { ok: true; value: unknown } | { ok: false; reason: string }>();
  const check = async (rd: Reader, value: unknown) => {
    const ck = `${rd.jsonKey}\u0000${JSON.stringify(value)}`;
    const hit = checkCache.get(ck);
    if (hit) return hit;
    let f = fieldCache.get(rd.jsonKey);
    if (f === undefined) {
      f = await resolveField(rd.source).catch(() => null);
      fieldCache.set(rd.jsonKey, f);
    }
    let res: { ok: true; value: unknown } | { ok: false; reason: string };
    if (!f || !f.custom) res = { ok: false, reason: 'not a field here' };
    else {
      try {
        res = { ok: true, value: await checkWriteValue(f, value) };
      } catch (e) {
        res = { ok: false, reason: (e as Error).message };
      }
    }
    checkCache.set(ck, res);
    return res;
  };

  const linkUpdates: Array<{ taskId: string; cuTaskId: string; url: string; customId: string | null; keys: string[] }> = [];
  for (const t of tasks) {
    const w = matched.get(t.id);
    if (!w) continue;
    const fills: TaskChange[] = [];
    for (const rd of readers) {
      if (!emptyHere(w, rd.jsonKey, touched)) continue;
      const raw = rd.read(t);
      if (!raw) continue;
      let v: FillValue = fromCuValue(raw, rd.type, rd.options, people.nameById);
      // The Client is a client record: ClickUp's FM spelling read back.
      if (rd.jsonKey === 'Client' && v.kind !== 'blank') {
        const shown = v.display;
        const name = clickUpClientAlias(shown, clients) ?? shown;
        v = { kind: 'value', value: name, display: name };
      }
      if (v.kind === 'blank') continue;
      const s = stat(rd);
      let reason: string | null = v.kind === 'skip' ? v.reason : null;
      let value: unknown = v.kind === 'value' ? v.value : null;
      if (!reason) {
        const c = await check(rd, value);
        if (c.ok) value = c.value;
        else reason = c.reason;
      }
      if (reason) {
        s.left_out++;
        if (s.left_out_samples.length < SAMPLES) s.left_out_samples.push({ wo_number: w.wo_number, value: v.display, reason });
        continue;
      }
      s.fill++;
      if (s.samples.length < SAMPLES) s.samples.push({ wo_number: w.wo_number, value: v.display });
      if (!wanted || wanted.has(rd.source)) fills.push({ field: rd.source, before: null, after: value });
    }
    if (opts.apply) {
      linkUpdates.push({
        taskId: w.id,
        cuTaskId: t.id,
        url: t.url ?? `https://app.clickup.com/t/${t.id}`,
        customId: t.custom_id?.trim() || null,
        keys: [],
      });
      if (fills.length) {
        const written = await writeFills(w.id, fills, user.id);
        if (written.length) {
          step.work_orders_filled++;
          step.values_filled += written.length;
          linkUpdates[linkUpdates.length - 1].keys = written;
        }
      }
    }
  }
  step.fields = [...fieldStats.values()];

  if (opts.apply) {
    for (const u of linkUpdates) {
      if (await linkTask(u.taskId, u.cuTaskId, u.url, u.customId, readers.filter((r) => u.keys.includes(r.jsonKey)).map((r) => r.key), map, cfg, people.idByName)) {
        step.linked++;
      }
    }
    if (step.values_filled > 0 || step.linked > 0) {
      await logAdminEvent({
        actorId: user.id,
        entity: 'integration',
        entityId: 'clickup',
        action: 'clickup_fields_filled',
        after: {
          name: 'Fill from ClickUp',
          page: opts.page,
          tasks_read: step.tasks_read,
          work_orders_filled: step.work_orders_filled,
          values_filled: step.values_filled,
          linked: step.linked,
          fields: opts.sources ?? 'all',
        },
      });
    }
  }
  return step;
}

/** The fills, under the row lock: only keys still empty, mirrors kept in step. */
async function writeFills(taskId: string, fills: TaskChange[], actorId: string): Promise<string[]> {
  return withTransaction(async (tx) => {
    const locked = await tx.query<{ fields: Record<string, unknown> | null; mirrors: Record<string, unknown> }>(
      `SELECT fields, jsonb_build_object(${MIRROR_COLS.map((c) => `'${c}', ${c}`).join(', ')}) AS mirrors
         FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [taskId],
    );
    const row = locked.rows[0];
    if (!row) return [];
    const merged: Record<string, unknown> = { ...(row.fields ?? {}) };
    const log: TaskChange[] = [];
    const sets = [`fields = $1::jsonb`];
    const params: unknown[] = [];
    for (const f of fills) {
      const key = f.field.slice('fields.'.length);
      const mirror = MIRROR_BY_JSON_KEY[key];
      if (!emptyValue(merged[key]) || (mirror && !emptyValue(row.mirrors?.[mirror.column]))) continue;
      if (isBlank(f.after)) continue;
      merged[key] = f.after;
      log.push({ field: f.field, before: null, after: f.after });
      if (mirror) {
        params.push(mirror.cast === 'numeric' ? Number(f.after) : String(f.after));
        sets.push(`${mirror.column} = $${params.length + 1}::${mirror.cast}`);
      }
    }
    if (log.length === 0) return [];
    await tx.query(`UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length + 2}`, [JSON.stringify(merged), ...params, taskId]);
    await logTaskChanges(tx, actorId, taskId, log, 'clickup');
    return log.map((c) => c.field.slice('fields.'.length));
  });
}

/**
 * The work order linked to its ClickUp task (the YODA link reads the custom
 * id), and the filled values recorded as already in ClickUp so the sync sends
 * nothing back. A link to another task is left alone. True = newly linked.
 */
async function linkTask(
  taskId: string,
  cuTaskId: string,
  url: string,
  customId: string | null,
  filledKeys: string[],
  map: Resolved[],
  cfg: Awaited<ReturnType<typeof getConfig>>,
  idByName: Map<string, number>,
): Promise<boolean> {
  const r = await query<TaskRow>(
    `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at
       FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
    [taskId],
  );
  const t = r.rows[0];
  if (!t) return false;
  const now: Record<string, string> = {};
  for (const w of wants(t, map, cfg, idByName)) if (w.value !== undefined) now[w.key] = wantSig(w);
  const before = await query<{ clickup_task_id: string | null }>(`SELECT clickup_task_id FROM clickup_link WHERE task_id = $1`, [taskId]);
  const newly = !before.rows[0]?.clickup_task_id;
  const filled: Record<string, string> = {};
  for (const k of filledKeys) if (now[k] !== undefined) filled[k] = now[k];
  // No link yet: a legacy one whose baseline is today's values (nothing to
  // send). A link: its task id and custom id where it has none, and the filled
  // keys counted as sent (and as baseline, for a legacy link).
  await query(
    `INSERT INTO clickup_link (task_id, clickup_task_id, clickup_url, clickup_custom_id, legacy, matched_existing, pushed, baseline, dirty, skipped)
     VALUES ($1, $2, $3, $4, true, true, $5::jsonb, $5::jsonb, false, false)
     ON CONFLICT (task_id) DO UPDATE SET
       clickup_task_id = COALESCE(clickup_link.clickup_task_id, EXCLUDED.clickup_task_id),
       clickup_url = CASE WHEN clickup_link.clickup_task_id IS NULL THEN EXCLUDED.clickup_url ELSE clickup_link.clickup_url END,
       matched_existing = clickup_link.matched_existing OR clickup_link.clickup_task_id IS NULL,
       clickup_custom_id = CASE WHEN COALESCE(clickup_link.clickup_task_id, EXCLUDED.clickup_task_id) = EXCLUDED.clickup_task_id
                                THEN COALESCE(NULLIF(clickup_link.clickup_custom_id, ''), EXCLUDED.clickup_custom_id)
                                ELSE clickup_link.clickup_custom_id END,
       pushed = CASE WHEN COALESCE(clickup_link.clickup_task_id, EXCLUDED.clickup_task_id) = EXCLUDED.clickup_task_id
                     THEN clickup_link.pushed || $6::jsonb ELSE clickup_link.pushed END,
       baseline = CASE WHEN clickup_link.baseline IS NOT NULL AND COALESCE(clickup_link.clickup_task_id, EXCLUDED.clickup_task_id) = EXCLUDED.clickup_task_id
                       THEN clickup_link.baseline || $6::jsonb ELSE clickup_link.baseline END
`,
    [taskId, cuTaskId, url, customId, JSON.stringify(now), JSON.stringify(filled)],
  );
  return newly;
}
