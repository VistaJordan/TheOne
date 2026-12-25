// 0164 · ClickUp sync monitor (Elise, 2026-11-30): did every value OBI holds
// for a field mapped to ClickUp reach the ClickUp task?
//
// Scope: work orders created in the last month or still open (status group
// not done / closed), never a trashed one. Since 0165 every work order goes
// to ClickUp; one that was here before the switch went on is checked only on
// the fields that changed since (its `baseline`), and while nothing changed
// it reads "Held on purpose".
//
// Every few minutes (the ClickUp minute cron calls it; it runs at most every
// CHECK_EVERY_SECONDS unless asked) it:
//   1. READS ClickUp back: the space's tasks updated since the last pass,
//      100 a page, oldest change first; plus single tasks not read for a
//      day (the safety net for tasks ClickUp never reports as updated).
//   2. CHECKS the work orders that changed in OBI, were read from ClickUp,
//      still have a row that is not ok, or were never checked: per mapped
//      field, the value the sync would send (services/clickup.ts `wants`)
//      against what ClickUp holds, both turned into one comparable form
//      (lib/clickupCheck.ts). Rows go to `clickup_field_check`.
//   3. ALERTS the Teams channel once per wrong value, after it has been wrong
//      `alert_after_minutes` (the sync's own retries get that long), and only
//      after reading the task once more to be sure.
//
// Read only against ClickUp: it never writes a task. "Send again" on the page
// asks the sync to resend a work order; that is the sync's own push.

import type { ClickUpCheckRow, ClickUpCheckState, ClickUpMonitorOverview } from '@theone/shared';
import { CLICKUP_CHECK_PROBLEM_STATES, CLICKUP_CHECK_STATES, INTEGRATIONS_PERM_KEY } from '@theone/shared';
import { config } from '../config.js';
import { query } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { ClickUpError, ClickUpRateLimited, clickUpToken, getMembers, getStatusHistories, getTask, getTasksUpdatedPage } from '../lib/clickupApi.js';
import {
  actualOf,
  decideState,
  expectedNorm,
  maskWebhook,
  obiText,
  teamsCard,
  teamsWebhookProblem,
  type AlertLine,
  type CuReadTask,
} from '../lib/clickupCheck.js';
import { isBlank, sig } from '../lib/clickupValues.js';
import { addressKey, type PlaceOutcome } from './addressGeo.js';
import { logAdminEvent } from './adminAudit.js';
import { captureReportTasks, fillReportStatuses, fillReportTasks } from './clientReport.js';
import {
  getConfig,
  peopleMap,
  rawValue,
  resolveMap,
  runClickUpSync,
  easternTimeReady,
  switchedOn,
  wants,
  wantSig,
  type ConfigRow,
  type Resolved,
  type TaskRow,
} from './clickup.js';
import { allowFor, requirePerm, type PermissionBearer } from './permissions.js';

type Admin = PermissionBearer & { id: string };

const CHECK_EVERY_SECONDS = 270;
const CALL_BUDGET = 15;
const PAGES_PER_RUN = 8;
const CONFIRM_MAX = 4;
/** Tasks of the client dashboards read a run, beside CALL_BUDGET: the daily re-reads would use that up first. */
const REPORT_READS = 25;
const TIME_BUDGET_MS = 40_000;
const EVAL_CAP = 400;
const REREAD_AFTER = '24 hours';
const FIRST_LOOK_BACK_MS = 31 * 86_400_000;
// $1 is SCOPE_FROM: every query keeps the same first parameter (Postgres
// cannot type a parameter a statement never uses).
const SCOPE_FROM = '-infinity';
const SCOPE_SQL = `t.deleted_at IS NULL AND t.created_at >= $1
  AND (t.created_at >= now() - interval '1 month' OR t.status_group::text NOT IN ('done','closed'))`;

interface Setting {
  teams_webhook_url: string | null;
  alert_after_minutes: number;
  alert_differs: boolean;
  cu_updated_cursor_ms: string | number | null;
  cu_page: number;
  cu_pass_max_ms: string | number | null;
  obi_cursor_log_id: string | number;
  map_sig: string | null;
  last_check_at: Date | string | null;
  last_check_note: string | null;
}

async function getSetting(): Promise<Setting> {
  const r = await query<Setting>(`SELECT * FROM clickup_monitor_setting WHERE id = 1`);
  if (!r.rows[0]) throw new ApiError('CONFLICT', 'The ClickUp monitor is not set up on this database (migration 0164)');
  return r.rows[0];
}

const iso = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

interface ExistingRow {
  task_id: string;
  target_key: string;
  expected_norm: string | null;
  clickup_norm: string | null;
  clickup_value: string | null;
  problem_since: Date | null;
  alerted_norm: string | null;
  clickup_read_at: Date | null;
}

interface WoRow extends TaskRow {
  created_at: Date;
  clickup_task_id: string | null;
  pushed: Record<string, unknown> | null;
  last_error: string | null;
  held: boolean;
  legacy: boolean | null;
  baseline: Record<string, unknown> | null;
  dirty: boolean | null;
  dirty_since: Date | null;
}

interface OutRow {
  target_key: string;
  source: string | null;
  label: string;
  cu_field_name: string | null;
  obi_value: string | null;
  expected_norm: string | null;
  clickup_norm: string | null;
  clickup_value: string | null;
  state: ClickUpCheckState;
  detail: string | null;
  problem_since: string | null;
  alerted_norm: string | null;
  clickup_read_at: string | null;
}

/** A run's ClickUp reads: task id → the task, or null = gone (404). */
type Reads = Map<string, CuReadTask | null>;

class Calls {
  n = 0;
  constructor(readonly started = Date.now()) {}
  left(): number {
    return Date.now() - this.started > TIME_BUDGET_MS ? 0 : CALL_BUDGET - this.n;
  }
}

/** Map every address a location field would send to a placed point, so the
    comparison runs on the address text without asking Google. */
function fakePlaces(t: TaskRow, map: Resolved[]): Map<string, PlaceOutcome> {
  const out = new Map<string, PlaceOutcome>();
  for (const m of map) {
    const raw = rawValue(t, m.source);
    if (m.target === 'custom' && !isBlank(raw)) out.set(addressKey(String(raw).trim()), { kind: 'placed', point: { lat: 0, lng: 0, source: 'zip' } });
  }
  return out;
}

// ── 1. Reading ClickUp ───────────────────────────────────────────────────────

async function readUpdated(cfg: ConfigRow, s: Setting, reads: Reads, calls: Calls): Promise<{ note: string; finished: boolean }> {
  let teamId = cfg.team_id;
  if (!teamId) {
    teamId = (await getMembers()).teamId;
    calls.n++;
    if (!teamId) return { note: 'no ClickUp workspace', finished: false };
  }
  let cursor = s.cu_updated_cursor_ms === null ? Date.now() - FIRST_LOOK_BACK_MS : Number(s.cu_updated_cursor_ms);
  let page = s.cu_page;
  let passMax = s.cu_pass_max_ms === null ? cursor : Number(s.cu_pass_max_ms);
  let pages = 0;
  let finished = false;
  while (pages < PAGES_PER_RUN && calls.left() > CONFIRM_MAX) {
    calls.n++;
    pages++;
    const r = await getTasksUpdatedPage<CuReadTask>(teamId, cfg.space_id, cursor, page);
    await captureReportTasks(r.tasks); // 0256 · the client dashboards' cost and invoiced
    for (const t of r.tasks) {
      reads.set(t.id, t);
      const u = Number(t.date_updated);
      if (Number.isFinite(u) && u > passMax) passMax = u;
    }
    if (r.last) {
      // The pass is complete: the next one starts after the newest change seen.
      cursor = passMax;
      page = 0;
      finished = true;
      break;
    }
    page++;
  }
  await query(`UPDATE clickup_monitor_setting SET cu_updated_cursor_ms = $1, cu_page = $2, cu_pass_max_ms = $3 WHERE id = 1`, [
    cursor,
    page,
    finished ? null : passMax,
  ]);
  return { note: `${pages} page${pages === 1 ? '' : 's'} of ClickUp changes read${finished ? '' : ', more next time'}`, finished };
}

async function readOne(taskId: string, reads: Reads, calls: Calls): Promise<void> {
  calls.n++;
  try {
    reads.set(taskId, await getTask<CuReadTask>(taskId));
  } catch (e) {
    if (e instanceof ClickUpError && e.status === 404) reads.set(taskId, null);
    else throw e;
  }
}

/** Linked tasks in scope not read for a day (or never): one by one. */
async function rereadStale(syncFrom: Date | string, reads: Reads, calls: Calls, keep: number): Promise<number> {
  const room = calls.left() - keep;
  if (room <= 0) return 0;
  const r = await query<{ clickup_task_id: string }>(
    `SELECT l.clickup_task_id FROM task t
       JOIN clickup_link l ON l.task_id = t.id
       LEFT JOIN clickup_field_check c ON c.task_id = t.id AND c.target_key = '__task'
      WHERE ${SCOPE_SQL} AND l.clickup_task_id IS NOT NULL AND NOT l.skipped
        AND (c.clickup_read_at IS NULL OR c.clickup_read_at < now() - interval '${REREAD_AFTER}')
      ORDER BY c.clickup_read_at NULLS FIRST LIMIT $2`,
    [syncFrom, room],
  );
  let n = 0;
  for (const row of r.rows) {
    if (reads.has(row.clickup_task_id)) continue;
    await readOne(row.clickup_task_id, reads, calls);
    n++;
  }
  return n;
}

// ── 2. Checking work orders ──────────────────────────────────────────────────

async function pickWorkOrders(syncFrom: Date | string, s: Setting, readIds: string[]): Promise<string[]> {
  const r = await query<{ id: string }>(
    `SELECT t.id FROM task t
       LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE ${SCOPE_SQL} AND NOT COALESCE(l.skipped, false)
        AND (
          NOT EXISTS (SELECT 1 FROM clickup_field_check c WHERE c.task_id = t.id AND c.target_key = '__task')
          OR EXISTS (SELECT 1 FROM clickup_field_check c WHERE c.task_id = t.id AND (c.state NOT IN ('ok','held') OR c.recheck))
          OR l.clickup_task_id = ANY($2::text[])
          OR l.synced_at > COALESCE($4::timestamptz, '-infinity'::timestamptz) - interval '1 minute'
          OR t.id::text IN (SELECT a.entity_id FROM activity_log a
                             WHERE a.entity_type = 'task' AND (a.id > $3 OR a.created_at > now() - interval '10 minutes'))
        )
      ORDER BY (SELECT min(c.checked_at) FROM clickup_field_check c WHERE c.task_id = t.id) NULLS FIRST
      LIMIT ${EVAL_CAP}`,
    [syncFrom, readIds, Number(s.obi_cursor_log_id), s.last_check_at],
  );
  return r.rows.map((x) => x.id);
}

async function loadWorkOrders(ids: string[]): Promise<WoRow[]> {
  if (ids.length === 0) return [];
  const r = await query<WoRow>(
    `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at,
            t.created_at, l.clickup_task_id, l.pushed, l.last_error, l.legacy, l.baseline, l.dirty, l.dirty_since,
            EXISTS (SELECT 1 FROM approval_task a WHERE a.task_id = t.id AND a.type = 'wo_acceptance' AND a.status = 'open') AS held
       FROM task t JOIN status s ON s.id = t.status_id
       LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE t.id = ANY($1::uuid[])`,
    [ids],
  );
  return r.rows;
}

function checkWorkOrder(
  t: WoRow,
  existing: Map<string, ExistingRow>,
  reads: Reads,
  ctx: { map: Resolved[]; cfg: ConfigRow; idByName: Map<string, number>; graceMs: number; now: Date },
): OutRow[] {
  const { now, graceMs } = ctx;
  const prevTask = existing.get('__task');
  const taskRow = (state: ClickUpCheckState, detail: string | null, since: Date | null, readAt: string | null): OutRow => ({
    target_key: '__task',
    source: null,
    label: 'ClickUp task',
    cu_field_name: null,
    obi_value: t.wo_number,
    expected_norm: 'task',
    clickup_norm: state === 'ok' ? 'task' : null,
    clickup_value: state === 'ok' ? t.clickup_task_id : null,
    state,
    detail,
    problem_since: iso(since),
    alerted_norm: state === 'ok' ? null : (prevTask?.alerted_norm ?? null),
    clickup_read_at: readAt,
  });

  const fresh = t.clickup_task_id ? reads.get(t.clickup_task_id) : undefined;
  if (!t.clickup_task_id || fresh === null) {
    if (t.held) return [taskRow('held', 'Waiting for acceptance in Incoming Work Orders; sent once accepted', null, null)];
    // 0165 · here before the switch went on and not changed since: nothing
    // is owed to ClickUp yet.
    if (t.legacy && !t.dirty && fresh !== null) {
      return [taskRow('held', 'Here before ClickUp was switched on and not changed since: nothing to send yet', null, null)];
    }
    const d = decideState({
      expected: 'task',
      actual: 'none',
      refusal: null,
      sentCurrent: false,
      // An older work order is owed its task from its first change, not from its creation.
      problemSince: prevTask?.problem_since ?? (t.legacy ? (t.dirty_since ?? now) : t.created_at),
      now,
      graceMs,
    });
    const detail = fresh === null ? 'The task was deleted in ClickUp' : t.last_error;
    return [taskRow(d.state === 'waiting' ? 'waiting' : 'no_task', detail, d.problemSince, fresh === null ? iso(now) : null)];
  }

  const readAt = fresh ? iso(now) : iso(prevTask?.clickup_read_at);
  const out: OutRow[] = [taskRow('ok', null, null, readAt)];
  const pushed = t.pushed ?? {};
  const errors = (pushed.__errors ?? {}) as Record<string, { sig: string; msg: string }>;
  const baseline = t.baseline;
  for (const w of wants(t, ctx.map, ctx.cfg, ctx.idByName, fakePlaces(t, ctx.map))) {
    // 0165 · a value still what it was at the last switch-on is not owed to
    // ClickUp (changes made while the switch was off are never sent); for an
    // older work order a field mapped since counts the same.
    if (baseline && (w.key in baseline ? baseline[w.key] === wantSig(w) : Boolean(t.legacy))) continue;
    const prev = existing.get(w.key);
    const cannot = w.value === undefined;
    const expected = cannot ? 'cannot be sent' : expectedNorm(w);
    const remembered = errors[w.key];
    // w.error with a value = part of it cannot go (people ClickUp lacks).
    const refusal = cannot ? (w.error ?? 'Cannot be sent') : remembered && remembered.sig === wantSig(w) ? remembered.msg : (w.error ?? null);
    const actual = fresh
      ? actualOf(w, fresh)
      : prev?.clickup_read_at
        ? { norm: prev.clickup_norm ?? 'null', display: prev.clickup_value }
        : null;
    // A new value starts its own clock.
    const since = prev && prev.expected_norm === expected ? prev.problem_since : null;
    const d = decideState({
      expected,
      actual: actual?.norm ?? null,
      refusal,
      sentCurrent: pushed[w.key] === wantSig(w),
      problemSince: since,
      now,
      graceMs,
    });
    out.push({
      target_key: w.key,
      source: w.source ?? null,
      label: w.label ?? w.key,
      cu_field_name: w.field?.name ?? null,
      // The task name falls back to the title / WO # when the source is blank.
      obi_value: obiText(w.target === 'name' || !w.source ? w.value : rawValue(t, w.source)),
      expected_norm: expected,
      clickup_norm: actual?.norm ?? null,
      clickup_value: actual?.display ?? null,
      state: d.state,
      detail: refusal ?? w.error ?? null,
      problem_since: iso(d.problemSince),
      alerted_norm: d.state === 'ok' ? null : (prev?.alerted_norm ?? null),
      clickup_read_at: actual ? (fresh ? iso(now) : iso(prev?.clickup_read_at)) : null,
    });
  }
  return out;
}

async function checkWorkOrders(ids: string[], reads: Reads, ctx: { map: Resolved[]; cfg: ConfigRow; idByName: Map<string, number>; graceMs: number }): Promise<number> {
  const rows = await loadWorkOrders(ids);
  if (rows.length === 0) return 0;
  const prev = await query<ExistingRow>(
    `SELECT task_id, target_key, expected_norm, clickup_norm, clickup_value, problem_since, alerted_norm, clickup_read_at
       FROM clickup_field_check WHERE task_id = ANY($1::uuid[])`,
    [rows.map((r) => r.id)],
  );
  const byTask = new Map<string, Map<string, ExistingRow>>();
  for (const p of prev.rows) {
    if (!byTask.has(p.task_id)) byTask.set(p.task_id, new Map());
    byTask.get(p.task_id)!.set(p.target_key, p);
  }
  const now = new Date();
  for (const t of rows) {
    const out = checkWorkOrder(t, byTask.get(t.id) ?? new Map(), reads, { ...ctx, now });
    await query(
      `INSERT INTO clickup_field_check
         (task_id, target_key, wo_number, clickup_task_id, source, label, cu_field_name, obi_value, expected_norm,
          clickup_norm, clickup_value, state, detail, problem_since, alerted_norm, clickup_read_at, checked_at, recheck)
       SELECT $1, x.target_key, $2, $3, x.source, x.label, x.cu_field_name, x.obi_value, x.expected_norm,
              x.clickup_norm, x.clickup_value, x.state, x.detail, x.problem_since, x.alerted_norm, x.clickup_read_at, now(), false
         FROM jsonb_to_recordset($4::jsonb) AS x(target_key text, source text, label text, cu_field_name text, obi_value text,
              expected_norm text, clickup_norm text, clickup_value text, state text, detail text, problem_since timestamptz,
              alerted_norm text, clickup_read_at timestamptz)
       ON CONFLICT (task_id, target_key) DO UPDATE SET
         wo_number = EXCLUDED.wo_number, clickup_task_id = EXCLUDED.clickup_task_id, source = EXCLUDED.source,
         label = EXCLUDED.label, cu_field_name = EXCLUDED.cu_field_name, obi_value = EXCLUDED.obi_value,
         expected_norm = EXCLUDED.expected_norm, clickup_norm = EXCLUDED.clickup_norm, clickup_value = EXCLUDED.clickup_value,
         state = EXCLUDED.state, detail = EXCLUDED.detail, problem_since = EXCLUDED.problem_since,
         alerted_norm = EXCLUDED.alerted_norm, clickup_read_at = EXCLUDED.clickup_read_at, checked_at = now(), recheck = false`,
      [t.id, t.wo_number, t.clickup_task_id, JSON.stringify(out)],
    );
    // A field no longer mapped (or no task to compare against) has no row.
    await query(`DELETE FROM clickup_field_check WHERE task_id = $1 AND NOT (target_key = ANY($2::text[]))`, [
      t.id,
      out.map((o) => o.target_key),
    ]);
  }
  return rows.length;
}

// ── 3. Alerting ──────────────────────────────────────────────────────────────

interface Candidate {
  task_id: string;
  target_key: string;
  wo_number: string;
  label: string;
  state: ClickUpCheckState;
  obi_value: string | null;
  clickup_value: string | null;
  detail: string | null;
  expected_norm: string | null;
  clickup_task_id: string | null;
  clickup_read_at: Date | null;
}

async function alertCandidates(s: Setting): Promise<Candidate[]> {
  const states = CLICKUP_CHECK_PROBLEM_STATES.filter((x) => s.alert_differs || x !== 'differs');
  const r = await query<Candidate>(
    `SELECT task_id, target_key, wo_number, label, state, obi_value, clickup_value, detail, expected_norm, clickup_task_id, clickup_read_at
       FROM clickup_field_check
      WHERE state = ANY($1::text[]) AND alerted_norm IS DISTINCT FROM expected_norm
      ORDER BY wo_number, label`,
    [states],
  );
  return r.rows;
}

export function monitorPageUrl(): string {
  return `${config.webOrigin.replace(/\/+$/, '')}/admin/integrations/clickup-monitor`;
}

async function postTeams(url: string, card: unknown): Promise<void> {
  if (config.demoMode) throw new Error('Messages are not sent from the public demo');
  const problem = teamsWebhookProblem(url);
  if (problem) throw new Error(problem);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(card),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Teams answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
}

async function recordAlert(kind: 'alert' | 'test', lines: AlertLine[], error: string | null): Promise<void> {
  await query(
    `INSERT INTO clickup_monitor_alert (kind, status, wo_count, row_count, error, lines) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [kind, error ? 'failed' : 'sent', new Set(lines.map((l) => l.wo_number)).size, lines.length, error, JSON.stringify(lines.slice(0, 200))],
  );
}

async function sendAlerts(s: Setting, rows: Candidate[]): Promise<string> {
  if (rows.length === 0) return '';
  if (!s.teams_webhook_url) return `${rows.length} to alert (no Teams link yet)`;
  const lines: AlertLine[] = rows.map((r) => ({
    wo_number: r.wo_number,
    label: r.label,
    state: r.state,
    obi_value: r.obi_value,
    clickup_value: r.clickup_value,
    detail: r.detail,
  }));
  try {
    await postTeams(s.teams_webhook_url, teamsCard(lines, monitorPageUrl()));
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await recordAlert('alert', lines, msg);
    return `Teams alert failed: ${msg}`;
  }
  await recordAlert('alert', lines, null);
  await query(
    `UPDATE clickup_field_check c SET alerted_norm = c.expected_norm, alerted_at = now()
       FROM jsonb_to_recordset($1::jsonb) AS x(task_id uuid, target_key text)
      WHERE c.task_id = x.task_id AND c.target_key = x.target_key`,
    [JSON.stringify(rows.map((r) => ({ task_id: r.task_id, target_key: r.target_key })))],
  );
  return `${rows.length} alerted on Teams`;
}

// ── The run ──────────────────────────────────────────────────────────────────

let running: Promise<{ note: string }> | null = null;

export function runClickUpMonitor(reason: string, force = false): Promise<{ note: string }> {
  running ??= runOnce(reason, force).finally(() => {
    running = null;
  });
  return running;
}

async function runOnce(reason: string, force: boolean): Promise<{ note: string }> {
  if (!clickUpToken() || !(await switchedOn())) return { note: 'off or no token' };
  if (!(await easternTimeReady())) return { note: 'waiting for migration 0207' };
  const cfg = await getConfig();
  if (!cfg.list_id || !cfg.sync_from) return { note: 'nothing sent to ClickUp yet' };
  const lease = await query<Setting>(
    `UPDATE clickup_monitor_setting SET lease_until = now() + interval '3 minutes'
      WHERE id = 1 AND (lease_until IS NULL OR lease_until < now())
        AND ($1::boolean OR last_check_at IS NULL OR last_check_at < now() - make_interval(secs => $2))
      RETURNING *`,
    [force, CHECK_EVERY_SECONDS],
  );
  const s = lease.rows[0];
  if (!s) return { note: 'not due or busy' };
  const notes: string[] = [];
  const calls = new Calls();
  const reads: Reads = new Map();
  try {
    const [map, people] = await Promise.all([resolveMap(cfg), peopleMap(cfg.cu_members)]);
    const mapSig = sig(map.filter((m) => m.target !== 'none').map((m) => [m.source, m.target, m.cu_field_id]));
    if (s.map_sig !== mapSig) {
      await query(`UPDATE clickup_field_check SET recheck = true`);
      await query(`UPDATE clickup_monitor_setting SET map_sig = $1 WHERE id = 1`, [mapSig]);
    }
    const logMax = Number((await query<{ m: string | null }>(`SELECT max(id)::text AS m FROM activity_log`)).rows[0]?.m ?? 0);
    // Out of scope now (older than a month and closed, trashed, skipped): no row.
    await query(
      `DELETE FROM clickup_field_check c USING task t
        WHERE c.task_id = t.id AND NOT (${SCOPE_SQL.replace('$1', '$1::timestamptz')})`,
      [SCOPE_FROM],
    );
    await query(`DELETE FROM clickup_field_check c USING clickup_link l WHERE c.task_id = l.task_id AND l.skipped`);

    try {
      const pass = await readUpdated(cfg, s, reads, calls);
      notes.push(pass.note);
      // 0256 · tasks of the client dashboards nobody has read yet.
      const own = new Calls(calls.started);
      await fillReportTasks(async (id) => {
        if (!reads.has(id)) await readOne(id, reads, own);
        return reads.get(id) ?? null;
      }, REPORT_READS);
      // Single tasks once the space's changes are read through (the first
      // pass covers most of them).
      if (pass.finished) {
        const n = await rereadStale(SCOPE_FROM, reads, calls, CONFIRM_MAX);
        if (n) notes.push(`${n} task${n === 1 ? '' : 's'} re-read`);
        // 0265 · every status those tasks have been in, for the first time fix.
        if (calls.left() > CONFIRM_MAX && (await fillReportStatuses(getStatusHistories))) calls.n++;
      }
    } catch (e) {
      if (!(e instanceof ClickUpRateLimited) && !(e instanceof ClickUpError)) throw e;
      notes.push(`ClickUp: ${(e as Error).message}`);
    }

    const ctx = { map, cfg, idByName: people.idByName, graceMs: s.alert_after_minutes * 60_000 };
    const ids = await pickWorkOrders(SCOPE_FROM, s, [...reads.keys()]);
    const checked = await checkWorkOrders(ids, reads, ctx);
    notes.push(`${checked} work order${checked === 1 ? '' : 's'} checked`);
    await query(`UPDATE clickup_monitor_setting SET obi_cursor_log_id = $1 WHERE id = 1`, [logMax]);

    // Before telling anyone: read each task once more, unless read just now.
    let candidates = await alertCandidates(s);
    const toConfirm = [
      ...new Set(
        candidates
          .filter((c) => c.clickup_task_id && (c.state === 'not_sent' || c.state === 'differs') && !reads.has(c.clickup_task_id))
          .map((c) => c.clickup_task_id!),
      ),
    ].slice(0, Math.max(0, Math.min(CONFIRM_MAX, calls.left())));
    if (toConfirm.length) {
      try {
        for (const id of toConfirm) await readOne(id, reads, calls);
      } catch (e) {
        if (!(e instanceof ClickUpRateLimited) && !(e instanceof ClickUpError)) throw e;
      }
      const again = [...new Set(candidates.filter((c) => c.clickup_task_id && toConfirm.includes(c.clickup_task_id)).map((c) => c.task_id))];
      await checkWorkOrders(again, reads, ctx);
      candidates = await alertCandidates(s);
    }
    // A wrong value whose task could not be read again waits for the next run.
    const confirmed = candidates.filter(
      (c) =>
        c.state === 'refused' ||
        c.state === 'no_task' ||
        (c.clickup_task_id && reads.has(c.clickup_task_id)) ||
        (c.clickup_read_at && Date.now() - new Date(c.clickup_read_at).getTime() < 10 * 60_000),
    );
    const alertNote = await sendAlerts(s, confirmed);
    if (alertNote) notes.push(alertNote);
  } catch (e) {
    notes.push(`failed: ${(e as Error).message.slice(0, 200)}`);
    console.warn('[clickup monitor] run failed:', e);
  } finally {
    notes.push(`${calls.n} ClickUp call${calls.n === 1 ? '' : 's'}`, `(${reason})`);
    await query(`UPDATE clickup_monitor_setting SET lease_until = NULL, last_check_at = now(), last_check_note = $1 WHERE id = 1`, [
      notes.filter(Boolean).join(' · '),
    ]).catch(() => undefined);
  }
  return { note: notes.join(' · ') };
}

// ── The page ─────────────────────────────────────────────────────────────────

export interface MonitorFilter {
  state?: string;
  q?: string;
}

export async function clickUpMonitorOverview(user: Admin, f: MonitorFilter = {}): Promise<ClickUpMonitorOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [cfg, s] = await Promise.all([getConfig(), getSetting()]);
  const scope = SCOPE_FROM;
  const [counts, wos, byField, alerts] = await Promise.all([
    query<{ state: ClickUpCheckState; n: string }>(`SELECT state, count(*) AS n FROM clickup_field_check WHERE target_key <> '__task' OR state <> 'ok' GROUP BY state`),
    query<{ n: string }>(`SELECT count(*) AS n FROM task t LEFT JOIN clickup_link l ON l.task_id = t.id WHERE ${SCOPE_SQL} AND NOT COALESCE(l.skipped, false)`, [scope]),
    query<{ label: string; n: string }>(
      `SELECT label, count(*) AS n FROM clickup_field_check WHERE state = ANY($1::text[]) GROUP BY label ORDER BY count(*) DESC, label LIMIT 12`,
      [CLICKUP_CHECK_PROBLEM_STATES],
    ),
    query<{ id: string; sent_at: Date; kind: 'alert' | 'test'; status: 'sent' | 'failed'; wo_count: number; row_count: number; error: string | null }>(
      `SELECT id::text, sent_at, kind, status, wo_count, row_count, error FROM clickup_monitor_alert ORDER BY sent_at DESC LIMIT 15`,
    ),
  ]);

  const states: string[] =
    f.state && (CLICKUP_CHECK_STATES as string[]).includes(f.state)
      ? [f.state]
      : f.state === 'all'
        ? CLICKUP_CHECK_STATES
        : [...CLICKUP_CHECK_PROBLEM_STATES, 'waiting'];
  const q = (f.q ?? '').trim();
  const LIMIT = 500;
  type Raw = Omit<ClickUpCheckRow, 'problem_since' | 'alerted_at' | 'clickup_read_at' | 'checked_at'> & {
    problem_since: Date | null;
    alerted_at: Date | null;
    clickup_read_at: Date | null;
    checked_at: Date;
  };
  const rows = await query<Raw>(
    `SELECT c.task_id, c.wo_number, c.target_key, c.label, c.cu_field_name, c.obi_value, c.clickup_value, c.state, c.detail,
            c.problem_since, c.alerted_at, c.clickup_read_at, c.checked_at, l.clickup_url
       FROM clickup_field_check c LEFT JOIN clickup_link l ON l.task_id = c.task_id
      WHERE c.state = ANY($1::text[])
        AND ($2 = '' OR c.wo_number ILIKE '%' || $2 || '%' OR c.label ILIKE '%' || $2 || '%')
        AND (c.target_key <> '__task' OR c.state <> 'ok')
      ORDER BY CASE c.state WHEN 'not_sent' THEN 0 WHEN 'refused' THEN 1 WHEN 'no_task' THEN 2 WHEN 'differs' THEN 3 ELSE 4 END,
               c.problem_since NULLS LAST, c.wo_number, c.label
      LIMIT ${LIMIT + 1}`,
    [states, q],
  );

  const count = Object.fromEntries(CLICKUP_CHECK_STATES.map((x) => [x, 0])) as Record<ClickUpCheckState, number>;
  for (const c of counts.rows) count[c.state] = Number(c.n);
  return {
    enabled: await switchedOn(),
    ready: Boolean(clickUpToken() && cfg.list_id && cfg.sync_from),
    sync_from: iso(cfg.sync_from),
    last_check_at: iso(s.last_check_at),
    last_check_note: s.last_check_note,
    setting: {
      webhook_set: Boolean(s.teams_webhook_url),
      webhook_masked: maskWebhook(s.teams_webhook_url),
      alert_after_minutes: s.alert_after_minutes,
      alert_differs: s.alert_differs,
    },
    work_orders: Number(wos.rows[0]?.n ?? 0),
    counts: count,
    by_field: byField.rows.map((r) => ({ label: r.label, problems: Number(r.n) })),
    rows: rows.rows.slice(0, LIMIT).map((r) => ({
      ...r,
      problem_since: iso(r.problem_since),
      alerted_at: iso(r.alerted_at),
      clickup_read_at: iso(r.clickup_read_at),
      checked_at: iso(r.checked_at)!,
    })),
    truncated: rows.rows.length > LIMIT,
    alerts: alerts.rows.map((a) => ({ ...a, sent_at: iso(a.sent_at)! })),
    can: { edit: allowFor(user)(INTEGRATIONS_PERM_KEY, 'edit') },
  };
}

const mayEdit = (user: Admin) => requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');

export async function saveClickUpMonitorSettings(
  user: Admin,
  body: { teams_webhook_url?: string | null; alert_after_minutes?: number; alert_differs?: boolean },
): Promise<ClickUpMonitorOverview> {
  mayEdit(user);
  const before = await getSetting();
  let url = before.teams_webhook_url;
  if (body.teams_webhook_url !== undefined) {
    const next = body.teams_webhook_url?.trim() || null;
    if (next) {
      const problem = teamsWebhookProblem(next);
      if (problem) throw badRequest(problem);
    }
    url = next;
  }
  const after = body.alert_after_minutes ?? before.alert_after_minutes;
  if (!Number.isInteger(after) || after < 5 || after > 1440) throw badRequest('Pick between 5 and 1,440 minutes');
  const differs = body.alert_differs ?? before.alert_differs;
  await query(
    `UPDATE clickup_monitor_setting SET teams_webhook_url = $1, alert_after_minutes = $2, alert_differs = $3, updated_by = $4, updated_at = now() WHERE id = 1`,
    [url, after, differs, user.id],
  );
  // The link is a credential: the audit row says where it points, never the link.
  const snap = (u: string | null, m: number, d: boolean) => ({ name: 'ClickUp sync monitor', teams_link: maskWebhook(u), alert_after_minutes: m, alert_differs: d });
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_monitor_settings_updated',
    before: snap(before.teams_webhook_url, before.alert_after_minutes, before.alert_differs),
    after: { ...snap(url, after, differs), teams_link_changed: url !== before.teams_webhook_url },
  });
  return clickUpMonitorOverview(user);
}

export async function sendClickUpMonitorTest(user: Admin): Promise<ClickUpMonitorOverview> {
  mayEdit(user);
  const s = await getSetting();
  if (!s.teams_webhook_url) throw badRequest('Paste the Teams link first');
  let error: string | null = null;
  try {
    await postTeams(s.teams_webhook_url, teamsCard([], monitorPageUrl(), 25, true));
  } catch (e) {
    error = (e as Error).message.slice(0, 500);
  }
  await recordAlert('test', [], error);
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_monitor_test_sent',
    after: { name: 'ClickUp sync monitor', teams_link: maskWebhook(s.teams_webhook_url), sent: !error, error },
  });
  if (error) throw new ApiError('CONFLICT', `Teams did not take the test message: ${error}`, { code: 'TEAMS_WEBHOOK_FAILED' });
  return clickUpMonitorOverview(user);
}

export async function checkClickUpMonitorNow(user: Admin, f: MonitorFilter): Promise<ClickUpMonitorOverview> {
  mayEdit(user);
  if (!clickUpToken()) throw new ApiError('CONFLICT', 'CLICKUP_API_TOKEN is not set on the server yet', { code: 'CLICKUP_NO_TOKEN' });
  if (!(await switchedOn())) throw new ApiError('CONFLICT', 'ClickUp is switched off — turn it on first');
  const run = await runClickUpMonitor('manual', true);
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_monitor_check_requested',
    after: { name: 'ClickUp sync monitor', note: run.note },
  });
  return clickUpMonitorOverview(user, f);
}

/** Send every mapped value of one work order again: the sync forgets what it
    sent (and what ClickUp refused) and pushes the lot on its next run. */
export async function resendClickUpTask(user: Admin, taskId: string, f: MonitorFilter): Promise<ClickUpMonitorOverview> {
  mayEdit(user);
  const r = await query<{ wo_number: string; clickup_task_id: string | null }>(
    `UPDATE clickup_link l SET pushed = '{}'::jsonb, dirty = true, dirty_since = now(), attempts = 0, next_try_at = NULL
      WHERE l.task_id = $1 AND NOT l.skipped
      RETURNING (SELECT t.wo_number FROM task t WHERE t.id = l.task_id) AS wo_number, l.clickup_task_id`,
    [taskId],
  );
  if (!r.rows[0]) throw badRequest('This work order is not sent to ClickUp');
  await query(`UPDATE clickup_field_check SET recheck = true WHERE task_id = $1`, [taskId]);
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_task_resent',
    field: taskId,
    after: { name: 'ClickUp', task_id: taskId, wo_number: r.rows[0].wo_number, clickup_task_id: r.rows[0].clickup_task_id },
  });
  await runClickUpSync('resend').catch(() => undefined);
  return clickUpMonitorOverview(user, f);
}
