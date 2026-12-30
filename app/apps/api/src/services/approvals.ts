// Approval tasks (0026) — the manager's inbox.
//
// One `approval_task` row per thing that needs a yes or a no from somebody
// with authority. Rule 1.5.2 (cost over NTE) is the first source: the rules
// engine raises one through createApprovalTask when an 'approval_task' action
// fires (automations.ts). The row moves:
//
//   open ──approve──▶ approved
//     │──reject────▶ rejected    (note on the row AND an internal WO comment)
//     └──cancel────▶ cancelled   (the reason went away: cost back under NTE —
//                                 reconcileApprovalTasks, run on every write)
//
// Routing is by role (`assigned_role`, a role code) with an optional claim
// (`assigned_to`). The permission is what gates a decision — approvals:approve
// — the role is only whose inbox lane it shows in. One OPEN task per
// (work order, type): a repeat raise refreshes the numbers instead of
// stacking up.
//
// Every move writes an activity_log row on the work order, so the audit
// trail, the inbox and the Finances card can never disagree about whether an
// override was granted.

import { QUOTE_WAITING_SQL } from '../lib/quoteWaitingSql.js';
import { query, withTransaction } from '../db.js';
import type {
  AcceptanceDetail,
  AcceptanceSource,
  ActivityActor,
  ApprovalCounts,
  ApprovalListItem,
  ApprovalListResponse,
  ApprovalSectionKey,
  ApprovalTask,
  ApprovalTaskStatus,
  ApprovalTaskType,
  ApprovalTasksResponse,
  StatusChangeDetail,
} from '@theone/shared';
import {
  ACCEPTANCE_REJECT_STATUS_NAME,
  isCancelStatusName,
  ACCEPTANCE_SOURCE_LABEL,
  APPROVAL_TASK_LABEL,
  INCOMING_COLUMNS,
  INTAKE_REQUIRED_FIELDS,
  CLIENT_PORTAL_TYPE_KEY,
  intakeMissing,
  APPROVAL_TASK_TYPES,
  PURCHASING_PERM,
  STATUS_LOCKED_CODE,
  STATUS_PERM_KEY,
  checkInLockedText,
  isCompletedLockStatus,
  approvalSectionOf,
  approvalSectionPermKey,
  ECOTRAK_STATUS_KEY,
  checkEcotrakTransition,
  describeEcotrakRefusal,
  ecotrakTransitionRefused,
  OVER_QUOTE_DECIDER_CODE,
  OA_ROLE_CODE,
  OA_SEAT_KEY,
  SELF_APPROVAL_CODE,
  mayDecideOverQuote,
  selfApprovalMessage,
  selfApprovalVerdict,
  projectedCost,
  vendorMoneyOut,
  STATUS_REQUEST_HIDDEN_CODE,
  describeRequestHidden,
  STATUS_APPROVAL_NOTE_CODE,
  statusApprovalNeedsNote,
  checkOutStatusName,
  onSiteStatusNameForVisitType,
  visitRequestLabel,
  type SnoozeRequestDetail,
  type RateChangeRequestDetail,
  RATE_CHANGE_STALE_CODE,
  type VisitRequestDetail,
} from '@theone/shared';
import { VISIT_NOTE_REQUIRED_CODE, VISIT_NOTE_REQUIRED_TEXT } from '@theone/shared';
import { ApiError, badRequest, conflict, forbidden } from '../errors.js';
import { holdRequesterSql } from '../lib/holdRequester.js';
import type { ActingPrincipal } from './activity.js';
import { Params } from './woFields.js';
import { approverOnJob, approverSeatSql, assignedJobs, assignedSections } from './assignedApprovals.js';
import { approvalsJobSql, assignedToSql, entityOnlyScope, seesAllApprovals, woScopeSql } from './woScope.js';
import { assertDispatchers } from './dataRules.js';
import { allowFor, canViewField, requirePerm } from './permissions.js';
import { K_COST } from './money.js';
import { assertCheckOutGate, assertOnSiteMove, assertStatusGate } from './statusGates.js';
import { assertStatusOrder } from './statusOrder.js';
import { assertHandMove } from './completedLock.js';
import { assertReadyToAssign } from './intakeGate.js';

const ISO = (col: string) => `to_char((${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

// The rule-raised kinds, the one a person asks for (0025) and the one the
// system raises when it creates a work order (0036, rule 7.1.1).
const TYPES = new Set<string>([
  ...APPROVAL_TASK_TYPES.map((t) => t.code),
  'status_change',
  'wo_acceptance',
  // 0083 (D1b): raised by a payment or a vendor bill, never by a rule.
  'over_quote',
  'bill_over_owed',
  // Elise, 2026-10-22: a Pulse snooze asked for by someone who may not
  // snooze directly (obligations.requestSnooze); never by a rule.
  'snooze_request',
  // Elise, 2026-11-19: a rate asked for on a quote line (quoteRateChange.ts).
  'rate_change',
]);
const STATUSES: ApprovalTaskStatus[] = ['open', 'approved', 'rejected', 'cancelled'];

/** The bag key the Assignee seat writes (the same one woScope.ts filters on). */
const K_ASSIGNEE = 'Assignee';

export function isApprovalTaskType(v: unknown): v is ApprovalTaskType {
  return typeof v === 'string' && TYPES.has(v);
}

interface Row {
  id: string;
  type: ApprovalTaskType;
  task_id: string;
  title: string;
  detail: Record<string, unknown> | null;
  assigned_role: string | null;
  assigned_role_label: string | null;
  assigned_to_id: string | null;
  assigned_to_name: string | null;
  assigned_to_kind: 'human' | 'service' | null;
  status: ApprovalTaskStatus;
  source_automation_id: string | null;
  source_name: string | null;
  created_by_id: string | null;
  created_by_name: string | null;
  created_by_kind: 'human' | 'service' | null;
  created_at: string;
  updated_at: string;
  decided_by_id: string | null;
  decided_by_name: string | null;
  decided_by_kind: 'human' | 'service' | null;
  decided_at: string | null;
  decision_note: string | null;
  ab_id: string | null;
  ab_name: string | null;
  ab_kind: 'human' | 'service' | null;
  acknowledged_at: string | null;
  hb_id: string | null;
  hb_name: string | null;
  hb_kind: 'human' | 'service' | null;
  held_at: string | null;
  hold_note: string | null;
  wo_number: string;
  wo_title: string | null;
  client: string | null;
  billing_entity: string | null;
  trade: string | null;
  wo_due: string | null;
  wo_nte: number | string | null;
  wo_cost: string | null;
  wo_paid: number | string | null;
  wo_emergency: boolean | null;
  wo_escalated: boolean | null;
  wo_op_admin: string | null;
  /** Rule 11.1.1 (the intake gate): the bag's intake keys plus the three
      promoted columns, so the list can say what is still empty. */
  wo_description: string | null;
  wo_received: string | null;
  intake_fields: Record<string, unknown> | null;
  /** Rule 2.6.4: the work order's Ecotrak status, for the inbox's tag. */
  wo_ecotrak_status: string | null;
  wo_ext_name: string | null;
  requested_by_name: string | null;
  wo_dispatcher: string | null;
  /** 2026-12-22 · a check-in / check-out request: the visit as it stands. */
  vr_tech_name: string | null;
  vr_tech_phone: string | null;
  vr_method: string | null;
  vr_method_portal: string | null;
  vr_status: string | null;
  vr_checked_in_at: string | null;
  vr_checked_out_at: string | null;
}

/** The intake keys as one small object off the bag — the list never ships
    the whole ~100-key bag per row. Keys are literals from the shared
    vocabulary (none carries a quote). */
const INTAKE_FIELDS_SQL = `jsonb_build_object(${[
  ...INTAKE_REQUIRED_FIELDS.map((f) => f.key),
  // 2026-12-03 · the Incoming columns the gate does not ask for.
  ...INCOMING_COLUMNS.map((c) => c.field.slice('fields.'.length)).filter((k) => !INTAKE_REQUIRED_FIELDS.some((f) => f.key === k)),
  // The SLA is asked of Corrigo clients only (intakeFieldAsked).
  CLIENT_PORTAL_TYPE_KEY,
].map((k) => `'${k}', t.fields->'${k}'`).join(', ')})`;

const SELECT_SQL = `
  SELECT a.id::text            AS id,
         a.type, a.task_id::text AS task_id, a.title, a.detail,
         a.assigned_role,
         r.label                AS assigned_role_label,
         at.id::text AS assigned_to_id, at.display_name AS assigned_to_name, at.kind::text AS assigned_to_kind,
         a.status,
         a.source_automation_id::text AS source_automation_id,
         a.source_name,
         cb.id::text AS created_by_id, cb.display_name AS created_by_name, cb.kind::text AS created_by_kind,
         ${holdRequesterSql('a')} AS requested_by_name,
         ${ISO('a.created_at')} AS created_at,
         ${ISO('a.updated_at')} AS updated_at,
         db.id::text AS decided_by_id, db.display_name AS decided_by_name, db.kind::text AS decided_by_kind,
         ${ISO('a.decided_at')} AS decided_at,
         a.decision_note,
         ab.id::text AS ab_id, ab.display_name AS ab_name, ab.kind::text AS ab_kind,
         ${ISO('a.acknowledged_at')} AS acknowledged_at,
         hb.id::text AS hb_id, hb.display_name AS hb_name, hb.kind::text AS hb_kind,
         ${ISO('a.held_at')} AS held_at,
         a.hold_note,
         t.wo_number, t.ext_name AS wo_ext_name, t.title AS wo_title, t.client, t.billing_entity, t.trade,
         t.fields->>'Due Date'   AS wo_due,
         t.nte::float8           AS wo_nte,
         t.fields->>'34. Cost'   AS wo_cost,
         (SELECT COALESCE(sum(pp.amount), 0)::float8 FROM payment_request pp
           WHERE pp.task_id = t.id AND pp.status = 'paid' AND pp.deleted_at IS NULL)
         + (SELECT COALESCE(sum(vb.total), 0)::float8 FROM vendor_bill vb
           WHERE vb.task_id = t.id AND vb.status = 'paid') AS wo_paid,
         COALESCE(t.fields->'Emergency' = 'true'::jsonb, false) AS wo_emergency,
         COALESCE(t.fields->'Escalated' = 'true'::jsonb, false) AS wo_escalated,
         t.fields->>'OP Admin' AS wo_op_admin,
         COALESCE(NULLIF(t.fields->>'Assignee', ''), NULLIF(t.fields->>'Assignee Name TXT', '')) AS wo_dispatcher,
         t.description            AS wo_description,
         t.date_received::text    AS wo_received,
         ${INTAKE_FIELDS_SQL}     AS intake_fields,
         t.fields->>'${ECOTRAK_STATUS_KEY}' AS wo_ecotrak_status,
         vr.tech_name AS vr_tech_name, vr.tech_phone AS vr_tech_phone,
         vr.method AS vr_method, vr.method_portal AS vr_method_portal, vr.status::text AS vr_status,
         ${ISO('vr.checked_in_at')} AS vr_checked_in_at,
         ${ISO('vr.checked_out_at')} AS vr_checked_out_at
    FROM approval_task a
    JOIN task t            ON t.id = a.task_id
    LEFT JOIN wo_visit vr  ON a.type = 'status_change'
                          AND vr.task_id = a.task_id
                          AND vr.id::text = a.detail->'visit'->>'visit_id'
    LEFT JOIN role r       ON r.code = a.assigned_role
    LEFT JOIN principal at ON at.id = a.assigned_to
    LEFT JOIN principal cb ON cb.id = a.created_by
    LEFT JOIN principal db ON db.id = a.decided_by
    LEFT JOIN principal ab ON ab.id = a.acknowledged_by
    LEFT JOIN principal hb ON hb.id = a.held_by
`;

function actorOf(
  id: string | null,
  name: string | null,
  kind: 'human' | 'service' | null,
): ActivityActor | null {
  return id === null ? null : { id, display_name: name ?? '', kind: kind ?? 'human' };
}

function mapTask(r: Row): ApprovalTask {
  return {
    id: r.id,
    type: r.type,
    task_id: r.task_id,
    title: r.title,
    detail: r.detail ?? {},
    assigned_role: r.assigned_role,
    assigned_role_label: r.assigned_role_label,
    assigned_to: actorOf(r.assigned_to_id, r.assigned_to_name, r.assigned_to_kind),
    status: r.status,
    source:
      r.source_automation_id || r.source_name
        ? { automation_id: r.source_automation_id, name: r.source_name }
        : null,
    created_by: actorOf(r.created_by_id, r.created_by_name, r.created_by_kind),
    created_at: r.created_at,
    updated_at: r.updated_at,
    decided_by: actorOf(r.decided_by_id, r.decided_by_name, r.decided_by_kind),
    decided_at: r.decided_at,
    decision_note: r.decision_note,
    acknowledged_by: actorOf(r.ab_id, r.ab_name, r.ab_kind),
    acknowledged_at: r.acknowledged_at,
    // 0123: only an OPEN request is on hold; a decided one keeps the columns
    // as history but reads null here.
    hold:
      r.status === 'open' && r.held_at
        ? { by: actorOf(r.hb_id, r.hb_name, r.hb_kind), at: r.held_at, note: r.hold_note ?? null }
        : null,
  };
}

/** The Incoming columns' values; what the Ecotrak sync keeps only on the
    promoted columns is read from there. */
function intakeValues(r: Row): Record<string, unknown> {
  const promoted: Record<string, unknown> = {
    'fields.16. Client NTE 🔴': r.wo_nte,
    'fields.35. WO Description': r.wo_description,
    'fields.Client': r.client,
    'fields.Trade': r.trade,
    'fields.21. Comp': r.billing_entity,
  };
  return Object.fromEntries(
    INCOMING_COLUMNS.map((c) => [c.field, r.intake_fields?.[c.field.slice('fields.'.length)] ?? promoted[c.field] ?? null]),
  );
}

function mapListItem(r: Row): ApprovalListItem {
  return {
    ...mapTask(r),
    wo_ecotrak_status: r.wo_ecotrak_status,
    wo_ext_name: r.wo_ext_name,
    visit_now:
      r.type === 'status_change' && r.vr_status !== null
        ? {
            tech_name: r.vr_tech_name,
            tech_phone: r.vr_tech_phone,
            method: r.vr_method,
            method_portal: r.vr_method_portal,
            status: r.vr_status,
            checked_in_at: r.vr_checked_in_at,
            checked_out_at: r.vr_checked_out_at,
          }
        : null,
    requested_by_name: r.requested_by_name ?? null,
    wo_dispatcher:
      r.type === 'nte_override' && !r.requested_by_name && (r.source_automation_id || r.source_name)
        ? (r.wo_dispatcher ?? null)
        : null,
    wo_number: r.wo_number,
    wo_title: r.wo_title,
    client: r.client,
    billing_entity: r.billing_entity,
    trade: r.trade,
    wo_due: r.wo_due,
    wo_nte: num(r.wo_nte),
    wo_cost: num(r.wo_cost),
    wo_paid: num(r.wo_paid),
    wo_emergency: Boolean(r.wo_emergency),
    wo_escalated: Boolean(r.wo_escalated),
    wo_op_admin: r.wo_op_admin ?? null,
    // Rule 11.1.1: only an acceptance row asks; everything else reads [].
    intake_missing:
      r.type === 'wo_acceptance'
        ? intakeMissing({
            fields: r.intake_fields,
            date_received: r.wo_received,
            description: r.wo_description,
            nte: r.wo_nte,
            client: r.client,
          }).map((f) => f.label)
        : [],
    ...(r.type === 'wo_acceptance' ? { intake_values: intakeValues(r) } : {}),
  };
}

function money(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A bag/column value as a finite number ("$1,610" → 1610), else null. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const digits = String(v).replace(/[^0-9.-]/g, '');
  if (!/^-?\d*\.?\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Elise 2026-11-16 · an approval about a work order shows only to the people
 * ON it (an assigned seat) — plus their own requests, and every new work
 * order waiting for acceptance (Incoming: nobody is on those yet). After hours
 * on the Approvals page lifts it (`allWorkOrders`).
 */
function onTheJobSql(viewer: ActingPrincipal, p: Params): string {
  // 2026-11-17 · the person on call, with After hours on, sees them all.
  // 2026-12-01 · …and so does a By-entity person: the scope holds them to
  // their entity, inside which they see every approval.
  // 2026-12-08 · …and a super admin sees every approval.
  // 2026-12-14 · …and Approvals › Which work orders may widen it to every
  // work order or to some billing entities (`approvalsJobSql`).
  if (seesAllApprovals(viewer)) return '';
  const jobs = approvalsJobSql(viewer, p, 't') ?? 'TRUE';
  return `AND (a.type = 'wo_acceptance' OR a.created_by = ${p.add(viewer.id)} OR ${jobs})`;
}

/**
 * The inbox: every task across every live work order, open ones first, then
 * newest first. Deleted work orders keep their rows but leave the list.
 *
 * 0025: trimmed to the sections the viewer may see (approvals/<section>:view)
 * — except a person's OWN requests, which they always see, so a dispatcher
 * with no section grant still gets "My requests".
 */
export async function listApprovalTasks(
  viewer: ActingPrincipal,
  limit = 500,
  opts: { allWorkOrders?: boolean } = {},
): Promise<ApprovalListResponse> {
  // 0026: a scoped viewer sees the tasks on THEIR work orders — plus the
  // requests they raised themselves, which stay theirs even if the work order
  // was reassigned afterwards.
  const p = new Params();
  const scope = woScopeSql(viewer, p);
  // 2026-12-04 · By entity: only their entity, their own asks included.
  const limited = entityOnlyScope(viewer) !== null;
  const scopeSql = !scope ? '' : limited ? `AND ${scope}` : `AND (${scope} OR a.created_by = ${p.add(viewer.id)})`;
  const res = await query<Row>(
    `${SELECT_SQL}
      WHERE t.deleted_at IS NULL ${scopeSql} ${opts.allWorkOrders ? '' : onTheJobSql(viewer, p)}
      ORDER BY CASE a.status WHEN 'open' THEN 0 ELSE 1 END,
               a.created_at DESC, a.id DESC
      LIMIT ${p.add(limit)}`,
    p.values,
  );
  const allow = allowFor(viewer);
  // 2026-12-29 · the kinds they decide only on the work orders they are
  // assigned to: those rows show, whatever the section's View says.
  const own = assignedSections(viewer);
  const listed = res.rows.map(mapListItem);
  if (own.length > 0) {
    const jobs = await assignedJobs(viewer, listed.map((i) => i.task_id));
    for (const i of listed) {
      if (jobs.has(i.task_id) && i.created_by?.id !== viewer.id && (own as string[]).includes(approvalSectionOf(i.type))) i.can_decide = true;
    }
  }
  const items = listed
    .filter(
      (i) =>
        i.created_by?.id === viewer.id ||
        i.can_decide === true ||
        allow(approvalSectionPermKey(approvalSectionOf(i.type)), 'view'),
    );
  for (const i of items) {
    if (i.intake_values) {
      i.intake_values = Object.fromEntries(Object.entries(i.intake_values).filter(([k]) => canViewField(allow, k)));
    }
  }
  // 2026-11-19 · rows an OP Admin may decide on the work orders they hold.
  const { oaInterimTasks } = await import('./oaInterim.js');
  const oaTasks = await oaInterimTasks(
    viewer,
    items.filter((i) => i.type === 'status_change' && i.status === 'open').map((i) => i.task_id),
  );
  for (const i of items) if (i.type === 'status_change' && oaTasks.has(i.task_id)) i.can_decide = true;
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<ApprovalTaskStatus, number>;
  for (const i of items) counts[i.status] += 1;
  return { items, total: items.length, counts };
}

/** The tasks on one work order, newest first (the Finances card reads the
    latest NTE override from here). */
export async function listApprovalTasksForWorkOrder(taskId: string): Promise<ApprovalTasksResponse> {
  const res = await query<Row>(
    `${SELECT_SQL} WHERE a.task_id = $1 ORDER BY a.created_at DESC, a.id DESC`,
    [taskId],
  );
  const items = res.rows.map(mapTask);
  return { items, total: items.length };
}

async function getApprovalTask(id: string): Promise<ApprovalTask> {
  const res = await query<Row>(`${SELECT_SQL} WHERE a.id = $1`, [id]);
  if (res.rows.length === 0) throw new ApiError('NOT_FOUND', 'Approval task not found');
  return mapTask(res.rows[0]);
}

// ── Raising one ──────────────────────────────────────────────────────────────

/** Cost and NTE as the work order holds them right now. */
async function costAndNte(taskId: string): Promise<{ cost: number | null; nte: number | null } | null> {
  const res = await query<{ nte: number | string | null; cost: string | null }>(
    `SELECT t.nte, t.fields->>$2 AS cost
       FROM task t WHERE t.id = $1 AND t.deleted_at IS NULL LIMIT 1`,
    [taskId, K_COST],
  );
  const r = res.rows[0];
  if (!r) return null;
  return { cost: num(r.cost), nte: num(r.nte) };
}

/**
 * The from → to of a status-change request, checked against the work order
 * and the status table right now (0025). Refuses an unknown target and a
 * no-op (asking for the status the work order already has).
 */
async function statusChangeDetail(taskId: string, toStatusId: string | null): Promise<StatusChangeDetail> {
  if (!toStatusId) throw badRequest('Which status is being asked for?', { status_id: toStatusId });
  const cur = await query<{ status_id: string; status_name: string }>(
    `SELECT t.status_id::text AS status_id, s.name AS status_name
       FROM task t JOIN status s ON s.id = t.status_id
      WHERE t.id = $1 AND t.deleted_at IS NULL LIMIT 1`,
    [taskId],
  );
  if (!cur.rows[0]) throw new ApiError('NOT_FOUND', 'Work order not found');
  const to = await query<{ id: string; name: string }>(
    `SELECT id::text AS id, name FROM status WHERE id = $1 LIMIT 1`,
    [toStatusId],
  );
  if (!to.rows[0]) throw badRequest('Unknown status_id', { status_id: toStatusId });
  if (to.rows[0].id === cur.rows[0].status_id) {
    throw badRequest(`The work order is already in ${cur.rows[0].status_name}`, { status_id: toStatusId });
  }
  return {
    from_status_id: cur.rows[0].status_id,
    from_status_name: cur.rows[0].status_name,
    to_status_id: to.rows[0].id,
    to_status_name: to.rows[0].name,
  };
}

export interface RaiseInput {
  taskId: string;
  type: ApprovalTaskType;
  /** Role code whose inbox it lands in; null = any approver. */
  assignRole?: string | null;
  /** Who (or what) raised it — the automations service principal for a rule. */
  actorId: string;
  source?: { automationId: string | null; name: string | null } | null;
  /** For 'manager_review': what the rule saw change, for the title. */
  cause?: { field_label: string; value: string } | null;
  /** For 'status_change': the status asked for (rule 2.4.1). */
  toStatusId?: string | null;
  /** For 'status_change': the Scheduled Date it carries (2026-12-17). */
  scheduledDate?: string | null;
  /** For 'wo_acceptance': what created the work order (rule 7.1.1). */
  acceptanceSource?: AcceptanceSource | null;
  /** 0083 (D1b): a money hold names its own title and numbers — the
      projected cost it was raised for and `covers`, the figure an approval
      lets through (raiseMoneyHold). */
  preset?: { title: string; detail: Record<string, unknown> } | null;
}

/** The title and detail a type carries, from the work order's current numbers. */
async function describe(
  input: RaiseInput,
): Promise<{ title: string; detail: Record<string, unknown> }> {
  if (input.preset) return { title: input.preset.title, detail: { ...input.preset.detail } };
  if (input.type === 'status_change') {
    const d = await statusChangeDetail(input.taskId, input.toStatusId ?? null);
    if (input.scheduledDate) d.scheduled_date = input.scheduledDate;
    return { title: `Status change requested: ${d.from_status_name} → ${d.to_status_name}`, detail: { ...d } };
  }
  if (input.type === 'wo_acceptance') {
    const source: AcceptanceSource = input.acceptanceSource ?? 'manual';
    const d: AcceptanceDetail = { source };
    return {
      title: `New work order from ${ACCEPTANCE_SOURCE_LABEL[source]} — accept and assign, or reject`,
      detail: { ...d },
    };
  }
  if (input.type === 'nte_override') {
    const m = await costAndNte(input.taskId);
    const cost = m?.cost ?? null;
    const nte = m?.nte ?? null;
    const overBy = cost !== null && nte !== null ? Math.round((cost - nte) * 100) / 100 : null;
    const title =
      cost !== null && nte !== null
        ? `Cost ${money(cost)} is over the client NTE ${money(nte)} by ${money(Math.max(overBy ?? 0, 0))}`
        : 'Cost is over the client NTE';
    return { title, detail: { cost, nte, over_by: overBy } };
  }
  const rule = input.source?.name ?? null;
  const title = rule ? `Manager review requested by “${rule}”` : 'Manager review requested';
  return {
    title,
    detail: {
      rule,
      ...(input.cause ? { changed_field: input.cause.field_label, new_value: input.cause.value } : {}),
    },
  };
}

/** The refreshed title and detail of an NTE hold that names a payment still
    waiting; null = it names none, so the rule's own words stand. */
async function refreshPaymentHold(
  taskId: string,
  held: Record<string, unknown> | null,
  fresh: Record<string, unknown>,
): Promise<{ title: string; detail: Record<string, unknown> } | null> {
  if (typeof held?.payment_request_id !== 'string' || !(await holdSubjectLive(held))) return null;
  const { cost, nte } = fresh;
  if (typeof cost !== 'number' || typeof nte !== 'number') return null;
  const res = await query<{ amount: number; payee: string | null; bills: number }>(
    `SELECT pr.amount::float8 AS amount, COALESCE(v.name, pr.payee_name) AS payee,
            (SELECT COALESCE(sum(b.total), 0)::float8 FROM vendor_bill b
              WHERE b.task_id = $2 AND b.status IN ('approved', 'paid')) AS bills
       FROM payment_request pr LEFT JOIN vendor v ON v.id = pr.vendor_id
      WHERE pr.id = $1::uuid`,
    [held.payment_request_id, taskId],
  );
  const p = res.rows[0];
  if (!p) return null;
  const projected = projectedCost(vendorMoneyOut(cost, p.bills), p.amount);
  return {
    title: `Paying ${money(p.amount)} to ${p.payee ?? 'the technician'} would take Cost to ${money(projected)}, over the client NTE ${money(nte)}`,
    detail: { ...held, cost: projected, nte, over_by: Math.round((projected - nte) * 100) / 100, covers: projected },
  };
}

/**
 * Raise a task — or, when an OPEN one of the same type already sits on the
 * work order, refresh its title and numbers instead. `created` says which.
 * The insert and its activity row share one transaction.
 */
export async function createApprovalTask(
  input: RaiseInput,
): Promise<{ item: ApprovalTask; created: boolean }> {
  if (!isApprovalTaskType(input.type)) {
    throw badRequest(`Unknown approval task type "${String(input.type)}"`, { type: input.type });
  }
  const role = input.assignRole?.trim() || null;
  if (role) {
    const hit = await query<{ code: string }>(`SELECT code FROM role WHERE code = $1 LIMIT 1`, [role]);
    if (!hit.rows[0]) throw badRequest(`No role is coded "${role}"`, { assign_role: role });
  }
  let { title, detail } = await describe(input);

  // 0083 (#5): a rule raising an NTE override for a cost a manager already
  // OK'd — the payment that was held, approved and then paid — raises
  // nothing: the approval covers that cost (detail.covers), and asking the
  // same question again would hold the money a second time.
  if (input.type === 'nte_override' && !input.preset && typeof detail.cost === 'number') {
    const covered = await approvedCover(input.taskId, 'nte_override');
    if (covered && covered.covers >= (detail.cost as number) && !(await openNteOverride(input.taskId))) {
      return { item: await getApprovalTask(covered.id), created: false };
    }
  }

  const open = await query<{ id: string }>(
    `SELECT id::text AS id FROM approval_task
      WHERE task_id = $1 AND type = $2 AND status = 'open' LIMIT 1`,
    [input.taskId, input.type],
  );
  if (open.rows[0]) {
    const before = await getApprovalTask(open.rows[0].id);
    // 2026-12-03 (Elise): a rule's refresh (Cost changed) of a hold a payment
    // was raised on used to replace the whole detail, so the requester, their
    // reason and the payment it decides were lost. While that payment still
    // waits they stay, and only the figures move.
    if (!input.preset && input.type === 'nte_override') {
      const kept = await refreshPaymentHold(input.taskId, before.detail as Record<string, unknown> | null, detail);
      if (kept) ({ title, detail } = kept);
    }
    await withTransaction(async (tx) => {
      // A person's repeat request replaces the target AND becomes theirs;
      // a rule's refresh keeps the numbers current and the row as it was.
      await tx.query(
        `UPDATE approval_task
            SET title = $1, detail = $2::jsonb, updated_at = now(),
                created_by = CASE WHEN $4::boolean THEN $5::uuid ELSE created_by END,
                -- 0123: asking for a different status lifts a hold — it was
                -- on the old ask.
                held_by   = CASE WHEN $6::boolean THEN NULL ELSE held_by END,
                held_at   = CASE WHEN $6::boolean THEN NULL ELSE held_at END,
                hold_note = CASE WHEN $6::boolean THEN NULL ELSE hold_note END
          WHERE id = $3`,
        [
          title,
          JSON.stringify(detail),
          open.rows[0].id,
          input.type === 'status_change' || input.type === 'snooze_request' || input.type === 'rate_change',
          input.actorId,
          input.type === 'status_change' && before.title !== title,
        ],
      );
      // Rule 1.2.1: the refresh is a change to the record, so it is logged —
      // the trail shows both asks, not just the last one.
      if (before.title !== title || JSON.stringify(before.detail) !== JSON.stringify(detail)) {
        await tx.query(
          `INSERT INTO activity_log
             (actor_principal_id, entity_type, entity_id, action, field, before, after)
           VALUES ($1, 'task', $2, 'approval_task_updated', 'approval_task.detail', $3::jsonb, $4::jsonb)`,
          [
            input.actorId,
            input.taskId,
            JSON.stringify({ approval_task_id: before.id, type: before.type, title: before.title, detail: before.detail }),
            JSON.stringify({ approval_task_id: before.id, type: input.type, title, detail }),
          ],
        );
      }
    });
    return { item: await getApprovalTask(open.rows[0].id), created: false };
  }

  let createdId: string | null = null;
  await withTransaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO approval_task
         (type, task_id, title, detail, assigned_role, status, source_automation_id, source_name, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, 'open', $6, $7, $8)
       RETURNING id::text AS id`,
      [
        input.type,
        input.taskId,
        title,
        JSON.stringify(detail),
        role,
        input.source?.automationId ?? null,
        input.source?.name ?? null,
        input.actorId,
      ],
    );
    createdId = ins.rows[0].id;
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_created', 'approval_task.status', NULL, $3::jsonb)`,
      [
        input.actorId,
        input.taskId,
        JSON.stringify({
          approval_task_id: createdId,
          type: input.type,
          status: 'open',
          title,
          detail,
          assigned_role: role,
          ...(input.source?.name ? { rule: input.source.name } : {}),
        }),
      ],
    );
  });
  if (!createdId) throw new ApiError('INTERNAL', 'Approval task insert produced no row');
  return { item: await getApprovalTask(createdId), created: true };
}

// ── Decisions ────────────────────────────────────────────────────────────────

const TYPE_LABEL = APPROVAL_TASK_LABEL;

/** 403 unless the actor may decide in the section this task lives in (0025). */
function requireDecide(actor: ActingPrincipal, type: ApprovalTaskType, verb: string): void {
  requirePerm(
    actor,
    approvalSectionPermKey(approvalSectionOf(type)),
    'approve',
    `You cannot ${verb} ${APPROVAL_TASK_LABEL[type].toLowerCase()} tasks`,
  );
}

/** 2026-11-19 · an OP Admin on the job decides the dispatchers' status and
    check-in / check-out requests (status_change) there while OBI → Ecotrak
    is off (services/oaInterim.ts); anyone else needs the section's grant. */
async function requireDecideOrOa(
  actor: ActingPrincipal,
  cur: { type: ApprovalTaskType; task_id: string },
  verb: string,
): Promise<void> {
  if (cur.type === 'status_change') {
    const { oaInterimFor } = await import('./oaInterim.js');
    if (await oaInterimFor(actor, cur.task_id)) return;
  }
  requireDecide(actor, cur.type, verb);
}

/** Elise, 2026-12-29 · the person deciding, with this kind's approve when the
    role gives it only on the work orders they are assigned to. */
async function deciderOf(actor: ActingPrincipal, cur: ApprovalTask): Promise<ActingPrincipal> {
  const section = approvalSectionOf(cur.type);
  return section === 'intake' ? actor : approverOnJob(actor, cur.task_id, section, cur.created_by?.id ?? null);
}

/** Elise, 2026-10-28: paying more than the approved quote is decided by ATL
    and above (ATL, TL, AM, Admin; a super admin always) — never OP Admin,
    whatever the Money holds grant says. Approve, reject and claim alike. */
function requireOverQuoteLevel(actor: ActingPrincipal, type: ApprovalTaskType, verb: string): void {
  if (type !== 'over_quote' || mayDecideOverQuote(actor.role, actor.isSuperAdmin)) return;
  throw forbidden(`Only ATL and above can ${verb} paying more than the approved quote`, {
    code: OVER_QUOTE_DECIDER_CODE,
  });
}

/**
 * approve / reject. The status, its stamps, the activity row and an internal
 * comment on the work order all land in one transaction — the decision is
 * feedback for whoever is running the job, and the Updates feed is where
 * they look.
 *
 * Approving a status_change (rule 2.4.3) then moves the work order through
 * the ordinary changeStatus — after this transaction commits, since that
 * service opens its own and dispatches automations — stamped `via:
 * 'approval_task'` so the trail names the request. If the target status was
 * deleted in the meantime the task stays open and the caller gets a 409.
 */
async function decide(
  id: string,
  to: 'approved' | 'rejected',
  note: string | null,
  actor: ActingPrincipal,
  opts: DecideOptions = {},
): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  if (cur.status !== 'open') {
    throw badRequest(`This task is already ${cur.status}; it cannot be ${to} now`, {
      status: cur.status,
    });
  }
  // 0083 (D2, #8): whoever raised the request — the dispatcher asking for a
  // status, the person whose payment was held — does not approve it. A super
  // admin may, and the decision row says so (self_approved).
  let selfApproved = false;
  if (to === 'approved') {
    const verdict = selfApprovalVerdict(cur.created_by?.id ?? null, actor.id, actor.isSuperAdmin);
    if (verdict === 'blocked') {
      throw forbidden(selfApprovalMessage(`this ${TYPE_LABEL[cur.type].toLowerCase()} request`), {
        code: SELF_APPROVAL_CODE,
        approval_task_id: id,
      });
    }
    selfApproved = verdict === 'self_approved';
  }
  const action = to === 'approved' ? 'approval_task_approved' : 'approval_task_rejected';
  const verb = to === 'approved' ? 'approved' : 'rejected';

  // Rule 7.1.3: accepting a work order IS choosing who runs it. The assignee
  // must be a person on file — the value lands in the Assignee seat, which
  // the 0032 scope matches by display name, so a typo would hide the work
  // order from everyone.
  let assignee: string | null = null;
  if (to === 'approved' && cur.type === 'wo_acceptance') {
    assignee = opts.assignee?.trim() || null;
    if (!assignee) {
      throw badRequest('Pick who the work order is assigned to before accepting it', {
        approval_task_id: id,
      });
    }
    // Wave D (#22 / M22, D3): an active dispatcher, in their own spelling.
    [assignee] = await assertDispatchers([assignee], 'assignee');
    // Rule 11.1.1: accepting IS assigning, so the intake fields must be
    // filled first. Asked before anything is written — a refused accept
    // leaves the task open in Incoming with the list of what to fill.
    await assertReadyToAssign({ query }, cur.task_id);
    note = [`Assigned to ${assignee}`, note].filter(Boolean).join(' — ');
  }
  const body = `${TYPE_LABEL[cur.type]} ${verb} — ${cur.title}${note ? ` — ${note}` : ''}`;

  // The target must still exist before anything is written, so an approval
  // never lands without the move it promises.
  let moveTo: string | null = null;
  // 2026-11-18 (Elise): a check-in / check-out request stamps its visit when
  // it is approved (after the commit, before the move).
  let visitToApply: VisitRequestDetail | null = null;
  const visitAsk = cur.type === 'status_change' ? (cur.detail as Partial<StatusChangeDetail>).visit : undefined;
  if (to === 'approved' && visitAsk) {
    const { assertVisitRequestLive, assertNoOtherCheckedIn } = await import('./visits.js');
    await assertVisitRequestLive(visitAsk);
    if (visitAsk.action === 'check_in') await assertNoOtherCheckedIn(cur.task_id, visitAsk.visit_id);
    const plan = await visitRequestPlan(cur.task_id, visitAsk.action, visitAsk.visit_type, visitAsk.outcome, visitAsk.visit_id);
    moveTo = plan.moves ? plan.to.id : null;
    visitToApply = visitAsk;
  } else if (to === 'approved' && cur.type === 'status_change') {
    const d = cur.detail as Partial<StatusChangeDetail>;
    const hit = d.to_status_id
      ? await query<{ id: string; name: string }>(`SELECT id::text AS id, name FROM status WHERE id = $1 LIMIT 1`, [d.to_status_id])
      : { rows: [] as { id: string; name: string }[] };
    if (!hit.rows[0]) {
      throw conflict(
        `The status "${d.to_status_name ?? '?'}" no longer exists, so this request cannot be approved. Reject it with a note instead.`,
        { approval_task_id: id, status_id: d.to_status_id ?? null },
      );
    }
    // 2026-10-27 (Elise): a move to Approved is approved with a note (how the
    // client approved); every other status request needs none.
    if (statusApprovalNeedsNote(hit.rows[0].name) && !note?.trim()) {
      throw badRequest(`Add a note to approve the move to ${hit.rows[0].name}`, {
        code: STATUS_APPROVAL_NOTE_CODE,
        approval_task_id: id,
      });
    }
    // 2026-12-24 (Elise): a request raised before the work order was completed
    // stays open, but only who may move completed work orders approves it.
    await assertHandMove({ query }, [cur.task_id], hit.rows[0].name, actor);
    // Rules 11.2.1 / 11.2.2: asked again at approval time — the quote or the
    // parts list may have been emptied since the request — and BEFORE the
    // decision commits, so a refused move leaves the request open (409).
    await assertStatusGate({ query }, cur.task_id, hit.rows[0].name);
    await assertOnSiteMove({ query }, cur.task_id, hit.rows[0].name);
    // Rule 2.6.4: same again for Ecotrak's allowed transitions.
    await assertEcotrakAllowsMove(cur.task_id, hit.rows[0].name);
    // BRD 2.7: the portal's steps, asked again before the decision commits.
    await assertStatusOrder({ query }, cur.task_id, hit.rows[0].name, undefined, actor.id);
    moveTo = hit.rows[0].id;
  }
  // Elise, 2026-10-22: a snooze request whose clock already moved — resolved
  // by evidence, or snoozed directly by a manager — is refused BEFORE the
  // decision commits (409), so an approval never promises a snooze it
  // cannot apply. Reject or withdraw it instead.
  // Elise, 2026-11-19: a rate change whose quote moved on (submitted, sent)
  // or lost a line is refused before the decision commits.
  if (to === 'approved' && cur.type === 'rate_change') {
    const { rateChangeStale } = await import('./quoteRateChange.js');
    const stale = await rateChangeStale(cur.task_id, cur.detail as Partial<RateChangeRequestDetail>);
    if (stale) {
      throw conflict(`${stale}, so this rate change cannot be applied. Reject it with a note instead.`, {
        code: RATE_CHANGE_STALE_CODE,
        approval_task_id: id,
      });
    }
  }
  if (to === 'approved' && cur.type === 'snooze_request') {
    const { snoozeRequestStale } = await import('./obligations.js');
    const stale = await snoozeRequestStale(cur.detail as Partial<SnoozeRequestDetail>);
    if (stale) {
      throw conflict(`${stale}, so this snooze request cannot be approved. Reject it with a note instead.`, {
        code: 'SNOOZE_REQUEST_STALE',
        approval_task_id: id,
      });
    }
  }
  // Rule 7.1.2: rejecting a new work order parks it in Cancelled / Postponed.
  // The status is looked up by name, so a renamed pipeline says so up front
  // instead of leaving the task decided and the work order where it was.
  if (to === 'rejected' && cur.type === 'wo_acceptance') {
    const hit = await query<{ id: string }>(
      `SELECT id::text AS id FROM status WHERE lower(name) = lower($1) LIMIT 1`,
      [ACCEPTANCE_REJECT_STATUS_NAME],
    );
    if (!hit.rows[0]) {
      throw conflict(
        `There is no "${ACCEPTANCE_REJECT_STATUS_NAME}" status to move the work order to, so it cannot be rejected here. Add the status under Admin › Statuses first.`,
        { approval_task_id: id, status_name: ACCEPTANCE_REJECT_STATUS_NAME },
      );
    }
    await assertHandMove({ query }, [cur.task_id], ACCEPTANCE_REJECT_STATUS_NAME, actor);
    moveTo = hit.rows[0].id;
  }

  await withTransaction(async (tx) => {
    // 0083 (#25): ONE conditional statement on the status it was read in —
    // two managers deciding at once, or a reconcile cancelling it meanwhile,
    // leave exactly one decision; the loser matches no row and gets a 409.
    const won = await tx.query(
      `UPDATE approval_task
          SET status = $1, decided_by = $2, decided_at = now(), decision_note = $3,
              assigned_to = COALESCE(assigned_to, $2), updated_at = now(),
              -- 0102 (Elise): an approved status change needs no Continue
              -- from the requester — the status moves right after this
              -- commit — so it is acknowledged as it is approved and leaves
              -- My requests and the header chip. A rejection still waits
              -- for the requester's Understood.
              acknowledged_by = CASE WHEN $1 = 'approved' AND type = 'status_change' THEN created_by ELSE acknowledged_by END,
              acknowledged_at = CASE WHEN $1 = 'approved' AND type = 'status_change' THEN now() ELSE acknowledged_at END
        WHERE id = $4 AND status = 'open'
        RETURNING id`,
      [to, actor.id, note, id],
    );
    if (!won.rows[0]) {
      throw conflict('This task was decided or cancelled while you were looking at it — reload it', {
        code: 'ALREADY_DECIDED',
        approval_task_id: id,
      });
    }
    if (assignee !== null) {
      // The detail carries who was picked, so the inbox's Done lane and the
      // audit trail read it without opening the work order.
      await tx.query(
        `UPDATE approval_task SET detail = detail || jsonb_build_object('assignee', $1::text) WHERE id = $2`,
        [assignee, id],
      );
    }
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, $3, 'approval_task.status', $4::jsonb, $5::jsonb)`,
      [
        actor.id,
        cur.task_id,
        action,
        JSON.stringify({ approval_task_id: id, status: 'open' }),
        JSON.stringify({
          approval_task_id: id,
          type: cur.type,
          status: to,
          title: cur.title,
          detail: cur.detail,
          ...(note ? { note } : {}),
          ...(selfApproved ? { self_approved: true } : {}),
        }),
      ],
    );
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO comment (task_id, author_principal_id, body, client_visible)
       VALUES ($1, $2, $3, false) RETURNING id::text AS id`,
      [cur.task_id, actor.id, body],
    );
    // The comment row names the decision it carries, so the audit trail can
    // say WHAT the internal update was about without reading the comment.
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'comment_added', NULL, NULL, $3::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({
          comment_id: ins.rows[0].id,
          client_visible: false,
          approval_task_id: id,
          approval: { type: cur.type, title: cur.title, detail: cur.detail, status: to, note },
        }),
      ],
    );
  });

  // Rule 2.4.3, "update WO_Status to requested status" — and rule 7.1.2's
  // move to Cancelled / Postponed: the manager's decision is the act that
  // moves it, so the manager is the actor on the status row.
  if (visitToApply) {
    // Stamped with the time asked for and signed by the requester; the
    // visit_updated row is the approver's act.
    const { applyVisitRequest } = await import('./visits.js');
    await applyVisitRequest(visitToApply, cur.created_by?.id ?? actor.id, actor.id);
  }
  if (moveTo !== null) {
    const { changeStatus } = await import('./workOrders.js');
    await changeStatus(cur.task_id, moveTo, actor.id, undefined, { kind: 'approval_task', id });
    // 2026-12-17: the date asked with the move. A request raised before that
    // carries none and only moves the status.
    const scheduled = cur.type === 'status_change' ? (cur.detail as Partial<StatusChangeDetail>).scheduled_date : undefined;
    if (scheduled) {
      const { writeScheduledDate } = await import('./scheduledDate.js');
      await writeScheduledDate(cur.task_id, scheduled, actor.id);
    }
  }
  // 2026-12-30 · their Teams messages go out once approved: posted now, from the
  // requester's account, with the note as it stands.
  if (visitToApply?.teams_held_by) {
    const { postVisitToTeams } = await import('./teams.js');
    const v = visitToApply;
    await postVisitToTeams(cur.task_id, { action: v.action, outcome: v.outcome, note: v.note ?? null, visitId: v.visit_id }, actor.id, visitToApply.teams_held_by);
  }
  if (visitToApply?.action === 'check_out') {
    const { followIncreaseAfterCheckOut } = await import('./quotes.js');
    await followIncreaseAfterCheckOut(cur.task_id, visitToApply.outcome ?? null, actor);
  }
  // Rule 7.1.3 / 7.1.4: the assignee lands in the Assignee seat through the
  // ordinary field write (audited as the manager's edit, mirrors and
  // automations included), which is what puts the work order in that
  // dispatcher's list. After the commit, since the write opens its own
  // transaction and dispatches the rules engine.
  if (assignee !== null) {
    const { updateWorkOrderFields } = await import('./woFieldValues.js');
    await updateWorkOrderFields(cur.task_id, { [`fields.${K_ASSIGNEE}`]: assignee }, actor.id);
  }
  // Elise, 2026-10-22: an approved snooze request IS the snooze — applied
  // after the commit as the manager's act (snoozed_by), with the
  // requester's hours and reason; the obligation_snoozed row names the task.
  // Elise, 2026-11-19: an approved rate change IS the change — the asked
  // rates are written onto the quote lines as the manager's act.
  if (to === 'approved' && cur.type === 'rate_change') {
    const { applyRateChange } = await import('./quoteRateChange.js');
    await applyRateChange(
      cur.task_id,
      cur.detail as Partial<RateChangeRequestDetail>,
      id,
      actor.id,
      cur.created_by?.display_name ?? null,
    );
  }
  if (to === 'approved' && cur.type === 'snooze_request') {
    const { applySnoozeFromRequest } = await import('./obligations.js');
    await applySnoozeFromRequest(
      cur.detail as Partial<SnoozeRequestDetail>,
      id,
      actor.id,
      cur.created_by?.display_name ?? null,
    );
  }
  const decided = await getApprovalTask(id);
  // Elise, 2026-11-14: the requester and the work order's assigned
  // dispatcher(s) hear about the decision in Notifications. Never throws.
  const { notifyRequestDecided } = await import('./requestNotices.js');
  await notifyRequestDecided(decided, to, note, { id: actor.id });
  return decided;
}

/** What a decision may carry besides the note. */
export interface DecideOptions {
  /** wo_acceptance only (rule 7.1.3): the display name of the person the
      work order is assigned to. Required to approve one. */
  assignee?: string | null;
}

/** open → approved (approvals/<section>:approve). */
export async function approveApprovalTask(
  id: string,
  note: string | null,
  actor: ActingPrincipal,
  opts: DecideOptions = {},
): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  actor = await deciderOf(actor, cur);
  await requireDecideOrOa(actor, cur, 'approve');
  requireOverQuoteLevel(actor, cur.type, 'approve');
  // Elise, 2026-11-03: an NTE hold raised for a payment that is still waiting
  // is approved WITH the payment — otherwise the hold clears and the payment
  // sits at Requested. The payment's own approve asks the AM level and the
  // reason, and approves this open hold in the same transaction.
  const paymentId = linkedWaitingPayment(cur);
  if (paymentId && (await paymentStillRequested(paymentId))) {
    const { approvePaymentRequest } = await import('./payments.js');
    await approvePaymentRequest(paymentId, await approverOnJob(actor, cur.task_id, 'payments', await paymentRequester(paymentId)), note);
    return getApprovalTask(id);
  }
  return decide(id, 'approved', note, actor, opts);
}

/** The payment request an open NTE hold was raised for, when it names one. */
function linkedWaitingPayment(task: ApprovalTask): string | null {
  if (task.type !== 'nte_override' || task.status !== 'open') return null;
  const pid = (task.detail as { payment_request_id?: unknown } | null)?.payment_request_id;
  return typeof pid === 'string' && pid ? pid : null;
}

async function paymentRequester(paymentId: string): Promise<string | null> {
  const res = await query<{ by: string | null }>(`SELECT requested_by::text AS by FROM payment_request WHERE id = $1`, [paymentId]);
  return res.rows[0]?.by ?? null;
}

async function paymentStillRequested(paymentId: string): Promise<boolean> {
  const res = await query<{ status: string }>(
    `SELECT status FROM payment_request WHERE id = $1 AND deleted_at IS NULL`,
    [paymentId],
  );
  return res.rows[0]?.status === 'requested';
}

/** open → rejected, with the reason (approvals/<section>:approve). */
export async function rejectApprovalTask(
  id: string,
  note: string,
  actor: ActingPrincipal,
): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  actor = await deciderOf(actor, cur);
  await requireDecideOrOa(actor, cur, 'reject');
  requireOverQuoteLevel(actor, cur.type, 'reject');
  // 2026-11-16 (Elise): a money hold raised for a payment that is still
  // waiting is the decision on that payment. Rejecting only the hold left the
  // payment at Requested; now the payment is rejected with the same reason
  // (and its requester told), after the hold's own decision commits.
  const paymentId = linkedHoldPayment(cur);
  const decided = await decide(id, 'rejected', note, actor);
  if (paymentId && (await paymentStillRequested(paymentId))) {
    const { rejectPaymentRequest } = await import('./payments.js');
    await rejectPaymentRequest(paymentId, note, actor, { fromHold: true });
  }
  return decided;
}

/** The payment an open NTE / over-quote hold was raised for, when it names one. */
function linkedHoldPayment(task: ApprovalTask): string | null {
  if ((task.type !== 'nte_override' && task.type !== 'over_quote') || task.status !== 'open') return null;
  const pid = (task.detail as { payment_request_id?: unknown } | null)?.payment_request_id;
  return typeof pid === 'string' && pid ? pid : null;
}

/** Take an open task into your own lane (approvals/<section>:approve).
    Claiming is routing, not a decision — no comment, just the audit row. */
export async function claimApprovalTask(id: string, actor: ActingPrincipal): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  actor = await deciderOf(actor, cur);
  requireDecide(actor, cur.type, 'claim');
  requireOverQuoteLevel(actor, cur.type, 'claim');
  if (cur.status !== 'open') {
    throw badRequest(`This task is already ${cur.status}`, { status: cur.status });
  }
  await withTransaction(async (tx) => {
    await tx.query(`UPDATE approval_task SET assigned_to = $1, updated_at = now() WHERE id = $2`, [
      actor.id,
      id,
    ]);
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_claimed', 'approval_task.assigned_to', $3::jsonb, $4::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({ approval_task_id: id, assigned_to: cur.assigned_to?.display_name ?? null }),
        JSON.stringify({ approval_task_id: id, type: cur.type, title: cur.title, detail: cur.detail, assigned_to: actor.name }),
      ],
    );
  });
  return getApprovalTask(id);
}

/**
 * 0123 · Hold (Elise, 2026-11-04): a manager answers a status change request
 * "not yet". The request stays open — same row, same place in the
 * oldest-first inbox, still on the work order's header — and anyone who may
 * decide it can still approve or reject it. The note is optional. Holding a
 * held request again replaces who / when / why. Not the requester's own ask:
 * they withdraw it instead.
 */
export async function holdApprovalTask(
  id: string,
  note: string | null,
  actor: ActingPrincipal,
): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  if (cur.type !== 'status_change') {
    throw badRequest('Only a status change request can be put on hold', { type: cur.type });
  }
  actor = await deciderOf(actor, cur);
  requireDecide(actor, cur.type, 'hold');
  if (cur.created_by?.id === actor.id && !actor.isSuperAdmin) {
    throw forbidden('You cannot put your own request on hold — withdraw it instead', {
      code: SELF_APPROVAL_CODE,
      approval_task_id: id,
    });
  }
  await withTransaction(async (tx) => {
    const upd = await tx.query(
      `UPDATE approval_task
          SET held_by = $1, held_at = now(), hold_note = $2, updated_at = now()
        WHERE id = $3 AND status = 'open'
        RETURNING id`,
      [actor.id, note, id],
    );
    if (!upd.rowCount) {
      throw conflict('This request was decided in the meantime', { code: 'ALREADY_DECIDED' });
    }
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_held', 'approval_task.hold', $3::jsonb, $4::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({ approval_task_id: id, hold: cur.hold }),
        JSON.stringify({ approval_task_id: id, type: cur.type, title: cur.title, detail: cur.detail, note }),
      ],
    );
  });
  return getApprovalTask(id);
}

/** Elise, 2026-12-30 · the note on a waiting check-in / check-out request is
    corrected by whoever sent it or may decide it; the approval writes it on the
    visit. A check-out keeps a note; a check-in's may be emptied. */
export async function editVisitRequestNote(id: string, note: string, actor: ActingPrincipal): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  const visit = cur.type === 'status_change' ? (cur.detail as Partial<StatusChangeDetail>).visit : undefined;
  if (!visit) throw badRequest('Only a check-in or check-out request has a note to edit', { type: cur.type });
  if (cur.created_by?.id !== actor.id) await requireDecideOrOa(await deciderOf(actor, cur), cur, 'edit');
  const next = note.trim() || null;
  if (!next && visit.action === 'check_out') throw badRequest(VISIT_NOTE_REQUIRED_TEXT, { code: VISIT_NOTE_REQUIRED_CODE });
  if (next === (visit.note?.trim() || null)) return cur;
  await withTransaction(async (tx) => {
    const upd = await tx.query(
      `UPDATE approval_task
          SET detail = jsonb_set(detail, '{visit,note}', to_jsonb($1::text)), updated_at = now()
        WHERE id = $2 AND status = 'open'
        RETURNING id`,
      [next ?? '', id],
    );
    if (!upd.rowCount) throw conflict('This request was decided in the meantime', { code: 'ALREADY_DECIDED' });
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'visit_request_note_edited', 'approval_task.note', $3::jsonb, $4::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({ approval_task_id: id, note: visit.note ?? null }),
        JSON.stringify({ approval_task_id: id, title: cur.title, action: visit.action, note: next }),
      ],
    );
  });
  return getApprovalTask(id);
}

/** 0123: lift a hold — the request is simply waiting again. Same grant. */
export async function releaseApprovalTask(id: string, actor: ActingPrincipal): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  actor = await deciderOf(actor, cur);
  requireDecide(actor, cur.type, 'release');
  if (!cur.hold) {
    throw badRequest('This request is not on hold', { status: cur.status });
  }
  await withTransaction(async (tx) => {
    const upd = await tx.query(
      `UPDATE approval_task
          SET held_by = NULL, held_at = NULL, hold_note = NULL, updated_at = now()
        WHERE id = $1 AND status = 'open' AND held_at IS NOT NULL
        RETURNING id`,
      [id],
    );
    if (!upd.rowCount) {
      throw conflict('This request changed in the meantime', { code: 'ALREADY_DECIDED' });
    }
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_released', 'approval_task.hold', $3::jsonb, $4::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({ approval_task_id: id, hold: cur.hold }),
        JSON.stringify({ approval_task_id: id, type: cur.type, title: cur.title, detail: cur.detail }),
      ],
    );
  });
  return getApprovalTask(id);
}

// ── The block (rule 1.5.2, second half) ──────────────────────────────────────

/** The open NTE-override task on a work order, if there is one. */
export async function openNteOverride(
  taskId: string,
): Promise<{ id: string; title: string } | null> {
  const res = await query<{ id: string; title: string }>(
    `SELECT id::text AS id, title FROM approval_task
      WHERE task_id = $1 AND type = 'nte_override' AND status = 'open' LIMIT 1`,
    [taskId],
  );
  return res.rows[0] ?? null;
}

/**
 * "WO financial progression is blocked until Manager clears this." Approving
 * or sending the quote and approving or sending a technician payment call
 * this first; while an NTE override waits on a manager the move is refused
 * with a 409 that names the task, so the screen can point at the inbox.
 * Rejecting stays allowed — saying no never needs the override.
 *
 * Runs on the pool BEFORE the caller's transaction opens: a pre-check that
 * needs no lock and takes none, so it answers for the moment it ran.
 */
export async function assertNoOpenNteOverride(taskId: string, move: string): Promise<void> {
  const open = await openNteOverride(taskId);
  if (!open) return;
  throw conflict(
    `${move} is on hold: the cost is over the client NTE and a manager has not decided the NTE override yet. Decide it under Approvals first.`,
    { rule: '1.5.2', approval_task_id: open.id, approval_task_title: open.title },
  );
}

// ── Money holds (0083, D1b) ──────────────────────────────────────────────────

export type MoneyHoldType = 'nte_override' | 'over_quote' | 'bill_over_owed';

/**
 * The largest figure an APPROVED hold of this type lets through on this work
 * order (`detail.covers`) — the projected cost for an NTE / over-quote hold,
 * the bill total for a bill hold. `billId` narrows a bill hold to its bill.
 */
export async function approvedCover(
  taskId: string,
  type: MoneyHoldType,
  billId: string | null = null,
): Promise<{ id: string; covers: number } | null> {
  const res = await query<{ id: string; covers: string | number }>(
    `SELECT a.id::text AS id, (a.detail->>'covers')::numeric AS covers
       FROM approval_task a
      WHERE a.task_id = $1 AND a.type = $2 AND a.status = 'approved'
        AND jsonb_typeof(a.detail->'covers') = 'number'
        AND ($3::text IS NULL OR a.detail->>'vendor_bill_id' = $3::text)
      ORDER BY (a.detail->>'covers')::numeric DESC LIMIT 1`,
    [taskId, type, billId],
  );
  const r = res.rows[0];
  return r ? { id: r.id, covers: Number(r.covers) } : null;
}

/** The open hold of this type on a work order, if any. */
export async function openMoneyHold(taskId: string, type: MoneyHoldType): Promise<{ id: string; title: string } | null> {
  const res = await query<{ id: string; title: string }>(
    `SELECT id::text AS id, title FROM approval_task WHERE task_id = $1 AND type = $2 AND status = 'open' LIMIT 1`,
    [taskId, type],
  );
  return res.rows[0] ?? null;
}

/** 409 while an open hold of this type waits on a manager (the 1.5.2 pattern). */
export async function assertNoOpenMoneyHold(taskId: string, type: MoneyHoldType, move: string, code: string): Promise<void> {
  const open = await openMoneyHold(taskId, type);
  if (!open) return;
  throw conflict(`${move} is on hold: ${open.title}. A manager decides it under Approvals first.`, {
    code,
    approval_task_id: open.id,
    approval_task_title: open.title,
  });
}

/**
 * D1b: raise (or refresh) the hold and refuse the move with a 409 that names
 * it. `detail.covers` is what an approval will let through. Called BEFORE the
 * money moves, from the pool; the decision itself happens in the inbox.
 */
export async function raiseMoneyHold(input: {
  taskId: string;
  type: MoneyHoldType;
  actorId: string;
  title: string;
  detail: Record<string, unknown> & { covers: number };
  move: string;
  code: string;
}): Promise<never> {
  const { item } = await createApprovalTask({
    taskId: input.taskId,
    type: input.type,
    actorId: input.actorId,
    preset: { title: input.title, detail: input.detail },
  });
  throw conflict(`${input.move} is on hold: ${input.title}. A manager decides it under Approvals first.`, {
    code: input.code,
    approval_task_id: item.id,
    approval_task_title: item.title,
  });
}

// ── Housekeeping ─────────────────────────────────────────────────────────────

/**
 * Called after every work-order write (from the automations dispatcher, so no
 * write path can forget it). An open NTE-override task whose reason is gone —
 * the cost is back at or under the NTE, or either number was cleared — is
 * cancelled rather than left for a manager to decide on stale numbers. Never
 * throws: housekeeping must not fail the user's request.
 */
export async function reconcileApprovalTasks(taskId: string, actorId: string): Promise<void> {
  try {
    await reconcileNteOverride(taskId, actorId);
    await reconcileMoneyHolds(taskId, actorId);
    await reconcileStatusChange(taskId, actorId);
    await reconcileAcceptance(taskId, actorId);
    await reconcileSnoozeRequests(taskId, actorId);
  } catch (err) {
    console.error('[approvals] reconcile failed:', err);
  }
}

/** Elise, 2026-10-22: an open snooze request whose clock already moved —
    resolved by evidence, or snoozed directly by a manager — is closed with
    the reason rather than left for a manager to approve a snooze that
    cannot be applied. */
async function reconcileSnoozeRequests(taskId: string, actorId: string): Promise<void> {
  const open = await query<{ id: string; title: string; detail: Record<string, unknown> | null }>(
    `SELECT id::text AS id, title, detail FROM approval_task
      WHERE task_id = $1 AND type = 'snooze_request' AND status = 'open'`,
    [taskId],
  );
  if (open.rows.length === 0) return;
  const { snoozeRequestStale } = await import('./obligations.js');
  for (const r of open.rows) {
    const why = await snoozeRequestStale((r.detail ?? {}) as Partial<SnoozeRequestDetail>);
    if (why) await cancelTask(taskId, r.id, 'snooze_request', r.title, why, actorId, r.detail);
  }
}

/** 0036: an open acceptance whose question was answered by hand — somebody
    filled the Assignee seat, or cancelled the work order — is closed rather
    than left for a manager to accept a work order that is already running. */
async function reconcileAcceptance(taskId: string, actorId: string): Promise<void> {
  const open = await query<{ id: string; title: string; detail: Record<string, unknown> | null }>(
    `SELECT id::text AS id, title, detail FROM approval_task
      WHERE task_id = $1 AND type = 'wo_acceptance' AND status = 'open' LIMIT 1`,
    [taskId],
  );
  const r = open.rows[0];
  if (!r) return;
  const cur = await query<{ assignee: string | null; status_name: string }>(
    `SELECT NULLIF(btrim(t.fields->>$2), '') AS assignee, s.name AS status_name
       FROM task t JOIN status s ON s.id = t.status_id
      WHERE t.id = $1 LIMIT 1`,
    [taskId, K_ASSIGNEE],
  );
  const t = cur.rows[0];
  if (!t) return;
  const why = t.assignee
    ? `Assigned to ${t.assignee} directly`
    : isCancelStatusName(t.status_name)
      ? `The work order was moved to ${t.status_name} directly`
      : null;
  if (!why) return;
  await cancelTask(taskId, r.id, 'wo_acceptance', r.title, why, actorId, r.detail);
}

// ── Pending acceptance (rules 7.1.1 – 7.1.4, 0036) ──────────────────────────

/**
 * Ecotrak acceptance (2026-10-13): the acceptance was answered in the client's system (Elise,
 * 2026-10-13): accepted on Ecotrak = accepted here, rejected or cancelled on
 * Ecotrak = closed here. Called by the Ecotrak sync AFTER its transaction
 * commits, signed by the sync's service principal. No assignee is picked —
 * Ecotrak does not say who — so rule 7.1.3's "accept = assign" and the 11.1.1
 * intake gate do not apply: the acceptance already happened on Ecotrak and
 * cannot be refused here. The decision comment says the work order still
 * needs an assignee. An already-decided task is left alone. Never throws.
 */
export async function settleAcceptanceFromClient(
  taskId: string,
  outcome: 'accepted' | 'rejected',
  where: string,
  actorId: string,
): Promise<boolean> {
  try {
    const open = await query<{ id: string; title: string; detail: Record<string, unknown> | null }>(
      `SELECT id::text AS id, title, detail FROM approval_task
        WHERE task_id = $1 AND type = 'wo_acceptance' AND status = 'open' LIMIT 1`,
      [taskId],
    );
    const r = open.rows[0];
    if (!r) return false;
    if (outcome === 'rejected') {
      await cancelTask(taskId, r.id, 'wo_acceptance', r.title, `Rejected or cancelled on ${where}`, actorId, r.detail);
      return true;
    }
    const note = `Accepted on ${where} — pick who it is assigned to on the work order`;
    const body = `${TYPE_LABEL.wo_acceptance} approved — ${r.title} — ${note}`;
    await withTransaction(async (tx) => {
      await tx.query(
        `UPDATE approval_task
            SET status = 'approved', decided_by = $1, decided_at = now(), decision_note = $2, updated_at = now()
          WHERE id = $3 AND status = 'open'`,
        [actorId, note, r.id],
      );
      await tx.query(
        `INSERT INTO activity_log
           (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'approval_task_approved', 'approval_task.status', $3::jsonb, $4::jsonb)`,
        [
          actorId,
          taskId,
          JSON.stringify({ approval_task_id: r.id, status: 'open' }),
          JSON.stringify({ approval_task_id: r.id, type: 'wo_acceptance', status: 'approved', title: r.title, detail: r.detail, note, via: where.toLowerCase() }),
        ],
      );
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO comment (task_id, author_principal_id, body, client_visible)
         VALUES ($1, $2, $3, false) RETURNING id::text AS id`,
        [taskId, actorId, body],
      );
      await tx.query(
        `INSERT INTO activity_log
           (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'comment_added', NULL, NULL, $3::jsonb)`,
        [
          actorId,
          taskId,
          JSON.stringify({
            comment_id: ins.rows[0].id,
            client_visible: false,
            approval_task_id: r.id,
            approval: { type: 'wo_acceptance', title: r.title, detail: r.detail, status: 'approved', note },
          }),
        ],
      );
    });
    return true;
  } catch (err) {
    console.error('[approvals] could not settle acceptance for', taskId, err);
    return false;
  }
}

/**
 * Rule 7.1.1: whatever creates a work order — the Ecotrak sync, a CSV import
 * — calls this AFTER its transaction commits with the ids it created. Each
 * one that still has no assignee gets a `wo_acceptance` task, which is the
 * manager's Pending Acceptance queue. A row the creator already assigned
 * (a rule's auto-assign on create, an import column) needs no acceptance.
 * Never throws: the work order is created either way, and a queue that
 * fails to fill must not undo the sync that filled it.
 */
export async function raiseAcceptanceTasks(
  taskIds: string[],
  actorId: string,
  source: AcceptanceSource,
): Promise<number> {
  let raised = 0;
  for (const taskId of taskIds) {
    try {
      const row = await query<{ assignee: string | null }>(
        `SELECT NULLIF(btrim(t.fields->>$2), '') AS assignee
           FROM task t WHERE t.id = $1 AND t.deleted_at IS NULL LIMIT 1`,
        [taskId, K_ASSIGNEE],
      );
      if (!row.rows[0] || row.rows[0].assignee) continue;
      const { created } = await createApprovalTask({
        taskId,
        type: 'wo_acceptance',
        actorId,
        acceptanceSource: source,
      });
      if (created) raised += 1;
    } catch (err) {
      console.error('[approvals] could not raise acceptance for', taskId, err);
    }
  }
  return raised;
}

async function reconcileNteOverride(taskId: string, actorId: string): Promise<void> {
  const open = await query<{ id: string; title: string; detail: Record<string, unknown> | null }>(
    `SELECT id::text AS id, title, detail FROM approval_task
      WHERE task_id = $1 AND type = 'nte_override' AND status = 'open' LIMIT 1`,
    [taskId],
  );
  if (!open.rows[0]) return;
  const m = await costAndNte(taskId);
  if (!m) return;
  const stillOver = m.cost !== null && m.nte !== null && m.cost > m.nte;
  if (stillOver) return;
  // 0083 (#5): a hold raised BEFORE the money moved (a payment that would
  // take Cost past the NTE) stays while that payment is still waiting and
  // its projected cost is still over the NTE as it stands now.
  const d = open.rows[0].detail ?? {};
  if (typeof d.covers === 'number' && m.nte !== null && d.covers > m.nte && (await holdSubjectLive(d))) return;

  const why =
    typeof d.payment_request_id === 'string'
      ? 'The payment it was raised for is no longer waiting'
      : m.cost === null || m.nte === null
        ? 'Cost or NTE was cleared'
        : `Cost ${money(m.cost)} is back within the NTE ${money(m.nte)}`;
  await cancelTask(taskId, open.rows[0].id, 'nte_override', open.rows[0].title, why, actorId);
}

/** 0083: is the payment request or vendor bill a money hold was raised for
    still waiting for the step the hold guards? */
async function holdSubjectLive(d: Record<string, unknown>): Promise<boolean> {
  if (typeof d.payment_request_id === 'string') {
    const r = await query<{ ok: boolean }>(
      `SELECT true AS ok FROM payment_request
        WHERE id = $1::uuid AND deleted_at IS NULL AND status IN ('requested', 'approved') LIMIT 1`,
      [d.payment_request_id],
    );
    return Boolean(r.rows[0]);
  }
  if (typeof d.vendor_bill_id === 'string') {
    const r = await query<{ ok: boolean }>(
      `SELECT true AS ok FROM vendor_bill WHERE id = $1::uuid AND status IN ('received', 'disputed') LIMIT 1`,
      [d.vendor_bill_id],
    );
    return Boolean(r.rows[0]);
  }
  return false;
}

/** 0083: an open over-the-quote or over-what-is-owed hold whose payment or
    bill is gone (rejected, deleted, voided) has nothing left to decide. */
async function reconcileMoneyHolds(taskId: string, actorId: string): Promise<void> {
  const open = await query<{ id: string; type: ApprovalTaskType; title: string; detail: Record<string, unknown> | null }>(
    `SELECT id::text AS id, type, title, detail FROM approval_task
      WHERE task_id = $1 AND type IN ('over_quote', 'bill_over_owed') AND status = 'open'`,
    [taskId],
  );
  for (const r of open.rows) {
    if (await holdSubjectLive(r.detail ?? {})) continue;
    await cancelTask(taskId, r.id, r.type, r.title, 'The payment or bill it was raised for is no longer waiting', actorId, r.detail);
  }
}

/** 0025: an open status-change request whose target the work order now sits
    in (a manager moved it by hand) has nothing left to decide. */
async function reconcileStatusChange(taskId: string, actorId: string): Promise<void> {
  const open = await query<{
    id: string;
    title: string;
    detail: Record<string, unknown> | null;
    to_id: string | null;
    to_name: string | null;
  }>(
    `SELECT a.id::text AS id, a.title, a.detail, a.detail->>'to_status_id' AS to_id, a.detail->>'to_status_name' AS to_name
       FROM approval_task a
      WHERE a.task_id = $1 AND a.type = 'status_change' AND a.status = 'open' LIMIT 1`,
    [taskId],
  );
  const r = open.rows[0];
  if (!r) return;
  // 2026-11-18: a check-in / check-out request is about its visit, not the
  // status (the work order may already sit in the status it leads to). It
  // has nothing left to decide once the visit is gone or already moved.
  const ask = (r.detail as Partial<StatusChangeDetail> | null)?.visit;
  if (ask) {
    const { visitRequestStaleReason } = await import('./visits.js');
    const why = await visitRequestStaleReason(ask);
    if (why) await cancelTask(taskId, r.id, 'status_change', r.title, why, actorId, r.detail);
    return;
  }
  if (!r.to_id) return;
  const cur = await query<{ status_id: string }>(
    `SELECT status_id::text AS status_id FROM task WHERE id = $1 LIMIT 1`,
    [taskId],
  );
  if (!cur.rows[0] || cur.rows[0].status_id !== r.to_id) return;
  await cancelTask(
    taskId,
    r.id,
    'status_change',
    r.title,
    `The work order was moved to ${r.to_name ?? 'the requested status'} directly`,
    actorId,
    r.detail,
  );
}

/** open → cancelled with a reason; one audit row (no comment — nobody decided). */
async function cancelTask(
  taskId: string,
  id: string,
  type: ApprovalTaskType,
  title: string,
  why: string,
  actorId: string,
  detail: Record<string, unknown> | null = null,
): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.query(
      `UPDATE approval_task
          SET status = 'cancelled', decided_by = $1, decided_at = now(), decision_note = $2,
              updated_at = now()
        WHERE id = $3`,
      [actorId, why, id],
    );
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_cancelled', 'approval_task.status', $3::jsonb, $4::jsonb)`,
      [
        actorId,
        taskId,
        JSON.stringify({ approval_task_id: id, status: 'open' }),
        JSON.stringify({ approval_task_id: id, type, status: 'cancelled', title, detail, note: why }),
      ],
    );
  });
}

// ── Status change requests (rules 2.4.1 – 2.4.3, 0025) ──────────────────────

/**
 * Rule 2.6.4: a status-change request that Ecotrak's allowed transitions
 * (rules 2.6.3 / 2.7) would refuse is refused with the rule's own words —
 * at request time, so a manager is never asked, and again at approval
 * time, BEFORE the decision commits, so an approval never lands without
 * its move. It follows ECOTRAK_TRANSITION_MODE like a direct move: only
 * 'block' refuses; in 'warn' (the default while the adapter is inbound-only
 * and the stored Ecotrak status is stale by construction) the move goes
 * through and the status_changed row carries the verdict, and the inbox
 * tags the row from `wo_ecotrak_status` so the manager sees it first.
 */
async function assertEcotrakAllowsMove(taskId: string, targetStatusName: string): Promise<void> {
  // Lazy: config.ts validates the auth env when it loads, and the vitest
  // files import this module with no env at all.
  const { config } = await import('../config.js');
  if (config.ecotrakTransitionMode !== 'block') return;
  const res = await query<{ es: string | null }>(
    `SELECT fields->>'${ECOTRAK_STATUS_KEY}' AS es FROM task WHERE id = $1 LIMIT 1`,
    [taskId],
  );
  const verdict = checkEcotrakTransition(res.rows[0]?.es ?? null, targetStatusName);
  if (!ecotrakTransitionRefused(verdict)) return;
  throw conflict(
    `API Violation: Ecotrack does not allow this status transition. ${describeEcotrakRefusal(verdict)}`,
    { code: 'ECOTRAK_TRANSITION', ecotrak: verdict },
  );
}

/**
 * Rule 2.4.1: a person who may only REQUEST a status change (work_orders/
 * status:create without :edit) asks here. One open request per work order —
 * asking again replaces the target and makes the request theirs. The
 * automations engine does not react: nothing on the work order changed yet.
 */
export async function requestStatusChange(
  taskId: string,
  toStatusId: string,
  actor: ActingPrincipal,
  /** 2026-12-17 · required for Assessment Sched / Job Sched. */
  scheduledDate?: string | null,
): Promise<{ item: ApprovalTask; created: boolean }> {
  requirePerm(actor, STATUS_PERM_KEY, 'create', 'You cannot request status changes');
  await assertNoOtherVisitRequest(taskId, null);
  // Rules 11.2.1 / 11.2.2: a request for a move the gate would refuse is
  // refused here, with the same sentence a direct move gets — a manager is
  // never asked to approve something the system will then block.
  const to = await query<{ name: string; request_hidden: boolean }>(
    `SELECT name, request_hidden FROM status WHERE id = $1 LIMIT 1`,
    [toStatusId],
  );
  if (to.rows[0]) {
    // 0091 (Elise, 2026-10-22): the "!!" statuses are a manager's call. The
    // menu never offers them to a request-mode person; the API refuses the
    // ask too, so the bulk bar or a typed call cannot slip one through.
    if (to.rows[0].request_hidden) {
      throw conflict(describeRequestHidden(to.rows[0].name), {
        code: STATUS_REQUEST_HIDDEN_CODE,
        status_name: to.rows[0].name,
      });
    }
    // 2026-12-24 (Elise): nobody asks to move a completed work order.
    await assertHandMove({ query }, [taskId], to.rows[0].name, actor);
    await assertStatusGate({ query }, taskId, to.rows[0].name);
    // 2026-11-30: On Site only while checked in (in needs a check-in, out a check-out).
    await assertOnSiteMove({ query }, taskId, to.rows[0].name);
    // Rule 2.6.4, at request time.
    await assertEcotrakAllowsMove(taskId, to.rows[0].name);
    // BRD 2.7: a move the portal's steps refuse is refused up front.
    await assertStatusOrder({ query }, taskId, to.rows[0].name, undefined, actor.id);
  }
  const { scheduledDateForMove } = await import('./scheduledDate.js');
  const raised = await createApprovalTask({
    taskId,
    type: 'status_change',
    actorId: actor.id,
    toStatusId,
    scheduledDate: await scheduledDateForMove(to.rows[0]?.name, scheduledDate),
  });
  // 2026-12-01 (Elise): the work order's TL, ATL and AM hear about the ask.
  const { notifyStatusRequested } = await import('./requestNotices.js');
  await notifyStatusRequested(raised.item, { id: actor.id, name: actor.name });
  return raised;
}

// ── Check-in / check-out requests (Elise, 2026-11-18) ───────────────────────

export const VISIT_REQUEST_PENDING_CODE = 'VISIT_REQUEST_PENDING';

/** A work order holds one open status request, and a new ask replaces it —
    which must never silently drop a check-in / check-out waiting for a
    manager. 409 while one is open on another visit (`exceptVisitId`) or, for
    a plain status request (null), on any visit: withdraw it first. */
async function assertNoOtherVisitRequest(taskId: string, exceptVisitId: string | null): Promise<void> {
  const res = await query<{ detail: Partial<StatusChangeDetail> | null }>(
    `SELECT detail FROM approval_task
      WHERE task_id = $1 AND type = 'status_change' AND status = 'open' AND detail ? 'visit' LIMIT 1`,
    [taskId],
  );
  const v = res.rows[0]?.detail?.visit;
  if (!v || (exceptVisitId && v.visit_id === exceptVisitId)) return;
  throw conflict(`${visitRequestLabel(v)} is waiting for a manager — withdraw it before asking for something else`, {
    code: VISIT_REQUEST_PENDING_CODE,
  });
}

export interface VisitRequestPlan {
  from: { id: string; name: string };
  to: { id: string; name: string };
  /** false when the work order already sits where the visit leads (or the
      visit type leads nowhere): the request is for the stamp alone. */
  moves: boolean;
}

/**
 * Where a check-in / check-out leads, and whether a status request for that
 * move would be refused — asked when the request is sent and again when it
 * is approved, with the sentences a status request gets: Managers only
 * statuses, the status gates (a check-out counting as the Done gate's
 * check-out), Ecotrak in block mode and the portal's steps.
 */
export async function visitRequestPlan(
  taskId: string,
  action: VisitRequestDetail['action'],
  visitType: string,
  outcome: VisitRequestDetail['outcome'],
  /** The visit asked about; null for a visit not logged yet. */
  visitId: string | null,
): Promise<VisitRequestPlan> {
  await assertNoOtherVisitRequest(taskId, visitId);
  const cur = await query<{ id: string; name: string }>(
    `SELECT s.id::text AS id, s.name FROM task t JOIN status s ON s.id = t.status_id
      WHERE t.id = $1 AND t.deleted_at IS NULL LIMIT 1`,
    [taskId],
  );
  const from = cur.rows[0];
  if (!from) throw new ApiError('NOT_FOUND', 'Work order not found');
  // 2026-12-24 (Elise): no check-in on a completed work order; a check-out
  // still owed there is stamped and moves nothing.
  if (isCompletedLockStatus(from.name)) {
    if (action === 'check_in') throw conflict(checkInLockedText(from.name)!, { code: STATUS_LOCKED_CODE });
    return { from, to: from, moves: false };
  }
  const targetName = action === 'check_in' ? onSiteStatusNameForVisitType(visitType) : checkOutStatusName(outcome);
  if (!targetName) return { from, to: from, moves: false };
  const hit = await query<{ id: string; name: string; request_hidden: boolean }>(
    `SELECT id::text AS id, name, request_hidden FROM status WHERE lower(name) = lower($1) LIMIT 1`,
    [targetName],
  );
  const target = hit.rows[0];
  if (!target) throw conflict(`There is no "${targetName}" status to move the work order to`, { status_name: targetName });
  if (target.id === from.id) return { from, to: from, moves: false };
  if (target.request_hidden) {
    throw conflict(describeRequestHidden(target.name), { code: STATUS_REQUEST_HIDDEN_CODE, status_name: target.name });
  }
  if (action === 'check_out') await assertCheckOutGate({ query }, taskId, target.name);
  else await assertStatusGate({ query }, taskId, target.name);
  await assertEcotrakAllowsMove(taskId, target.name);
  await assertStatusOrder({ query }, taskId, target.name);
  return { from, to: { id: target.id, name: target.name }, moves: true };
}

/** Raise (or re-target — one open status request per work order) the
    check-in / check-out request. `plan` is visitRequestPlan's answer. */
export async function raiseVisitRequest(
  taskId: string,
  plan: VisitRequestPlan,
  visit: VisitRequestDetail,
  actor: ActingPrincipal,
): Promise<{ item: ApprovalTask; created: boolean }> {
  requirePerm(actor, STATUS_PERM_KEY, 'create', 'You cannot request status changes');
  await assertNoOtherVisitRequest(taskId, visit.visit_id);
  const label = visitRequestLabel(visit);
  const title = plan.moves
    ? `${label} requested: ${plan.from.name} → ${plan.to.name}`
    : `${label} requested`;
  const detail: StatusChangeDetail = {
    from_status_id: plan.from.id,
    from_status_name: plan.from.name,
    to_status_id: plan.to.id,
    to_status_name: plan.to.name,
    visit,
  };
  const raised = await createApprovalTask({
    taskId,
    type: 'status_change',
    actorId: actor.id,
    preset: { title, detail: { ...detail } },
  });
  const { notifyStatusRequested } = await import('./requestNotices.js');
  await notifyStatusRequested(raised.item, { id: actor.id, name: actor.name });
  return raised;
}

/**
 * The requester says they saw the decision (rule 2.4.3's "notify"): the row
 * leaves their My requests. An approver may acknowledge on their behalf.
 */
export async function acknowledgeApprovalTask(id: string, actor: ActingPrincipal): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  if (cur.status !== 'approved' && cur.status !== 'rejected') {
    throw badRequest(`Only a decided task can be acknowledged; this one is ${cur.status}`, { status: cur.status });
  }
  if (cur.acknowledged_at) return cur;
  const own = cur.created_by?.id === actor.id;
  if (!own) requireDecide(actor, cur.type, 'acknowledge');
  await withTransaction(async (tx) => {
    await tx.query(
      `UPDATE approval_task SET acknowledged_by = $1, acknowledged_at = now(), updated_at = now() WHERE id = $2`,
      [actor.id, id],
    );
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'approval_task_acknowledged', 'approval_task.acknowledged', NULL, $3::jsonb)`,
      [
        actor.id,
        cur.task_id,
        JSON.stringify({ approval_task_id: id, type: cur.type, status: cur.status, title: cur.title, detail: cur.detail }),
      ],
    );
  });
  return getApprovalTask(id);
}

/** The requester (or an approver) takes an open request back. */
export async function withdrawApprovalTask(id: string, actor: ActingPrincipal): Promise<ApprovalTask> {
  const cur = await getApprovalTask(id);
  if (cur.status !== 'open') {
    throw badRequest(`This task is already ${cur.status}`, { status: cur.status });
  }
  const own = cur.created_by?.id === actor.id;
  if (!own) requireDecide(actor, cur.type, 'withdraw');
  await cancelTask(cur.task_id, id, cur.type, cur.title, `Withdrawn by ${actor.name}`, actor.id, cur.detail);
  return getApprovalTask(id);
}

/** What waits on the work orders this Operations Admin holds (the OP Admin
    field): the approvals, quotes and payment requests of the sections they may
    see — what their For me lane lists. */
async function opAdminWaiting(viewer: ActingPrincipal, allow: ReturnType<typeof allowFor>): Promise<number> {
  const sees = (s: ApprovalSectionKey) => allow(approvalSectionPermKey(s), 'view');
  const count = async (from: (p: Params) => string): Promise<number> => {
    const p = new Params();
    const sql = from(p);
    const scope = woScopeSql(viewer, p);
    const seat = assignedToSql(p.add(viewer.name), 't', [OA_SEAT_KEY]);
    const res = await query<{ n: number | string }>(
      `SELECT count(*)::int AS n ${sql} AND t.deleted_at IS NULL AND ${seat} ${scope ? `AND ${scope}` : ''}`,
      p.values,
    );
    return Number(res.rows[0]?.n ?? 0);
  };
  const types = INBOX_TASK_TYPES.filter((t) => t !== 'wo_acceptance' && sees(approvalSectionOf(t)));
  let n = 0;
  if (types.length) {
    n += await count((p) => `FROM approval_task a JOIN task t ON t.id = a.task_id WHERE a.status = 'open' AND a.type = ANY(${p.add(types)}::text[])`);
  }
  if (allow('quotes', 'view') && sees('quotes')) {
    n += await count(() => `FROM quote q JOIN task t ON t.id = q.task_id WHERE ${QUOTE_WAITING_SQL}`);
  }
  if (allow('payments', 'view') && sees('payments')) {
    n += await count(() => `FROM payment_request pr JOIN task t ON t.id = pr.task_id WHERE pr.status = 'requested' AND pr.deleted_at IS NULL`);
  }
  return n;
}

const INBOX_TASK_TYPES = ['wo_acceptance', 'nte_override', 'over_quote', 'bill_over_owed', 'status_change', 'snooze_request', 'rate_change', 'manager_review'] as ApprovalTaskType[];

/** 2026-12-29 · what waits on the work orders someone is assigned to, in the
    kinds they decide only there. Never their own requests. */
async function assignedWaiting(viewer: ActingPrincipal): Promise<number> {
  const own = assignedSections(viewer) as string[];
  if (own.length === 0) return 0;
  const count = async (sql: (p: Params, me: string) => string): Promise<number> => {
    const p = new Params();
    const head = sql(p, p.add(viewer.id));
    const scope = woScopeSql(viewer, p);
    const res = await query<{ n: number | string }>(`${head} AND t.deleted_at IS NULL AND ${approverSeatSql(viewer, p)} ${scope ? `AND ${scope}` : ''}`, p.values);
    return Number(res.rows[0]?.n ?? 0);
  };
  const types = INBOX_TASK_TYPES.filter((t) => own.includes(approvalSectionOf(t)) && (t !== 'over_quote' || mayDecideOverQuote(viewer.role, viewer.isSuperAdmin)));
  const parts = await Promise.all([
    types.length
      ? count((p, me) => `SELECT count(*)::int AS n FROM approval_task a JOIN task t ON t.id = a.task_id
          WHERE a.status = 'open' AND a.type = ANY(${p.add(types)}::text[]) AND a.created_by IS DISTINCT FROM ${me}`)
      : 0,
    own.includes('quotes')
      ? count((_p, me) => `SELECT count(*)::int AS n FROM quote q JOIN task t ON t.id = q.task_id
          WHERE ${QUOTE_WAITING_SQL} AND COALESCE(q.submitted_by, q.created_by) IS DISTINCT FROM ${me}`)
      : 0,
    own.includes('payments')
      ? count((_p, me) => `SELECT count(*)::int AS n FROM payment_request pr JOIN task t ON t.id = pr.task_id
          WHERE pr.status = 'requested' AND pr.deleted_at IS NULL AND pr.requested_by IS DISTINCT FROM ${me}`)
      : 0,
    own.includes('purchases')
      ? count((_p, me) => `SELECT count(*)::int AS n FROM purchase_request r JOIN task t ON t.id = r.task_id
          WHERE r.status = 'submitted' AND r.requested_by IS DISTINCT FROM ${me}`)
      : 0,
  ]);
  return parts.reduce<number>((a, b) => a + b, 0);
}

/**
 * The sidebar badge: what waits on this person. Approvers count the open
 * tasks in the sections they may decide; requesters count their own decided
 * requests not yet acknowledged. (Quotes and payments waiting are not
 * counted here — they have their own pages and badges are for the inbox.)
 */
export async function approvalCounts(viewer: ActingPrincipal): Promise<ApprovalCounts> {
  const allow = allowFor(viewer);
  const decideTypes = INBOX_TASK_TYPES.filter(
    (t) => allow(approvalSectionPermKey(approvalSectionOf(t)), 'approve'),
  );
  const p = new Params();
  const me = p.add(viewer.id);
  const scope = woScopeSql(viewer, p);
  const limited = entityOnlyScope(viewer) !== null;
  const scopeSql = !scope ? '' : limited ? `AND ${scope}` : `AND (${scope} OR a.created_by = ${me})`;
  const res = await query<{ type: ApprovalTaskType; status: ApprovalTaskStatus; mine: boolean; acked: boolean; n: number | string }>(
    `SELECT a.type, a.status, (a.created_by = ${me}) AS mine, (a.acknowledged_at IS NOT NULL) AS acked, count(*)::int AS n
       FROM approval_task a JOIN task t ON t.id = a.task_id
      WHERE t.deleted_at IS NULL
        AND (a.status = 'open' OR (a.created_by = ${me} AND a.acknowledged_at IS NULL))
        ${scopeSql} ${onTheJobSql(viewer, p)}
      GROUP BY 1, 2, 3, 4`,
    p.values,
  );
  let to_decide = 0;
  let to_accept = 0;
  let to_acknowledge = 0;
  for (const r of res.rows) {
    const n = Number(r.n);
    // New work orders have their own queue (Incoming) and their own badge.
    if (r.status === 'open' && r.type === 'wo_acceptance') {
      if (decideTypes.includes(r.type)) to_accept += n;
    } else if (r.status === 'open' && decideTypes.includes(r.type)) to_decide += n;
    if ((r.status === 'approved' || r.status === 'rejected') && r.mine && !r.acked) to_acknowledge += n;
  }
  // Elise, 2026-12-16 · an Operations Admin's For me lane is everything waiting
  // on the work orders they are OP Admin of (`inForMeLane`); so is their badge.
  if (viewer.role === OA_ROLE_CODE && !viewer.isSuperAdmin) {
    return { to_decide: await opAdminWaiting(viewer, allow), to_accept, to_acknowledge };
  }
  // The inbox's "For me" lane also holds the quotes and technician payments
  // waiting on this person; the badge counts what that lane shows.
  // These two statements get their OWN parameters: the list above binds the
  // viewer's id as $1, which neither of these uses, and Postgres refuses a
  // bound parameter the statement never mentions (it cannot type it) — that
  // was a 500 on the badge for everyone who approves quotes or payments.
  const qp = new Params();
  // Elise 2026-11-16: the badge counts what the inbox shows by default — the
  // work orders the person is on.
  const moneyScope = woScopeSql({ ...viewer, assignedOnly: true }, qp);
  const only = moneyScope ? `AND ${moneyScope}` : '';
  if (allow('quotes', 'approve') && allow(approvalSectionPermKey('quotes'), 'view')) {
    const q = await query<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM quote q JOIN task t ON t.id = q.task_id
        WHERE ${QUOTE_WAITING_SQL}
          AND t.deleted_at IS NULL ${only}`,
      qp.values,
    );
    to_decide += Number(q.rows[0]?.n ?? 0);
  }
  if (allow('payments', 'approve') && allow(approvalSectionPermKey('payments'), 'view')) {
    const pr = await query<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM payment_request pr JOIN task t ON t.id = pr.task_id
        WHERE pr.status = 'requested' AND pr.deleted_at IS NULL AND t.deleted_at IS NULL ${only}`,
      qp.values,
    );
    to_decide += Number(pr.rows[0]?.n ?? 0);
  }
  // Elise, 2026-11-09: submitted purchase requests wait in the inbox too. One
  // with no work order follows no work-order scope, as on the Purchasing list.
  if (allow(PURCHASING_PERM.requests, 'approve') && allow(approvalSectionPermKey('purchases'), 'view')) {
    const scoped = !moneyScope ? '' : limited ? `AND r.task_id IS NOT NULL AND ${moneyScope}` : `AND (r.task_id IS NULL OR ${moneyScope})`;
    const pu = await query<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM purchase_request r LEFT JOIN task t ON t.id = r.task_id
        WHERE r.status = 'submitted' ${scoped}`,
      qp.values,
    );
    to_decide += Number(pu.rows[0]?.n ?? 0);
  }
  to_decide += await assignedWaiting(viewer);
  return { to_decide, to_accept, to_acknowledge };
}
