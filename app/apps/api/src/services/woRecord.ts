// 0064 · The work-order record: one read that feeds the right rail and the
// checklist / cost breakdown / timelog / related tabs, and the small writes a
// person makes from them — assign the responsible vendor, pause and resume,
// give an ETA, cancel, complete the service, keep a checklist, tag it, ask
// for more NTE.
//
// Every route resolves the work order through `resolveTaskId(id, actor)`, so
// the viewer's scope (0026, 0062) applies before anything here runs. Every
// write is logged on the work order through `logTaskChanges`, the same path a
// field edit takes, so the Audit trail shows it like any other change.
//
// What this deliberately does NOT do:
//   · a pause stops no Pulse clock and no SLA (rule 2.4.4 — nothing pauses a
//     timer). It is a marker and a span on the Timelog.
//   · the manual NTE increase is its own small request, decided here; the
//     automatic `nte_override` approval task (0026) is untouched.
//   · money is read through the existing services, each with its own gate; a
//     viewer without quotes / payments / invoicing sees those parts empty.

import { easternDay } from '@theone/shared';
import {
  CANCEL_BILLED_CODE,
  ETA_IN_PAST_CODE,
  ETA_IN_PAST_MESSAGE,
  etaInPast,
  LIFECYCLE_PERM_KEY,
  REOPEN_STATUS_NAME,
  approvalSectionPermKey,
  cancelBlockedReason,
  geofenceCheck,
  minutesBetween,
  permAllows,
  recordMarginFrom,
  isCancelStatusName,
  STATUS_LOCKED_CODE,
  isCompletedLockStatus,
  isReopenableStatusName,
  mayReopenWorkOrder,
  REOPEN_FORBIDDEN_SENTENCE,
  siteEventPhase,
} from '@theone/shared';
import type {
  FeedActor,
  PermAction,
  SiteEvent,
  SiteEventKind,
  VisitStatusMove,
  WoChecklistItem,
  WoCode,
  WoCompleteInput,
  WoCostBreakdown,
  WoCostLine,
  WoNteRequest,
  WoRecord,
  WoRelated,
  WoRelatedWorkOrder,
  WoStatusSpan,
  WoTag,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { wallStamp, wallToInstant } from '../lib/businessDays.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { CHECK_OUT_REQUIRED_CODE, describeCheckOutRequired, NTE_INCREASE_CHECK_IN_CODE, NTE_INCREASE_CHECK_IN_MESSAGE, NTE_INCREASE_ESTIMATE_MESSAGE, NTE_SYNCED_CODE, NTE_SYNCED_MESSAGE, nteRequestsLink } from '@theone/shared';
import type { ActingPrincipal } from './activity.js';
import { notify } from './notices.js';
import { allowFor, canViewField, requirePerm } from './permissions.js';
import { logTaskChanges } from './woAudit.js';
import { Params } from './woFields.js';
import { woScopeSql } from './woScope.js';
import { approverOnJob, assignedApproversOf, assignedSections, markAssigned } from './assignedApprovals.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NTE_KEY = '16. Client NTE 🔴';
const COST_KEY = '34. Cost';
const clean = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim();
  return s === '' ? null : s;
};
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const can = (a: ActingPrincipal, key: string, action: PermAction): boolean => permAllows(a.perms, key, action, a.isSuperAdmin);
const today = (): string => easternDay();
const NTE_APPROVAL_KEY = approvalSectionPermKey('nte');

function requireEdit(a: ActingPrincipal): void {
  requirePerm(a, 'work_orders', 'edit', 'You cannot edit work orders');
}

/** #15 (0085): cancel, reopen, pause, resume and complete are not a side door
    around a status request — `work_orders/lifecycle` edit, off for the roles
    that must request status changes. */
function requireLifecycle(a: ActingPrincipal): void {
  requireEdit(a);
  requirePerm(
    a,
    LIFECYCLE_PERM_KEY,
    'edit',
    'You request status changes, so cancelling, pausing or completing a work order is a manager’s job — ask one, or use Request status change',
  );
}

/** M9: an invoice sent or paid, or a vendor payment paid, means money moved —
    the work order is past cancelling. */
async function cancelBlocked(taskId: string): Promise<string | null> {
  const res = await query<{ invoice_statuses: string[] | null; paid: number }>(
    `SELECT ARRAY(SELECT i.status FROM invoice i WHERE i.task_id = $1 AND i.status IN ('sent', 'paid')) AS invoice_statuses,
            (SELECT count(*)::int FROM payment_request p WHERE p.task_id = $1 AND p.status = 'paid' AND p.deleted_at IS NULL) AS paid`,
    [taskId],
  );
  const r = res.rows[0];
  return cancelBlockedReason({ invoiceStatuses: r?.invoice_statuses ?? [], paidPayments: Number(r?.paid ?? 0) });
}

/** A status move run for a record-bar act: what happened, never a throw. */
async function moveStatus(taskId: string, statusId: string, statusName: string, actor: ActingPrincipal, source?: 'reopen'): Promise<VisitStatusMove> {
  try {
    const { changeStatus } = await import('./workOrders.js');
    await changeStatus(taskId, statusId, actor.id, undefined, source);
    return { status: statusName, moved: true, reason: null };
  } catch (err) {
    return { status: statusName, moved: false, reason: err instanceof Error ? err.message : 'The status could not be moved' };
  }
}

/** People by id, for the plain-uuid stamp columns. */
async function peopleByIds(ids: (string | null | undefined)[]): Promise<Map<string, FeedActor>> {
  const want = [...new Set(ids.filter((x): x is string => Boolean(x) && UUID_RE.test(x!)))];
  if (want.length === 0) return new Map();
  const res = await query<FeedActor>(`SELECT id::text AS id, display_name AS name, kind FROM principal WHERE id = ANY($1::uuid[])`, [want]);
  return new Map(res.rows.map((r) => [r.id, r]));
}

// ═══ The read ════════════════════════════════════════════════════════════════

type TaskRow = {
  id: string;
  wo_number: string;
  status_id: string;
  status_name: string;
  site_id: string | null;
  asset_id: string | null;
  vendor_id: string | null;
  nte: string | null;
  fields: Record<string, unknown>;
  date_received: string | null;
  created_at: Date;
  paused_at: Date | null;
  paused_by: string | null;
  pause_reason: string | null;
  eta_at: Date | null;
  eta_note: string | null;
  eta_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  cancelled_from_status_id: string | null;
  completion_note: string | null;
  fault_code: string | null;
  action_code: string | null;
  temporary_fix: boolean | null;
  service_completed_at: Date | null;
  service_completed_by: string | null;
};

async function loadTask(taskId: string): Promise<TaskRow> {
  const res = await query<TaskRow>(
    `SELECT t.id::text AS id, t.wo_number, t.status_id::text AS status_id, st.name AS status_name, t.site_id::text AS site_id, t.asset_id::text AS asset_id,
            t.vendor_id::text AS vendor_id, t.nte, t.fields, to_char(t.date_received, 'YYYY-MM-DD') AS date_received, t.created_at,
            t.paused_at, t.paused_by::text AS paused_by, t.pause_reason, t.eta_at, t.eta_note, t.eta_by::text AS eta_by,
            t.cancelled_at, t.cancelled_by::text AS cancelled_by, t.cancel_reason,
            t.cancelled_from_status_id::text AS cancelled_from_status_id, t.completion_note, t.fault_code,
            t.action_code, t.temporary_fix, t.service_completed_at, t.service_completed_by::text AS service_completed_by
       FROM task t JOIN status st ON st.id = t.status_id
      WHERE t.id = $1`,
    [taskId],
  );
  if (!res.rows[0]) throw notFound('Work order not found');
  return res.rows[0];
}

/** The value of a bag key as text, whatever it was stored as. */
const bagText = (t: TaskRow, key: string): string | null => {
  const v = t.fields?.[key];
  if (v === null || v === undefined || v === '') return null;
  return Array.isArray(v) ? v.join(', ') : String(v);
};

/**
 * When the work order's clock starts (Elise, 2026-11-16, UAT #16). It used to
 * be the received DAY at midnight UTC — 6 or 7 pm the evening before in
 * Eastern — so a work order made at lunchtime read "open for 18 hours". Now:
 * the Received on moment itself (`Date-Time Received`, a stamp), when it is
 * not in the future; else, when the received day is the day it was created
 * (Eastern), the moment it was created; else midnight of the received day in
 * Eastern (an older work order loaded with only a day).
 */
function receivedStart(t: TaskRow, now: Date): Date {
  const stamp = bagText(t, 'Date-Time Received');
  const at = stamp && stamp.includes('T') ? wallToInstant(stamp) : null;
  if (at && at.getTime() <= now.getTime()) return at;
  if (!t.date_received || t.date_received === wallStamp(t.created_at).slice(0, 10)) return t.created_at;
  const day = wallToInstant(t.date_received);
  return day && day.getTime() < t.created_at.getTime() ? day : t.created_at;
}

async function loadCodes(): Promise<{ fault: WoCode[]; action: WoCode[] }> {
  const res = await query<WoCode>(`SELECT id::text AS id, kind, code, label, position, is_active FROM wo_code ORDER BY kind, position, lower(label)`);
  return { fault: res.rows.filter((r) => r.kind === 'fault'), action: res.rows.filter((r) => r.kind === 'action') };
}

export async function runningSiteEvents(siteId: string | null): Promise<SiteEvent[]> {
  if (!siteId) return [];
  const day = today();
  const res = await query<SiteEventRow>(
    `${SITE_EVENT_SELECT} WHERE e.site_id = $1 AND e.starts_on <= $2::date AND (e.ends_on IS NULL OR e.ends_on >= $2::date)
      ORDER BY e.starts_on DESC`,
    [siteId, day],
  );
  return res.rows.map((r) => mapSiteEvent(r, day));
}

export async function getWoRecord(taskId: string, actor: ActingPrincipal): Promise<WoRecord> {
  const t = await loadTask(taskId);
  const seeMoney = can(actor, 'work_orders/tabs/money', 'view');
  const seeVendors = can(actor, 'vendor_map', 'view') || can(actor, 'vendors', 'view');

  const [vendor, techs, visits, pauses, checklist, tags, tagSuggestions, nteRows, statusRows, codes, events] = await Promise.all([
    t.vendor_id
      ? query<{ id: string; name: string; phone: string | null; primary_trade: string | null; blacklisted: boolean; compliance_status: string }>(
          `SELECT id::text AS id, name, phone, primary_trade, blacklisted, compliance_status FROM vendor WHERE id = $1`,
          [t.vendor_id],
        )
      : Promise.resolve({ rows: [] }),
    query<{ id: string; name: string; phone: string | null }>(
      `SELECT v.id::text AS id, v.name, v.phone FROM wo_technician w JOIN vendor v ON v.id = w.vendor_id
        WHERE w.task_id = $1 AND w.released_at IS NULL ORDER BY w.hired_at`,
      [taskId],
    ),
    query<{ id: string; seq: number; visit_type: string; tech_name: string | null; checked_in_at: Date | null; checked_out_at: Date | null; geofence_result: 'inside' | 'outside' | 'no_site' | 'no_boundary' | null; geofence_ft: number | null }>(
      `SELECT id::text AS id, seq, visit_type,
              NULLIF(concat_ws(', ', tech_name, (SELECT string_agg(x->>'name', ', ') FROM jsonb_array_elements(extra_techs) x)), '') AS tech_name,
              checked_in_at, checked_out_at, geofence_result, geofence_ft
         FROM wo_visit WHERE task_id = $1 ORDER BY seq`,
      [taskId],
    ),
    query<{ id: string; paused_at: Date; resumed_at: Date | null; reason: string | null; paused_by: string | null }>(
      `SELECT id::text AS id, paused_at, resumed_at, reason, paused_by::text AS paused_by FROM wo_pause WHERE task_id = $1 ORDER BY paused_at`,
      [taskId],
    ),
    query<{ id: string; title: string; done: boolean; done_by: string | null; done_at: Date | null; note: string | null; position: number }>(
      `SELECT id::text AS id, title, done, done_by::text AS done_by, done_at, note, position FROM wo_checklist_item
        WHERE task_id = $1 ORDER BY position, created_at`,
      [taskId],
    ),
    query<{ id: string; tag: string; reason: string | null; created_by: string | null; created_at: Date }>(
      `SELECT id::text AS id, tag, reason, created_by::text AS created_by, created_at FROM wo_tag WHERE task_id = $1 ORDER BY created_at`,
      [taskId],
    ),
    query<{ tag: string }>(`SELECT min(tag) AS tag FROM wo_tag GROUP BY lower(tag) ORDER BY count(*) DESC, lower(min(tag)) LIMIT 40`),
    query<{ id: string; current_nte: string | null; requested_nte: string; estimated_cost: string | null; reason: string; status: WoNteRequest['status']; requested_by: string | null; decided_by: string | null; decided_at: Date | null; decision_note: string | null; created_at: Date }>(
      `SELECT id::text AS id, current_nte, requested_nte, estimated_cost, reason, status, requested_by::text AS requested_by,
              decided_by::text AS decided_by, decided_at, decision_note, created_at
         FROM wo_nte_request WHERE task_id = $1 ORDER BY created_at DESC`,
      [taskId],
    ),
    // entity_id is text (0017): the id travels as text, never as a uuid here.
    query<{ after: { status_name?: string } | null; before: { status_name?: string } | null; actor: string | null; created_at: Date }>(
      `SELECT a.after, a.before, a.actor_principal_id::text AS actor, a.created_at
         FROM activity_log a
        WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.action = 'status_changed'
        ORDER BY a.created_at`,
      [taskId],
    ),
    loadCodes(),
    runningSiteEvents(t.site_id),
  ]);

  const people = await peopleByIds([
    t.paused_by, t.cancelled_by, t.eta_by, t.service_completed_by,
    ...checklist.rows.map((c) => c.done_by),
    ...tags.rows.map((x) => x.created_by),
    ...nteRows.rows.flatMap((n) => [n.requested_by, n.decided_by]),
    ...pauses.rows.map((p) => p.paused_by),
    ...statusRows.rows.map((s) => s.actor),
  ]);
  const who = (id: string | null) => (id ? (people.get(id) ?? null) : null);
  const now = new Date();

  // ── Time ────────────────────────────────────────────────────────────────────
  const ins = visits.rows.filter((v) => v.checked_in_at).map((v) => v.checked_in_at!.getTime());
  const outs = visits.rows.filter((v) => v.checked_out_at).map((v) => v.checked_out_at!.getTime());
  const onSite = visits.rows.find((v) => v.checked_in_at && !v.checked_out_at);
  const onSiteMinutes = visits.rows.reduce((sum, v) => sum + (v.checked_in_at && v.checked_out_at ? Math.max(0, Math.round((v.checked_out_at.getTime() - v.checked_in_at.getTime()) / 60_000)) : 0), 0);
  const pausedMinutes = pauses.rows.reduce((sum, p) => sum + (p.resumed_at ? Math.max(0, Math.round((p.resumed_at.getTime() - p.paused_at.getTime()) / 60_000)) : 0), 0);
  const lastChange = statusRows.rows[statusRows.rows.length - 1];
  const start = receivedStart(t, now).toISOString();

  // ── Status spans: created → first change → … → now ─────────────────────────
  const statuses: WoStatusSpan[] = [];
  let from = t.created_at;
  let name = statusRows.rows[0]?.before?.status_name ?? t.status_name;
  let by: string | null = null;
  for (const row of statusRows.rows) {
    statuses.push({ status: name, from: from.toISOString(), to: row.created_at.toISOString(), minutes: Math.max(0, Math.round((row.created_at.getTime() - from.getTime()) / 60_000)), by: who(by) });
    from = row.created_at;
    name = row.after?.status_name ?? name;
    by = row.actor;
  }
  statuses.push({ status: name, from: from.toISOString(), to: null, minutes: Math.max(0, Math.round((now.getTime() - from.getTime()) / 60_000)), by: who(by) });

  // ── Money ───────────────────────────────────────────────────────────────────
  const money = seeMoney ? await loadMoney(taskId, t, actor) : emptyMoney(t);
  // M13 (0084) · below TL the tab still opens (quotes live on it) but Cost,
  // Profit and the totals built from them do not: the Margin % stays.
  if (seeMoney && !canViewField(allowFor(actor), 'fields.34. Cost')) redactRecordMoney(money);

  const related = await loadRelated(taskId, t, actor, nteRows.rows.length);

  return {
    state: {
      paused: t.paused_at ? { at: iso(t.paused_at)!, by: who(t.paused_by), reason: t.pause_reason } : null,
      cancelled: t.cancelled_at ? { at: iso(t.cancelled_at)!, by: who(t.cancelled_by), reason: t.cancel_reason } : null,
      eta: t.eta_at ? { at: iso(t.eta_at)!, eta_at: iso(t.eta_at)!, by: who(t.eta_by), note: t.eta_note } : null,
      completion: t.service_completed_at
        ? { at: iso(t.service_completed_at)!, by: who(t.service_completed_by), note: t.completion_note, fault_code: t.fault_code, action_code: t.action_code, temporary_fix: t.temporary_fix }
        : null,
    },
    responsibility: {
      vendor: seeVendors ? (vendor.rows[0] ?? null) : null,
      assignee: bagText(t, 'Assignee') ?? bagText(t, 'Assignee Name TXT'),
      am: bagText(t, 'AM'),
      technicians: seeVendors ? techs.rows : [],
    },
    time: {
      created_at: t.created_at.toISOString(),
      date_received: t.date_received,
      received_at: start,
      due_date: bagText(t, 'Due Date'),
      sla_due: bagText(t, 'SLA Due Date'),
      scheduled: bagText(t, 'Scheduled Date'),
      first_check_in: ins.length ? new Date(Math.min(...ins)).toISOString() : null,
      last_check_out: outs.length ? new Date(Math.max(...outs)).toISOString() : null,
      on_site_since: onSite ? iso(onSite.checked_in_at) : null,
      on_site_minutes: onSiteMinutes,
      visits: visits.rows.length,
      status_since: lastChange ? lastChange.created_at.toISOString() : t.created_at.toISOString(),
      paused_minutes: pausedMinutes,
    },
    cost: money.summary,
    checklist: checklist.rows.map((c) => ({ id: c.id, title: c.title, done: c.done, done_by: who(c.done_by), done_at: iso(c.done_at), note: c.note, position: c.position })),
    tags: tags.rows.map((x) => ({ id: x.id, tag: x.tag, reason: x.reason, created_by: who(x.created_by), created_at: iso(x.created_at)! })),
    tag_suggestions: tagSuggestions.rows.map((r) => r.tag),
    nte_requests: nteRows.rows.map((n) => ({
      id: n.id,
      current_nte: num(n.current_nte),
      requested_nte: Number(n.requested_nte),
      estimated_cost: num(n.estimated_cost),
      reason: n.reason,
      status: n.status,
      requested_by: who(n.requested_by),
      decided_by: who(n.decided_by),
      decided_at: iso(n.decided_at),
      decision_note: n.decision_note,
      created_at: iso(n.created_at)!,
      can: { decide: n.status === 'open' && can(actor, NTE_APPROVAL_KEY, 'approve'), withdraw: n.status === 'open' && n.requested_by === actor.id },
    })),
    timelog: {
      statuses,
      visits: visits.rows.map((v) => ({
        id: v.id,
        seq: v.seq,
        visit_type: v.visit_type,
        tech_name: v.tech_name,
        checked_in_at: iso(v.checked_in_at),
        checked_out_at: iso(v.checked_out_at),
        minutes: minutesBetween(iso(v.checked_in_at), iso(v.checked_out_at)),
        geofence_result: v.geofence_result,
        geofence_ft: v.geofence_ft,
      })),
      pauses: pauses.rows.map((p) => ({
        id: p.id,
        paused_at: iso(p.paused_at)!,
        resumed_at: iso(p.resumed_at),
        minutes: Math.max(0, Math.round(((p.resumed_at ?? now).getTime() - p.paused_at.getTime()) / 60_000)),
        reason: p.reason,
        paused_by: who(p.paused_by),
      })),
      response_minutes: ins.length ? minutesBetween(start, new Date(Math.min(...ins)).toISOString()) : null,
      open_minutes: minutesBetween(start, (t.service_completed_at ?? now).toISOString()) ?? 0,
    },
    breakdown: money.breakdown,
    related,
    site_events: events,
    codes,
    can: {
      edit: can(actor, 'work_orders', 'edit'),
      decide_nte: can(actor, NTE_APPROVAL_KEY, 'approve'),
      see_money: seeMoney,
      see_vendors: seeVendors,
      lifecycle: can(actor, 'work_orders', 'edit') && can(actor, LIFECYCLE_PERM_KEY, 'edit'),
      cancel_blocked: t.cancelled_at ? null : await cancelBlocked(taskId),
      reopen: !isCompletedLockStatus(t.status_name) && (Boolean(t.cancelled_at) || isReopenableStatusName(t.status_name)),
      may_reopen: mayReopenWorkOrder(actor.role, actor.isSuperAdmin),
    },
  };
}

// ── Money ────────────────────────────────────────────────────────────────────

/** UAT Wave D (margin) / T4: the record's Margin % — recordMarginFrom, the
 *  one formula the work order's Cost card uses — for the list's `margin_pct`
 *  column and its sort, so the list and the record print (and order by) the
 *  SAME figure. Batched: one read per kind of money record for all the ids
 *  (quotes through quotes.quoteTotalsFor, three queries), not a record load
 *  per row. Read as the viewer, like the record: a part their grants do not
 *  open (quotes, payments + vendor bills, invoicing) counts as absent. */
export async function recordMarginPct(taskIds: readonly string[], actor: ActingPrincipal): Promise<Map<string, number | null>> {
  const ids = [...new Set(taskIds)];
  const out = new Map<string, number | null>();
  if (ids.length === 0) return out;
  const sumBy = (rows: { task_id: string; n: number | string | null; c: number | string }[]) =>
    new Map(rows.filter((r) => Number(r.c) > 0).map((r) => [r.task_id, Number(r.n ?? 0)]));
  const { quoteTotalsFor } = await import('./quotes.js');
  const [tasks, quotes, payments, bills, invoices] = await Promise.all([
    query<{ id: string; cost: unknown }>(`SELECT id::text AS id, fields->>$2 AS cost FROM task WHERE id = ANY($1::uuid[])`, [ids, COST_KEY]),
    can(actor, 'quotes', 'view') ? quoteTotalsFor(ids) : Promise.resolve(new Map<string, number>()),
    can(actor, 'payments', 'view')
      ? query<{ task_id: string; n: string | null; c: string }>(
          `SELECT pr.task_id::text AS task_id, sum(pr.amount) FILTER (WHERE pr.status <> 'rejected') AS n, count(*) AS c
             FROM payment_request pr WHERE pr.task_id = ANY($1::uuid[]) AND pr.deleted_at IS NULL GROUP BY 1`,
          [ids],
        ).then((r) => sumBy(r.rows))
      : Promise.resolve(new Map<string, number>()),
    can(actor, 'payments', 'view')
      ? query<{ task_id: string; n: string | null; c: string }>(
          `SELECT b.task_id::text AS task_id, sum(b.total) FILTER (WHERE b.status <> 'void') AS n,
                  count(*) FILTER (WHERE b.status <> 'void') AS c
             FROM vendor_bill b WHERE b.task_id = ANY($1::uuid[]) GROUP BY 1`,
          [ids],
        ).then((r) => sumBy(r.rows))
      : Promise.resolve(new Map<string, number>()),
    can(actor, 'invoicing', 'view')
      ? query<{ task_id: string; n: string | null; c: string }>(
          `SELECT i.task_id::text AS task_id, sum(i.total) FILTER (WHERE i.status IN ('sent', 'paid')) AS n,
                  count(*) FILTER (WHERE i.status IN ('sent', 'paid')) AS c
             FROM invoice i WHERE i.task_id = ANY($1::uuid[]) GROUP BY 1`,
          [ids],
        ).then((r) => sumBy(r.rows))
      : Promise.resolve(new Map<string, number>()),
  ]);
  const costOf = new Map(tasks.rows.map((t) => [t.id, num(t.cost)]));
  for (const id of ids) {
    out.set(
      id,
      recordMarginFrom({
        invoiced: invoices.get(id) ?? null,
        quoteTotal: quotes.get(id) ?? null,
        cost: costOf.get(id) ?? null,
        billsTotal: bills.get(id) ?? null,
        paymentsRequested: payments.get(id) ?? null,
      }).margin_pct,
    );
  }
  return out;
}

/** M13 · keep the NTE, the quote and the Margin %; drop every cost figure. */
function redactRecordMoney(m: { summary: WoRecord['cost']; breakdown: WoCostBreakdown }): void {
  m.summary.cost = null;
  m.summary.profit = null;
  m.summary.invoiced = null;
  m.summary.payables_requested = null;
  m.summary.payables_paid = null;
  m.summary.vendor_bills = null;
  m.breakdown.cost = null;
  m.breakdown.revenue = null;
  m.breakdown.payables = [];
  m.breakdown.vendor_bills = [];
  m.breakdown.invoices = [];
  m.breakdown.cost_basis = 'Not shown for your role';
  m.breakdown.revenue_basis = 'Not shown for your role';
}

function emptyMoney(t: TaskRow): { summary: WoRecord['cost']; breakdown: WoCostBreakdown } {
  void t;
  return {
    summary: { nte: null, cost: null, quote_total: null, quote_status: null, invoiced: null, payables_requested: null, payables_paid: null, vendor_bills: null, profit: null, margin_pct: null, over_nte: false },
    breakdown: { quote: null, invoices: [], payables: [], vendor_bills: [], revenue: null, cost: null, revenue_basis: '', cost_basis: '' },
  };
}

/** Each part is read through the service that owns it, behind that service's
 *  own gate; a part the viewer may not see comes back empty, never as an error. */
async function loadMoney(taskId: string, t: TaskRow, actor: ActingPrincipal): Promise<{ summary: WoRecord['cost']; breakdown: WoCostBreakdown }> {
  const quiet = async <T>(allowed: boolean, fn: () => Promise<T>, fallback: T): Promise<T> => {
    if (!allowed) return fallback;
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };
  const [{ getQuote }, { listPaymentRequests }, { listVendorBillsForTask }] = await Promise.all([
    import('./quotes.js'),
    import('./payments.js'),
    import('./vendorBills.js'),
  ]);
  const [quote, payments, bills, invoices] = await Promise.all([
    quiet(can(actor, 'quotes', 'view'), () => getQuote(taskId, actor), null),
    quiet(can(actor, 'payments', 'view'), () => listPaymentRequests(taskId), null),
    quiet(can(actor, 'payments', 'view'), () => listVendorBillsForTask(taskId, actor), []),
    quiet(can(actor, 'invoicing', 'view'), async () => {
      const r = await query<{ id: string; number: string; status: string; total: string; issued_at: Date | null }>(
        `SELECT id::text AS id, number, status, total, issued_at FROM invoice WHERE task_id = $1 ORDER BY created_at`,
        [taskId],
      );
      return r.rows;
    }, [] as { id: string; number: string; status: string; total: string; issued_at: Date | null }[]),
  ]);

  const nte = num(t.nte) ?? num(t.fields?.[NTE_KEY]);
  const cost = num(t.fields?.[COST_KEY]);
  const liveInvoices = invoices.filter((i) => i.status === 'sent' || i.status === 'paid');
  const invoiced = liveInvoices.length ? liveInvoices.reduce((s, i) => s + Number(i.total), 0) : null;
  const liveBills = bills.filter((b) => b.status !== 'void');
  const billsTotal = liveBills.length ? liveBills.reduce((s, b) => s + b.total, 0) : null;
  const quoteTotal = quote ? quote.totals.grand_total : null;

  // Revenue: what was actually billed, else what was quoted. Cost: the work
  // order's own Cost (rule: the final vendor cost), else the vendor bills,
  // else what has been asked to be paid out.
  const { revenue, jobCost, profit, margin_pct } = recordMarginFrom({
    invoiced,
    quoteTotal,
    cost,
    billsTotal,
    paymentsRequested: payments ? payments.total_requested : null,
  });
  const revenueBasis = invoiced !== null ? 'Invoices sent to the client' : quoteTotal !== null ? 'The quote (nothing invoiced yet)' : 'Nothing quoted or invoiced yet';
  const costBasis = cost !== null ? 'The work order’s Cost field' : billsTotal !== null ? 'Vendor bills (no Cost entered yet)' : jobCost !== null ? 'Payment requests (no Cost or bill yet)' : 'No cost recorded yet';

  const byType = new Map<string, { count: number; amount: number }>();
  if (quote) {
    for (const s of quote.sections) {
      for (const l of s.lines) {
        const cur = byType.get(l.line_type) ?? { count: 0, amount: 0 };
        cur.count += 1;
        cur.amount += l.amount;
        byType.set(l.line_type, cur);
      }
    }
  }
  const line = (label: string, detail: string | null, amount: number, status: string | null, link: string | null): WoCostLine => ({ label, detail, amount, status, link });

  return {
    summary: {
      nte,
      cost,
      quote_total: quoteTotal,
      quote_status: quote?.status ?? null,
      invoiced,
      payables_requested: payments ? payments.total_requested : null,
      payables_paid: payments ? payments.total_paid : null,
      vendor_bills: billsTotal,
      profit,
      margin_pct,
      over_nte: nte !== null && cost !== null && cost > nte,
    },
    breakdown: {
      quote: quote
        ? {
            status: quote.status,
            by_type: [...byType.entries()].map(([type, v]) => ({ type, count: v.count, amount: Math.round(v.amount * 100) / 100 })),
            tax: (quote.totals.sales_tax ?? 0) + (quote.totals.line_tax ?? 0),
            total: quote.totals.grand_total,
          }
        : null,
      invoices: invoices.map((i) => line(`Invoice ${i.number}`, i.issued_at ? `sent ${easternDay(i.issued_at)}` : null, Number(i.total), i.status, null)),
      payables: (payments?.items ?? []).map((p) => line(p.payee.name ?? 'Payee', p.purpose, p.amount, p.status, null)),
      vendor_bills: bills.map((b) => line(b.vendor_name, b.bill_number ? `bill ${b.bill_number}` : null, b.total, b.status, null)),
      revenue,
      cost: jobCost,
      revenue_basis: revenueBasis,
      cost_basis: costBasis,
    },
  };
}

// ── Related ──────────────────────────────────────────────────────────────────

async function loadRelated(taskId: string, t: TaskRow, actor: ActingPrincipal, nteRequests: number): Promise<WoRelated> {
  const others = async (col: 't.site_id' | 't.asset_id', id: string | null, exclude?: string | null): Promise<WoRelatedWorkOrder[]> => {
    if (!id) return [];
    const p = new Params();
    const target = p.add(id);
    const self = p.add(taskId);
    const scope = woScopeSql(actor, p);
    const not = exclude ? `AND (t.asset_id IS NULL OR t.asset_id <> ${p.add(exclude)})` : '';
    const res = await query<WoRelatedWorkOrder>(
      `SELECT t.wo_number, t.title, st.name AS status, t.status_group::text AS status_group, t.trade,
              to_char(COALESCE(t.date_received, t.created_at::date), 'YYYY-MM-DD') AS date_received
         FROM task t JOIN status st ON st.id = t.status_id
        WHERE ${col} = ${target} AND t.id <> ${self} AND t.deleted_at IS NULL ${not} ${scope ? `AND ${scope}` : ''}
        ORDER BY COALESCE(t.date_received, t.created_at::date) DESC LIMIT 25`,
      p.values,
    );
    return res.rows;
  };
  const [sameAsset, sameSite, approvals, counts] = await Promise.all([
    others('t.asset_id', t.asset_id),
    // The site's other work orders, leaving out the ones already listed under the asset.
    others('t.site_id', t.site_id, t.asset_id),
    query<{ type: string; title: string; status: string; created_at: Date }>(
      `SELECT type, title, status, created_at FROM approval_task WHERE task_id = $1 ORDER BY created_at DESC LIMIT 25`,
      [taskId],
    ),
    query<{ quotes: number; invoices: number; bills: number; payments: number; visits: number; messages: number; photos: number }>(
      `SELECT (SELECT count(*)::int FROM quote WHERE task_id = $1) AS quotes,
              (SELECT count(*)::int FROM invoice WHERE task_id = $1) AS invoices,
              (SELECT count(*)::int FROM vendor_bill WHERE task_id = $1) AS bills,
              (SELECT count(*)::int FROM payment_request WHERE task_id = $1 AND deleted_at IS NULL) AS payments,
              (SELECT count(*)::int FROM wo_visit WHERE task_id = $1) AS visits,
              (SELECT count(*)::int FROM comment WHERE task_id = $1) AS messages,
              (SELECT count(*)::int FROM attachment WHERE task_id = $1) AS photos`,
      [taskId],
    ).catch(() => ({ rows: [{ quotes: 0, invoices: 0, bills: 0, payments: 0, visits: 0, messages: 0, photos: 0 }] })),
  ]);
  const c = counts.rows[0];
  const wo = encodeURIComponent(t.wo_number);
  const records: WoRelated['records'] = [];
  const add = (n: number, kind: string, one: string, many: string, link: string) => {
    if (n > 0) records.push({ kind, label: `${n} ${n === 1 ? one : many}`, status: null, link });
  };
  add(c.quotes, 'quote', 'quote', 'quotes', `/work-orders/${wo}/quote`);
  add(c.invoices, 'invoice', 'invoice', 'invoices', `/work-orders/${wo}?tab=money`);
  add(c.bills, 'vendor_bill', 'vendor bill', 'vendor bills', `/work-orders/${wo}?tab=payables`);
  add(c.payments, 'payment', 'payment request', 'payment requests', `/work-orders/${wo}?tab=payables`);
  add(c.visits, 'visit', 'visit', 'visits', `/work-orders/${wo}?tab=cico`);
  add(c.messages, 'message', 'message', 'messages', `/work-orders/${wo}?tab=messages`);
  add(c.photos, 'photo', 'photo or file', 'photos and files', `/work-orders/${wo}?tab=drive`);
  if (nteRequests > 0) records.push({ kind: 'nte_request', label: `${nteRequests} NTE increase ${nteRequests === 1 ? 'request' : 'requests'}`, status: null, link: null });
  return {
    same_asset: sameAsset,
    same_site: sameSite,
    approvals: approvals.rows.map((a) => ({ kind: a.type, title: a.title, status: a.status, created_at: a.created_at.toISOString() })),
    records,
  };
}

// ═══ The writes ══════════════════════════════════════════════════════════════

/** One change on the work order, logged the way a field edit is. */
async function logChange(taskId: string, actor: ActingPrincipal, field: string, before: unknown, after: unknown): Promise<void> {
  await logTaskChanges({ query: (sql, params) => query(sql, params) }, actor.id, taskId, [{ field, before, after }]);
}

export async function setWoVendor(taskId: string, vendorId: string | null, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  const t = await loadTask(taskId);
  let name: string | null = null;
  if (vendorId) {
    if (!UUID_RE.test(vendorId)) throw badRequest('That vendor does not exist', { field: 'vendor_id' });
    const v = await query<{ name: string; blacklisted: boolean }>(`SELECT name, blacklisted FROM vendor WHERE id = $1 AND deleted_at IS NULL`, [vendorId]);
    if (!v.rows[0]) throw badRequest('That vendor does not exist', { field: 'vendor_id' });
    if (v.rows[0].blacklisted) throw conflict(`${v.rows[0].name} is blacklisted and cannot be made responsible for a work order`);
    name = v.rows[0].name;
  }
  if ((t.vendor_id ?? null) !== (vendorId ?? null)) {
    const before = t.vendor_id ? (await query<{ name: string }>(`SELECT name FROM vendor WHERE id = $1`, [t.vendor_id])).rows[0]?.name ?? null : null;
    await query(`UPDATE task SET vendor_id = $2 WHERE id = $1`, [taskId, vendorId]);
    await logChange(taskId, actor, 'Responsible vendor', before, name);
  }
  return getWoRecord(taskId, actor);
}

export async function pauseWo(taskId: string, reason: string | null, actor: ActingPrincipal): Promise<WoRecord> {
  requireLifecycle(actor);
  const t = await loadTask(taskId);
  if (t.paused_at) throw conflict('This work order is already paused');
  if (t.cancelled_at) throw conflict('A cancelled work order cannot be paused');
  const why = clean(reason);
  if (!why) throw badRequest('Say why it is paused', { field: 'reason' });
  await withTransaction(async (tx) => {
    await tx.query(`UPDATE task SET paused_at = now(), paused_by = $2, pause_reason = $3 WHERE id = $1`, [taskId, actor.id, why]);
    await tx.query(`INSERT INTO wo_pause (task_id, reason, paused_by) VALUES ($1, $2, $3)`, [taskId, why, actor.id]);
    await logTaskChanges(tx, actor.id, taskId, [{ field: 'Paused', before: null, after: why }]);
  });
  return getWoRecord(taskId, actor);
}

export async function resumeWo(taskId: string, actor: ActingPrincipal): Promise<WoRecord> {
  requireLifecycle(actor);
  const t = await loadTask(taskId);
  if (!t.paused_at) throw conflict('This work order is not paused');
  await withTransaction(async (tx) => {
    await tx.query(`UPDATE task SET paused_at = NULL, paused_by = NULL, pause_reason = NULL WHERE id = $1`, [taskId]);
    await tx.query(`UPDATE wo_pause SET resumed_at = now(), resumed_by = $2 WHERE task_id = $1 AND resumed_at IS NULL`, [taskId, actor.id]);
    await logTaskChanges(tx, actor.id, taskId, [{ field: 'Paused', before: t.pause_reason, after: null }]);
  });
  return getWoRecord(taskId, actor);
}

export async function setWoEta(taskId: string, input: { eta_at: string | null; note?: string | null }, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  const t = await loadTask(taskId);
  let at: Date | null = null;
  if (input.eta_at) {
    at = new Date(input.eta_at);
    if (Number.isNaN(at.getTime())) throw badRequest('That is not a date and time', { field: 'eta_at' });
    // 2026-11-09: asked only of a new time, so an old ETA's note can still change.
    if (at.getTime() !== t.eta_at?.getTime() && etaInPast(at)) {
      throw badRequest(ETA_IN_PAST_MESSAGE, { field: 'eta_at', code: ETA_IN_PAST_CODE });
    }
  }
  await query(`UPDATE task SET eta_at = $2, eta_note = $3, eta_by = $4 WHERE id = $1`, [taskId, at, at ? clean(input.note) : null, at ? actor.id : null]);
  await logChange(taskId, actor, 'ETA', iso(t.eta_at), iso(at));
  return getWoRecord(taskId, actor);
}

/** Cancel: a reason, a stamp, and — when the workflow has a status whose name
 *  says cancelled — a move to it through the ordinary status change, so the
 *  gates, the audit row and the automations all run. M9: refused once the
 *  work order is billed or paid. M31: the status it left is kept on the row,
 *  so Reopen can put it back. */
export async function cancelWo(taskId: string, reason: string | null, actor: ActingPrincipal): Promise<WoRecord> {
  requireLifecycle(actor);
  const t = await loadTask(taskId);
  if (t.cancelled_at) throw conflict('This work order is already cancelled');
  const why = clean(reason);
  if (!why) throw badRequest('Say why it is cancelled', { field: 'reason' });
  const blocked = await cancelBlocked(taskId);
  if (blocked) throw conflict(blocked, { code: CANCEL_BILLED_CODE });
  // Elise, 2026-11-30: no cancelling while a technician is still checked in.
  {
    const { openVisitTypes } = await import('./statusGates.js');
    if ((await openVisitTypes({ query }, taskId)).length > 0) {
      throw conflict(describeCheckOutRequired(), { code: CHECK_OUT_REQUIRED_CODE });
    }
  }
  const cancelStatus = await query<{ name: string }>(
    `SELECT name FROM status WHERE name ~* '^cancel' ORDER BY position LIMIT 1`,
  );
  // BRD 2.7: asked before anything is stamped, so a cancel the portal's
  // steps refuse this person leaves the work order as it was.
  if (cancelStatus.rows[0]) {
    const { assertHandMove } = await import('./completedLock.js');
    await assertHandMove({ query }, [taskId], cancelStatus.rows[0].name, actor);
    const { assertStatusOrder } = await import('./statusOrder.js');
    await assertStatusOrder({ query }, taskId, cancelStatus.rows[0].name, t.status_name, actor.id);
  }
  await withTransaction(async (tx) => {
    // Conditional on "not cancelled": two clicks at once leave one cancel.
    const won = await tx.query(
      `UPDATE task SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3, cancelled_from_status_id = status_id,
              paused_at = NULL, paused_by = NULL, pause_reason = NULL
        WHERE id = $1 AND cancelled_at IS NULL RETURNING id`,
      [taskId, actor.id, why],
    );
    if (!won.rows[0]) throw conflict('This work order is already cancelled');
    await tx.query(`UPDATE wo_pause SET resumed_at = now(), resumed_by = $2 WHERE task_id = $1 AND resumed_at IS NULL`, [taskId, actor.id]);
    await logTaskChanges(tx, actor.id, taskId, [{ field: 'Cancelled', before: null, after: why }]);
  });
  const st = await query<{ id: string; name: string }>(
    `SELECT id::text AS id, name FROM status WHERE name ~* '^cancel' ORDER BY position LIMIT 1`,
  );
  let status_move: VisitStatusMove | null = null;
  if (st.rows[0] && st.rows[0].name !== t.status_name) {
    // The stamp stands even if a gate refuses the move; the person is told.
    status_move = await moveStatus(taskId, st.rows[0].id, st.rows[0].name, actor);
  }
  return { ...(await getWoRecord(taskId, actor)), status_move };
}

/** M31: Reopen needs a reason. Since 2026-10-29 (Elise) it always goes back
 *  to Open (`REOPEN_STATUS_NAME`), through changeStatus, and it reopens any
 *  work order sitting in a Cancel… status — stamped by Cancel or moved there
 *  some other way (the status menu, a rejected acceptance, an approved
 *  request) — so no cancelled job is left without a way back. Since
 *  2026-11-17 (Elise) a work order in Done is reopened the same
 *  way (`REOPEN_DONE_STATUS_NAMES`), and the move skips the portal's step
 *  order (source 'reopen'), which never leads back to Open. */
export async function reopenWo(taskId: string, reason: string | null, actor: ActingPrincipal): Promise<WoRecord> {
  // Elise, 2026-11-17: by role, not the lifecycle grant (OP Admin has none).
  if (!mayReopenWorkOrder(actor.role, actor.isSuperAdmin)) throw forbidden(REOPEN_FORBIDDEN_SENTENCE);
  const t = await loadTask(taskId);
  // 2026-12-24 (Elise): a completed job is reopened in ClickUp, never here.
  if (isCompletedLockStatus(t.status_name)) {
    throw conflict(`This work order is ${t.status_name}. Reopen it in ClickUp and OBI follows.`, { code: STATUS_LOCKED_CODE });
  }
  const inCancelStatus = isReopenableStatusName(t.status_name);
  if (!t.cancelled_at && !inCancelStatus) throw conflict('This work order is not cancelled or done');
  const why = clean(reason);
  if (!why) throw badRequest('Say why it is reopened', { field: 'reason' });

  await withTransaction(async (tx) => {
    // Conditional on the state it was read in: two clicks at once reopen once.
    const won = await tx.query(
      `UPDATE task SET cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL, cancelled_from_status_id = NULL
        WHERE id = $1 AND (cancelled_at IS NOT NULL OR status_id = $2::uuid) RETURNING id`,
      [taskId, t.status_id],
    );
    if (!won.rows[0]) throw conflict('This work order is not cancelled or done');
    await logTaskChanges(tx, actor.id, taskId, [
      ...(t.cancelled_at ? [{ field: 'Cancelled', before: t.cancel_reason, after: null }] : []),
      { field: 'Reopened', before: null, after: why },
    ]);
  });

  let status_move: VisitStatusMove | null = null;
  // Only while it still sits in a Cancel… or Done status: a work order somebody moved
  // on by hand since is left where they put it.
  if (inCancelStatus) {
    const st = await query<{ id: string; name: string }>(
      `SELECT id::text AS id, name FROM status WHERE lower(btrim(name)) = lower($1) ORDER BY position LIMIT 1`,
      [REOPEN_STATUS_NAME],
    );
    status_move = st.rows[0]
      ? await moveStatus(taskId, st.rows[0].id, st.rows[0].name, actor, 'reopen')
      : { status: REOPEN_STATUS_NAME, moved: false, reason: `There is no ${REOPEN_STATUS_NAME} status in the workflow — set the status by hand` };
  }
  return { ...(await getWoRecord(taskId, actor)), status_move };
}

export async function completeWoService(taskId: string, input: WoCompleteInput, actor: ActingPrincipal): Promise<WoRecord> {
  requireLifecycle(actor);
  const t = await loadTask(taskId);
  if (t.cancelled_at) throw conflict('A cancelled work order cannot be completed');
  const codes = await loadCodes();
  const fault = clean(input.fault_code);
  const action = clean(input.action_code);
  if (fault && !codes.fault.some((c) => c.code === fault)) throw badRequest('That is not a fault code', { field: 'fault_code' });
  if (action && !codes.action.some((c) => c.code === action)) throw badRequest('That is not an action code', { field: 'action_code' });
  const note = clean(input.note);
  if (!note && !fault && !action) throw badRequest('Say what was found or what was done');
  await query(
    `UPDATE task SET completion_note = $2, fault_code = $3, action_code = $4, temporary_fix = $5,
            service_completed_at = COALESCE(service_completed_at, now()), service_completed_by = $6
      WHERE id = $1`,
    [taskId, note, fault, action, input.temporary_fix ?? null, actor.id],
  );
  await logChange(
    taskId,
    actor,
    'Service completed',
    t.service_completed_at ? { note: t.completion_note, fault_code: t.fault_code, action_code: t.action_code, temporary_fix: t.temporary_fix } : null,
    { note, fault_code: fault, action_code: action, temporary_fix: input.temporary_fix ?? null },
  );
  return getWoRecord(taskId, actor);
}

export async function clearWoCompletion(taskId: string, actor: ActingPrincipal): Promise<WoRecord> {
  requireLifecycle(actor);
  const t = await loadTask(taskId);
  if (!t.service_completed_at) throw conflict('The service is not marked complete');
  await query(`UPDATE task SET completion_note = NULL, fault_code = NULL, action_code = NULL, temporary_fix = NULL, service_completed_at = NULL, service_completed_by = NULL WHERE id = $1`, [taskId]);
  await logChange(taskId, actor, 'Service completed', { note: t.completion_note, fault_code: t.fault_code, action_code: t.action_code }, null);
  return getWoRecord(taskId, actor);
}

// ── Checklist ────────────────────────────────────────────────────────────────

export async function addChecklistItems(taskId: string, titles: string[], actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  const list = titles.map((s) => s.trim()).filter(Boolean).slice(0, 50);
  if (list.length === 0) throw badRequest('Name the step', { field: 'title' });
  const base = await query<{ n: number }>(`SELECT COALESCE(max(position), -1)::int + 1 AS n FROM wo_checklist_item WHERE task_id = $1`, [taskId]);
  let pos = base.rows[0]?.n ?? 0;
  for (const title of list) {
    await query(`INSERT INTO wo_checklist_item (task_id, title, position, created_by) VALUES ($1, $2, $3, $4)`, [taskId, title.slice(0, 300), pos++, actor.id]);
  }
  await logChange(taskId, actor, 'Checklist', null, list.length === 1 ? `added “${list[0]}”` : `added ${list.length} steps`);
  return getWoRecord(taskId, actor);
}

export async function updateChecklistItem(taskId: string, itemId: string, patch: { done?: boolean; title?: string; note?: string | null }, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  if (!UUID_RE.test(itemId)) throw notFound('That step does not exist');
  const cur = await query<{ title: string; done: boolean }>(`SELECT title, done FROM wo_checklist_item WHERE id = $1 AND task_id = $2`, [itemId, taskId]);
  if (!cur.rows[0]) throw notFound('That step does not exist');
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (sql: string, v?: unknown) => {
    if (v !== undefined) vals.push(v);
    sets.push(v !== undefined ? sql.replace('?', `$${vals.length}`) : sql);
  };
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) throw badRequest('Name the step', { field: 'title' });
    set('title = ?', title.slice(0, 300));
  }
  if (patch.note !== undefined) set('note = ?', clean(patch.note));
  if (patch.done !== undefined && patch.done !== cur.rows[0].done) {
    set('done = ?', patch.done);
    if (patch.done) {
      set('done_by = ?', actor.id);
      set('done_at = now()');
    } else {
      set('done_by = NULL');
      set('done_at = NULL');
    }
  }
  if (sets.length > 0) {
    vals.push(itemId);
    await query(`UPDATE wo_checklist_item SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    if (patch.done !== undefined && patch.done !== cur.rows[0].done) {
      await logChange(taskId, actor, 'Checklist', null, `${patch.done ? 'ticked' : 'unticked'} “${cur.rows[0].title}”`);
    }
  }
  return getWoRecord(taskId, actor);
}

export async function removeChecklistItem(taskId: string, itemId: string, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  if (!UUID_RE.test(itemId)) throw notFound('That step does not exist');
  const res = await query<{ title: string }>(`DELETE FROM wo_checklist_item WHERE id = $1 AND task_id = $2 RETURNING title`, [itemId, taskId]);
  if (!res.rows[0]) throw notFound('That step does not exist');
  await logChange(taskId, actor, 'Checklist', `“${res.rows[0].title}”`, null);
  return getWoRecord(taskId, actor);
}

// ── Tags ─────────────────────────────────────────────────────────────────────

export async function addWoTag(taskId: string, input: { tag: string; reason?: string | null }, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  const tag = input.tag.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!tag) throw badRequest('Name the tag', { field: 'tag' });
  const dup = await query<{ id: string }>(`SELECT id FROM wo_tag WHERE task_id = $1 AND lower(tag) = lower($2)`, [taskId, tag]);
  if (dup.rows[0]) throw conflict(`This work order already carries the tag ${tag}`);
  // The spelling already in use wins, so "Recall" and "recall" stay one tag.
  const known = await query<{ tag: string }>(`SELECT tag FROM wo_tag WHERE lower(tag) = lower($1) ORDER BY created_at LIMIT 1`, [tag]);
  const name = known.rows[0]?.tag ?? tag;
  await query(`INSERT INTO wo_tag (task_id, tag, reason, created_by) VALUES ($1, $2, $3, $4)`, [taskId, name, clean(input.reason), actor.id]);
  await logChange(taskId, actor, 'Tag', null, clean(input.reason) ? `${name} — ${clean(input.reason)}` : name);
  return getWoRecord(taskId, actor);
}

export async function removeWoTag(taskId: string, tagId: string, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  if (!UUID_RE.test(tagId)) throw notFound('That tag is not on this work order');
  const res = await query<{ tag: string }>(`DELETE FROM wo_tag WHERE id = $1 AND task_id = $2 RETURNING tag`, [tagId, taskId]);
  if (!res.rows[0]) throw notFound('That tag is not on this work order');
  await logChange(taskId, actor, 'Tag', res.rows[0].tag, null);
  return getWoRecord(taskId, actor);
}

// ── A manual NTE increase ────────────────────────────────────────────────────

async function nteDeciderIds(): Promise<string[]> {
  const res = await query<{ id: string }>(
    `SELECT p.id::text AS id FROM principal p LEFT JOIN role r ON r.code = p.role
      WHERE p.kind = 'human' AND p.status <> 'disabled'
        AND (p.is_super_admin
             OR (r.permissions -> $1 ->> 'approve') = 'true'
             OR (NOT (r.permissions ? $1) AND (r.permissions -> 'approvals' ->> 'approve') = 'true'))`,
    [NTE_APPROVAL_KEY],
  );
  return res.rows.map((r) => r.id);
}

export async function requestNteIncrease(taskId: string, input: { requested_nte: number; estimated_cost?: number; reason: string }, actor: ActingPrincipal): Promise<WoRecord> {
  requireEdit(actor);
  const t = await loadTask(taskId);
  // 2026-11-16: an NTE that follows Ecotrak is raised on Ecotrak, not here.
  await refuseIfNteSynced(taskId);
  const amount = Number(input.requested_nte);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('Give the NTE you are asking for', { field: 'requested_nte' });
  const current = num(t.nte) ?? num(t.fields?.[NTE_KEY]);
  if (current !== null && amount <= current) throw badRequest(`That is not an increase — the NTE is already ${current.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`, { field: 'requested_nte' });
  const reason = clean(input.reason);
  if (!reason) throw badRequest('Say why more is needed', { field: 'reason' });
  // Elise, 2026-11-25: always ask what the work is estimated to cost.
  const estimate = Number(input.estimated_cost);
  if (input.estimated_cost === undefined || !Number.isFinite(estimate) || estimate <= 0) throw badRequest(NTE_INCREASE_ESTIMATE_MESSAGE, { field: 'estimated_cost' });
  // Elise, 2026-11-19: only while a visit is checked in (on site, not checked out).
  const onSite = await query<{ id: string }>(
    `SELECT id::text AS id FROM wo_visit WHERE task_id = $1 AND checked_in_at IS NOT NULL AND checked_out_at IS NULL LIMIT 1`,
    [taskId],
  );
  if (!onSite.rows[0]) throw conflict(NTE_INCREASE_CHECK_IN_MESSAGE, { code: NTE_INCREASE_CHECK_IN_CODE });
  const open = await query<{ id: string }>(`SELECT id FROM wo_nte_request WHERE task_id = $1 AND status = 'open'`, [taskId]);
  if (open.rows[0]) throw conflict('An NTE increase is already waiting for a decision on this work order');
  await query(`INSERT INTO wo_nte_request (task_id, current_nte, requested_nte, estimated_cost, reason, requested_by) VALUES ($1, $2, $3, $4, $5, $6)`, [taskId, current, amount, estimate, reason, actor.id]);
  await logChange(taskId, actor, 'NTE increase requested', current, { requested: amount, estimated_cost: estimate, reason });
  // 2026-12-29 · and whoever decides it because they are assigned to the job.
  const assigned = (await assignedApproversOf(taskId, 'nte')).map((p) => p.id);
  await notify([...new Set([...(await nteDeciderIds()), ...assigned])], {
    kind: 'nte_increase',
    title: `${actor.name} asks to raise the NTE on ${t.wo_number} to $${amount.toLocaleString('en-US')}`,
    body: `Estimated cost $${estimate.toLocaleString('en-US')} · ${reason}`,
    // UAT #6: open where it is decided, not the work order's Finances.
    link: nteRequestsLink(t.wo_number),
    taskId,
    actorId: actor.id,
  });
  // Elise, 2026-12-20 · and to the Teams groups that take NTE increases, from
  // this person's account (never throws; the decision posts nothing).
  await (await import('./teams.js')).postNteIncreaseToTeams(taskId, actor);
  return getWoRecord(taskId, actor);
}

/** M25 (UAT Wave D): the "NTE increase requests" lane of Approvals — every
    OPEN manual request (0064), across the work orders the viewer may see
    (woScopeSql), oldest first. Gated like the decision: `approvals/nte` view;
    deciding still goes through decideNteIncrease on the work order. */
export async function listOpenNteRequests(actor: ActingPrincipal): Promise<NteRequestRow[]> {
  const ownOnly = assignedSections(actor).includes('nte') && !can(actor, NTE_APPROVAL_KEY, 'view');
  if (!ownOnly) requirePerm(actor, NTE_APPROVAL_KEY, 'view', 'You cannot see NTE increase requests');
  const p = new Params();
  const scope = woScopeSql(actor, p);
  const res = await query<{
    id: string; task_id: string; wo_number: string; ext_name: string | null; client: string | null; trade: string | null;
    current_nte: string | null; requested_nte: string; estimated_cost: string | null; reason: string;
    requested_by: string | null; requested_by_name: string | null; created_at: string;
  }>(
    `SELECT r.id::text AS id, t.id::text AS task_id, t.wo_number, t.ext_name, t.client, t.trade,
            r.current_nte::text AS current_nte, r.requested_nte::text AS requested_nte, r.estimated_cost::text AS estimated_cost, r.reason,
            r.requested_by::text AS requested_by, pr.display_name AS requested_by_name,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM wo_nte_request r
       JOIN task t ON t.id = r.task_id AND t.deleted_at IS NULL
       LEFT JOIN principal pr ON pr.id = r.requested_by
      WHERE r.status = 'open' ${scope ? `AND ${scope}` : ''}
      ORDER BY r.created_at ASC
      LIMIT 500`,
    p.values,
  );
  const canDecide = allowFor(actor)('approvals/nte', 'approve');
  const items = res.rows.map((r) => ({
    id: r.id,
    task_id: r.task_id,
    wo_number: r.wo_number,
    ext_name: r.ext_name,
    client: r.client,
    trade: r.trade,
    current_nte: r.current_nte === null ? null : Number(r.current_nte),
    requested_nte: Number(r.requested_nte),
    estimated_cost: r.estimated_cost === null ? null : Number(r.estimated_cost),
    reason: r.reason,
    requested_by: r.requested_by ? { id: r.requested_by, name: r.requested_by_name ?? 'Unknown' } : null,
    created_at: r.created_at,
    can_decide: canDecide,
  }));
  // 2026-12-29 · or because they are assigned to the work order.
  await markAssigned(actor, 'nte', items, (i) => ({ taskId: i.task_id, makerId: i.requested_by?.id ?? null }));
  return ownOnly ? items.filter((i) => i.can_decide) : items;
}

export interface NteRequestRow {
  id: string;
  task_id: string;
  wo_number: string;
  ext_name: string | null;
  client: string | null;
  trade: string | null;
  current_nte: number | null;
  requested_nte: number;
  estimated_cost: number | null;
  reason: string;
  requested_by: { id: string; name: string } | null;
  created_at: string;
  can_decide: boolean;
}

async function refuseIfNteSynced(taskId: string): Promise<void> {
  const { isNteSynced } = await import('./nteSync.js');
  if (await isNteSynced(taskId)) throw new ApiError('CONFLICT', NTE_SYNCED_MESSAGE, { code: NTE_SYNCED_CODE });
}

export async function decideNteIncrease(taskId: string, requestId: string, decision: 'approve' | 'reject' | 'withdraw', note: string | null, actor: ActingPrincipal): Promise<WoRecord> {
  if (!UUID_RE.test(requestId)) throw notFound('That request does not exist');
  const t = await loadTask(taskId);
  const cur = await query<{ status: string; requested_nte: string; requested_by: string | null }>(
    `SELECT status, requested_nte, requested_by::text AS requested_by FROM wo_nte_request WHERE id = $1 AND task_id = $2`,
    [requestId, taskId],
  );
  const r = cur.rows[0];
  if (!r) throw notFound('That request does not exist');
  if (r.status !== 'open') throw conflict('That request has already been decided');
  const text = clean(note);
  if (decision === 'withdraw') {
    if (r.requested_by !== actor.id) throw forbidden('Only the person who asked can withdraw the request');
  } else {
    actor = await approverOnJob(actor, taskId, 'nte', r.requested_by);
    requirePerm(actor, NTE_APPROVAL_KEY, 'approve', 'Deciding an NTE increase is a manager’s job');
    if (decision === 'reject' && !text) throw badRequest('Say why it is rejected', { field: 'note' });
  }
  const amount = Number(r.requested_nte);
  if (decision === 'approve') {
    // 2026-11-16: refused before anything is stamped, so the request stays
    // open (reject or withdraw it; the NTE is raised on Ecotrak).
    await refuseIfNteSynced(taskId);
    // The new NTE goes in through the ordinary field path: audited, mirrored
    // to task.nte, and the rules that watch cost against NTE run on it.
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(taskId, { [`fields.${NTE_KEY}`]: amount }, actor.id);
  }
  const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'withdrawn';
  await query(`UPDATE wo_nte_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`, [requestId, status, actor.id, text]);
  await logChange(taskId, actor, `NTE increase ${status}`, null, { requested: amount, note: text });
  if (decision !== 'withdraw') {
    await notify([r.requested_by], {
      kind: 'nte_increase_decided',
      title: `${actor.name} ${status} the NTE increase on ${t.wo_number}`,
      body: text,
      link: `/work-orders/${encodeURIComponent(t.wo_number)}`,
      actorId: actor.id,
    });
  }
  return getWoRecord(taskId, actor);
}

/**
 * 2026-11-16 (Elise) · the client's approval of a quote sets the NTE
 * (quotes.ts `setNteFromApproval`); any manual NTE increase request still
 * open on the work order is then settled by it, so the two never pull against
 * each other. A request the new NTE covers reads approved, one it does not
 * reads withdrawn; either way the note says the client's approval decided it,
 * and the requester is told. Never throws: the approval already stands.
 */
export async function settleNteRequestsFromApproval(taskId: string, newNte: number, actor: ActingPrincipal): Promise<void> {
  try {
    const t = await loadTask(taskId);
    const note = `Settled by the client’s approval of the quote — the NTE is now $${newNte.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const res = await query<{ id: string; requested_nte: string; requested_by: string | null; status: string }>(
      `UPDATE wo_nte_request
          SET status = CASE WHEN requested_nte <= $2 THEN 'approved' ELSE 'withdrawn' END,
              decided_by = $3, decided_at = now(), decision_note = $4
        WHERE task_id = $1 AND status = 'open'
        RETURNING id::text AS id, requested_nte::text AS requested_nte, requested_by::text AS requested_by, status`,
      [taskId, newNte, actor.id, note],
    );
    for (const r of res.rows) {
      await logChange(taskId, actor, `NTE increase ${r.status}`, null, { requested: Number(r.requested_nte), note, via: 'quote' });
      await notify([r.requested_by], {
        kind: 'nte_increase_decided',
        title: `The NTE increase on ${t.wo_number} was settled by the client’s approval`,
        body: note,
        link: `/work-orders/${encodeURIComponent(t.wo_number)}?tab=quotes`,
        actorId: actor.id,
      });
    }
  } catch (err) {
    console.error('[woRecord] could not settle NTE increase requests', {
      task_id: taskId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

// ═══ A visit's location, against the geofence ════════════════════════════════

export async function locateVisit(taskId: string, visitId: string, at: { lat: number; lng: number } | null, actor: ActingPrincipal): Promise<WoRecord> {
  requirePerm(actor, 'work_orders/fields/cico', 'edit', 'You cannot edit visits');
  if (!UUID_RE.test(visitId)) throw notFound('That visit does not exist');
  const v = await query<{ seq: number }>(`SELECT seq FROM wo_visit WHERE id = $1 AND task_id = $2`, [visitId, taskId]);
  if (!v.rows[0]) throw notFound('That visit does not exist');
  const { assertVisitNotLocked } = await import('./visits.js');
  await assertVisitNotLocked(visitId, actor);
  if (!at) {
    await query(`UPDATE wo_visit SET check_in_lat = NULL, check_in_lng = NULL, geofence_ft = NULL, geofence_limit_ft = NULL, geofence_result = NULL, located_by = NULL, located_at = NULL WHERE id = $1`, [visitId]);
    await logChange(taskId, actor, `Visit ${v.rows[0].seq} location`, 'recorded', null);
    return getWoRecord(taskId, actor);
  }
  if (!Number.isFinite(at.lat) || !Number.isFinite(at.lng) || Math.abs(at.lat) > 90 || Math.abs(at.lng) > 180) throw badRequest('Those are not coordinates');
  const s = await query<{ lat: number | null; lng: number | null; boundary_radius_ft: number | null }>(
    `SELECT s.lat, s.lng, s.boundary_radius_ft FROM task t JOIN site s ON s.id = t.site_id WHERE t.id = $1`,
    [taskId],
  );
  const check = geofenceCheck(at, s.rows[0] ?? null);
  await query(
    `UPDATE wo_visit SET check_in_lat = $2, check_in_lng = $3, geofence_ft = $4, geofence_limit_ft = $5, geofence_result = $6, located_by = $7, located_at = now() WHERE id = $1`,
    [visitId, at.lat, at.lng, check.feet, check.limit, check.result, actor.id],
  );
  await logChange(taskId, actor, `Visit ${v.rows[0].seq} location`, null, { result: check.result, feet: check.feet, limit: check.limit });
  return getWoRecord(taskId, actor);
}

// ═══ Site events ═════════════════════════════════════════════════════════════

type SiteEventRow = {
  id: string;
  s_id: string;
  s_name: string | null;
  s_client: string | null;
  s_city: string | null;
  s_state: string | null;
  kind: SiteEventKind;
  title: string;
  detail: string | null;
  starts_on: string;
  ends_on: string | null;
  c_id: string | null;
  c_name: string | null;
  c_kind: 'human' | 'service' | null;
  created_at: Date;
};

const SITE_EVENT_SELECT = `
  SELECT e.id::text AS id, s.id::text AS s_id, COALESCE(s.name, s.client) AS s_name, s.client AS s_client, s.city AS s_city, s.state AS s_state,
         e.kind, e.title, e.detail, to_char(e.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(e.ends_on, 'YYYY-MM-DD') AS ends_on,
         p.id::text AS c_id, p.display_name AS c_name, p.kind AS c_kind, e.created_at
    FROM site_event e
    JOIN site s ON s.id = e.site_id AND s.deleted_at IS NULL
    LEFT JOIN principal p ON p.id = e.created_by`;

function mapSiteEvent(r: SiteEventRow, day: string): SiteEvent {
  return {
    id: r.id,
    site: { id: r.s_id, name: r.s_name ?? 'Site', client: r.s_client, city: r.s_city, state: r.s_state },
    kind: r.kind,
    title: r.title,
    detail: r.detail,
    starts_on: r.starts_on,
    ends_on: r.ends_on,
    phase: siteEventPhase(r.starts_on, r.ends_on, day),
    created_by: r.c_id ? { id: r.c_id, name: r.c_name ?? 'Unknown', kind: r.c_kind ?? 'human' } : null,
    created_at: r.created_at.toISOString(),
  };
}

/** Events for one site (everything), or across the sites the viewer may see
 *  (running and upcoming, plus what ended in the last 30 days). */
export async function listSiteEvents(q: { site?: string }, actor: ActingPrincipal): Promise<SiteEvent[]> {
  requirePerm(actor, 'sites', 'view', 'You cannot open Sites');
  const { assertSiteAccess, siteAccessSql } = await import('./portfolio.js');
  const day = today();
  const p = new Params();
  const where: string[] = [];
  if (q.site) {
    if (!UUID_RE.test(q.site)) throw notFound('Site not found');
    await assertSiteAccess(actor, q.site);
    where.push(`e.site_id = ${p.add(q.site)}`);
  } else {
    where.push(`(e.ends_on IS NULL OR e.ends_on >= ${p.add(day)}::date - 30)`);
    const acc = siteAccessSql(actor, p, 'e.site_id');
    if (acc) where.push(acc);
  }
  const res = await query<SiteEventRow>(`${SITE_EVENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.starts_on DESC, e.created_at DESC LIMIT 500`, p.values);
  return res.rows.map((r) => mapSiteEvent(r, day));
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EVENT_KINDS = ['closure', 'restricted_access', 'remodel', 'incident', 'inspection', 'weather', 'notice'];

export async function saveSiteEvent(siteId: string, eventId: string | null, input: { kind?: string; title?: string; detail?: string | null; starts_on?: string; ends_on?: string | null }, actor: ActingPrincipal): Promise<SiteEvent[]> {
  requirePerm(actor, 'sites', 'edit', 'You cannot edit sites');
  if (!UUID_RE.test(siteId)) throw notFound('Site not found');
  const { assertSiteAccess } = await import('./portfolio.js');
  await assertSiteAccess(actor, siteId);
  const site = await query<{ name: string | null }>(`SELECT COALESCE(name, client) AS name FROM site WHERE id = $1 AND deleted_at IS NULL`, [siteId]);
  if (!site.rows[0]) throw notFound('Site not found');
  if (input.kind !== undefined && !EVENT_KINDS.includes(input.kind)) throw badRequest('That is not a kind of event', { field: 'kind' });
  for (const k of ['starts_on', 'ends_on'] as const) {
    const v = input[k];
    if (v && !DAY_RE.test(v)) throw badRequest('That is not a date', { field: k });
  }
  const { logAdminEvent } = await import('./adminAudit.js');
  if (!eventId) {
    const title = clean(input.title);
    if (!title) throw badRequest('Say what is happening', { field: 'title' });
    const starts = input.starts_on ?? today();
    if (input.ends_on && input.ends_on < starts) throw badRequest('It cannot end before it starts', { field: 'ends_on' });
    await query(`INSERT INTO site_event (site_id, kind, title, detail, starts_on, ends_on, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [siteId, input.kind ?? 'notice', title.slice(0, 200), clean(input.detail), starts, input.ends_on ?? null, actor.id]);
    await logAdminEvent({ actorId: actor.id, entity: 'site', entityId: siteId, action: 'site_event_added', after: { name: site.rows[0].name ?? 'Site', event: title, kind: input.kind ?? 'notice', starts_on: starts, ends_on: input.ends_on ?? null } });
  } else {
    if (!UUID_RE.test(eventId)) throw notFound('That event does not exist');
    const cur = await query<{ title: string; starts_on: string; ends_on: string | null }>(
      `SELECT title, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on FROM site_event WHERE id = $1 AND site_id = $2`,
      [eventId, siteId],
    );
    if (!cur.rows[0]) throw notFound('That event does not exist');
    const starts = input.starts_on ?? cur.rows[0].starts_on;
    const ends = input.ends_on !== undefined ? input.ends_on : cur.rows[0].ends_on;
    if (ends && ends < starts) throw badRequest('It cannot end before it starts', { field: 'ends_on' });
    const title = input.title !== undefined ? clean(input.title) : cur.rows[0].title;
    if (!title) throw badRequest('Say what is happening', { field: 'title' });
    await query(
      `UPDATE site_event SET kind = COALESCE($3, kind), title = $4, detail = CASE WHEN $5::boolean THEN $6 ELSE detail END, starts_on = $7, ends_on = $8 WHERE id = $1 AND site_id = $2`,
      [eventId, siteId, input.kind ?? null, title.slice(0, 200), input.detail !== undefined, clean(input.detail), starts, ends],
    );
    await logAdminEvent({ actorId: actor.id, entity: 'site', entityId: siteId, action: 'site_event_updated', before: { name: site.rows[0].name ?? 'Site', event: cur.rows[0].title, ends_on: cur.rows[0].ends_on }, after: { name: site.rows[0].name ?? 'Site', event: title, ends_on: ends } });
  }
  return listSiteEvents({ site: siteId }, actor);
}

export async function removeSiteEvent(siteId: string, eventId: string, actor: ActingPrincipal): Promise<SiteEvent[]> {
  requirePerm(actor, 'sites', 'edit', 'You cannot edit sites');
  if (!UUID_RE.test(siteId) || !UUID_RE.test(eventId)) throw notFound('That event does not exist');
  const { assertSiteAccess } = await import('./portfolio.js');
  await assertSiteAccess(actor, siteId);
  const res = await query<{ title: string }>(`DELETE FROM site_event WHERE id = $1 AND site_id = $2 RETURNING title`, [eventId, siteId]);
  if (!res.rows[0]) throw notFound('That event does not exist');
  const { logAdminEvent } = await import('./adminAudit.js');
  await logAdminEvent({ actorId: actor.id, entity: 'site', entityId: siteId, action: 'site_event_removed', before: { name: 'Site', event: res.rows[0].title } });
  return listSiteEvents({ site: siteId }, actor);
}

// ═══ The space viewer ════════════════════════════════════════════════════════

export async function spaceViewer(siteId: string, actor: ActingPrincipal): Promise<import('@theone/shared').SpaceViewerResponse> {
  requirePerm(actor, 'sites', 'view', 'You cannot open Sites');
  if (!UUID_RE.test(siteId)) throw notFound('Site not found');
  const { assertSiteAccess } = await import('./portfolio.js');
  await assertSiteAccess(actor, siteId);
  const site = await query<{ name: string | null }>(`SELECT COALESCE(name, client) AS name FROM site WHERE id = $1 AND deleted_at IS NULL`, [siteId]);
  if (!site.rows[0]) throw notFound('Site not found');
  const seeAssets = can(actor, 'assets', 'view');
  const p = new Params();
  const sid = p.add(siteId);
  const scope = woScopeSql(actor, p);
  const [locs, assets, wos] = await Promise.all([
    query<{ id: string; parent_id: string | null; kind: 'building' | 'floor' | 'space'; name: string; level: number | null; space_type: string | null; area_sqft: string | null; notes: string | null; position: number }>(
      `SELECT id::text AS id, parent_id::text AS parent_id, kind, name, level, space_type, area_sqft, notes, position FROM site_location WHERE site_id = $1 ORDER BY position, lower(name)`,
      [siteId],
    ),
    seeAssets
      ? query<{ id: string; name: string; asset_type: string | null; status: string; condition: string | null; location_id: string | null }>(
          `SELECT id::text AS id, name, asset_type, status, condition, location_id::text AS location_id FROM asset WHERE site_id = $1 AND deleted_at IS NULL ORDER BY lower(name)`,
          [siteId],
        )
      : Promise.resolve({ rows: [] }),
    query<{ wo_number: string; title: string; status: string; asset_id: string | null; asset: string | null; location_id: string | null }>(
      `SELECT t.wo_number, t.title, st.name AS status, x.id::text AS asset_id, x.name AS asset, x.location_id::text AS location_id
         FROM task t JOIN status st ON st.id = t.status_id LEFT JOIN asset x ON x.id = t.asset_id
        WHERE t.site_id = ${sid} AND t.deleted_at IS NULL AND t.status_group::text NOT IN ('done', 'closed') ${scope ? `AND ${scope}` : ''}
        ORDER BY t.created_at DESC LIMIT 500`,
      p.values,
    ),
  ]);
  const openOn = (assetId: string) => wos.rows.filter((w) => w.asset_id === assetId).length;
  const assetView = (a: (typeof assets.rows)[number]) => ({ id: a.id, name: a.name, asset_type: a.asset_type, status: a.status, condition: a.condition, open_work_orders: openOn(a.id) });
  return {
    site: { id: siteId, name: site.rows[0].name ?? 'Site' },
    spaces: locs.rows.map((l) => {
      const here = assets.rows.filter((a) => a.location_id === l.id);
      return {
        ...l,
        area_sqft: num(l.area_sqft),
        assets: here.length,
        asset_list: here.map(assetView),
        open_work_orders: wos.rows.filter((w) => w.location_id === l.id).map((w) => ({ wo_number: w.wo_number, title: w.title, status: w.status, asset: w.asset })),
      };
    }),
    unplaced: assets.rows.filter((a) => !a.location_id).map(assetView),
  };
}

// ═══ Admin › Settings: fault and action codes ════════════════════════════════

const SETTINGS_KEY = 'admin/settings';

export async function listWoCodes(actor: ActingPrincipal): Promise<{ fault: WoCode[]; action: WoCode[] }> {
  requirePerm(actor, SETTINGS_KEY, 'view', 'You cannot open Admin › Settings');
  return loadCodes();
}

export async function saveWoCode(id: string | null, input: { kind?: 'fault' | 'action'; code?: string; label?: string; is_active?: boolean }, actor: ActingPrincipal): Promise<{ fault: WoCode[]; action: WoCode[] }> {
  requirePerm(actor, SETTINGS_KEY, 'edit', 'You cannot edit Admin › Settings');
  const { logAdminEvent } = await import('./adminAudit.js');
  if (!id) {
    if (input.kind !== 'fault' && input.kind !== 'action') throw badRequest('Say whether it is a fault or an action code');
    const code = (input.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
    const label = clean(input.label);
    if (!code || !label) throw badRequest('Give the code and what it means');
    const dup = await query<{ id: string }>(`SELECT id FROM wo_code WHERE kind = $1 AND lower(code) = lower($2)`, [input.kind, code]);
    if (dup.rows[0]) throw conflict(`${code} is already a ${input.kind} code`);
    await query(`INSERT INTO wo_code (kind, code, label, position) VALUES ($1, $2, $3, (SELECT COALESCE(max(position), -1) + 1 FROM wo_code WHERE kind = $1))`, [input.kind, code, label.slice(0, 120)]);
    await logAdminEvent({ actorId: actor.id, entity: 'wo_code', entityId: `${input.kind}:${code}`, action: 'wo_code_added', after: { name: `${code} — ${label}`, kind: input.kind } });
  } else {
    if (!UUID_RE.test(id)) throw notFound('That code does not exist');
    const cur = await query<{ kind: string; code: string; label: string; is_active: boolean }>(`SELECT kind, code, label, is_active FROM wo_code WHERE id = $1`, [id]);
    if (!cur.rows[0]) throw notFound('That code does not exist');
    const label = input.label !== undefined ? clean(input.label) : cur.rows[0].label;
    if (!label) throw badRequest('Say what the code means');
    // The code itself never changes: work orders already carry it.
    await query(`UPDATE wo_code SET label = $2, is_active = $3 WHERE id = $1`, [id, label.slice(0, 120), input.is_active ?? cur.rows[0].is_active]);
    await logAdminEvent({ actorId: actor.id, entity: 'wo_code', entityId: `${cur.rows[0].kind}:${cur.rows[0].code}`, action: 'wo_code_updated', before: { name: `${cur.rows[0].code} — ${cur.rows[0].label}`, is_active: cur.rows[0].is_active }, after: { name: `${cur.rows[0].code} — ${label}`, is_active: input.is_active ?? cur.rows[0].is_active } });
  }
  return loadCodes();
}
