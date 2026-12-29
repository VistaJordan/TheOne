// Rules 11.2.1 / 11.2.2 — the "Quoting & Parts" gate, database half.
// (11.2.1 widened 2026-10-22: Quote Ready also needs the quote submitted and
// one approved picture — since 2026-12-20 an approved BEFORE picture —
// quoteGateMissingFor below.)
//
// The vocabulary (which status opens which gate, what "filled" means, the
// sentence) is in @theone/shared statusGates.ts; this file answers the
// question against the rows and throws the 409. Called from every path that
// moves a status: changeStatus (the single move, an approval-driven move and
// an automation's status action all go through it), bulkUpdate (writes the
// status itself), requestStatusChange (a request for a move the gate would
// refuse is refused up front, so a manager is never asked to approve one)
// and decide (asked again at approval time, before the decision commits,
// because the quote or the parts may have been emptied since the request).

import {
  BFI_KEY,
  DISPATCHER_COMPLETED_STATUS_NAME,
  isBfiJob,
  FINAL_COST_KEY,
  NO_CHARGE_KEY,
  NO_COST_KEY,
  ON_HOLD_KEY,
  NOT_FULLY_PAID_KEY,
  quoteClientApprovalOwed,
  quoteCorrectedForBfi,
  technicianPaid,
  CHECK_IN_REQUIRED_CODE,
  CHECK_OUT_REQUIRED_CODE,
  describeOnSiteMoveProblem,
  onSiteMoveProblem,
  INVOICING_GATED_STATUS_NAMES,
  PARTS_REQUIRED_KEY,
  STATUS_GATE_ERROR_CODE,
  describeGateHold,
  describeStatusGate,
  flagTicked,
  gateHoldingField,
  isDoneStatus,
  isOpsCompletedStatus,
  opsGateMissing,
  quoteCorrected,
  quoteGateMissing,
  quoteSubmitted,
  statusHoldsQuote,
  partsGateMet,
  TECH_BUYS_PARTS_KEY,
  statusGateFor,
  type GateCheck,
  type OpsGateCheck,
  type OpsPending,
  type QuoteGateCheck,
  type StatusGate,
} from '@theone/shared';
import type { Queryable } from '../db.js';
import { ApiError } from '../errors.js';

/* 2026-12-10 (Elise) · the imported-Client-Quote exemption is gone: a work
   order imported from ClickUp with its Client Quote text and no quote on the
   Quote tab no longer passes the quote steps (WO-44576 reached Ops Completed
   on it with the client's approval still owed). Only No Charge waives them. */

/**
 * 0228 (Elise, 2026-12-09) · the work orders with No Charge ticked: we do not
 * charge the client, so no status waits for a quote. Whatever the Quote tab
 * holds (nothing, a draft, a quote sent back), every quote step passes —
 * data, submitted, corrected, the client's approval. Unticking hands the
 * question back to the quote.
 */
export async function noChargeTaskIds(q: Queryable, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const res = await q.query<{ task_id: string }>(
    `SELECT t.id::text AS task_id
       FROM task t
      WHERE t.id = ANY($1::uuid[])
        AND lower(COALESCE(t.fields ->> $2, '')) = 'true'`,
    [ids, NO_CHARGE_KEY],
  );
  return new Set(res.rows.map((r) => r.task_id));
}

/** The quote steps pass without a quote: No Charge (the only waiver since 2026-12-10). */
async function quoteWaivedTaskIds(q: Queryable, ids: readonly string[]): Promise<Set<string>> {
  return noChargeTaskIds(q, ids);
}

/** The ids in `ids` whose quote contains data — a line item or a non-blank
    scope line in any section. An empty draft does not count (11.2.1). No
    Charge counts (0228: there is no quote to wait for). */
export async function quoteFilledTaskIds(q: Queryable, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const waived = await quoteWaivedTaskIds(q, ids);
  const res = await q.query<{ task_id: string }>(
    `SELECT DISTINCT q.task_id::text AS task_id
       FROM quote q
       JOIN quote_section s ON s.quote_id = q.id
       LEFT JOIN quote_line l ON l.section_id = s.id
      WHERE q.task_id = ANY($1::uuid[])
        AND (l.id IS NOT NULL
             OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(s.scope_lines) AS sl(v)
                         WHERE btrim(sl.v) <> ''))`,
    [ids],
  );
  return new Set([...waived, ...res.rows.map((r) => r.task_id)]);
}

/** The types of the visits checked in and not yet checked out. */
export async function openVisitTypes(q: Queryable, taskId: string): Promise<(string | null)[]> {
  const res = await q.query<{ visit_type: string | null }>(
    `SELECT visit_type FROM wo_visit WHERE task_id = $1 AND checked_in_at IS NOT NULL AND checked_out_at IS NULL`,
    [taskId],
  );
  return res.rows.map((r) => r.visit_type);
}

/**
 * Elise, 2026-11-30 (widens 2026-11-09's request-only check): On Site only
 * while a technician is checked in. A move INTO On Site needs a visit of the
 * matching type checked in and not checked out (409 CHECK_IN_REQUIRED); a move
 * anywhere else while a visit is still checked in needs its check-out first
 * (409 CHECK_OUT_REQUIRED). Everyone is asked: a person's move, a request and
 * its approval, bulk edit, Cancel. Not the automatic moves (see changeStatus),
 * nor On Site (Assessment) → On Site (Job), which is free (2026-12-15).
 */
export async function assertOnSiteMove(q: Queryable, taskId: string, targetStatusName: string): Promise<void> {
  const cur = await q.query<{ name: string }>(
    `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
    [taskId],
  );
  const problem = onSiteMoveProblem(targetStatusName, await openVisitTypes(q, taskId), cur.rows[0]?.name);
  const message = describeOnSiteMoveProblem(problem, targetStatusName);
  if (problem && message) {
    throw new ApiError('CONFLICT', message, {
      code: problem === 'check_in' ? CHECK_IN_REQUIRED_CODE : CHECK_OUT_REQUIRED_CODE,
      status: targetStatusName,
    });
  }
}

/**
 * Rule 11.2.1 (as widened on 2026-10-22) against the rows, for several work
 * orders at once: what the Quote Ready gate finds missing on each. The
 * quote's data is the 11.2.1 question above; "submitted" is the quote row's
 * status having left draft (one quote per task, 0003); the picture is an
 * attachment with a file in storage, review_status = 'approved' (the 1.3.x
 * review — whoever approved it) and filed as Before (kind = 'before', since
 * 2026-12-20, Elise; any approved image until then). A
 * work order with no quote row is missing the quote.
 */
export async function quoteGateMissingFor(q: Queryable, ids: readonly string[]): Promise<Map<string, QuoteGateCheck[]>> {
  const out = new Map<string, QuoteGateCheck[]>();
  if (ids.length === 0) return out;
  const filled = await quoteFilledTaskIds(q, ids);
  const waived = await quoteWaivedTaskIds(q, ids);
  const res = await q.query<{ task_id: string; quote_status: string | null; approved_before_photos: number | string }>(
    `SELECT t.id::text AS task_id,
            (SELECT q.status FROM quote q WHERE q.task_id = t.id LIMIT 1) AS quote_status,
            (SELECT count(*) FROM attachment a
              WHERE a.task_id = t.id
                AND a.review_status = 'approved'
                AND a.storage_key IS NOT NULL
                AND a.kind = 'before') AS approved_before_photos
       FROM task t
      WHERE t.id = ANY($1::uuid[])`,
    [ids],
  );
  for (const r of res.rows) {
    out.set(
      r.task_id,
      quoteGateMissing({
        quoteFilled: filled.has(r.task_id),
        quoteSubmitted: quoteSubmitted(r.quote_status) || waived.has(r.task_id),
        approvedBeforePhotos: Number(r.approved_before_photos ?? 0),
      }),
    );
  }
  return out;
}

/**
 * What one work order still lacks for Ops Completed (2026-12-03), and whether
 * it sat in Done before that status existed (0194). The check-out is any visit
 * with both stamps, since a planned return trip after a finished job must not
 * undo the job; No Charge waives the quote steps.
 */
export async function opsPendingFor(q: Queryable, taskId: string): Promise<OpsPending> {
  const res = await q.query<{
    visit_complete: boolean;
    bfi: unknown;
    quote_status: string | null;
    quote_path: string | null;
    job_payment: boolean;
    any_payment: boolean;
    any_request: boolean;
    not_fully_paid: unknown;
    no_cost: unknown;
    on_hold: unknown;
    cost: unknown;
    approved_kinds: string[] | null;
    done_before_ops: boolean;
    current_status: string | null;
    entered_dc_from: string | null;
    last_left: string | null;
  }>(
    `SELECT EXISTS (SELECT 1 FROM wo_visit v
                     WHERE v.task_id = t.id
                       AND v.checked_in_at IS NOT NULL
                       AND v.checked_out_at IS NOT NULL) AS visit_complete,
            t.fields -> $2::text AS bfi,
            (SELECT q.status FROM quote q WHERE q.task_id = t.id LIMIT 1) AS quote_status,
            (SELECT q.correction_path FROM quote q WHERE q.task_id = t.id LIMIT 1) AS quote_path,
            EXISTS (SELECT 1 FROM payment_request p
                     WHERE p.task_id = t.id AND p.deleted_at IS NULL
                       AND p.status IN ('approved', 'paid') AND upper(btrim(p.purpose)) LIKE 'J%') AS job_payment,
            EXISTS (SELECT 1 FROM payment_request p
                     WHERE p.task_id = t.id AND p.deleted_at IS NULL
                       AND p.status IN ('approved', 'paid')) AS any_payment,
            EXISTS (SELECT 1 FROM payment_request p
                     WHERE p.task_id = t.id AND p.deleted_at IS NULL) AS any_request,
            t.fields -> $3::text AS not_fully_paid,
            t.fields -> $4::text AS cost,
            t.fields -> $5::text AS no_cost,
            t.fields -> $7::text AS on_hold,
            ARRAY(SELECT DISTINCT a.kind
                    FROM attachment a
                   WHERE a.task_id = t.id
                     AND a.review_status = 'approved'
                     AND a.kind IS NOT NULL
                     AND a.storage_key IS NOT NULL) AS approved_kinds,
            t.done_before_ops,
            (SELECT s.name FROM status s WHERE s.id = t.status_id) AS current_status,
            -- 2026-12-09 · where Dispatcher Completed was entered from (a BFI job
            -- keeps its BFI rules there).
            (SELECT a.before ->> 'status_name' FROM activity_log a
              WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                AND a.action = 'status_changed' AND a.after ->> 'status_name' = $6
              ORDER BY a.id DESC LIMIT 1) AS entered_dc_from,
            (SELECT a.before ->> 'status_name' FROM activity_log a
              WHERE a.entity_type = 'task' AND a.entity_id = t.id::text
                AND a.action = 'status_changed'
              ORDER BY a.id DESC LIMIT 1) AS last_left
       FROM task t
      WHERE t.id = $1
      LIMIT 1`,
    [taskId, BFI_KEY, NOT_FULLY_PAID_KEY, FINAL_COST_KEY, NO_COST_KEY, DISPATCHER_COMPLETED_STATUS_NAME, ON_HOLD_KEY],
  );
  const row = res.rows[0];
  // 2026-12-09 (Elise) · the BFI status counts as much as the Bill For
  // Incurred box: no payment and no after photo (a before photo + sign-off).
  const bfi = isBfiJob({
    bfiField: row?.bfi,
    currentStatus: row?.current_status,
    enteredDispatcherCompletedFrom: row?.entered_dc_from,
  });
  const quoteFilled = (await quoteFilledTaskIds(q, [taskId])).has(taskId);
  // 0228 · No Charge: no quote step is asked, the client's approval included.
  const noCharge = (await noChargeTaskIds(q, [taskId])).has(taskId);
  return {
    missing: opsGateMissing({
      visitComplete: Boolean(row?.visit_complete),
      quoteFilled,
      quoteSubmitted: quoteSubmitted(row?.quote_status) || noCharge,
      // Elise, 2026-12-14 · a BFI job is never decided by the client: the
      // manager's correction is the last quote step, and a quote sent before
      // the job became BFI waits for that correction.
      quoteCorrected: (bfi ? quoteCorrectedForBfi(row?.quote_status) : quoteCorrected(row?.quote_status)) || noCharge,
      clientApprovalOwed: !noCharge && !bfi && quoteClientApprovalOwed(row?.quote_status, row?.quote_path),
      paid: technicianPaid({
        jobPayment: row?.job_payment === true,
        anyPayment: row?.any_payment === true,
        anyRequest: row?.any_request === true,
        bfi,
        notFullyPaid: row?.not_fully_paid,
        noCost: row?.no_cost,
        cost: row?.cost,
      }),
      // Only files that are really in storage count.
      proof: { bfi, approvedKinds: row?.approved_kinds ?? [] },
      onHold: flagTicked(row?.on_hold),
    }),
    done_before_ops: row?.done_before_ops === true,
    bfi,
    taken_out: isOpsCompletedStatus(row?.last_left),
  };
}

/** What the `done`, `ops` or `billing` gate finds missing on one work order. */
export async function completionGateMissing(
  q: Queryable,
  taskId: string,
  gate: 'done' | 'ops' | 'billing',
  currentStatusName: string | null | undefined,
): Promise<GateCheck[]> {
  const pending = await opsPendingFor(q, taskId);
  if (gate === 'ops') return pending.missing;
  if (gate === 'done') return pending.missing.filter((m: OpsGateCheck) => m === 'visit');
  // In Done since before 0194: billed from there, as it always was.
  return isDoneStatus(currentStatusName) && pending.done_before_ops ? [] : ['ops_completed'];
}

/**
 * Why a move of ONE work order into `targetStatusName` would be refused, or
 * null when it may go ahead. `partsValue` lets a caller that already holds
 * (or is about to write) the bag value skip the read — the bulk editor may
 * set Parts Required and the status in the same patch. `missing` says which
 * checks failed.
 */
export async function statusGateBlocker(
  q: Queryable,
  taskId: string,
  targetStatusName: string,
  partsValue?: unknown,
  currentStatusName?: string | null,
): Promise<{ gate: StatusGate; message: string; missing?: GateCheck[] } | null> {
  // The billing statuses open from Ops Completed (or each other), so the
  // current status is read when the caller did not say.
  let current = currentStatusName;
  const n = targetStatusName.trim().toLowerCase();
  if (current === undefined && INVOICING_GATED_STATUS_NAMES.some((s) => s.toLowerCase() === n)) {
    const res = await q.query<{ name: string }>(
      `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1 LIMIT 1`,
      [taskId],
    );
    current = res.rows[0]?.name ?? null;
  }
  const gate = statusGateFor(targetStatusName, current);
  if (!gate) return null;
  if (gate === 'done' || gate === 'ops' || gate === 'billing') {
    const missing = await completionGateMissing(q, taskId, gate, current);
    return missing.length === 0
      ? null
      : { gate, message: describeStatusGate(gate, targetStatusName, missing), missing };
  }
  if (gate === 'quote') {
    const missing = (await quoteGateMissingFor(q, [taskId])).get(taskId) ?? ['quote'];
    return missing.length === 0
      ? null
      : { gate, message: describeStatusGate(gate, targetStatusName, missing), missing };
  }
  // 2026-12-02 · the parts request, or (Waiting for Parts) the tech-buys tick.
  const res = await q.query<{ parts: unknown; tech: unknown }>(
    `SELECT fields -> $2::text AS parts, fields -> $3::text AS tech FROM task WHERE id = $1 LIMIT 1`,
    [taskId, PARTS_REQUIRED_KEY, TECH_BUYS_PARTS_KEY],
  );
  const ok = partsGateMet(targetStatusName, partsValue !== undefined ? partsValue : (res.rows[0]?.parts ?? null), res.rows[0]?.tech ?? null);
  return ok ? null : { gate, message: describeStatusGate(gate, targetStatusName) };
}

/** Throws the 409 (`details.code = STATUS_GATE`, `details.gate`) when the
    gate refuses the move. */
export async function assertStatusGate(
  q: Queryable,
  taskId: string,
  targetStatusName: string,
  partsValue?: unknown,
  currentStatusName?: string | null,
): Promise<void> {
  const blocked = await statusGateBlocker(q, taskId, targetStatusName, partsValue, currentStatusName);
  if (blocked) {
    throw new ApiError('CONFLICT', blocked.message, {
      code: STATUS_GATE_ERROR_CODE,
      gate: blocked.gate,
      status: targetStatusName,
      ...(blocked.missing ? { missing: blocked.missing } : {}),
    });
  }
}

/**
 * 2026-11-18 (Elise) · a check-out request is asked what a status request for
 * its target is asked — except the Done gate's "a visit that checked in and
 * out", which the check-out being requested is: it is stamped the moment the
 * request is approved, before the move. Same 409 as assertStatusGate.
 */
export async function assertCheckOutGate(q: Queryable, taskId: string, targetStatusName: string): Promise<void> {
  const blocked = await statusGateBlocker(q, taskId, targetStatusName);
  if (!blocked) return;
  let message = blocked.message;
  let missing = blocked.missing;
  if (blocked.gate === 'done' && missing) {
    missing = missing.filter((m) => m !== 'visit');
    if (missing.length === 0) return;
    message = describeStatusGate('done', targetStatusName, missing);
  }
  throw new ApiError('CONFLICT', message, {
    code: STATUS_GATE_ERROR_CODE,
    gate: blocked.gate,
    status: targetStatusName,
    ...(missing ? { missing } : {}),
  });
}

// ── M3 (Wave C) · a gated status holds its field ─────────────────────────────

/** 409 STATUS_GATE (`details.held = true`) when the write would empty what
    the work order's current status was gated on. `labelOf` names the field
    as the person called it. */
export function assertGateHoldsFields(
  currentStatusName: string | null | undefined,
  patch: readonly { jsonKey: string; value: unknown }[],
  labelOf: (jsonKey: string) => string = (k) => k,
  woNumber?: string,
  /** The bag before this save; the patch is laid over it (2026-12-02). */
  bagBefore?: Record<string, unknown> | null,
): void {
  const bagAfter: Record<string, unknown> = { ...(bagBefore ?? {}) };
  for (const p of patch) bagAfter[p.jsonKey] = p.value;
  for (const p of patch) {
    const gate = gateHoldingField(currentStatusName, p.jsonKey, p.value, bagAfter);
    if (!gate) continue;
    const status = currentStatusName ?? '';
    throw new ApiError('CONFLICT', `${woNumber ? `${woNumber}: ` : ''}${describeGateHold(`"${labelOf(p.jsonKey)}"`, status)}`, {
      code: STATUS_GATE_ERROR_CODE,
      gate,
      status,
      held: true,
      field: p.jsonKey,
      ...(woNumber ? { wo_numbers: [woNumber] } : {}),
    });
  }
}

/** M3 for the quote: 409 when a quote write leaves the quote without data
    while the work order sits in Quote Ready or in Ops Completed or later. Asked on the
    quote's own transaction after the write, so a refusal rolls it back. */
export async function assertQuoteHeld(q: Queryable, taskId: string): Promise<void> {
  const res = await q.query<{ name: string }>(
    `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1 LIMIT 1`,
    [taskId],
  );
  const status = res.rows[0]?.name ?? null;
  if (!statusHoldsQuote(status)) return;
  if ((await quoteFilledTaskIds(q, [taskId])).has(taskId)) return;
  throw new ApiError('CONFLICT', describeGateHold('The quote', status ?? ''), {
    code: STATUS_GATE_ERROR_CODE,
    gate: 'quote',
    status,
    held: true,
  });
}
