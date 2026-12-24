// Visits (0021) — check-in / check-out as a log.
//
// One `wo_visit` row per visit of a work order: its type (Assessment, Job,
// Return trip), the tech who went (name + phone), how they checked in (IVR,
// app, …) and its own check-in / check-out stamps to the second. The status
// is what the operator moves; the stamps follow it:
//
//   planned ──▶ checked_in    checked_in_at  = now (unless the patch carries one)
//           ──▶ checked_out   checked_out_at = now (unless the patch carries one)
//   any     ──▶ planned       both stamps cleared
//
// The seven legacy bag fields ('Visit Type', '18. Check-in/out Status',
// 'Checked-in At', 'Checked-out At', 'Tech Name', 'Tech Phone Number',
// 'CICO Method') MIRROR THE LATEST VISIT — syncMirrors() runs after every
// write here — so list columns, filters, exports and any automation that
// triggers on the status keep reading what they read before. A direct write
// to one of them is refused (assertNotVisitOwned, called by both bag write
// paths) with a message that points at the visit log.
//
// Audit (activity_log, entity 'task' = the work order):
//   visit_created / visit_updated / visit_deleted
//       field  'visit:<id>'   before/after = whole snapshots with a `name`
//                             ('Visit 2 · Job') — the same shape the admin
//                             rows use, so the audit readers print them.
//   field_updated             the mirror rows, stamped via 'visit', so the
//                             per-field history of the old fields continues.
//
// A new visit takes its method from the FM table (fm_cico_method) keyed by the
// work order's '22. FM' — "we have a database of the method for each client".
//
// Rule 2.2.2: a CHECK-IN moves the work order On Site — (Assessment) for an
// assessment visit, (Job) for a job or a return trip (moveOnSite, after the
// visit's own transaction). The reply carries `status_move` so the card can
// say when the move was refused; the check-in itself always stands. UAT
// Wave C (#15): when the person checking in must REQUEST status changes, the
// check-in raises that request instead of moving the status.
//
// M8 (Wave C): the visit's status is read off its stamps (nextVisitStamps in
// shared workflow.ts) — a check-out stamp is checked out, a check-in stamp
// alone is checked in — and a status move fills only an EMPTY stamp, so a
// time somebody typed is never overwritten.

import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  CICO_PORTAL_METHOD,
  CLIENT_FIELD_KEY,
  CLIENT_PORTAL_TYPE_KEY,
  cicoSourceLabel,
  cicoMethodText,
  portalFromClientPortalType,
  fieldSectionPermKey,
  CICO_SECTION_SLUG,
  COMPUTED_KEYS,
  QUOTE_CLOCK_VISIT_TYPE,
  QUOTE_DUE_HOURS,
  QUOTE_DUE_KEY,
  VISIT_METHODS,
  VISIT_MIRROR_KEYS,
  VISIT_OWNED_KEYS,
  nextVisitStamps,
  formatUsPhone,
  onSiteStatusNameForVisitType,
  checkOutStatusName,
  isCheckOutOutcome,
  isStatusRequestMode,
  VISIT_NOTE_MAX,
  VISIT_NOTE_REQUIRED_CODE,
  VISIT_NOTE_REQUIRED_TEXT,
  VISIT_TECH_REQUIRED_CODE,
  visitTechMissingText,
  VISIT_OUTCOME_REQUIRED_CODE,
  VISIT_OUTCOME_REQUIRED_TEXT,
  VISIT_EXTRA_TECHS_MAX,
  VISIT_JOB_COMPLETED_CODE,
  VISIT_LOCKED_CODE,
  VISIT_NOT_CHECKED_IN_CODE,
  checkOutBlockedText,
  STATUS_LOCKED_CODE,
  checkInLockedText,
  isCompletedLockStatus,
  jobCompletedText,
  visitLockedText,
  visitTypeLockedText,
  type VisitTech,
  type CheckOutOutcome,
  type StatusChangeDetail,
  type VisitPendingRequest,
  type VisitRequestDetail,
  usPhoneProblem,
  SCHEDULED_CHECKOUT_CODE,
  SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND,
  scheduledCheckOutEditable,
  scheduledCheckOutProblem,
  type ActivityActor,
  type ActivityEntry,
  type FmCicoMethod,
  type VisitInput,
  type VisitStatus,
  type VisitStatusMove,
  type WoVisit,
  type WoVisitResponse,
  type WoVisitsResponse,
} from '@theone/shared';
import type { ActingPrincipal } from './activity.js';
import { CREATED_AT_SQL } from './activity.js';
import { ACTOR_NAME_SQL } from '../lib/actorName.js';
import { requirePerm } from './permissions.js';
import { cicoForClient } from './clientCico.js';
import { postVisitToTeams } from './teams.js';
import { changed, logTaskChanges, type TaskChange } from './woAudit.js';
import { dispatchAutomations } from './automations.js';
import { addWorkingHours } from '../lib/businessDays.js';
import { holidayDays } from './holidays.js';
import type { VisitRequestPlan } from './approvals.js';

const ISO = (col: string) => `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const K_FM = '22. FM';
const K_COMP = '21. Comp';
const STATUSES: VisitStatus[] = ['planned', 'checked_in', 'checked_out'];

export const CICO_PERM_KEY = fieldSectionPermKey(CICO_SECTION_SLUG);

// ── Permission gates ─────────────────────────────────────────────────────────

export function requireVisitView(p: ActingPrincipal): void {
  requirePerm(p, 'work_orders', 'view', 'You cannot view work orders');
  requirePerm(p, CICO_PERM_KEY, 'view', 'You cannot view check-in / check-out');
}

export function requireVisitEdit(p: ActingPrincipal): void {
  requireVisitView(p);
  requirePerm(p, 'work_orders', 'edit', 'You cannot edit work orders');
  requirePerm(p, CICO_PERM_KEY, 'edit', 'You cannot edit check-in / check-out');
}

// ── The write guard for the legacy fields ────────────────────────────────────

const OWNED = new Set(VISIT_OWNED_KEYS);
/** Derived from the visits too, but with its own story (0024). */
const COMPUTED = new Set(COMPUTED_KEYS);

/** 400 when a bag patch names a key the visit log owns — or one the API
    computes from it (Quote Due Date). `labelOf` turns a json key into what
    the caller called it. */
export function assertNotVisitOwned(jsonKeys: string[], labelOf?: (k: string) => string): void {
  for (const k of jsonKeys) {
    const label = labelOf ? labelOf(k) : k;
    if (COMPUTED.has(k)) {
      throw new ApiError(
        'BAD_REQUEST',
        `"${label}" is computed from the assessment visit's check-out (+${QUOTE_DUE_HOURS} working hours) — correct the visit's check-out time instead`,
        { visit_owned_field: k },
      );
    }
    if (!OWNED.has(k)) continue;
    throw new ApiError(
      'BAD_REQUEST',
      `"${label}" is recorded per visit now — open the CICO tab and edit the visit instead`,
      { visit_owned_field: k },
    );
  }
}

// ── Rows ─────────────────────────────────────────────────────────────────────

interface Row {
  id: string;
  task_id: string;
  seq: number | string;
  visit_type: string;
  status: VisitStatus;
  return_trip_needed: boolean;
  tech_name: string | null;
  tech_phone: string | null;
  extra_techs: VisitTech[] | null;
  method: string | null;
  method_detail: string | null;
  method_portal: string | null;
  checkout_outcome: CheckOutOutcome | null;
  checkin_note: string | null;
  checkout_note: string | null;
  checked_in_at: string | null;
  checked_out_at: string | null;
  ci_id: string | null; ci_name: string | null; ci_kind: 'human' | 'service' | null;
  co_id: string | null; co_name: string | null; co_kind: 'human' | 'service' | null;
  cb_id: string | null; cb_name: string | null; cb_kind: 'human' | 'service' | null;
  sc_at: string | null;
  sc_outcome: CheckOutOutcome | null;
  sc_note: string | null;
  sc_by: string | null;
  sc_by_name: string | null;
  sc_error: string | null;
  created_at: string;
  updated_at: string;
}

const SELECT_SQL = `
  SELECT v.id::text AS id, v.task_id::text AS task_id, v.seq, v.visit_type, v.status,
         v.return_trip_needed, v.tech_name, v.tech_phone, v.extra_techs, v.method, v.method_detail, v.method_portal,
         v.checkout_outcome, v.checkin_note, v.checkout_note,
         ${ISO('v.checked_in_at')}  AS checked_in_at,
         ${ISO('v.checked_out_at')} AS checked_out_at,
         ci.id::text AS ci_id, ci.display_name AS ci_name, ci.kind::text AS ci_kind,
         co.id::text AS co_id, co.display_name AS co_name, co.kind::text AS co_kind,
         cb.id::text AS cb_id, cb.display_name AS cb_name, cb.kind::text AS cb_kind,
         ${ISO('v.scheduled_checkout_at')} AS sc_at, v.scheduled_checkout_outcome AS sc_outcome,
         v.scheduled_checkout_note AS sc_note, v.scheduled_checkout_by::text AS sc_by,
         sb.display_name AS sc_by_name, v.scheduled_checkout_error AS sc_error,
         ${ISO('v.created_at')} AS created_at,
         ${ISO('v.updated_at')} AS updated_at
    FROM wo_visit v
    LEFT JOIN principal ci ON ci.id = v.checked_in_by
    LEFT JOIN principal co ON co.id = v.checked_out_by
    LEFT JOIN principal cb ON cb.id = v.created_by
    LEFT JOIN principal sb ON sb.id = v.scheduled_checkout_by`;

function actorOf(id: string | null, name: string | null, kind: 'human' | 'service' | null): ActivityActor | null {
  return id === null ? null : { id, display_name: name ?? '', kind: kind ?? 'human' };
}

function mapRow(r: Row): WoVisit {
  return {
    id: r.id,
    task_id: r.task_id,
    seq: Number(r.seq),
    visit_type: r.visit_type,
    status: r.status,
    return_trip_needed: Boolean(r.return_trip_needed),
    tech_name: r.tech_name,
    tech_phone: r.tech_phone,
    extra_techs: r.extra_techs ?? [],
    method: r.method,
    method_detail: r.method_detail,
    method_portal: r.method_portal,
    checkout_outcome: r.checkout_outcome ?? null,
    checkin_note: r.checkin_note ?? null,
    checkout_note: r.checkout_note ?? null,
    checked_in_at: r.checked_in_at,
    checked_out_at: r.checked_out_at,
    checked_in_by: actorOf(r.ci_id, r.ci_name, r.ci_kind),
    checked_out_by: actorOf(r.co_id, r.co_name, r.co_kind),
    created_by: actorOf(r.cb_id, r.cb_name, r.cb_kind),
    created_at: r.created_at,
    updated_at: r.updated_at,
    pending_request: null,
    // 0253 · kept only on a visit still checked in.
    scheduled_checkout:
      r.sc_at && r.sc_outcome && r.status === 'checked_in'
        ? { at: r.sc_at, outcome: r.sc_outcome, note: r.sc_note ?? '', by: r.sc_by, by_name: r.sc_by_name, error: r.sc_error }
        : null,
  };
}

type Q = { query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> };

/** 2026-11-18 · the open check-in / check-out requests on a work order's
    visits (status_change tasks carrying `visit`), keyed by visit id. */
async function pendingByVisit(q: Q, taskId: string): Promise<Map<string, VisitPendingRequest>> {
  const res = await q.query<{ id: string; detail: Partial<StatusChangeDetail> | null; who: string | null }>(
    `SELECT a.id::text AS id, a.detail, p.display_name AS who
       FROM approval_task a
       LEFT JOIN principal p ON p.id = a.created_by
      WHERE a.task_id = $1 AND a.type = 'status_change' AND a.status = 'open' AND a.detail ? 'visit'`,
    [taskId],
  );
  const out = new Map<string, VisitPendingRequest>();
  for (const r of res.rows) {
    const v = r.detail?.visit;
    if (!v?.visit_id) continue;
    out.set(v.visit_id, {
      approval_task_id: r.id,
      action: v.action,
      outcome: v.outcome ?? null,
      note: v.note ?? null,
      at: v.action === 'check_in' ? v.checked_in_at : v.checked_out_at,
      to_status_name: r.detail?.to_status_id !== r.detail?.from_status_id ? r.detail?.to_status_name ?? null : null,
      requested_by: r.who,
    });
  }
  return out;
}

async function rowsForTask(q: Q, taskId: string): Promise<WoVisit[]> {
  const res = await q.query<Row>(`${SELECT_SQL} WHERE v.task_id = $1 ORDER BY v.seq ASC`, [taskId]);
  const pending = await pendingByVisit(q, taskId);
  return res.rows.map((r) => ({ ...mapRow(r), pending_request: pending.get(r.id) ?? null }));
}

async function rowById(q: Q, id: string): Promise<WoVisit | null> {
  const res = await q.query<Row>(`${SELECT_SQL} WHERE v.id = $1 LIMIT 1`, [id]);
  if (!res.rows[0]) return null;
  const pending = await pendingByVisit(q, res.rows[0].task_id);
  return { ...mapRow(res.rows[0]), pending_request: pending.get(id) ?? null };
}

/** The work order a visit belongs to — for the permission gates before a write. */
export async function taskIdOfVisit(visitId: string): Promise<string | null> {
  const res = await query<{ task_id: string }>(
    `SELECT task_id::text AS task_id FROM wo_visit WHERE id = $1`,
    [visitId],
  );
  return res.rows[0]?.task_id ?? null;
}

// ── FM → method table ────────────────────────────────────────────────────────

const METHODS = new Set<string>(VISIT_METHODS);

const METHOD_SELECT = `SELECT fm, method, detail, portal, ${ISO('updated_at')} AS updated_at FROM fm_cico_method`;

/** 0098 · a portal is kept only beside the Portal method. */
function portalFor(method: string | null | undefined, portal: string | null | undefined): string | null {
  const p = portal?.trim();
  return method === CICO_PORTAL_METHOD && p ? p : null;
}

export async function listCicoMethods(): Promise<FmCicoMethod[]> {
  const res = await query<FmCicoMethod>(`${METHOD_SELECT} ORDER BY lower(fm)`);
  return res.rows;
}

/** The FM's entry — matched trimmed and case-insensitively, because the FM
    dropdown and the table are typed by different people. */
export async function methodForFm(
  fm: string | null,
): Promise<{ method: string; detail: string | null; portal: string | null } | null> {
  if (!fm || !fm.trim()) return null;
  const res = await query<{ method: string; detail: string | null; portal: string | null }>(
    `SELECT method, detail, portal FROM fm_cico_method WHERE lower(btrim(fm)) = lower(btrim($1)) LIMIT 1`,
    [fm],
  );
  return res.rows[0] ?? null;
}

export async function setCicoMethod(
  fm: string,
  method: string,
  detail: string | null,
  portal: string | null,
  actorId: string,
): Promise<FmCicoMethod> {
  const name = fm.trim();
  if (!name) throw new ApiError('BAD_REQUEST', 'Which FM company?');
  if (!METHODS.has(method)) {
    throw new ApiError('BAD_REQUEST', `Method must be one of ${[...METHODS].join(', ')}`);
  }
  const note = detail?.trim() ? detail.trim() : null;
  await query(
    `INSERT INTO fm_cico_method (fm, method, detail, portal, updated_by, updated_at)
     VALUES ($1, $2, $3, $5, $4, now())
     ON CONFLICT (fm) DO UPDATE
       SET method = EXCLUDED.method, detail = EXCLUDED.detail, portal = EXCLUDED.portal,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [name, method, note, actorId, portalFor(method, portal)],
  );
  const res = await query<FmCicoMethod>(`${METHOD_SELECT} WHERE fm = $1`, [name]);
  return res.rows[0];
}

export async function deleteCicoMethod(fm: string): Promise<FmCicoMethod | null> {
  const res = await query<FmCicoMethod>(
    `DELETE FROM fm_cico_method WHERE fm = $1 RETURNING fm, method, detail, portal, ${ISO('updated_at')} AS updated_at`,
    [fm],
  );
  return res.rows[0] ?? null;
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** The check-in method a new visit on this work order starts from: the
    client's row for the work order's Comp (0100, Clients › Check-in method),
    else the FM's entry (fm_cico_method). The portal is filled from the work
    order's `Client Portal Type` when the entry is Portal and names none
    (2026-10-27: the portal is filled automatically wherever it is known); an
    Email method with no instruction shows the mailbox it is handled from. */
async function methodForTask(taskId: string): Promise<{
  fm: string | null;
  client: string | null;
  from: string | null;
  entry: { method: string; detail: string | null; portal: string | null } | null;
}> {
  const t = await query<{ fm: string | null; cpt: string | null; client: string | null; comp: string | null }>(
    `SELECT t.fields->>$2 AS fm, t.fields->>$3 AS cpt,
            COALESCE(NULLIF(btrim(t.fields->>$4), ''), t.client) AS client,
            COALESCE(NULLIF(btrim(t.fields->>$5), ''), t.billing_entity) AS comp
       FROM task t WHERE t.id = $1`,
    [taskId, K_FM, CLIENT_PORTAL_TYPE_KEY, CLIENT_FIELD_KEY, K_COMP],
  );
  const fm = t.rows[0]?.fm ?? null;
  const client = t.rows[0]?.client ?? null;
  const byClient = await cicoForClient(client, t.rows[0]?.comp ?? null);
  let entry: { method: string; detail: string | null; portal: string | null } | null;
  let from: string | null;
  if (byClient) {
    entry = {
      method: byClient.method,
      detail: byClient.detail ?? (byClient.method === 'Email' ? byClient.email : null),
      portal: byClient.portal,
    };
    from = cicoSourceLabel({ kind: 'client', client: byClient.client, billing_entity: byClient.billing_entity });
  } else {
    entry = await methodForFm(fm);
    from = entry && fm ? cicoSourceLabel({ kind: 'fm', fm }) : null;
  }
  if (entry && entry.method === CICO_PORTAL_METHOD && !entry.portal) {
    entry.portal = portalFromClientPortalType(t.rows[0]?.cpt);
  }
  return { fm, client, from, entry };
}

export async function listVisits(taskId: string): Promise<WoVisitsResponse> {
  const { fm, client, from, entry } = await methodForTask(taskId);
  return {
    items: await rowsForTask({ query }, taskId),
    fm,
    client,
    default_method: entry?.method ?? null,
    default_method_detail: entry?.detail ?? null,
    default_method_portal: entry?.portal ?? null,
    default_method_from: from,
  };
}

// ── Input validation ─────────────────────────────────────────────────────────

function text(v: unknown, label: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s.length > max) throw new ApiError('BAD_REQUEST', `${label} is too long (max ${max})`);
  return s === '' ? null : s;
}

/** 2026-11-16 (Elise): a visit's phone is a US number, stored as
    (409) 555-0143. Blank clears it; only a value being written is asked, so
    a phone already on file is never re-checked. */
function techPhone(v: unknown): string | null {
  const t = text(v, 'Tech phone', 60);
  if (t === null) return null;
  const problem = usPhoneProblem(t);
  if (problem) throw new ApiError('BAD_REQUEST', problem, { code: 'VALIDATION', field: 'tech_phone' });
  return formatUsPhone(t);
}

/** 0200 · the other technicians: each with a name and a US phone, like the
    first one; a row left wholly blank is dropped. */
function extraTechs(v: VisitInput['extra_techs']): VisitTech[] {
  const out: VisitTech[] = [];
  for (const t of v ?? []) {
    const name = text(t.name, 'Tech name', 200);
    const phone = techPhone(t.phone);
    if (!name && !phone) continue;
    requireTech(name, phone);
    out.push({ name: name!, phone, vendor_id: t.vendor_id ?? null });
  }
  if (out.length > VISIT_EXTRA_TECHS_MAX) throw new ApiError('BAD_REQUEST', `A visit takes at most ${VISIT_EXTRA_TECHS_MAX + 1} technicians`);
  return out;
}

/** An ISO datetime (with or without seconds / zone) → UTC ISO to the second. */
function stamp(v: unknown, label: string): string | null {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) {
    throw new ApiError('BAD_REQUEST', `${label} needs a date and time`);
  }
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function nowStamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

interface Clean {
  visit_type?: string;
  status?: VisitStatus;
  return_trip_needed?: boolean;
  tech_name?: string | null;
  tech_phone?: string | null;
  extra_techs?: VisitTech[];
  method?: string | null;
  method_detail?: string | null;
  method_portal?: string | null;
  checked_in_at?: string | null;
  checked_out_at?: string | null;
  checkout_outcome?: CheckOutOutcome | null;
  checkin_note?: string | null;
  checkout_note?: string | null;
}

function clean(input: VisitInput, forCreate: boolean): Clean {
  const out: Clean = {};
  if ('visit_type' in input || forCreate) {
    const t = text(input.visit_type, 'Visit type', 80);
    if (!t) throw new ApiError('BAD_REQUEST', 'Pick a visit type (Assessment, Job or Return trip)');
    out.visit_type = t;
  }
  if ('status' in input && input.status !== undefined) {
    if (!STATUSES.includes(input.status)) {
      throw new ApiError('BAD_REQUEST', 'Status must be planned, checked_in or checked_out');
    }
    out.status = input.status;
  }
  if ('return_trip_needed' in input && input.return_trip_needed !== undefined) {
    out.return_trip_needed = Boolean(input.return_trip_needed);
  }
  if ('tech_name' in input) out.tech_name = text(input.tech_name, 'Tech name', 200);
  if ('tech_phone' in input) out.tech_phone = techPhone(input.tech_phone);
  if (input.extra_techs !== undefined) out.extra_techs = extraTechs(input.extra_techs);
  if ('method' in input) out.method = text(input.method, 'Method', 60);
  if ('method_detail' in input) out.method_detail = text(input.method_detail, 'Method detail', 300);
  if ('method_portal' in input) out.method_portal = text(input.method_portal, 'Portal', 80);
  if ('checked_in_at' in input) out.checked_in_at = stamp(input.checked_in_at, 'Checked-in time');
  if ('checked_out_at' in input) out.checked_out_at = stamp(input.checked_out_at, 'Checked-out time');
  if ('checkout_outcome' in input && input.checkout_outcome !== undefined) {
    if (input.checkout_outcome !== null && !isCheckOutOutcome(input.checkout_outcome)) {
      throw new ApiError('BAD_REQUEST', VISIT_OUTCOME_REQUIRED_TEXT, { code: VISIT_OUTCOME_REQUIRED_CODE });
    }
    out.checkout_outcome = input.checkout_outcome;
  }
  if ('checkin_note' in input && input.checkin_note !== undefined) {
    out.checkin_note = text(input.checkin_note, 'Check-in note', VISIT_NOTE_MAX);
  }
  if ('checkout_note' in input && input.checkout_note !== undefined) {
    out.checkout_note = text(input.checkout_note, 'Check-out note', VISIT_NOTE_MAX);
  }
  return out;
}

// ── The mirror ───────────────────────────────────────────────────────────────

/** What '18. Check-in/out Status' reads for a visit — the seed vocabulary. */
export function legacyStatusOf(v: Pick<WoVisit, 'status' | 'return_trip_needed'>): string | null {
  if (v.status === 'checked_in') return 'Checked-in';
  if (v.status === 'checked_out') return v.return_trip_needed ? 'Checked-out - RTN' : 'Checked-out';
  return null;
}

/**
 * The quote clock (rules 2.3.1–2.3.2, 0024): the LATEST visit checked out
 * as "Quote" (since 2026-12-10; before 0157's outcomes, an Assessment
 * check-out), plus QUOTE_DUE_HOURS working hours (weekends and
 * holidays skipped whole). Null when no assessment has checked out — a job or
 * a return trip owes no quote. Re-derived on every visit write, so correcting
 * a check-out time, or deleting the visit, moves or clears the due date.
 */
async function quoteDueFor(q: Q, taskId: string): Promise<string | null> {
  const res = await q.query<{ out: string | null }>(
    `SELECT ${ISO('v.checked_out_at')} AS out
       FROM wo_visit v
      WHERE v.task_id = $1
        AND v.status = 'checked_out'
        AND v.checked_out_at IS NOT NULL
        AND (
          -- 2026-12-10 (Elise): only a check-out "Quote" starts the clock; a
          -- check-out as Completed, Return or Parts never does. A visit
          -- checked out before 0157 has no outcome: its Assessment rule stands.
          v.checkout_outcome = 'quote'
          OR (v.checkout_outcome IS NULL AND lower(btrim(v.visit_type)) = lower($2))
        )
      ORDER BY v.seq DESC
      LIMIT 1`,
    [taskId, QUOTE_CLOCK_VISIT_TYPE],
  );
  const out = res.rows[0]?.out ?? null;
  if (!out) return null;
  const due = addWorkingHours(new Date(out), QUOTE_DUE_HOURS, await holidayDays(q));
  // Same shape as the check-out stamps: ISO to the second, UTC.
  return due.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Rewrite the seven mirrored bag keys from the LATEST visit (highest seq), or
 * clear them when the work order has no visit left — and the Quote Due Date
 * the visits imply (0024). Returns the changes so the caller can log them and
 * hand them to the automations engine.
 */
async function syncMirrors(q: Q, taskId: string): Promise<TaskChange[]> {
  const latest = await q.query<Row>(
    `${SELECT_SQL} WHERE v.task_id = $1 ORDER BY v.seq DESC LIMIT 1`,
    [taskId],
  );
  const v = latest.rows[0] ? mapRow(latest.rows[0]) : null;
  // Always called on the visit's transaction: FOR NO KEY UPDATE (the strength
  // is explained in woFieldValues.ts) serialises this mirror write with the
  // field editor's and the money sync's whole-bag writes (W3-3) — each merges
  // over the row as the other left it.
  const t = await q.query<{ fields: Record<string, unknown> | null }>(
    `SELECT fields FROM task WHERE id = $1 FOR NO KEY UPDATE`,
    [taskId],
  );
  const fields = t.rows[0]?.fields ?? {};

  const desired: Record<string, unknown> = {
    [QUOTE_DUE_KEY]: await quoteDueFor(q, taskId),
    [VISIT_MIRROR_KEYS.visitType]: v?.visit_type ?? null,
    [VISIT_MIRROR_KEYS.status]: v ? legacyStatusOf(v) : null,
    [VISIT_MIRROR_KEYS.checkedInAt]: v?.checked_in_at ?? null,
    [VISIT_MIRROR_KEYS.checkedOutAt]: v?.checked_out_at ?? null,
    [VISIT_MIRROR_KEYS.techName]: v?.tech_name ?? null,
    [VISIT_MIRROR_KEYS.techPhone]: v?.tech_phone ?? null,
    // "IVR - (866) 254-8780": the shape the operation wrote by hand before.
    [VISIT_MIRROR_KEYS.method]: v ? cicoMethodText(v.method, v.method_detail, v.method_portal) : null,
  };

  const merged: Record<string, unknown> = { ...fields };
  const changes: TaskChange[] = [];
  for (const [key, after] of Object.entries(desired)) {
    const before = fields[key] ?? null;
    if (!changed(before, after)) continue;
    if (after === null) delete merged[key];
    else merged[key] = after;
    changes.push({ field: `fields.${key}`, before, after });
  }
  if (changes.length > 0) {
    await q.query(`UPDATE task SET fields = $1::jsonb, updated_at = now() WHERE id = $2`, [
      JSON.stringify(merged),
      taskId,
    ]);
  }
  return changes;
}

// ── Snapshots for the audit rows ─────────────────────────────────────────────

function snapshot(v: WoVisit): Record<string, unknown> & { name: string } {
  return {
    name: `Visit ${v.seq} · ${v.visit_type}`,
    id: v.id,
    seq: v.seq,
    visit_type: v.visit_type,
    status: v.status,
    return_trip_needed: v.return_trip_needed,
    tech_name: v.tech_name,
    tech_phone: v.tech_phone,
    other_techs: v.extra_techs.map((t) => (t.phone ? `${t.name} ${t.phone}` : t.name)).join(', ') || null,
    method: v.method,
    method_detail: v.method_detail,
    method_portal: v.method_portal,
    checkout_outcome: v.checkout_outcome,
    checkin_note: v.checkin_note,
    checkout_note: v.checkout_note,
    checked_in_at: v.checked_in_at,
    checked_out_at: v.checked_out_at,
    scheduled_checkout_at: v.scheduled_checkout?.at ?? null,
    scheduled_checkout_outcome: v.scheduled_checkout?.outcome ?? null,
    scheduled_checkout_note: v.scheduled_checkout?.note ?? null,
  };
}

async function logVisitEvent(
  q: Q,
  actorId: string,
  taskId: string,
  action: 'visit_created' | 'visit_updated' | 'visit_deleted',
  visitId: string,
  before: WoVisit | null,
  after: WoVisit | null,
): Promise<void> {
  await q.query(
    `INSERT INTO activity_log
       (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [
      actorId,
      taskId,
      action,
      `visit:${visitId}`,
      before ? JSON.stringify(snapshot(before)) : null,
      after ? JSON.stringify(snapshot(after)) : null,
    ],
  );
}

// ── Rule 2.2.2 · a check-in moves the work order On Site ─────────────────────

/**
 * After a visit is checked in: move the work order to On Site (Assessment)
 * or On Site (Job) by the visit's type. Runs OUTSIDE the visit's transaction
 * (changeStatus opens its own and dispatches automations after it), while the
 * status gates and the Ecotrak check still apply. A refusal never undoes the
 * check-in: it comes back as the reason. The audit row reads `via: 'visit'`,
 * like the mirrored keys.
 *
 * Whoever checked in, the move is direct, without asking the status
 * permission (Elise, 2026-11-15: a check-in is the obvious next step, so a
 * dispatcher no longer sends a request to a manager for it — UAT Wave C #15
 * had them raise one).
 */
async function moveOnSite(taskId: string, visitType: string, actor: ActingPrincipal): Promise<VisitStatusMove | null> {
  return moveForVisit(taskId, onSiteStatusNameForVisitType(visitType), actor);
}

/** 2026-11-18 (Elise) · a check-out moves the work order by how the visit
    ended (CHECK_OUT_STATUS_NAME): Done, Waiting for Quote, Return
    Trip Needed, Waiting for Parts. Same terms as the check-in's move. */
async function moveAfterCheckOut(taskId: string, outcome: CheckOutOutcome | null, actor: ActingPrincipal): Promise<VisitStatusMove | null> {
  const move = await moveForVisit(taskId, checkOutStatusName(outcome), actor);
  // 2026-12-03 · an increase asked on site is still open: the quote decides.
  const { followIncreaseAfterCheckOut } = await import('./quotes.js');
  return (await followIncreaseAfterCheckOut(taskId, outcome, actor)) ?? move;
}

async function moveForVisit(taskId: string, name: string | null, actor: ActingPrincipal): Promise<VisitStatusMove | null> {
  const actorId = actor.id;
  if (!name) return null;
  const res = await query<{ current: string; current_name: string; target: string | null }>(
    `SELECT t.status_id::text AS current, cs.name AS current_name, s.id::text AS target
       FROM task t
       JOIN status cs ON cs.id = t.status_id
       LEFT JOIN status s ON lower(s.name) = lower($2)
      WHERE t.id = $1
      LIMIT 1`,
    [taskId, name],
  );
  const row = res.rows[0];
  if (!row) return null;
  if (!row.target) return { status: name, moved: false, reason: `There is no "${name}" status` };
  if (row.current === row.target) return { status: name, moved: false, reason: null };
  // 2026-12-24 (Elise): a check-out on a completed work order moves nothing.
  if (isCompletedLockStatus(row.current_name)) {
    return { status: name, moved: false, reason: `This work order is ${row.current_name}, so its status is locked` };
  }
  try {
    // Dynamic: workOrders.ts sits above this module in the import graph.
    const { changeStatus } = await import('./workOrders.js');
    await changeStatus(taskId, row.target, actorId, undefined, 'visit');
    return { status: name, moved: true, reason: null };
  } catch (err) {
    if (err instanceof ApiError) return { status: name, moved: false, reason: err.message };
    throw err;
  }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/** 2026-11-10 (Elise) · the visit's method is read off the client / FM row and
    is never typed on the visit. */
export const VISIT_METHOD_LOCKED_CODE = 'VISIT_METHOD_LOCKED';
export const VISIT_METHOD_LOCKED_TEXT =
  'The check-in method comes from the client’s check-in row and cannot be changed on a visit — change it in Clients › Check-in method';

/** 2026-11-10 (Elise) · no check-in after a check-in: a visit still checked in
    (no check-out) must be checked out before another one checks in. 409
    VISIT_STILL_CHECKED_IN. `exceptId` is the visit being moved in itself. */
export const VISIT_STILL_CHECKED_IN_CODE = 'VISIT_STILL_CHECKED_IN';
async function assertNoOpenVisit(tx: Q, taskId: string, exceptId: string | null): Promise<void> {
  const open = await tx.query<{ seq: number | string; tech_name: string | null }>(
    `SELECT seq, tech_name FROM wo_visit
      WHERE task_id = $1 AND status = 'checked_in' AND ($2::uuid IS NULL OR id <> $2::uuid)
      ORDER BY seq LIMIT 1`,
    [taskId, exceptId],
  );
  const row = open.rows[0];
  if (!row) return;
  const who = row.tech_name ? ` (${row.tech_name})` : '';
  throw new ApiError('CONFLICT', `Visit ${Number(row.seq)}${who} is still checked in — check it out before checking in again`, {
    code: VISIT_STILL_CHECKED_IN_CODE,
  });
}

/** The request a status-request person's check-in / check-out becomes. */
function requestModeOf(actor: ActingPrincipal): boolean {
  return isStatusRequestMode(actor.perms, actor.isSuperAdmin);
}

/** 400 unless a new check-out says how the visit ended. */
function requireOutcome(outcome: CheckOutOutcome | null | undefined): CheckOutOutcome {
  if (!outcome) throw new ApiError('BAD_REQUEST', VISIT_OUTCOME_REQUIRED_TEXT, { code: VISIT_OUTCOME_REQUIRED_CODE });
  return outcome;
}

/** 400 unless a new check-out has its note (Elise, 2026-12-02). A check-in's
    note is optional since 2026-12-22. */
function requireNote(note: string | null | undefined): string {
  const t = typeof note === 'string' ? note.trim() : '';
  if (!t) throw new ApiError('BAD_REQUEST', VISIT_NOTE_REQUIRED_TEXT, { code: VISIT_NOTE_REQUIRED_CODE });
  return t;
}

/** 400 unless a check-in names its technician and their phone (Elise, 2026-12-03). */
function requireTech(name: string | null | undefined, phone: string | null | undefined): void {
  const problem = visitTechMissingText(name, phone);
  if (problem) throw new ApiError('BAD_REQUEST', problem, { code: VISIT_TECH_REQUIRED_CODE });
}

const personOf = (a: ActingPrincipal) => ({ role: a.role, isSuperAdmin: a.isSuperAdmin });

/** 2026-12-03 (Elise) · 409 when a dispatcher touches an approved check-out. */
function assertNotLocked(actor: ActingPrincipal, v: { status: string }): void {
  const why = visitLockedText(personOf(actor), v);
  if (why) throw new ApiError('CONFLICT', why, { code: VISIT_LOCKED_CODE });
}

/** The same, for the writes that reach a visit another way (its location, the
    record behind its technician). */
export async function assertVisitNotLocked(visitId: string, actor: ActingPrincipal): Promise<void> {
  const r = await query<{ status: string }>(`SELECT status FROM wo_visit WHERE id = $1`, [visitId]);
  if (r.rows[0]) assertNotLocked(actor, r.rows[0]);
}

/** 409 when a dispatcher checks out a visit nobody checked in. */
function assertCheckedInFirst(actor: ActingPrincipal, status: string): void {
  const why = checkOutBlockedText(personOf(actor), status);
  if (why) throw new ApiError('CONFLICT', why, { code: VISIT_NOT_CHECKED_IN_CODE });
}

/** 409 when a dispatcher checks in on a job already completed. */
async function assertJobNotCompleted(actor: ActingPrincipal, taskId: string): Promise<void> {
  const s = await query<{ name: string }>(`SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`, [taskId]);
  // 2026-12-24 (Elise): from Dispatcher Completed on nobody checks in.
  const locked = checkInLockedText(s.rows[0]?.name);
  if (locked) throw new ApiError('CONFLICT', locked, { code: STATUS_LOCKED_CODE });
  const why = jobCompletedText(personOf(actor), s.rows[0]?.name, await rowsForTask({ query }, taskId));
  if (why) throw new ApiError('CONFLICT', why, { code: VISIT_JOB_COMPLETED_CODE });
}

/** The status_move a raised request answers with: `status` is where the
    work order goes once approved, '' when it stays where it is. */
function requestedMove(plan: VisitRequestPlan, task: { id: string }): VisitStatusMove {
  return { status: plan.moves ? plan.to.name : '', moved: false, reason: null, requested: true, approval_task_id: task.id };
}

export async function createVisit(
  taskId: string,
  input: VisitInput,
  actor: ActingPrincipal,
): Promise<WoVisitResponse> {
  requireVisitEdit(actor);
  const c = clean(input, true);

  // 2026-11-10 (Elise) · the check-in method is not typed on a visit: it is
  // always the client's row for the Comp, else the FM's entry (methodForTask).
  // Whatever the caller sent for it is ignored; the row is changed in
  // Clients › Check-in method.
  const { entry } = await methodForTask(taskId);
  const method = entry?.method ?? null;
  const detail = entry?.detail ?? null;
  const portal = portalFor(method, entry?.portal ?? null);

  const now = nowStamp();
  // M8: the status follows the stamps. A visit logged straight as checked-in
  // stamps now; one logged straight as checked-out (recorded after the fact)
  // stamps only the check-out unless the caller supplied the check-in time
  // too; a typed time is kept as typed, and a typed stamp with no status
  // sets the status it implies.
  const stamps = nextVisitStamps(
    { status: 'planned', checked_in_at: null, checked_out_at: null },
    { status: c.status, checked_in_at: c.checked_in_at, checked_out_at: c.checked_out_at },
    now,
  );
  if (stamps.status === 'checked_out') assertCheckedInFirst(actor, 'planned');
  if (stamps.status === 'checked_in') await assertJobNotCompleted(actor, taskId);
  if (stamps.status !== 'planned') requireTech(c.tech_name, c.tech_phone);
  const outcome = stamps.status === 'checked_out' ? requireOutcome(c.checkout_outcome) : null;
  const note = stamps.status === 'checked_out' ? requireNote(c.checkout_note) : null;
  const inNote = stamps.status === 'checked_in' ? (c.checkin_note ?? null) : null;
  const said = inNote ?? note;

  // 2026-11-18 (Elise) · someone who requests status changes requests the
  // check-in / check-out too: the visit is logged planned, the request is
  // asked everything its status move would be asked BEFORE anything is
  // written, and the stamps land when a manager approves it.
  // 2026-11-19 · an OP Admin on the job checks in / out directly while OBI → Ecotrak is off.
  const request =
    requestModeOf(actor) && stamps.status !== 'planned' && !(await (await import('./oaInterim.js')).oaInterimFor(actor, taskId));
  const action: VisitRequestDetail['action'] = stamps.status === 'checked_out' ? 'check_out' : 'check_in';
  let plan: VisitRequestPlan | null = null;
  if (request) {
    if (action === 'check_in') await assertNoOtherCheckedIn(taskId, null);
    const { visitRequestPlan } = await import('./approvals.js');
    plan = await visitRequestPlan(taskId, action, c.visit_type!, outcome, null);
  }

  const status: VisitStatus = request ? 'planned' : stamps.status;
  const checkedIn = request ? null : stamps.checked_in_at;
  const checkedOut = request ? null : stamps.checked_out_at;
  const storedOutcome = request ? null : outcome;
  const storedNote = request ? null : note;
  const storedInNote = request ? null : inNote;
  const rtn = status === 'checked_out' ? (outcome ? outcome === 'return' : Boolean(c.return_trip_needed)) : false;

  let created: WoVisit | null = null;
  let items: WoVisit[] = [];
  let mirror: TaskChange[] = [];
  await withTransaction(async (tx) => {
    // Parent before child (W3-3): the task row is locked FIRST. The visit
    // INSERT's foreign key takes a KEY SHARE on it, and under FOR UPDATE two
    // visits logged at once — or a visit and a sign-off sheet — would each
    // hold that share and wait for the other's to lift before syncMirrors
    // could lock: a deadlock Postgres settles by aborting one. The bag locks
    // are FOR NO KEY UPDATE now (why: woFieldValues.ts), which a KEY SHARE
    // never blocks, so this stays as belt and braces: it serialises the
    // visits of one work order (and the next visit seq with them).
    const owner = await tx.query(`SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE`, [taskId]);
    if (owner.rows.length === 0) throw new ApiError('NOT_FOUND', 'Work order not found');
    // 2026-11-10 (Elise) · one check-in at a time: asked under the task lock.
    if (status === 'checked_in') await assertNoOpenVisit(tx, taskId, null);
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO wo_visit
         (task_id, seq, visit_type, status, return_trip_needed, tech_name, tech_phone, method,
          method_detail, checked_in_at, checked_out_at, checked_in_by, checked_out_by, created_by,
          method_portal, checkout_outcome, checkout_note, extra_techs, checkin_note)
       VALUES ($1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM wo_visit WHERE task_id = $1),
               $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11, $12, $13, $14, $15, $16, $17::jsonb, $18)
       RETURNING id::text AS id`,
      [
        taskId,
        c.visit_type,
        status,
        rtn,
        c.tech_name ?? null,
        c.tech_phone ?? null,
        method ?? null,
        detail ?? null,
        checkedIn,
        checkedOut,
        checkedIn ? actor.id : null,
        checkedOut ? actor.id : null,
        actor.id,
        portal,
        storedOutcome,
        storedNote,
        JSON.stringify(c.extra_techs ?? []),
        storedInNote,
      ],
    );
    created = await rowById(tx, ins.rows[0].id);
    await logVisitEvent(tx, actor.id, taskId, 'visit_created', ins.rows[0].id, null, created);
    mirror = await syncMirrors(tx, taskId);
    await logTaskChanges(tx, actor.id, taskId, mirror, 'visit');
    items = await rowsForTask(tx, taskId);
  });
  // Rules on the mirrored fields ("when Check-in/out Status changes to …")
  // fire after the commit, exactly as a hand edit of the old field did.
  await dispatchAutomations({ taskId, kind: 'changed', changes: mirror });
  const made = created as WoVisit | null;
  if (!made) throw new ApiError('INTERNAL', 'Visit insert produced no row');
  // 0210 · last of all: it is posted to Teams from this person's account.
  const tellTeams = async () => (stamps.status !== 'planned' ? postVisitToTeams(taskId, { action, outcome, note: said, visitId: made.id }, actor.id) : null);

  if (plan) {
    const { raiseVisitRequest } = await import('./approvals.js');
    const { item } = await raiseVisitRequest(taskId, plan, {
      action,
      visit_id: made.id,
      visit_seq: made.seq,
      visit_type: made.visit_type,
      checked_in_at: stamps.checked_in_at,
      checked_out_at: action === 'check_out' ? stamps.checked_out_at : null,
      outcome,
      note: said,
    }, actor);
    const fresh = await rowsForTask({ query }, taskId);
    return { item: fresh.find((x) => x.id === made.id) ?? made, items: fresh, status_move: requestedMove(plan, item), teams_note: await tellTeams() };
  }
  // Rule 2.2.2: a visit logged straight as checked in is a check-in; one
  // logged straight as checked out moves by how it ended (2026-11-18).
  const status_move =
    status === 'checked_in'
      ? await moveOnSite(taskId, made.visit_type, actor)
      : status === 'checked_out'
        ? await moveAfterCheckOut(taskId, outcome, actor)
        : null;
  return { item: made, items, status_move, teams_note: await tellTeams() };
}

export async function updateVisit(
  visitId: string,
  input: VisitInput,
  actor: ActingPrincipal,
): Promise<WoVisitResponse> {
  requireVisitEdit(actor);
  const c = clean(input, false);
  if (Object.keys(c).length === 0) throw new ApiError('BAD_REQUEST', 'Nothing to change');

  const cur = await rowById({ query }, visitId);
  if (!cur) throw new ApiError('NOT_FOUND', 'Visit not found');
  assertNotLocked(actor, cur);
  const typeLocked = c.visit_type !== undefined && c.visit_type !== cur.visit_type ? visitTypeLockedText(personOf(actor), cur) : null;
  if (typeLocked) throw new ApiError('CONFLICT', typeLocked, { code: VISIT_LOCKED_CODE });
  // 2026-11-10 (Elise) · the method is not edited on a visit (see createVisit).
  const methodChanged =
    (c.method !== undefined && (c.method ?? null) !== cur.method) ||
    (c.method_detail !== undefined && (c.method_detail ?? null) !== cur.method_detail) ||
    (c.method_portal !== undefined && (c.method_portal ?? null) !== cur.method_portal);
  if (methodChanged) {
    throw new ApiError('BAD_REQUEST', VISIT_METHOD_LOCKED_TEXT, { code: VISIT_METHOD_LOCKED_CODE });
  }

  // The next state: plain fields first, then the status move and the stamps
  // it earns, then explicit stamps (a correction) on top.
  const next = { ...cur };
  if (c.visit_type !== undefined) next.visit_type = c.visit_type;
  if (c.tech_name !== undefined) next.tech_name = c.tech_name;
  if (c.tech_phone !== undefined) next.tech_phone = c.tech_phone;
  if (c.extra_techs !== undefined) next.extra_techs = c.extra_techs;
  if (c.method !== undefined) next.method = c.method;
  if (c.method_detail !== undefined) next.method_detail = c.method_detail;
  if (c.method_portal !== undefined) next.method_portal = c.method_portal;
  // 0098 · a portal only stands beside the Portal method.
  next.method_portal = portalFor(next.method, next.method_portal);

  const now = nowStamp();
  // M8: typed stamps first, a status move fills only an empty stamp, and the
  // status is then read off the stamps (nextVisitStamps).
  const stamps = nextVisitStamps(
    { status: cur.status, checked_in_at: cur.checked_in_at, checked_out_at: cur.checked_out_at },
    { status: c.status, checked_in_at: c.checked_in_at, checked_out_at: c.checked_out_at },
    now,
  );
  // Rule 2.2.2: only the move INTO checked_in is a check-in — correcting a
  // stamp on a visit that is already in is not. M8: typing the check-in time
  // on a planned visit is that move too. A check-out is the move INTO
  // checked_out (2026-11-18); it must say how the visit ended, and an outcome
  // changed afterwards is a correction that moves nothing.
  const checkInNow = stamps.status === 'checked_in' && cur.status !== 'checked_in';
  const checkOutNow = stamps.status === 'checked_out' && cur.status !== 'checked_out';
  if (checkOutNow) assertCheckedInFirst(actor, cur.status);
  if (checkInNow) await assertJobNotCompleted(actor, cur.task_id);
  // 2026-12-03 · leaving planned is the technician arriving: who, and their
  // phone. Afterwards either can be corrected, not emptied.
  const techEmptied = (cur.tech_name && !next.tech_name) || (cur.tech_phone && !next.tech_phone);
  if (stamps.status !== 'planned' && (cur.status === 'planned' || techEmptied)) requireTech(next.tech_name, next.tech_phone);
  const outcome: CheckOutOutcome | null =
    stamps.status !== 'checked_out'
      ? null
      : checkOutNow
        ? requireOutcome(c.checkout_outcome)
        : c.checkout_outcome !== undefined
          ? c.checkout_outcome
          : cur.checkout_outcome;
  // 2026-12-02 · a new check-out needs its note; afterwards the note can be
  // corrected but not emptied, and it leaves with the check-out.
  const note: string | null =
    stamps.status !== 'checked_out'
      ? null
      : checkOutNow
        ? requireNote(c.checkout_note)
        : c.checkout_note !== undefined
          ? (cur.checkout_note ? requireNote(c.checkout_note) : c.checkout_note)
          : cur.checkout_note;
  // 2026-12-22 (Elise) · the check-in's note is optional, and may be emptied.
  // Putting a checked-out visit back to checked in is a correction, not an
  // arrival: nothing is posted again.
  const arriving = checkInNow && cur.status === 'planned';
  const inNote: string | null =
    stamps.status === 'planned'
      ? null
      : c.checkin_note !== undefined
        ? c.checkin_note
        : cur.checkin_note;
  const said = arriving ? inNote : checkOutNow ? note : null;

  // 2026-11-18 (Elise) · a status-request person's check-in / check-out is a
  // request: the visit keeps its status and stamps until a manager approves.
  // The rest of the patch (type, technician) is saved as usual.
  const request =
    requestModeOf(actor) &&
    (checkInNow || checkOutNow) &&
    !(await (await import('./oaInterim.js')).oaInterimFor(actor, cur.task_id));
  let plan: VisitRequestPlan | null = null;
  if (request) {
    if (checkInNow) await assertNoOtherCheckedIn(cur.task_id, visitId);
    const { visitRequestPlan } = await import('./approvals.js');
    plan = await visitRequestPlan(cur.task_id, checkInNow ? 'check_in' : 'check_out', next.visit_type, outcome, visitId);
  } else {
    next.status = stamps.status;
    next.checked_in_at = stamps.checked_in_at;
    next.checked_out_at = stamps.checked_out_at;
    next.checkout_outcome = outcome;
    next.checkout_note = note;
    next.checkin_note = inNote;
  }
  // Who stamped: kept while the stamp is the one already there, the actor
  // when the stamp is new or changed, nobody once it is cleared.
  let inBy = cur.checked_in_by?.id ?? null;
  let outBy = cur.checked_out_by?.id ?? null;
  if (!next.checked_in_at) inBy = null;
  else if (next.checked_in_at !== cur.checked_in_at || !inBy) inBy = actor.id;
  if (!next.checked_out_at) outBy = null;
  else if (next.checked_out_at !== cur.checked_out_at || !outBy) outBy = actor.id;
  if (next.status !== 'checked_out') next.return_trip_needed = false;
  else if (next.checkout_outcome) next.return_trip_needed = next.checkout_outcome === 'return';
  else if (c.return_trip_needed !== undefined) next.return_trip_needed = c.return_trip_needed;

  let updated: WoVisit | null = null;
  let items: WoVisit[] = [];
  let mirror: TaskChange[] = [];
  const nothingToWrite = request && JSON.stringify(snapshot(next)) === JSON.stringify(snapshot(cur));
  if (!nothingToWrite) {
    await withTransaction(async (tx) => {
      // 2026-11-10 (Elise) · a visit moving INTO checked in waits for every other
      // visit on the work order to be checked out (task row locked first, as in
      // createVisit).
      if (next.status === 'checked_in' && cur.status !== 'checked_in') {
        await tx.query(`SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE`, [cur.task_id]);
        await assertNoOpenVisit(tx, cur.task_id, visitId);
      }
      await writeVisitRow(tx, visitId, next, inBy, outBy);
      updated = await rowById(tx, visitId);
      await logVisitEvent(tx, actor.id, cur.task_id, 'visit_updated', visitId, cur, updated);
      mirror = await syncMirrors(tx, cur.task_id);
      await logTaskChanges(tx, actor.id, cur.task_id, mirror, 'visit');
      items = await rowsForTask(tx, cur.task_id);
    });
    await dispatchAutomations({ taskId: cur.task_id, kind: 'changed', changes: mirror });
  }

  const tellTeams = async () =>
    arriving || checkOutNow ? postVisitToTeams(cur.task_id, { action: arriving ? 'check_in' : 'check_out', outcome, note: said, visitId }, actor.id) : null;
  // 0253 · a check-out sent by hand (or a request for one) replaces a schedule.
  const dropSchedule = async () => {
    if (checkOutNow && cur.scheduled_checkout) await clearSchedule({ query }, visitId);
  };
  if (plan) {
    const { raiseVisitRequest } = await import('./approvals.js');
    const { item } = await raiseVisitRequest(cur.task_id, plan, {
      action: checkInNow ? 'check_in' : 'check_out',
      visit_id: visitId,
      visit_seq: cur.seq,
      visit_type: next.visit_type,
      // A visit checked out without ever checking in (recorded after the
      // fact) carries both stamps.
      checked_in_at: checkInNow || !cur.checked_in_at ? stamps.checked_in_at : null,
      checked_out_at: checkOutNow ? stamps.checked_out_at : null,
      outcome,
      note: said,
    }, actor);
    await dropSchedule();
    const fresh = await rowsForTask({ query }, cur.task_id);
    return { item: fresh.find((x) => x.id === visitId) ?? cur, items: fresh, status_move: requestedMove(plan, item), teams_note: await tellTeams() };
  }

  const status_move = checkInNow
    ? await moveOnSite(cur.task_id, next.visit_type, actor)
    : checkOutNow
      ? await moveAfterCheckOut(cur.task_id, outcome, actor)
      : null;
  await dropSchedule();
  return { item: updated ?? cur, items, status_move, teams_note: await tellTeams() };
}

async function writeVisitRow(tx: Q, visitId: string, next: WoVisit, inBy: string | null, outBy: string | null): Promise<void> {
  await tx.query(
    `UPDATE wo_visit
        SET visit_type = $2, status = $3, return_trip_needed = $4,
            tech_name = $5, tech_phone = $6, method = $7, method_detail = $12, method_portal = $13,
            checked_in_at = $8::timestamptz, checked_out_at = $9::timestamptz,
            checked_in_by = $10, checked_out_by = $11, checkout_outcome = $14, checkout_note = $15,
            extra_techs = $16::jsonb, checkin_note = $17,
            -- 0253 · a schedule lives only while the visit is checked in.
            scheduled_checkout_at = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_at END,
            scheduled_checkout_outcome = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_outcome END,
            scheduled_checkout_note = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_note END,
            scheduled_checkout_by = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_by END,
            scheduled_checkout_set_at = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_set_at END,
            scheduled_checkout_error = CASE WHEN $3 = 'checked_in' THEN scheduled_checkout_error END
      WHERE id = $1`,
    [
      visitId,
      next.visit_type,
      next.status,
      next.return_trip_needed,
      next.tech_name,
      next.tech_phone,
      next.method,
      next.checked_in_at,
      next.checked_out_at,
      inBy,
      outBy,
      next.method_detail,
      next.method_portal,
      next.checkout_outcome,
      next.checkout_note,
      JSON.stringify(next.extra_techs),
      next.checkin_note,
    ],
  );
}

// ── Check-in / check-out requests (Elise, 2026-11-18) ───────────────────────

/** 409 VISIT_STILL_CHECKED_IN outside a transaction — asked when a check-in
    request is sent and approved (the approval asks again under the lock). */
export async function assertNoOtherCheckedIn(taskId: string, exceptVisitId: string | null): Promise<void> {
  await assertNoOpenVisit({ query }, taskId, exceptVisitId);
}

/** Why an open check-in / check-out request has nothing left to decide — the
    visit was deleted, or was checked in / out some other way — or null. */
export async function visitRequestStaleReason(d: Partial<VisitRequestDetail>): Promise<string | null> {
  if (!d.visit_id) return 'The visit is no longer on the work order';
  const v = await rowById({ query }, d.visit_id);
  if (!v) return 'The visit was deleted';
  if (d.action === 'check_in' && v.status !== 'planned') return `Visit ${v.seq} was checked in another way`;
  if (d.action === 'check_out' && v.status === 'checked_out') return `Visit ${v.seq} was checked out another way`;
  return null;
}

/** 409 when the visit a request is about can no longer take it. */
export async function assertVisitRequestLive(d: Partial<VisitRequestDetail>): Promise<void> {
  const why = await visitRequestStaleReason(d);
  if (why) throw new ApiError('CONFLICT', `${why}, so this request cannot be approved. Reject it with a note instead.`);
}

/**
 * An approved check-in / check-out request: the visit takes the stamps asked
 * for, signed by the requester; the visit_updated row is the approver's. The
 * status move follows in the caller (decide), through changeStatus.
 */
export async function applyVisitRequest(d: VisitRequestDetail, requesterId: string, approverId: string): Promise<void> {
  const cur = await rowById({ query }, d.visit_id);
  if (!cur) throw new ApiError('CONFLICT', 'The visit was deleted');
  const next = { ...cur };
  let inBy = cur.checked_in_by?.id ?? null;
  let outBy = cur.checked_out_by?.id ?? null;
  if (d.action === 'check_in') {
    next.checked_in_at = d.checked_in_at ?? nowStamp();
    next.checked_out_at = null;
    next.status = 'checked_in';
    next.checkout_outcome = null;
    next.checkin_note = d.note?.trim() || cur.checkin_note;
    next.checkout_note = null;
    next.return_trip_needed = false;
    inBy = requesterId;
    outBy = null;
  } else {
    if (!cur.checked_in_at) {
      next.checked_in_at = d.checked_in_at ?? d.checked_out_at ?? nowStamp();
      inBy = requesterId;
    }
    next.checked_out_at = d.checked_out_at ?? nowStamp();
    next.status = 'checked_out';
    next.checkout_outcome = d.outcome;
    next.checkout_note = d.note?.trim() || cur.checkout_note;
    next.return_trip_needed = d.outcome === 'return';
    outBy = requesterId;
  }
  let mirror: TaskChange[] = [];
  await withTransaction(async (tx) => {
    await tx.query(`SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE`, [cur.task_id]);
    if (d.action === 'check_in') await assertNoOpenVisit(tx, cur.task_id, cur.id);
    await writeVisitRow(tx, cur.id, next, inBy, outBy);
    const updated = await rowById(tx, cur.id);
    await logVisitEvent(tx, approverId, cur.task_id, 'visit_updated', cur.id, cur, updated);
    mirror = await syncMirrors(tx, cur.task_id);
    await logTaskChanges(tx, approverId, cur.task_id, mirror, 'visit');
  });
  await dispatchAutomations({ taskId: cur.task_id, kind: 'changed', changes: mirror });
}

export async function deleteVisit(visitId: string, actor: ActingPrincipal): Promise<{ items: WoVisit[] }> {
  requireVisitEdit(actor);
  const cur = await rowById({ query }, visitId);
  if (!cur) throw new ApiError('NOT_FOUND', 'Visit not found');
  assertNotLocked(actor, cur);

  let items: WoVisit[] = [];
  let mirror: TaskChange[] = [];
  await withTransaction(async (tx) => {
    await tx.query(`DELETE FROM wo_visit WHERE id = $1`, [visitId]);
    await logVisitEvent(tx, actor.id, cur.task_id, 'visit_deleted', visitId, cur, null);
    mirror = await syncMirrors(tx, cur.task_id);
    await logTaskChanges(tx, actor.id, cur.task_id, mirror, 'visit');
    items = await rowsForTask(tx, cur.task_id);
  });
  await dispatchAutomations({ taskId: cur.task_id, kind: 'changed', changes: mirror });
  return { items };
}

// ── History ──────────────────────────────────────────────────────────────────

/** Every recorded change of ONE visit, newest first — the drawer behind the
    clock on a visit row. */
export async function getVisitHistory(visitId: string, limit = 100): Promise<ActivityEntry[]> {
  const res = await query<{
    id: number | string;
    action: string;
    field: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    actor_id: string;
    actor_name: string;
    actor_kind: 'human' | 'service';
    created_at: string;
  }>(
    `SELECT a.id, a.action, a.field, a.before, a.after,
            p.id AS actor_id, ${ACTOR_NAME_SQL} AS actor_name, p.kind AS actor_kind,
            ${CREATED_AT_SQL} AS created_at
       FROM activity_log a
       JOIN principal p ON p.id = a.actor_principal_id
      WHERE a.entity_type = 'task' AND a.field = $1
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $2`,
    [`visit:${visitId}`, limit],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    action: r.action,
    field: r.field,
    before: r.before,
    after: r.after,
    actor: { id: r.actor_id, display_name: r.actor_name, kind: r.actor_kind },
    created_at: r.created_at,
  }));
}

// ── A check-out scheduled ahead (0253, Elise 2026-12-21) ─────────────────────
//
// The person sets when the visit checks out (an hour, or a duration from now),
// how it ends and its note. Until then the schedule can be changed or
// cancelled. When the time comes, runScheduledCheckOuts (the minute cron, the
// dev timer) sends the check-out AS THE PERSON WHO SCHEDULED IT through
// updateVisit — so it is a request for someone in request mode and a
// check-out for everyone else, with every check the hand-made one gets. A
// refused run keeps the schedule with its reason and a notice to that person;
// it is not tried again until the schedule is changed.

const SCHEDULE_COLUMNS_NULL = `
  scheduled_checkout_at = NULL, scheduled_checkout_outcome = NULL, scheduled_checkout_note = NULL,
  scheduled_checkout_by = NULL, scheduled_checkout_set_at = NULL, scheduled_checkout_error = NULL`;

async function clearSchedule(q: Q, visitId: string): Promise<void> {
  await q.query(`UPDATE wo_visit SET ${SCHEDULE_COLUMNS_NULL} WHERE id = $1`, [visitId]);
}

function scheduleError(message: string): ApiError {
  return new ApiError('CONFLICT', message, { code: SCHEDULED_CHECKOUT_CODE });
}

/** Set or change the scheduled check-out of a checked-in visit. */
export async function setScheduledCheckOut(
  visitId: string,
  input: { at: string; outcome: string; note: string },
  actor: ActingPrincipal,
): Promise<WoVisitResponse> {
  requireVisitEdit(actor);
  const cur = await rowById({ query }, visitId);
  if (!cur) throw new ApiError('NOT_FOUND', 'Visit not found');
  assertNotLocked(actor, cur);
  const s = cur.scheduled_checkout;
  if (s && !scheduledCheckOutEditable(s, Date.now())) {
    throw scheduleError('The scheduled check-out has already been sent');
  }
  const at = stamp(input.at, 'Check-out time');
  if (!at) throw new ApiError('BAD_REQUEST', 'Pick the date and time of the check-out', { code: SCHEDULED_CHECKOUT_CODE });
  const problem = scheduledCheckOutProblem(cur, at, Date.now());
  if (problem) throw scheduleError(problem);
  if (!isCheckOutOutcome(input.outcome)) {
    throw new ApiError('BAD_REQUEST', VISIT_OUTCOME_REQUIRED_TEXT, { code: VISIT_OUTCOME_REQUIRED_CODE });
  }
  const outcome: CheckOutOutcome = input.outcome;
  const note = requireNote(text(input.note, 'Check-out note', VISIT_NOTE_MAX));

  let items: WoVisit[] = [];
  let updated: WoVisit | null = null;
  await withTransaction(async (tx) => {
    // Only while the visit is still checked in with no request waiting: a
    // check-out made in between wins.
    const res = await tx.query<{ id: string }>(
      `UPDATE wo_visit
          SET scheduled_checkout_at = $2::timestamptz, scheduled_checkout_outcome = $3,
              scheduled_checkout_note = $4, scheduled_checkout_by = $5,
              scheduled_checkout_set_at = now(), scheduled_checkout_error = NULL
        WHERE id = $1 AND status = 'checked_in'
          AND (scheduled_checkout_at IS NULL OR scheduled_checkout_error IS NOT NULL OR scheduled_checkout_at > now())
        RETURNING id::text AS id`,
      [visitId, at, outcome, note, actor.id],
    );
    if (!res.rows[0]) throw scheduleError('The visit changed while the check-out was being scheduled — try again');
    updated = await rowById(tx, visitId);
    await logVisitEvent(tx, actor.id, cur.task_id, 'visit_updated', visitId, cur, updated);
    items = await rowsForTask(tx, cur.task_id);
  });
  return { item: (updated as WoVisit | null) ?? cur, items };
}

/** Cancel the scheduled check-out, while its time has not come. */
export async function cancelScheduledCheckOut(visitId: string, actor: ActingPrincipal): Promise<WoVisitResponse> {
  requireVisitEdit(actor);
  const cur = await rowById({ query }, visitId);
  if (!cur) throw new ApiError('NOT_FOUND', 'Visit not found');
  assertNotLocked(actor, cur);
  const s = cur.scheduled_checkout;
  if (!s) throw scheduleError('No check-out is scheduled on this visit');
  if (!scheduledCheckOutEditable(s, Date.now())) throw scheduleError('The scheduled check-out has already been sent');

  let items: WoVisit[] = [];
  let updated: WoVisit | null = null;
  await withTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `UPDATE wo_visit SET ${SCHEDULE_COLUMNS_NULL}
        WHERE id = $1 AND scheduled_checkout_at IS NOT NULL
          AND (scheduled_checkout_error IS NOT NULL OR scheduled_checkout_at > now())
        RETURNING id::text AS id`,
      [visitId],
    );
    if (!res.rows[0]) throw scheduleError('The scheduled check-out has already been sent');
    updated = await rowById(tx, visitId);
    await logVisitEvent(tx, actor.id, cur.task_id, 'visit_updated', visitId, cur, updated);
    items = await rowsForTask(tx, cur.task_id);
  });
  return { item: (updated as WoVisit | null) ?? cur, items };
}

interface DueSchedule {
  id: string;
  task_id: string;
  at: string;
  outcome: CheckOutOutcome;
  note: string | null;
  by: string | null;
}

/**
 * Send every scheduled check-out whose time has come. Each is claimed (its
 * schedule cleared) in one statement, so two runs never send one twice; a
 * refusal puts the schedule back with the reason. Never throws.
 */
export async function runScheduledCheckOuts(limit = 25): Promise<{ sent: number; refused: number }> {
  let due: DueSchedule[] = [];
  try {
    const res = await query<DueSchedule>(
      // One conditional UPDATE, no row lock (bag-lock.test.ts keeps them off
      // this file): `old` is the row as it stood, and a second run that
      // reaches the same row re-checks the WHERE on it, finds the schedule
      // cleared and skips it — so a schedule is sent once.
      `UPDATE wo_visit v SET ${SCHEDULE_COLUMNS_NULL}
         FROM wo_visit old
        WHERE old.id = v.id
          AND v.scheduled_checkout_at IS NOT NULL AND v.scheduled_checkout_error IS NULL
          AND v.scheduled_checkout_at <= now()
          AND v.id IN (
            SELECT id FROM wo_visit
             WHERE scheduled_checkout_at IS NOT NULL AND scheduled_checkout_error IS NULL
               AND scheduled_checkout_at <= now()
             ORDER BY scheduled_checkout_at
             LIMIT $1)
        RETURNING v.id::text AS id, v.task_id::text AS task_id,
                  ${ISO('old.scheduled_checkout_at')} AS at, old.scheduled_checkout_outcome AS outcome,
                  old.scheduled_checkout_note AS note, old.scheduled_checkout_by::text AS by`,
      [limit],
    );
    due = res.rows;
  } catch (err) {
    console.error('[visits] scheduled check-outs could not be read', { message: (err as Error).message });
    return { sent: 0, refused: 0 };
  }

  let sent = 0;
  let refused = 0;
  for (const d of due) {
    try {
      const { loadPrincipalById } = await import('./auth.js');
      const { actingFromPrincipal } = await import('./activity.js');
      const who = await loadPrincipalById(d.by);
      if (!who) throw scheduleError('The person who scheduled it can no longer sign in');
      await updateVisit(
        d.id,
        { status: 'checked_out', checked_out_at: d.at, checkout_outcome: d.outcome, checkout_note: d.note ?? '' },
        actingFromPrincipal(who),
      );
      sent += 1;
    } catch (err) {
      refused += 1;
      const reason = err instanceof Error ? err.message : String(err);
      await refuseSchedule(d, reason);
    }
  }
  return { sent, refused };
}

/** A run that was refused: the schedule goes back with its reason (only on a
    visit still checked in), and the person who set it is told. Never throws. */
async function refuseSchedule(d: DueSchedule, reason: string): Promise<void> {
  try {
    await query(
      `UPDATE wo_visit
          SET scheduled_checkout_at = $2::timestamptz, scheduled_checkout_outcome = $3,
              scheduled_checkout_note = $4, scheduled_checkout_by = $5::uuid,
              scheduled_checkout_set_at = COALESCE(scheduled_checkout_set_at, now()),
              scheduled_checkout_error = $6
        WHERE id = $1 AND status = 'checked_in' AND scheduled_checkout_at IS NULL`,
      [d.id, d.at, d.outcome, d.note, d.by, reason.slice(0, 500)],
    );
    const wo = await query<{ wo_number: string; seq: number | string }>(
      `SELECT t.wo_number, v.seq FROM wo_visit v JOIN task t ON t.id = v.task_id WHERE v.id = $1`,
      [d.id],
    );
    const row = wo.rows[0];
    if (!row || !d.by) return;
    const { notify } = await import('./notices.js');
    await notify([d.by], {
      kind: SCHEDULED_CHECKOUT_FAILED_NOTICE_KIND,
      title: `Scheduled check-out not sent on ${row.wo_number}`,
      body: `Visit ${Number(row.seq)}: ${reason}`,
      link: `/work-orders/${encodeURIComponent(row.wo_number)}?tab=cico`,
      taskId: d.task_id,
      dedupeKey: `scheduled_checkout:${d.id}:${d.at}`,
    });
  } catch (err) {
    console.error('[visits] a refused scheduled check-out could not be put back', {
      visit_id: d.id,
      message: (err as Error).message,
    });
  }
}
