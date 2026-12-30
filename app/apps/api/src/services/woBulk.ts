// Bulk edit, CSV export and CSV import for work orders.
//
// These three belong together because they share one rule: a change that
// touches many rows must still leave the same audit trail as the change that
// touches one. Every mutation below writes an `activity_log` row per work order
// per field, exactly as the single-row status path does — a bulk edit is a
// shortcut for the operator, not a hole in the record.
//
// Reads that need no lock run on the pool first; the bag is read FOR NO KEY UPDATE inside the
// transaction (the lock strength is explained once, in woFieldValues.ts).

import { tickBfiOnEntry } from './bfiTick.js';
import { withTransaction, query } from '../db.js';
import { ApiError } from '../errors.js';
import { listWorkOrders, type ListFilters } from './workOrders.js';
import type { ActingPrincipal } from './activity.js';
import { Params, listCustomFields, resolveField } from './woFields.js';
import { woScopeSql } from './woScope.js';
import { changed, logTaskChanges, type TaskChange } from './woAudit.js';
import { addressWritten, fillFromAddress } from './addressFill.js';
import { pickClientPortalType, type ClientPortalTypeForForm, handMoveProblem, isCancelStatusName, mayCancelFromAnyStatus, mayMoveCompleted, WO_NAME_FORBIDDEN_CODE, WO_NAME_FORBIDDEN_SENTENCE, mayEditWoName, CHECK_IN_REQUIRED_CODE, CHECK_OUT_REQUIRED_CODE, describeOnSiteMoveProblem, onSiteMoveProblem, ADDRESS_KEY, ON_HOLD_KEY, CLIENT_QUOTE_KEY, NO_CHARGE_KEY, noChargeClientQuote, CLIENT_PORTAL_TYPE_KEY, EMERGENCY_KEY, ESCALATED_KEY, RECALL_KEY, STATUS_ORDER_CODE, checkStatusOrder, flagTicked, statusOrderRefused, WO_SUBCATEGORY_KEY, WO_TRADE_KEY, subcategoriesOfTrade, subcategoryCheck, TRADE_FORBIDDEN_SENTENCE, TRADE_LOCKED_SENTENCE, mayEditTrade, sameTrade, tradeLockedByQuote } from '@theone/shared';
import { actorMayCancelFromAny, statusOrderError } from './statusOrder.js';
import { dispatchAutomations } from './automations.js';
import { raiseAcceptanceTasks } from './approvals.js';
import { assertReadyToAssign, awaitingAcceptance } from './intakeGate.js';
import { applyProfitFormula } from './money.js';
import { stampDateCreated } from './dateCreated.js';
import { assertNotVisitOwned } from './visits.js';
import { assertNotClientFilled, assertCompletionAssignees, assertSupportTrainees, assertOaSeat, assertDateOrder, assertNotFullyPaidComment, assertPenaltyDescription, assertDispatchers, assertMayClearEmergency, assertMayClearEscalation, assertMayClearRecall, assertMayPutOnHold, assertNotHistoryField, canonicalClient, clientRecordNames, checkSubcategory, activeSubcategoryMap } from './dataRules.js';
import { assertMayEditTrade, followTradeChange, notifyTradeRates, tradeBefore, type TradeRatesMoved } from './tradeChange.js';
import { checkWriteValue } from './woFieldValues.js';
import { assertMoneyNotLocked } from './moneySync.js';
import { clickUpClientAlias } from '../lib/clickupValues.js';
import { assertNteNotSynced } from './nteSync.js';
import { MIRROR_BY_JSON_KEY } from './woMirrors.js';
import { assertGateHoldsFields, completionGateMissing, quoteGateMissingFor } from './statusGates.js';
import {
  PARTS_REQUIRED_KEY,
  STATUS_GATE_ERROR_CODE,
  describeStatusGate,
  partsGateMet,
  TECH_BUYS_PARTS_KEY,
  statusGateFor,
  type GateCheck,
  type WorkOrderListItem,
  isComputedWoColumn,
  permAllows,
  VALIDATION_CODE,
  CLIENT_FIELD_KEY,
  importUnknownClientMessage,
  ASSIGNEE_FIELD_KEY,
  COMPLETION_ASSIGNEE_KEY,
  SUPPORT_TRAINEE_KEY,
  OA_SEAT_KEY,
  assigneeNames,
  matchClientRecord,
  normalizeUsState,
  isRealCalendarDate,
  notARealDateMessage,
  dateOrderProblem,
  DUE_DATE_KEY,
  cleanImportCell,
  importListCell,
  looseKey,
  matchImportOption,
  parseImportDate,
  resolveImportStatus,
  WO_DESCRIPTION_KEY,
  UNASSIGNED_STATUS_GROUPS,
} from '@theone/shared';

/** `$1, $2, …` for a list of values — the id sets below are bound as ordinary scalars. */
function placeholders(n: number): string {
  return Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ');
}

// ── Bulk edit ────────────────────────────────────────────────────────────────

/** Promoted columns a bulk edit may write. Anything not here is a custom field
    and lands in the JSONB bag instead. */
const BULK_COLUMNS = {
  client: 'text',
  trade: 'text',
  city: 'text',
  state: 'text',
  billing_entity: 'text',
  priority: 'text',
  nte: 'numeric',
  date_received: 'date',
} as const;

export type BulkColumn = keyof typeof BULK_COLUMNS;

export interface BulkPatch {
  status_id?: string;
  /** Route the work orders to a different home list, by list id. */
  home_list_id?: string | null;
  client?: string | null;
  trade?: string | null;
  city?: string | null;
  state?: string | null;
  billing_entity?: string | null;
  priority?: string | null;
  nte?: number | null;
  date_received?: string | null;
  /** Custom fields, keyed `fields.<key>`. A null value clears the key. */
  fields?: Record<string, string | null>;
}

export interface BulkResult {
  requested: number;
  updated: number;
  skipped: { wo_number: string; reason: string }[];
}

/** True when the patch would write nothing — the caller opened the editor and
    saved without choosing anything. */
function isEmptyPatch(patch: BulkPatch): boolean {
  const scalar = Object.keys(patch).filter((k) => k !== 'fields');
  return scalar.length === 0 && Object.keys(patch.fields ?? {}).length === 0;
}

export async function bulkUpdate(
  ids: string[],
  patch: BulkPatch,
  actorId: string,
): Promise<BulkResult> {
  if (ids.length === 0) throw new ApiError('BAD_REQUEST', 'No work orders selected');
  if (isEmptyPatch(patch)) throw new ApiError('BAD_REQUEST', 'Nothing to change');

  // ── Pre-transaction resolution ─────────────────────────────────────────────
  let targetStatus: { id: string; name: string; status_group: string } | null = null;
  if (patch.status_id) {
    const res = await query<{ id: string; name: string; status_group: string }>(
      `SELECT id, name, status_group FROM status WHERE id = $1 LIMIT 1`,
      [patch.status_id],
    );
    if (!res.rows[0]) {
      throw new ApiError('BAD_REQUEST', 'Unknown status_id', { status_id: patch.status_id });
    }
    targetStatus = res.rows[0];
  }

  let targetList: { id: string; name: string } | null = null;
  if (patch.home_list_id) {
    const res = await query<{ id: string; name: string }>(
      `SELECT id, name FROM container WHERE id = $1 AND kind = 'list' LIMIT 1`,
      [patch.home_list_id],
    );
    if (!res.rows[0]) {
      throw new ApiError('BAD_REQUEST', 'Unknown home list', { home_list_id: patch.home_list_id });
    }
    targetList = res.rows[0];
  }

  // Custom field keys are checked against the catalogue so a typo cannot quietly
  // create a new key nothing reads.
  const customPatch: { key: string; value: string | null }[] = [];
  for (const [key, value] of Object.entries(patch.fields ?? {})) {
    const f = await resolveField(key);
    if (!f.custom) throw new ApiError('BAD_REQUEST', `"${f.label}" is not a custom field`);
    customPatch.push({ key: f.jsonKey as string, value });
  }
  // 2026-12-27: the Trade is one value in two places (the field and its list
  // column, which the quote prices from): an edit of either sets both.
  if (patch.trade !== undefined && !customPatch.some((c) => c.key === WO_TRADE_KEY)) {
    customPatch.push({ key: WO_TRADE_KEY, value: patch.trade });
  }
  // The check-in/out fields mirror the visit log (0021): not bulk-editable.
  assertNotVisitOwned(customPatch.map((c) => c.key));
  // L3 (Wave D): nor a history the system keeps.
  assertNotHistoryField(customPatch.map((c) => c.key));
  assertNotClientFilled(customPatch.map((c) => c.key));
  // M2 / #11 (Wave D): each value checked for its type, the Client a record,
  // a State a code, a dropdown one of its options (their spelling is kept).
  for (const c of customPatch) {
    if (c.value === null || c.value === '') continue;
    const f = await resolveField(`fields.${c.key}`);
    c.value = String(await checkWriteValue(f, c.value));
  }
  const tradePatch = customPatch.find((c) => c.key === WO_TRADE_KEY);
  if (tradePatch) {
    // Dispatchers, OP Admin and above; a submitted quote refuses the selection below.
    await assertMayEditTrade(actorId);
    patch = { ...patch, trade: tradePatch.value === '' ? null : tradePatch.value };
  }
  // Received on (the core column): a real day, refused before anything is
  // locked — Postgres would refuse 2026-02-30 at the UPDATE as a 500.
  if (patch.date_received && !isRealCalendarDate(patch.date_received)) {
    throw new ApiError('BAD_REQUEST', notARealDateMessage('Received on'), {
      code: VALIDATION_CODE,
      field: 'date_received',
    });
  }
  if (patch.client !== undefined && patch.client !== null && patch.client.trim() !== '') {
    patch = { ...patch, client: await canonicalClient(patch.client, 'client') };
  }
  if (patch.state !== undefined && patch.state !== null && patch.state.trim() !== '') {
    const st = normalizeUsState(patch.state);
    if (!st) throw new ApiError('BAD_REQUEST', '"State" needs a US state code (for example TX)', { code: VALIDATION_CODE, field: 'state' });
    patch = { ...patch, state: st };
  }
  // #22 / M22 (D3): an Assignee written in bulk names active dispatchers.
  {
    const seat = customPatch.find((c) => c.key === 'Assignee');
    if (seat && seat.value) await assertDispatchers(assigneeNames(seat.value), 'fields.Assignee');
    // 2026-10-30: a Completion Assignee written in bulk names active AR users.
    const closer = customPatch.find((c) => c.key === COMPLETION_ASSIGNEE_KEY);
    if (closer && closer.value) await assertCompletionAssignees(assigneeNames(closer.value));
    // 0124: a Support Trainee written in bulk names active OMs Under Probation.
    const trainee = customPatch.find((c) => c.key === SUPPORT_TRAINEE_KEY);
    if (trainee && trainee.value) await assertSupportTrainees(assigneeNames(trainee.value));
    // 0161: an OP Admin written in bulk names active OP Admins.
    const oaSeat = customPatch.find((c) => c.key === OA_SEAT_KEY);
    if (oaSeat && oaSeat.value) await assertOaSeat(assigneeNames(oaSeat.value));
    // 2026-11-03 (0120): unticking Escalated in bulk is a TL / ATL / AM's call.
    const esc = customPatch.find((c) => c.key === ESCALATED_KEY);
    if (esc && !flagTicked(esc.value)) await assertMayClearEscalation(actorId);
    // 2026-11-12: unticking Emergency in bulk is not a dispatcher's call.
    const emg = customPatch.find((c) => c.key === EMERGENCY_KEY);
    if (emg && !flagTicked(emg.value)) await assertMayClearEmergency(actorId);
    // 0278: in Ops Completed only a manager puts it on hold.
    const hold = customPatch.find((c) => c.key === ON_HOLD_KEY);
    if (hold && flagTicked(hold.value)) await assertMayPutOnHold(ids, actorId);
    // 2026-12-04: nor is the recall tick.
    const rec = customPatch.find((c) => c.key === RECALL_KEY);
    if (rec && !flagTicked(rec.value)) await assertMayClearRecall(actorId);
  }

  const rows = await query<{
    id: string;
    wo_number: string;
    status_id: string;
    status_name: string;
    home_list_id: string | null;
    home_list_name: string | null;
    client: string | null;
    trade: string | null;
    city: string | null;
    state: string | null;
    billing_entity: string | null;
    priority: string | null;
    nte: string | null;
    date_received: string | null;
    fields: Record<string, unknown>;
  }>(
    `SELECT t.id, t.wo_number, t.status_id, s.name AS status_name,
            t.home_list_id, hl.name AS home_list_name,
            t.client, t.trade, t.city, t.state, t.billing_entity, t.priority,
            t.nte::text AS nte, t.date_received::text AS date_received, t.fields
       FROM task t
       JOIN status s ON s.id = t.status_id
       LEFT JOIN container hl ON hl.id = t.home_list_id
      WHERE t.id IN (${placeholders(ids.length)}) AND t.deleted_at IS NULL
      ORDER BY t.id`,
    ids,
  );

  // Cost / Total Invoiced the system put there are not bulk-typed over; the
  // 400 names the work orders in the way.
  await assertMoneyNotLocked(rows.rows.map((r) => r.id), customPatch.map((c) => c.key));
  // 2026-11-16: nor the Client NTE of a work order that follows Ecotrak.
  await assertNteNotSynced(rows.rows.map((r) => r.id), customPatch.map((c) => c.key), undefined, patch.nte !== undefined);

  const found = new Map(rows.rows.map((r) => [r.id, r]));
  const skipped: { wo_number: string; reason: string }[] = [];
  for (const id of ids) {
    if (!found.has(id)) skipped.push({ wo_number: id, reason: 'Not found or deleted' });
  }

  // Rules 11.2.1 / 11.2.2: a bulk move into a gated status is refused for the
  // WHOLE selection when any row would fail — like the scope check, a bulk
  // edit never half-applies. A Parts Required value in the same patch counts
  // for every row it lands on.
  if (targetStatus) {
    const target = targetStatus;
    // #2 (Wave C): the gate depends on where each row sits — a billing
    // status is open to a row already done or later — so it is asked per row.
    const moving = rows.rows.filter((r) => r.status_id !== target.id);
    const gated = moving.map((r) => ({ r, gate: statusGateFor(target.name, r.status_name) })).filter((x) => x.gate !== null);
    if (gated.length > 0) {
      const gate = gated[0].gate as NonNullable<ReturnType<typeof statusGateFor>>;
      const partsPatch = customPatch.find((c) => c.key === PARTS_REQUIRED_KEY);
      // 11.2.1 (widened 2026-10-22): data, submitted, an approved picture — per row.
      const quoteMissing = gate === 'quote' ? await quoteGateMissingFor({ query }, gated.map((x) => x.r.id)) : null;
      // The completion gates read visits, quote and files per row.
      const completion = new Map<string, GateCheck[]>();
      if (gate === 'done' || gate === 'ops' || gate === 'billing') {
        for (const { r } of gated) completion.set(r.id, await completionGateMissing({ query }, r.id, gate, r.status_name));
      }
      const blocked = gated
        .map((x) => x.r)
        .filter((r) =>
          gate === 'quote'
            ? (quoteMissing?.get(r.id)?.length ?? 1) > 0
            : gate !== 'parts'
              ? (completion.get(r.id)?.length ?? 0) > 0
              : !partsGateMet(
                  target.name,
                  partsPatch ? partsPatch.value : r.fields?.[PARTS_REQUIRED_KEY],
                  customPatch.find((c) => c.key === TECH_BUYS_PARTS_KEY)?.value ?? r.fields?.[TECH_BUYS_PARTS_KEY],
                ),
        );
      if (blocked.length > 0) {
        const names = blocked.map((r) => r.wo_number);
        const who =
          names.length === 1
            ? `${names[0]} is missing it.`
            : `${names.length} of the selected work orders are missing it (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}).`;
        // The missing steps may be a "- " list (missingStepsText): who goes on its own line.
        const missing = names.length === 1 ? (quoteMissing?.get(blocked[0].id) ?? completion.get(blocked[0].id)) : undefined;
        throw new ApiError('CONFLICT', `${describeStatusGate(gate, target.name, missing)}\n${who}`, {
          code: STATUS_GATE_ERROR_CODE,
          gate,
          status: target.name,
          wo_numbers: names,
        });
      }
    }
  }

  // Elise, 2026-11-30: On Site only while a technician is checked in — in
  // needs a check-in, out a check-out. One refusal refuses the whole selection.
  if (targetStatus) {
    const target = targetStatus;
    const moving = rows.rows.filter((r) => r.status_id !== target.id);
    const open = moving.length
      ? await query<{ task_id: string; visit_type: string | null }>(
          `SELECT task_id::text AS task_id, visit_type FROM wo_visit
            WHERE task_id = ANY($1::uuid[]) AND checked_in_at IS NOT NULL AND checked_out_at IS NULL`,
          [moving.map((r) => r.id)],
        )
      : { rows: [] as { task_id: string; visit_type: string | null }[] };
    const byTask = new Map<string, (string | null)[]>();
    for (const v of open.rows) byTask.set(v.task_id, [...(byTask.get(v.task_id) ?? []), v.visit_type]);
    const refusals = moving
      .map((r) => ({ r, problem: onSiteMoveProblem(target.name, byTask.get(String(r.id)) ?? [], r.status_name) }))
      .filter((x) => x.problem !== null);
    if (refusals.length > 0) {
      const problem = refusals[0].problem;
      const names = refusals.map((x) => x.r.wo_number);
      const who =
        names.length === 1
          ? `${names[0]} is missing it.`
          : `${names.length} of the selected work orders are missing it (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}).`;
      throw new ApiError('CONFLICT', `${describeOnSiteMoveProblem(problem, target.name)}\n${who}`, {
        code: problem === 'check_in' ? CHECK_IN_REQUIRED_CODE : CHECK_OUT_REQUIRED_CODE,
        status: target.name,
        wo_numbers: names,
      });
    }
  }

  // BRD 2.7: each row follows its portal's steps; one refusal refuses the
  // whole selection, like the gate above. A portal set in the same patch counts.
  if (targetStatus) {
    const target = targetStatus;
    const mayCancel = isCancelStatusName(target.name) && (await actorMayCancelFromAny({ query }, actorId));
    const portalPatch = customPatch.find((c) => c.key === CLIENT_PORTAL_TYPE_KEY);
    const refused = rows.rows
      .filter((r) => r.status_id !== target.id)
      .map((r) => ({ r, v: checkStatusOrder(portalPatch ? portalPatch.value : r.fields?.[CLIENT_PORTAL_TYPE_KEY], r.status_name, target.name, mayCancel) }))
      .filter((x) => statusOrderRefused(x.v));
    if (refused.length > 0) {
      const err = statusOrderError(refused[0].v);
      const names = refused.map((x) => x.r.wo_number);
      throw new ApiError(
        'CONFLICT',
        names.length === 1
          ? `${names[0]}: ${err.message}`
          : `${names.length} of the selected work orders cannot move to ${target.name} on their portal's steps (${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}). ${err.message}`,
        { code: STATUS_ORDER_CODE, status: target.name, wo_numbers: names },
      );
    }
  }

  // M3 (Wave C): a row that stays in (or moves to) a gated status keeps what
  // the gate asked for — the whole selection is refused, like the gate above.
  if (customPatch.length > 0) {
    for (const r of rows.rows) {
      const statusAfter = targetStatus ? targetStatus.name : r.status_name;
      assertGateHoldsFields(
        statusAfter,
        customPatch.map((c) => ({ jsonKey: c.key, value: c.value })),
        (k) => k,
        r.wo_number,
        r.fields,
      );
    }
  }

  let updated = 0;
  // What each row's write logged, for the automations engine (post-commit).
  const firedRows: { id: string; log: TaskChange[] }[] = [];
  // 2026-12-27: quotes a new Trade re-priced, told after the commit.
  const tradeRates: TradeRatesMoved[] = [];

  await withTransaction(async (tx) => {
    // The rows came ORDER BY id and are locked in that order — the import's
    // update loop sorts the same way — so two overlapping runs can never wait
    // on each other in a circle (40P01).
    for (const row of rows.rows) {
      // D4 (W3-3): the bag is read FOR NO KEY UPDATE here (the strength is
      // explained in woFieldValues.ts), so the merge below is against what
      // the row holds NOW — a write that landed between the pool read above
      // and this lock is kept, not overwritten.
      const locked = await tx.query<{ fields: Record<string, unknown> | null }>(
        `SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
        [row.id],
      );
      if (!locked.rows[0]) {
        skipped.push({ wo_number: row.wo_number, reason: 'Deleted meanwhile' });
        continue;
      }
      const rowFields = locked.rows[0].fields ?? {};
      // Re-asked under the lock: the pool check above named every row in the
      // way up front; this one catches a system write that landed since (W3-3).
      await assertMoneyNotLocked([row.id], customPatch.map((c) => c.key), tx);
      // M3, re-asked under the lock: the status cannot move while we hold it.
      if (customPatch.length > 0 && !targetStatus) {
        const st = await tx.query<{ name: string }>(
          `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
          [row.id],
        );
        assertGateHoldsFields(st.rows[0]?.name ?? null, customPatch.map((c) => ({ jsonKey: c.key, value: c.value })), (k) => k, row.wo_number, rowFields);
      }
      const sets: string[] = [];
      const params: unknown[] = [];
      // One activity row per entry, written after the UPDATE (see woAudit.ts).
      const log: TaskChange[] = [];
      // City / State / Zip Code read off an address this edit wrote (addressFill.ts).
      const addressLog: TaskChange[] = [];
      // 0228: the Client Quote a No Charge tick writes (`via: 'no_charge'`).
      const chargeLog: TaskChange[] = [];

      const push = (col: string, value: unknown) => {
        params.push(value);
        sets.push(`${col} = $${params.length}`);
      };

      if (targetStatus && targetStatus.id !== row.status_id) {
        push('status_id', targetStatus.id);
        push('status_group', targetStatus.status_group);
        log.push({
          field: 'status_id',
          before: { status_id: row.status_id, status_name: row.status_name },
          after: { status_id: targetStatus.id, status_name: targetStatus.name },
        });
      }

      if (targetList && targetList.id !== row.home_list_id) {
        push('home_list_id', targetList.id);
        log.push({
          field: 'home_list_id',
          before: { list_id: row.home_list_id, list_name: row.home_list_name },
          after: { list_id: targetList.id, list_name: targetList.name },
        });
      }

      for (const col of Object.keys(BULK_COLUMNS) as BulkColumn[]) {
        if (!(col in patch)) continue;
        const next = patch[col] ?? null;
        const before = row[col];
        if (!changed(before, next)) continue;
        const cast = BULK_COLUMNS[col];
        params.push(next);
        sets.push(`${col} = $${params.length}::${cast}`);
        // The Trade's own row is the field's, unless only the column moves.
        if (col === 'trade' && String(rowFields[WO_TRADE_KEY] ?? '') !== String(next ?? '')) continue;
        log.push({ field: col, before, after: next });
      }

      if (customPatch.length > 0) {
        const changed = customPatch.filter(
          (c) => String(rowFields[c.key] ?? '') !== String(c.value ?? ''),
        );
        if (changed.length > 0) {
          // Merge rather than replace — the bag holds ~100 keys this patch does
          // not mention. A null value removes the key outright.
          const merged: Record<string, unknown> = { ...rowFields };
          for (const c of changed) {
            if (c.value === null || c.value === '') delete merged[c.key];
            else merged[c.key] = c.value;
            log.push({ field: `fields.${c.key}`, before: rowFields[c.key] ?? null, after: c.value });
          }
          // The address fills City, State and Zip Code, unless this same edit
          // set them (the bag key, or the city / state column).
          const addr = changed.find((c) => c.key === ADDRESS_KEY);
          if (addr && addressWritten(rowFields[ADDRESS_KEY], addr.value)) {
            const explicit = new Set(customPatch.map((c) => c.key));
            if ('city' in patch) explicit.add('City');
            if ('state' in patch) explicit.add('State');
            for (const f of await fillFromAddress(merged, explicit, tx)) {
              addressLog.push({ field: `fields.${f.key}`, before: f.before, after: f.after });
              const col = f.key === 'City' ? 'city' : f.key === 'State' ? 'state' : null;
              if (col) {
                params.push(f.after);
                sets.push(`${col} = $${params.length}::text`);
              }
            }
          }
          // 0228: No Charge ticked writes "No Charge" into the Client Quote;
          // unticked empties it while it still reads so (woFieldValues.ts).
          const charge = changed.find((c) => c.key === NO_CHARGE_KEY);
          if (charge) {
            const next = noChargeClientQuote({
              before: rowFields[NO_CHARGE_KEY],
              after: charge.value,
              clientQuote: merged[CLIENT_QUOTE_KEY],
              setInSave: customPatch.some((c) => c.key === CLIENT_QUOTE_KEY),
            });
            if (next !== undefined) {
              chargeLog.push({ field: `fields.${CLIENT_QUOTE_KEY}`, before: merged[CLIENT_QUOTE_KEY] ?? null, after: next });
              if (next === null) delete merged[CLIENT_QUOTE_KEY];
              else merged[CLIENT_QUOTE_KEY] = next;
            }
          }
          // M2 (Wave D): Received on ≤ Due date on the row as the save leaves it.
          try {
            assertDateOrder(merged, changed.map((c) => c.key));
            assertPenaltyDescription(merged, changed.map((c) => c.key));
            assertNotFullyPaidComment(merged, changed.map((c) => c.key));
            // 2026-12-21: a Sub Category this edit writes is one of the row's
            // Trade's (the bag's as the edit leaves it, else the column).
            const sub = await checkSubcategory(
              merged,
              changed.map((c) => c.key),
              ('trade' in patch ? patch.trade : row.trade) ?? null,
              tx,
            );
            if (sub !== undefined) {
              merged[WO_SUBCATEGORY_KEY] = sub;
              const entry = log.find((l) => l.field === `fields.${WO_SUBCATEGORY_KEY}`);
              if (entry) entry.after = sub;
            }
          } catch (err) {
            if (err instanceof ApiError) err.message = `${row.wo_number}: ${err.message}`;
            throw err;
          }
          // Rule 11.1.1: a bulk fill of the Assignee seat on a work order still
          // waiting in Incoming is gated like an accept (against the merged
          // bag); the 409 names the work order so the selection can be fixed.
          if (
            changed.some((c) => c.key === 'Assignee' && c.value !== null && String(c.value).trim() !== '') &&
            (await awaitingAcceptance(tx, row.id))
          ) {
            await assertReadyToAssign(tx, row.id, merged);
          }
          // Profit = Total Invoiced − Cost, kept in step on every bag write.
          applyProfitFormula(merged);
          params.push(JSON.stringify(merged));
          sets.push(`fields = $${params.length}::jsonb`);
        }
      }

      // M2 for the Received on COLUMN: it must not be after the row's Due Date
      // as this save leaves it (the bag rule above covers the two bag keys).
      if (patch.date_received && changed(row.date_received, patch.date_received)) {
        const dueSet = customPatch.find((c) => c.key === DUE_DATE_KEY);
        const due = dueSet ? dueSet.value : rowFields[DUE_DATE_KEY];
        const p = dateOrderProblem(patch.date_received, due);
        if (p) {
          throw new ApiError('BAD_REQUEST', `${row.wo_number}: ${p}`, { code: VALIDATION_CODE, field: 'date_received' });
        }
      }

      // Nothing to do for this row — the value it already had was the target.
      // Not an error and not a skip: the requested end state holds.
      if (sets.length === 0) continue;

      const tradeWas = tradePatch ? await tradeBefore(tx, row.id) : null;
      params.push(row.id);
      await tx.query(
        `UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`,
        params,
      );
      if (tradeWas) {
        try {
          const moved = await followTradeChange(tx, tradeWas, actorId);
          if (moved) tradeRates.push(moved);
        } catch (err) {
          if (err instanceof ApiError) err.message = `${row.wo_number}: ${err.message}`;
          throw err;
        }
      }

      await logTaskChanges(tx, actorId, row.id, log, 'bulk');
      if (addressLog.length > 0) await logTaskChanges(tx, actorId, row.id, addressLog, 'address');
      if (chargeLog.length > 0) await logTaskChanges(tx, actorId, row.id, chargeLog, 'no_charge');
      firedRows.push({ id: row.id, log: [...log, ...addressLog, ...chargeLog] });
      updated += 1;
    }
  });

  for (const m of tradeRates) await notifyTradeRates(m);
  // Automations react per row, after the whole batch has committed.
  for (const r of firedRows) {
    // Elise, 2026-12-14 · a bulk move into BFI ticks Bill For Incurred too.
    if (targetStatus && r.log.some((c) => c.field === 'status_id')) {
      await tickBfiOnEntry(r.id, targetStatus.name, actorId);
    }
    await dispatchAutomations({ taskId: r.id, kind: 'changed', changes: r.log });
    // 0083 (#10): no Total Invoiced stamp on a bulk move to Invoiced — the
    // figure comes from the invoice when it is sent.
  }

  return { requested: ids.length, updated, skipped };
}

/** 2026-12-03 · 403 unless every one is still incoming: waiting to be accepted,
    or live with nobody assigned (Move to Trash on Incoming Work Orders). */
export async function assertAllIncoming(ids: string[]): Promise<void> {
  const r = await query<{ wo_number: string }>(
    `SELECT t.wo_number FROM task t JOIN status s ON s.id = t.status_id
      WHERE t.id = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM approval_task a WHERE a.task_id = t.id AND a.type = 'wo_acceptance' AND a.status = 'open')
        AND NOT (COALESCE(btrim(t.fields->>'Assignee'), '') = '' AND s.status_group::text = ANY($2::text[]))
      LIMIT 1`,
    [ids, [...UNASSIGNED_STATUS_GROUPS]],
  );
  if (r.rows[0]) throw new ApiError('FORBIDDEN', `${r.rows[0].wo_number} is no longer incoming, so you cannot move it to Trash`);
}

/** Soft delete — the row moves to Trash, where the admin console restores it. */
export async function bulkDelete(ids: string[], actorId: string): Promise<BulkResult> {
  if (ids.length === 0) throw new ApiError('BAD_REQUEST', 'No work orders selected');

  const rows = await query<{ id: string; wo_number: string }>(
    `SELECT id, wo_number FROM task WHERE id IN (${placeholders(ids.length)})
       AND deleted_at IS NULL`,
    ids,
  );

  await withTransaction(async (tx) => {
    for (const row of rows.rows) {
      await tx.query(`UPDATE task SET deleted_at = now(), updated_at = now() WHERE id = $1`, [
        row.id,
      ]);
      await tx.query(
        `INSERT INTO activity_log
           (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'deleted', 'deleted_at', NULL, 'true'::jsonb)`,
        [actorId, row.id],
      );
    }
  });

  const foundIds = new Set(rows.rows.map((r) => r.id));
  return {
    requested: ids.length,
    updated: rows.rows.length,
    skipped: ids.filter((id) => !foundIds.has(id)).map((id) => ({
      wo_number: id,
      reason: 'Not found or already deleted',
    })),
  };
}

// ── CSV ──────────────────────────────────────────────────────────────────────

/** RFC-4180 quoting. A leading `=`, `+`, `-` or `@` is also prefixed with a
    single quote: spreadsheets treat those as formulas, and a WO description
    that starts with "-" should not execute in Excel. */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/["\n\r,]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  // CRLF + a UTF-8 BOM is what makes Excel open the file in the right encoding.
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** An export is a page of the list with the paging taken off. Capped so a
    mis-clicked "export everything" cannot pull the whole database into memory. */
export const EXPORT_CAP = 10_000;

/** Pull a value out of a list item by field key, for CSV and nothing else. */
function cellFor(item: WorkOrderListItem, key: string): unknown {
  if (key.startsWith('fields.') || isComputedWoColumn(key)) return item.custom?.[key] ?? '';
  switch (key) {
    case 'status':
      return item.status.name;
    case 'status_group':
      return item.status.group;
    default:
      return (item as unknown as Record<string, unknown>)[key] ?? '';
  }
}

/** The file plus what went into it, so the route can log the download (1.2.1). */
export async function exportCsv(
  filters: Omit<ListFilters, 'limit' | 'offset'>,
  columns: string[],
  actor?: ActingPrincipal,
): Promise<{ csv: string; rows: number; columns: string[] }> {
  // The list may carry UI-only columns the catalogue does not know (the
  // default arrangement's `clock` chip, lib/woView.ts): they draw nothing in
  // a CSV, so they are dropped here instead of failing the whole export with
  // `Unknown field "clock"`.
  const known: string[] = [];
  const labels: string[] = [];
  for (const key of columns) {
    try {
      labels.push((await resolveField(key)).label);
      known.push(key);
    } catch {
      /* not a field — a presentation column */
    }
  }
  const cols = known.length > 0 ? known : ['wo_number', 'title', 'client', 'status', 'nte'];
  if (known.length === 0) {
    labels.length = 0;
    for (const key of cols) labels.push((await resolveField(key)).label);
  }

  const page = await listWorkOrders(
    {
      ...filters,
      columns: cols,
      // Grouping only affects presentation; ordering by the group key still
      // makes the file easier to read, so it is left in.
      limit: EXPORT_CAP,
      offset: 0,
    },
    actor,
  );

  // A custom date field is its day, whatever time an older value carries.
  const days = new Set<string>();
  for (const key of cols) if (key.startsWith('fields.') && (await resolveField(key)).type === 'date') days.add(key);

  const csv = toCsv(
    labels,
    page.items.map((item) =>
      cols.map((key) => (days.has(key) ? String(cellFor(item, key)).slice(0, 10) : cellFor(item, key))),
    ),
  );
  return { csv, rows: page.items.length, columns: cols };
}

// ── Import ───────────────────────────────────────────────────────────────────

export interface ImportRow {
  /** Values keyed by field key (`client`, `fields.Trade`, …). */
  [key: string]: string | null | undefined;
}

export interface ImportRowResult {
  row: number;
  wo_number: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  message?: string;
}

export interface ImportResult {
  dry_run: boolean;
  created: number;
  updated: number;
  skipped: number;
  errored: number;
  rows: ImportRowResult[];
  /** 2026-11-30 · SharePoint files new work orders right now (shared type). */
  sharepoint_folders_offered?: boolean;
}

export const IMPORT_CAP = 2000;

/** A matched work order as the plan sees it: the bag the preview merges over,
    the status an update keeps, and whether the row is theirs or in Trash. The
    write diffs against its own locked read (`LockedRow`), not this. */
interface ExistingRow {
  id: string;
  wo_number: string;
  ext_name: string | null;
  fields: Record<string, unknown>;
  status_id: string;
  status_name: string;
  status_group: string;
  /** D7 (W4-4): the actor's row scope, projected by the lookup — false = refuse. */
  in_scope: boolean;
  /** In Trash: the number is taken, the row is never written. */
  trashed: boolean;
  /** The trade column, for the Sub Category check when the file names no Trade. */
  trade: string | null;
  /** Its quote's status, null without one: a submitted quote holds the Trade. */
  quote_status: string | null;
}

/** What an update reads FOR NO KEY UPDATE: the bag, the status and every
    column the file may set, so the diff and the write come from one locked
    read. `wo_number` is never among the SETs (it is the match key), which is
    what lets the lock be that strength — see woFieldValues.ts. */
interface LockedRow {
  fields: Record<string, unknown> | null;
  status_id: string;
  ext_name: string | null;
  title: string | null;
  description: string | null;
  client: string | null;
  city: string | null;
  state: string | null;
  trade: string | null;
  billing_entity: string | null;
  nte: string | null;
  priority: string | null;
  date_received: string | null;
}

/** Columns an import may write directly. `wo_number` is the match key, not a
    value, and `age_days` is derived — neither is settable. */
const IMPORTABLE = new Set([
  'ext_name',
  'title',
  'description',
  'client',
  'city',
  'state',
  'trade',
  'billing_entity',
  'nte',
  'priority',
  'date_received',
]);

const NUMERIC_COLS = new Set(['nte']);
const DATE_COLS = new Set(['date_received']);

function cleanNumber(v: string): number | null {
  // Strip currency symbols and thousands separators, but NOT to the point of
  // accepting nonsense: "abc" strips to "" and `Number("")` is 0, which would
  // silently import a garbage cell as $0.00 rather than reporting the row.
  const digits = v.replace(/[^0-9.-]/g, '');
  if (!/^-?\d*\.?\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

function cleanDate(v: string): string | null {
  // ISO, the M/D/YYYY a spreadsheet writes, or ClickUp's "Monday, November
  // 30th 2026, 3:56 am -08:00" (2026-11-30). A day the calendar lacks
  // (2/30/2026) is not a date: Postgres would refuse it at the write and fail
  // the whole file (Elise, 2026-11-25) — parseImportDate answers null for it.
  const out = parseImportDate(v)?.date ?? null;
  return out && isRealCalendarDate(out) ? out : null;
}

/** The custom fields as the import reads a cell into them. */
interface ImportFieldDef {
  key: string;
  label: string;
  type: string;
  subtype?: string;
  options?: { value: string; label: string }[];
}

/** A file read the way an export writes it (2026-11-30): ClickUp's empty
    markers made empty, people cells unbracketed, dates in any export shape
    turned into what the field stores, dropdown cells in the option's own
    spelling. A date cell that names no day is reported on the row. Pure. */
export function normalizeImportRow(
  row: ImportRow,
  defs: ReadonlyMap<string, ImportFieldDef>,
): { row: ImportRow; problem: string | null } {
  const out: ImportRow = {};
  let problem: string | null = null;
  for (const [key, value] of Object.entries(row)) {
    let v = cleanImportCell(value);
    const def = defs.get(key);
    if (v && def) {
      if (def.subtype === 'users' || key === ASSIGNEE_FIELD_KEY) v = importListCell(v);
      if (def.type === 'date' || def.type === 'datetime') {
        const d = parseImportDate(v);
        if (!d) {
          problem ??= `"${def.label}" is not a date: ${v}`;
        } else {
          v = def.type === 'datetime' && d.time ? `${d.date}T${d.time}` : d.date;
        }
      } else if (def.type === 'boolean') {
        const b = v.toLowerCase();
        if (['true', 'yes', '1', 'checked', 'x'].includes(b)) v = 'true';
        else if (['false', 'no', '0', 'unchecked'].includes(b)) v = 'false';
      } else if (def.options?.length) {
        const hit = matchImportOption(
          v,
          def.options.map((o) => o.value),
        );
        if (hit) v = hit;
      }
    }
    out[key] = v;
  }
  return { row: out, problem };
}

/** The bag an import writes: the file's keys over what the row holds, with
    Profit (= Total Invoiced − Cost) re-derived — one rule for the preview's
    plan and for the locked write. */
function applyFieldPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base, ...patch };
  applyProfitFormula(merged);
  return merged;
}

export interface ImportGuardInput {
  /** WO numbers in the file that matched a work order outside the actor's scope. */
  outsideScope: string[];
  /** The rows that carry a status cell: the WO number, or `row N` for a create. */
  statusRows: string[];
  /** The rows whose home-list cell would route them (creates only), named the same way. */
  routingRows?: string[];
  /** `work_orders/status` edit — may the actor set a status directly? */
  canSetStatus: boolean;
  /** The rows that would change the Client WO # of a work order on file. */
  nameRows?: string[];
  /** `mayEditWoName` — OP Admin and above. */
  canEditName?: boolean;
  isSuperAdmin: boolean;
}

/** How a refusal names a row: its WO number, or `row N` (1-based) without one. */
function importRowName(r: ImportRow, i: number): string {
  return (r.wo_number ?? '').toString().trim() || `row ${i + 1}`;
}

/** The rows of a file that name a status, as `importRefusal` lists them. */
export function importStatusRows(rows: ImportRow[]): string[] {
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (r.status ?? '').toString().trim() !== '')
    .map(({ r, i }) => importRowName(r, i));
}

/** The rows whose home-list cell would take effect. Only a create honours it
    (an update keeps the list it has), so a row matching a work order on file
    is left out. Routing rides with the status grant, as it does in bulk edit. */
export function importRoutingRows(rows: ImportRow[], existing: ReadonlySet<string>): string[] {
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (r.home_list ?? '').toString().trim() !== '')
    .filter(({ r }) => !existing.has((r.wo_number ?? '').toString().trim()))
    .map(({ r, i }) => importRowName(r, i));
}

/** The rows whose Client WO # would change on a work order already on file
    (2026-12-15: that is OP Admin and above, as with the header's pencil). */
export function importNameRows(
  rows: ImportRow[],
  existing: ReadonlyMap<string, { ext_name: string | null }>,
): string[] {
  return rows
    .map((r, i) => ({ r, i, match: existing.get((r.wo_number ?? '').toString().trim()) }))
    .filter(({ r, match }) => {
      const name = (r.ext_name ?? '').toString().trim();
      return match !== undefined && name !== '' && name !== (match.ext_name ?? '').trim();
    })
    .map(({ r, i }) => importRowName(r, i));
}

/** W4-4 (D7): the whole file is refused when any matched row is outside the
    actor's scope, or any row names a status the actor may not set — like a
    bulk edit, an import never half-applies. Super admins are never refused. */
export function importRefusal(g: ImportGuardInput): ApiError | null {
  if (g.isSuperAdmin) return null;
  if (g.outsideScope.length > 0) {
    return new ApiError('FORBIDDEN', 'Some rows in this file are work orders that are not assigned to you', {
      code: 'IMPORT_SCOPE',
      wo_numbers: g.outsideScope,
      required_permission: 'work_orders/scope:view',
    });
  }
  if (!g.canSetStatus && g.statusRows.length > 0) {
    return new ApiError(
      'FORBIDDEN',
      'You cannot set work-order status — remove the status column, or clear it on these rows',
      { code: 'IMPORT_STATUS_PERMISSION', wo_numbers: g.statusRows, required_permission: 'work_orders/status:edit' },
    );
  }
  // Routing (the home list) rides with the status grant, as in bulk edit.
  const routing = g.routingRows ?? [];
  if (!g.canSetStatus && routing.length > 0) {
    return new ApiError(
      'FORBIDDEN',
      'You cannot route work orders to a home list — remove the home list column, or clear it on these rows',
      { code: 'IMPORT_STATUS_PERMISSION', wo_numbers: routing, required_permission: 'work_orders/status:edit' },
    );
  }
  const named = g.nameRows ?? [];
  if (!g.canEditName && named.length > 0) {
    return new ApiError('FORBIDDEN', WO_NAME_FORBIDDEN_SENTENCE, { code: WO_NAME_FORBIDDEN_CODE, wo_numbers: named });
  }
  return null;
}

/** The Client Portal Type of a work order the import creates: the client's for
    its Comp (`pickClientPortalType`), only when the file left it empty. */
export function fillImportedPortalType(
  bag: Record<string, unknown>,
  cols: Record<string, unknown>,
  entries: readonly ClientPortalTypeForForm[],
): void {
  if (String(bag[CLIENT_PORTAL_TYPE_KEY] ?? '').trim() !== '') return;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  const portal = pickClientPortalType(entries, text(bag['Client']) ?? text(cols.client), text(bag['21. Comp']) ?? text(cols.billing_entity));
  if (portal) bag[CLIENT_PORTAL_TYPE_KEY] = portal;
}

/**
 * Create or update work orders from parsed CSV rows.
 *
 * `dry_run` runs the whole validation pass and reports what WOULD happen
 * without writing. The import dialog always runs it first: an operator pasting
 * 400 rows from a client spreadsheet needs to see the damage before it lands,
 * not after.
 *
 * The acting principal, not just an id: a file that touches work orders
 * outside their scope, or sets a status they may not, is refused whole (D7).
 */
export async function importWorkOrders(
  rows: ImportRow[],
  opts: { mode: 'create' | 'upsert'; dry_run: boolean; sharepoint_folders?: boolean },
  actor: ActingPrincipal,
): Promise<ImportResult> {
  const actorId = actor.id;
  if (rows.length === 0) throw new ApiError('BAD_REQUEST', 'Nothing to import');
  if (rows.length > IMPORT_CAP) {
    throw new ApiError('BAD_REQUEST', `An import is capped at ${IMPORT_CAP} rows`);
  }

  // ── Pre-transaction lookups ────────────────────────────────────────────────
  const statuses = await query<{ id: string; name: string; status_group: string; position: number }>(
    `SELECT id, name, status_group, position FROM status ORDER BY position ASC`,
  );
  if (statuses.rows.length === 0) {
    throw new ApiError('INTERNAL', 'No statuses are configured');
  }
  const statusByName = new Map(statuses.rows.map((s) => [s.name.toLowerCase(), s]));
  const statusById = new Map(statuses.rows.map((s) => [s.id, s]));
  const defaultStatus = statuses.rows.find((s) => s.status_group === 'open') ?? statuses.rows[0];

  const lists = await query<{ id: string; name: string }>(
    `SELECT id, name FROM container WHERE kind = 'list'`,
  );
  const listByName = new Map(lists.rows.map((l) => [l.name.toLowerCase(), l]));
  const defaultList = lists.rows[0] ?? null;

  const customDefs = await listCustomFields();
  const customKeys = new Map(customDefs.map((f) => [f.key, (f.key as string).slice('fields.'.length)]));
  // Date columns: a cell that names a day must name a real one (2027-02-30 in
  // a Due Date used to be stored and then failed every list filtered on it).
  const customDateLabels = new Map(
    customDefs.filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => [f.key, f.label]),
  );

  // 2026-11-30: every cell read the way an export writes it (ClickUp's "-",
  // "[names]", long dates, dropdown spellings) before anything checks it, so
  // the client, assignee and date rules below see what will be stored.
  const defsByKey = new Map<string, ImportFieldDef>(customDefs.map((f) => [f.key, f]));
  const rowProblems: (string | null)[] = [];
  rows = rows.map((r) => {
    const n = normalizeImportRow(r, defsByKey);
    rowProblems.push(n.problem);
    return n.row;
  });

  const numbers = rows
    .map((r) => (r.wo_number ?? '').toString().trim())
    .filter((n) => n.length > 0);
  // D7 (W4-4): the actor's row scope rides along as a column — the trick
  // resolveTaskId uses — so a match outside their book is known before
  // anything is planned, previewed or written. A null scope (super admin,
  // "Everything") projects TRUE.
  const p = new Params();
  const holes = numbers.map((n) => p.add(n)).join(', ');
  const scope = woScopeSql(actor, p);
  // A file with no WO numbers at all is pure creation — skip the lookup rather
  // than send `IN ()`, which is a syntax error.
  const existing = numbers.length
    ? await query<ExistingRow>(
        // A row in Trash is matched too: its number is taken (createWorkOrder
        // refuses it the same way), but the plan skips it rather than write it.
        `SELECT t.id, t.wo_number, t.ext_name, t.fields, t.status_id, s.name AS status_name, s.status_group, t.trade,
                ${scope ?? 'TRUE'} AS in_scope,
                (SELECT q.status FROM quote q WHERE q.task_id = t.id LIMIT 1) AS quote_status,
                (t.deleted_at IS NOT NULL) AS trashed
           FROM task t JOIN status s ON s.id = t.status_id
          WHERE t.wo_number IN (${holes})`,
        p.values,
      )
    : { rows: [] as ExistingRow[] };
  const existingByNumber = new Map(existing.rows.map((r) => [r.wo_number, r]));

  // Refused as a whole — like a bulk edit outside the scope — and BEFORE the
  // plan runs, in create and upsert mode alike: a dry run must not reveal
  // out-of-scope numbers, and a status the actor may not set must never land
  // by way of a file.
  const refusal = importRefusal({
    outsideScope: existing.rows.filter((r) => !r.in_scope).map((r) => r.wo_number),
    statusRows: importStatusRows(rows),
    routingRows: importRoutingRows(rows, new Set(existingByNumber.keys())),
    // "Only create" never writes a work order on file.
    nameRows: opts.mode === 'upsert' ? importNameRows(rows, existingByNumber) : [],
    canEditName: mayEditWoName(actor.role, actor.isSuperAdmin),
    canSetStatus: permAllows(actor.perms, 'work_orders/status', 'edit', actor.isSuperAdmin),
    isSuperAdmin: actor.isSuperAdmin,
  });
  if (refusal) throw refusal;

  // #11 (Wave D): a file names clients that are records, or it is refused
  // whole (the import never creates a client — a typo would fork the list);
  // the rows that name an unknown one come back so the file can be fixed.
  // Matching cells are rewritten in the record's own spelling.
  {
    const records = await clientRecordNames();
    rows = rows.map((r, i) => {
      const out: ImportRow = { ...r };
      for (const col of ['client', `fields.${CLIENT_FIELD_KEY}`]) {
        const cell = (r[col] ?? '').toString().trim();
        if (!cell) continue;
        // Case first (the 0062 join); then spaces and punctuation too, so an
        // export's "SunHoldings" finds "Sun Holdings" — an import only.
        const hit =
          matchClientRecord(cell, records) ??
          records.find((rec) => rec.is_active && looseKey(rec.name) === looseKey(cell))?.name ??
          clickUpClientAlias(cell, records) ??
          null;
        if (hit) out[col] = hit;
        else {
          // 2026-11-30 (Elise): the row is left out with the reason, the rest
          // of the file still imports — it used to refuse the whole file.
          rowProblems[i] ??= importUnknownClientMessage(cell);
        }
      }
      return out;
    });
  }

  // 2026-12-21 (Elise): a Sub Category the file writes is one of its Trade's.
  const subcategoryMap = await activeSubcategoryMap();

  // A disabled account in the Assignee column is taken as written (Elise,
  // 2026-11-30): an import carries history, and the people who handled those
  // work orders may since have left. The person paths still refuse one.

  // New WO numbers continue the existing WO-#### series rather than restarting
  // it, so an imported batch sorts alongside what is already there.
  const maxRes = await query<{ n: number | null }>(
    `SELECT MAX(NULLIF(regexp_replace(wo_number, '\\D', '', 'g'), '')::bigint) AS n FROM task`,
  );
  let nextNumber = Number(maxRes.rows[0]?.n ?? 0) + 1;

  // ── Plan ───────────────────────────────────────────────────────────────────
  interface Plan {
    index: number;
    action: 'create' | 'update';
    id?: string;
    wo_number: string;
    cols: Record<string, unknown>;
    /** The full bag a CREATE writes. An update re-merges `fieldPatch` over the
        bag it locks (D4), so for it this is only the preview's view. */
    fields: Record<string, unknown>;
    /** Only the keys the file supplied — what an update is diffed against. */
    fieldPatch: Record<string, unknown>;
    status_id: string;
    status_name: string;
    status_group: string;
    /** True when the file's status cell chose it. False = the row's own: an
        update then leaves the status alone, whatever moved it meanwhile. */
    status_named: boolean;
    home_list_id: string | null;
  }

  const plans: Plan[] = [];
  const results: ImportRowResult[] = [];
  const seenNumbers = new Set<string>();

  rows.forEach((row, i) => {
    const rowNo = i + 1;
    const raw = (row.wo_number ?? '').toString().trim();
    const match = raw ? existingByNumber.get(raw) : undefined;

    // A number in Trash is taken, but the row behind it is not written:
    // restoring it is the admin console's job, in either mode.
    if (match?.trashed) {
      results.push({ row: rowNo, wo_number: raw, action: 'skip', message: 'In trash' });
      return;
    }
    if (match && opts.mode === 'create') {
      results.push({ row: rowNo, wo_number: raw, action: 'skip', message: 'Already exists' });
      return;
    }
    // An unrecognised number in upsert mode falls through to create: it is a
    // new work order the client numbered themselves.
    const woNumber = raw || `WO-${nextNumber++}`;
    if (seenNumbers.has(woNumber)) {
      results.push({
        row: rowNo,
        wo_number: woNumber,
        action: 'error',
        message: 'Duplicate WO # within this file',
      });
      return;
    }
    seenNumbers.add(woNumber);

    if (rowProblems[i]) {
      results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: rowProblems[i]! });
      return;
    }

    // Status by name. Without one, a create starts in the first open status and
    // an update keeps the status it has — a file that lists only NTEs must not
    // quietly reopen every work order it touches.
    let status = match
      ? { id: match.status_id, name: match.status_name, status_group: match.status_group }
      : defaultStatus;
    const statusName = (row.status ?? '').toString().trim();
    if (statusName) {
      // Our name, or ClickUp's spelling of it ("assessment ongoing" = On Site
      // (Assessment)) — resolveImportStatus in shared woImport.ts.
      const ours = resolveImportStatus(statusName, statuses.rows.map((s) => s.name));
      const found = ours ? statusByName.get(ours.toLowerCase()) : undefined;
      if (!found) {
        results.push({
          row: rowNo,
          wo_number: woNumber,
          action: 'error',
          message: `Unknown status "${statusName}" — OBI has no such status; change it in the file, or leave the Status column out (a new work order starts in Open)`,
        });
        return;
      }
      status = found;
      // 2026-12-24 (Elise): a file does not move a completed work order either.
      const locked = match
        ? handMoveProblem({ from: match.status_name, to: found.name, mayMove: mayMoveCompleted(actor.perms, actor.isSuperAdmin), mayCancel: mayCancelFromAnyStatus(actor.role, actor.isSuperAdmin) })
        : null;
      if (locked) {
        results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: locked.message });
        return;
      }
    }

    let homeList = defaultList;
    const listName = (row.home_list ?? '').toString().trim();
    if (listName) {
      const found = listByName.get(listName.toLowerCase());
      if (!found) {
        results.push({
          row: rowNo,
          wo_number: woNumber,
          action: 'error',
          message: `Unknown home list "${listName}"`,
        });
        return;
      }
      homeList = found;
    }

    const cols: Record<string, unknown> = {};
    let bad: string | null = null;
    for (const [key, value] of Object.entries(row)) {
      if (!IMPORTABLE.has(key)) continue;
      const v = (value ?? '').toString().trim();
      if (v === '') continue;
      if (NUMERIC_COLS.has(key)) {
        const n = cleanNumber(v);
        if (n === null) { bad = `"${key}" is not a number: ${v}`; break; }
        cols[key] = n;
      } else if (DATE_COLS.has(key)) {
        const d = cleanDate(v);
        if (d === null) { bad = `"${key}" is not a date: ${v}`; break; }
        cols[key] = d;
      } else {
        cols[key] = v;
      }
    }
    if (bad) {
      results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: bad });
      return;
    }

    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      const jsonKey = customKeys.get(key);
      if (!jsonKey) continue;
      const v = (value ?? '').toString().trim();
      if (v === '') continue;
      const dateLabel = customDateLabels.get(key);
      if (dateLabel && /^\d{4}-\d{2}-\d{2}/.test(v) && !isRealCalendarDate(v.slice(0, 10))) {
        bad = notARealDateMessage(dateLabel) + `: ${v}`;
        break;
      }
      fields[jsonKey] = v;
    }
    if (bad) {
      results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: bad });
      return;
    }

    // 2026-12-01 (Elise, PPH-825-064): a field that is also a promoted column
    // (21. Comp → billing_entity, Client, Trade, City, State, NTE, Received
    // on, WO Description — woMirrors.ts) fills that column when the file did
    // not name the column itself. An export carries "21. Comp" only, and an
    // SFM work order imported with an empty billing_entity got no tax on its
    // quote, no price card and a "Q-" quote number.
    for (const [jsonKey, value] of Object.entries(fields)) {
      const mirror = MIRROR_BY_JSON_KEY[jsonKey];
      if (!mirror || mirror.column in cols) continue;
      const v = (value ?? '').toString().trim();
      if (v === '') continue;
      const out =
        mirror.cast === 'numeric' ? cleanNumber(v) : mirror.cast === 'date' ? cleanDate(v.slice(0, 10)) : v;
      if (out !== null) cols[mirror.column] = out;
    }

    // 2026-12-21 (Elise): a Sub Category the file sets is one of the row's
    // Trade's (the file's Trade, else the work order's); the row is left out
    // with the reason otherwise. A value the work order already holds is not
    // asked again.
    {
      const subCell = fields[WO_SUBCATEGORY_KEY];
      const stored = match?.fields?.[WO_SUBCATEGORY_KEY];
      if (subCell !== undefined && String(subCell).trim().toLowerCase() !== String(stored ?? '').trim().toLowerCase()) {
        const trade =
          String(fields[WO_TRADE_KEY] ?? cols.trade ?? match?.fields?.[WO_TRADE_KEY] ?? match?.trade ?? '').trim();
        const verdict = subcategoryCheck(subcategoriesOfTrade(subcategoryMap, trade), trade, subCell);
        if (!verdict.ok) {
          results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: verdict.message });
          return;
        }
        if (verdict.value) fields[WO_SUBCATEGORY_KEY] = verdict.value;
      }
    }

    // 2026-12-27 (Elise): a file that changes the Trade of a work order on
    // file is asked what the field editor asks; the row is left out otherwise.
    if (match && cols.trade !== undefined && !sameTrade(String(cols.trade), match.trade)) {
      const refused = !mayEditTrade(actor.role, actor.isSuperAdmin)
        ? TRADE_FORBIDDEN_SENTENCE
        : tradeLockedByQuote(match.quote_status)
          ? TRADE_LOCKED_SENTENCE
          : null;
      if (refused) {
        results.push({ row: rowNo, wo_number: woNumber, action: 'error', message: refused });
        return;
      }
    }

    // A create needs something to call the work order. An update does not —
    // the row it is updating already has a title.
    if (!match && !cols.title) {
      // 2026-11-30: an export rarely has a title column (ClickUp's task name
      // is the client's number), so a new row is named the way the intake
      // names one: the description's first line, else the WO Description
      // field's, else the client's WO #, else the WO #.
      const firstLine = (v: unknown) =>
        (v ?? '')
          .toString()
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.length > 0) ?? '';
      const fallback =
        firstLine(cols.description) ||
        firstLine(fields[WO_DESCRIPTION_KEY]) ||
        firstLine(cols.ext_name) ||
        woNumber;
      if (!fallback) {
        results.push({
          row: rowNo,
          wo_number: woNumber,
          action: 'error',
          message: 'A new work order needs a title',
        });
        return;
      }
      cols.title = fallback.slice(0, 200);
    }

    // A new work order stamps its own creation date into the record — 'Date
    // Created' is a real field the operators read, not just task.created_at.
    // A CSV that supplies the column keeps its value (a backdated import).
    if (!match) stampDateCreated(fields);

    // Profit = Total Invoiced − Cost, kept in step whatever the file said.
    const mergedBag = applyFieldPatch(match ? (match.fields ?? {}) : {}, fields);

    plans.push({
      index: rowNo,
      action: match ? 'update' : 'create',
      id: match?.id,
      wo_number: woNumber,
      cols,
      fields: mergedBag,
      fieldPatch: fields,
      status_id: status.id,
      status_name: status.name,
      status_group: status.status_group,
      status_named: statusName !== '',
      home_list_id: homeList?.id ?? null,
    });
    results.push({ row: rowNo, wo_number: woNumber, action: match ? 'update' : 'create' });
  });

  const tally = (a: ImportRowResult['action']) => results.filter((r) => r.action === a).length;
  const summary: ImportResult = {
    dry_run: opts.dry_run,
    created: tally('create'),
    updated: tally('update'),
    skipped: tally('skip'),
    errored: tally('error'),
    rows: results,
  };
  {
    const { sharePointFoldersOffered } = await import('./sharepoint.js');
    summary.sharepoint_folders_offered = await sharePointFoldersOffered();
  }

  if (opts.dry_run) return summary;

  // ── Write ──────────────────────────────────────────────────────────────────
  // One transaction for the whole file: a half-imported spreadsheet is worse
  // than a rejected one, because nobody can tell which half landed.
  // For the automations engine, dispatched after the whole file commits.
  const createdIds: string[] = [];
  const updatedRows: { id: string; changes: TaskChange[] }[] = [];
  // Updates first, locked in id order — bulk edit locks the same way — then
  // the creates: two overlapping runs can never wait on each other in a circle.
  const byId = (a: Plan, b: Plan) => ((a.id ?? '') < (b.id ?? '') ? -1 : (a.id ?? '') > (b.id ?? '') ? 1 : 0);
  const ordered = [
    ...plans.filter((pl) => pl.action === 'update').sort(byId),
    ...plans.filter((pl) => pl.action === 'create'),
  ];
  // 2026-12-25 (Elise) · a new row whose file names no Client Portal Type takes
  // its client's, as Add work order does (0113).
  const { portalTypesForForm } = await import('./clientCico.js');
  const portalTypes = ordered.some((pl) => pl.action === 'create') ? await portalTypesForForm() : [];
  // 2026-12-27: quotes a new Trade re-priced, told after the commit.
  const tradeRates: TradeRatesMoved[] = [];
  await withTransaction(async (tx) => {
    for (const plan of ordered) {
      if (plan.action === 'create') {
        fillImportedPortalType(plan.fields, plan.cols, portalTypes);
        // The address fills City, State and Zip Code the file left out
        // (addressFill.ts); part of the creation, so no rows of their own.
        if (addressWritten(null, plan.fields[ADDRESS_KEY])) {
          const explicit = new Set(Object.keys(plan.fields).filter((k) => String(plan.fields[k] ?? '').trim() !== ''));
          if (plan.cols.city) explicit.add('City');
          if (plan.cols.state) explicit.add('State');
          for (const f of await fillFromAddress(plan.fields, explicit, tx)) {
            if (f.key === 'City') plan.cols.city = f.after;
            if (f.key === 'State') plan.cols.state = f.after;
          }
        }
        const res = await tx.query<{ id: string }>(
          `INSERT INTO task
             (wo_number, ext_name, title, description, client, city, state, trade,
              billing_entity, nte, priority, date_received, home_list_id,
              status_id, status_group, fields)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, $11, $12::date, $13, $14, $15, $16::jsonb)
           RETURNING id`,
          [
            plan.wo_number,
            plan.cols.ext_name ?? null,
            plan.cols.title ?? plan.wo_number,
            plan.cols.description ?? null,
            plan.cols.client ?? null,
            plan.cols.city ?? null,
            plan.cols.state ?? null,
            plan.cols.trade ?? null,
            plan.cols.billing_entity ?? null,
            plan.cols.nte ?? null,
            plan.cols.priority ?? null,
            plan.cols.date_received ?? null,
            plan.home_list_id,
            plan.status_id,
            plan.status_group,
            JSON.stringify(plan.fields),
          ],
        );
        const id = res.rows[0].id;

        // task.home_list_id is a denormalised mirror of the is_home membership
        // row (see 0001_init.sql); the two are written together or not at all.
        if (plan.home_list_id) {
          await tx.query(
            `INSERT INTO task_list_membership (task_id, list_id, is_home)
             VALUES ($1, $2, true) ON CONFLICT (task_id, list_id) DO NOTHING`,
            [id, plan.home_list_id],
          );
        }
        await tx.query(
          `INSERT INTO activity_log
             (actor_principal_id, entity_type, entity_id, action, field, before, after)
           VALUES ($1, 'task', $2, 'created', NULL, NULL, $3::jsonb)`,
          [actorId, id, JSON.stringify({ wo_number: plan.wo_number, source: 'import' })],
        );
        createdIds.push(id);
      } else {
        // D4 (W3-3): the row is read FOR NO KEY UPDATE inside the transaction
        // (the strength is explained in woFieldValues.ts) — the bag, the
        // status and every column the file may set — and the file is diffed
        // against and merged over THAT, not the pool read the plan was built
        // from, so a write that landed in between is kept, not overwritten.
        // Only what the diff names is written, so every SET has its audit row
        // and the trail records the change that happened.
        const locked = await tx.query<LockedRow>(
          `SELECT fields, status_id, ext_name, title, description, client, city, state, trade,
                  billing_entity, nte::text AS nte, priority, date_received::text AS date_received
             FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
          [plan.id],
        );
        const live = locked.rows[0];
        if (!live) {
          // Trashed since the preview: the file does not restore it.
          const r = results.find((x) => x.row === plan.index);
          if (r) {
            r.action = 'skip';
            r.message = 'Deleted meanwhile';
          }
          continue;
        }
        const curFields = live.fields ?? {};
        const changes: TaskChange[] = [];
        const sets: string[] = [];
        const params: unknown[] = [];
        for (const [col, value] of Object.entries(plan.cols)) {
          const before = live[col as keyof LockedRow] ?? null;
          if (!changed(before, value)) continue;
          changes.push({ field: col, before, after: value });
          params.push(value);
          const cast = NUMERIC_COLS.has(col) ? '::numeric' : DATE_COLS.has(col) ? '::date' : '';
          sets.push(`${col} = $${params.length}${cast}`);
        }
        const bagChanges: TaskChange[] = Object.entries(plan.fieldPatch)
          .map(([key, value]) => ({ field: `fields.${key}`, before: curFields[key] ?? null, after: value }))
          .filter((c) => changed(c.before, c.after));
        // City / State / Zip Code read off an address the file wrote (addressFill.ts).
        const addressLog: TaskChange[] = [];
        if (bagChanges.length > 0) {
          changes.push(...bagChanges);
          const nextBag = applyFieldPatch(curFields, plan.fieldPatch);
          if (ADDRESS_KEY in plan.fieldPatch && addressWritten(curFields[ADDRESS_KEY], plan.fieldPatch[ADDRESS_KEY])) {
            const explicit = new Set(Object.keys(plan.fieldPatch));
            if ('city' in plan.cols) explicit.add('City');
            if ('state' in plan.cols) explicit.add('State');
            for (const f of await fillFromAddress(nextBag, explicit, tx)) {
              addressLog.push({ field: `fields.${f.key}`, before: f.before, after: f.after });
              const col = f.key === 'City' ? 'city' : f.key === 'State' ? 'state' : null;
              if (col) {
                params.push(f.after);
                sets.push(`${col} = $${params.length}`);
              }
            }
          }
          params.push(JSON.stringify(nextBag));
          sets.push(`fields = $${params.length}::jsonb`);
        }
        // The status moves only when the file named one, and against the
        // status the row holds NOW: a row without a status cell keeps whatever
        // moved it meanwhile instead of being put back.
        if (plan.status_named && plan.status_id !== live.status_id) {
          changes.push({
            field: 'status_id',
            before: { status_id: live.status_id, status_name: statusById.get(live.status_id)?.name ?? null },
            after: { status_id: plan.status_id, status_name: plan.status_name },
          });
          params.push(plan.status_id);
          sets.push(`status_id = $${params.length}`);
          params.push(plan.status_group);
          sets.push(`status_group = $${params.length}`);
        }
        // The row already holds every value in the file: nothing to write.
        if (changes.length === 0) continue;
        params.push(plan.id);
        const tradeWas = changes.some((c) => c.field === 'trade' || c.field === `fields.${WO_TRADE_KEY}`)
          ? await tradeBefore(tx, plan.id as string)
          : null;

        await tx.query(
          `UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`,
          params,
        );
        if (tradeWas) {
          const moved = await followTradeChange(tx, tradeWas, actorId);
          if (moved) tradeRates.push(moved);
        }
        await logTaskChanges(tx, actorId, plan.id as string, changes, 'import');
        if (addressLog.length > 0) await logTaskChanges(tx, actorId, plan.id as string, addressLog, 'address');
        updatedRows.push({ id: plan.id as string, changes: [...changes, ...addressLog] });
      }
    }
  });

  for (const m of tradeRates) await notifyTradeRates(m);
  for (const id of createdIds) {
    await dispatchAutomations({ taskId: id, kind: 'created' });
  }
  for (const r of updatedRows) {
    await dispatchAutomations({ taskId: r.id, kind: 'changed', changes: r.changes });
  }
  // Rule 7.1.1 (0036): a created row nobody assigned — not the file, not a
  // rule on create — waits in the manager's Pending Acceptance queue. After
  // the rules ran, so an auto-assign on create needs no acceptance.
  await raiseAcceptanceTasks(createdIds, actorId, 'import');
  // 0071 � a SharePoint folder for each new row, when that switch is on.
  // Each call is bounded and never throws; the hourly sweep retries.
  // 2026-11-30 (Elise) · the person importing chooses: no folders = each new
  // row is marked skipped, so the hourly sweep leaves it alone too ("Create
  // folder now" on the work order still makes one).
  if (createdIds.length > 0) {
    const { fileWorkOrder, skipWorkOrderFolders } = await import('./sharepoint.js');
    if (opts.sharepoint_folders === false) await skipWorkOrderFolders(createdIds, 'Imported without a SharePoint folder');
    else for (const id of createdIds) await fileWorkOrder(id, actorId);
  }

  // Recounted: a row trashed between the preview and the write is a skip now.
  return { ...summary, updated: tally('update'), skipped: tally('skip') };
}
