// Single-work-order field VALUES: the inline editor on the detail page's
// "All fields" tab writes here, and the per-field history panel reads here.
//
// This is deliberately not bulkUpdate() with one id. The bulk path treats every
// value as a string and never returns the row; the inline editor needs typed
// coercion (a checkbox stores a real boolean, a currency a real number), the
// promoted-column mirrors kept in step, and the fresh detail back in one round
// trip. The audit contract is the same one woBulk uses: one activity_log row
// per changed field via logTaskChanges().

import { easternInput } from '@theone/shared';
import { withTransaction, query } from '../db.js';
import { ApiError } from '../errors.js';
import { resolveField, type ResolvedField } from './woFields.js';
import { changed, logTaskChanges, type TaskChange } from './woAudit.js';
import { dispatchAutomations, type AutoCtx } from './automations.js';
import { assertReadyToAssign, awaitingAcceptance } from './intakeGate.js';
import { applyProfitFormula } from './money.js';
import { assertNotVisitOwned } from './visits.js';
import { assertMoneyNotLocked } from './moneySync.js';
import { assertNteNotSynced } from './nteSync.js';
import { assertGateHoldsFields } from './statusGates.js';
import { assertMayEditTrade, followTradeChange, notifyTradeRates, tradeBefore, type TradeRatesMoved } from './tradeChange.js';
import { getWorkOrderDetail } from './workOrders.js';
import { CREATED_AT_SQL } from './activity.js';
import { ACTOR_NAME_SQL } from '../lib/actorName.js';
import type { ActivityEntry } from '@theone/shared';
import { COMPLETION_ASSIGNEE_KEY, SUPPORT_TRAINEE_KEY, OA_SEAT_KEY, EMERGENCY_KEY, ESCALATED_KEY, RECALL_KEY, MONEY_MAX, VALIDATION_CODE, addedAssignees, flagTicked, isRealCalendarDate, notARealDateMessage, parseTypedNumber,
  twoDecimals, withinMoneyBound } from '@theone/shared';
import { assertNotClientFilled, assertCompletionAssignees, assertSupportTrainees, assertOaSeat, assertDateOrder, assertNotFullyPaidComment, assertDispatchers, assertMayClearEmergency, assertMayClearEscalation, assertMayClearRecall, assertMayPutOnHold, assertNoDisabledAssignees, assertPenaltyDescription, assertNotHistoryField, checkFieldValue, checkSubcategory } from './dataRules.js';
import { addressWritten, fillFromAddress } from './addressFill.js';
import { ADDRESS_KEY, ON_HOLD_KEY, CLIENT_QUOTE_KEY, NO_CHARGE_KEY, noChargeClientQuote, WO_SUBCATEGORY_KEY, WO_TRADE_KEY } from '@theone/shared';
import {
  PARTS_REQUIRED_KEY,
  POP_REQUEST_LINES,
  POP_SCREENSHOT_NEEDS_PICTURE,
  changedPopRequests,
  isPopRequestText,
  parsePopRequests,
  popRequestMissing,
  popRequestMissingSentence,
  popRequestProblems,
} from '@theone/shared';

/** Elise, 2026-11-17: a POP request (Parts Required written in the form's
    numbered lines) is saved only with every line but Specs filled, QTY a
    whole number and the phone a US number — and, on an existing work
    order, a picture behind the screenshot line (an image on the work order,
    not declined). A free-text list, or clearing the field, is not asked. A
    rule's own write is not asked either. */
async function assertPopRequestComplete(jsonKey: string, value: unknown, taskId: string | null): Promise<void> {
  if (jsonKey !== PARTS_REQUIRED_KEY || !isPopRequestText(value)) return;
  // 2026-11-19: every POP request the field holds is asked (a free-text list
  // with none of the numbered lines is not); the sentence names which one.
  const all = parsePopRequests(value);
  // 2026-12-04 · the shape of a line (QTY 1 to 9) is asked of the requests this
  // save adds or changes; an older one with a larger QTY never blocks another.
  const stored = taskId
    ? (await query<{ v: unknown }>(`SELECT fields->$2 AS v FROM task WHERE id = $1`, [taskId, PARTS_REQUIRED_KEY])).rows[0]?.v
    : null;
  const changed = new Set(changedPopRequests(stored, value).map((c) => c.index));
  for (const [i, r] of all.entries()) {
    if (!POP_REQUEST_LINES.some((l) => r.values[l.key].trim() !== '')) continue;
    const which = all.length > 1 ? `POP request ${i + 1}: ` : '';
    const missing = popRequestMissing(r);
    if (missing.length > 0) {
      throw new ApiError('BAD_REQUEST', `${which}${popRequestMissingSentence(missing)}`, {
        code: VALIDATION_CODE,
        field: PARTS_REQUIRED_KEY,
        missing,
        request: i + 1,
      });
    }
    const problem = popRequestProblems(r)[0];
    if (problem && changed.has(i)) {
      throw new ApiError('BAD_REQUEST', `${which}${problem.message}`, {
        code: VALIDATION_CODE,
        field: PARTS_REQUIRED_KEY,
        line: problem.key,
        request: i + 1,
      });
    }
  }
  if (!taskId) return;
  const pic = await query<{ ok: boolean }>(
    `SELECT true AS ok FROM attachment
      WHERE task_id = $1 AND storage_key IS NOT NULL AND content_type LIKE 'image/%'
        AND review_status IS DISTINCT FROM 'declined'
      LIMIT 1`,
    [taskId],
  );
  if (!pic.rows[0]) {
    throw new ApiError('BAD_REQUEST', POP_SCREENSHOT_NEEDS_PICTURE, { code: VALIDATION_CODE, field: PARTS_REQUIRED_KEY, line: 'screenshot' });
  }
}

// ── Promoted-column mirrors ──────────────────────────────────────────────────
// The map moved to woMirrors.ts (the automations engine reads it too). The
// activity log records the FIELD change only — the mirror is derived, and two
// rows for one edit would read as two edits.
import { MIRROR_BY_JSON_KEY } from './woMirrors.js';
import { HISTORY_START_SQL } from '../lib/historyStart.js';

/** Coerce an inline-editor value to what the bag should hold for this field's
    type. `null` means "clear the key". Throws on a value that would corrupt a
    typed comparison later (letters in a currency, a non-date in a date). */
function coerceValue(f: ResolvedField, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  switch (f.type) {
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      const s = String(raw).toLowerCase();
      if (['true', 'yes', '1'].includes(s)) return true;
      if (['false', 'no', '0'].includes(s)) return false;
      throw new ApiError('BAD_REQUEST', `"${f.label}" is a checkbox — send true or false`);
    }
    case 'number':
    case 'money': {
      // Letters are refused, never stripped (2026-11-13: "5e3" used to save
      // as 53, "abc500" as 500). A "$" and thousands commas are allowed.
      const n = parseTypedNumber(raw);
      if (n === null) {
        throw new ApiError('BAD_REQUEST', `"${f.label}" takes numbers only`, {
          code: VALIDATION_CODE,
          field: f.jsonKey,
        });
      }
      // 0083 (M1): a figure a column (the NTE mirror is numeric(12,2)) or a
      // sum of a few could not hold is refused here, not as a 500 later.
      if (f.type === 'money' && !withinMoneyBound(n)) {
        throw new ApiError('BAD_REQUEST', `"${f.label}" can be at most ${MONEY_MAX.toLocaleString('en-US')}`, {
          code: VALIDATION_CODE,
        });
      }
      // 2026-12-10 (Elise): every figure is kept to two decimals.
      return twoDecimals(n);
    }
    case 'date': {
      const s = String(raw).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        throw new ApiError('BAD_REQUEST', `"${f.label}" needs a date (YYYY-MM-DD)`);
      }
      if (!isRealCalendarDate(s)) {
        throw new ApiError('BAD_REQUEST', notARealDateMessage(f.label), { code: VALIDATION_CODE, field: f.key });
      }
      return s;
    }
    case 'datetime': {
      // The editor sends datetime-local's 'YYYY-MM-DDTHH:MM'; a bare date is
      // fine too (an operator may only know the day). Normalized to minutes.
      // A stamp with its own zone ('…Z') is stored as the Eastern clock read it.
      const typed = String(raw).trim().replace(' ', 'T');
      const s = (/T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(typed) ? easternInput(typed) || typed : typed).slice(0, 16);
      if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s)) {
        throw new ApiError(
          'BAD_REQUEST',
          `"${f.label}" needs a date and time (YYYY-MM-DDTHH:MM)`,
        );
      }
      if (!isRealCalendarDate(s)) {
        throw new ApiError('BAD_REQUEST', notARealDateMessage(f.label), { code: VALIDATION_CODE, field: f.key });
      }
      return s;
    }
    default: {
      const s = String(raw).trim();
      return s === '' ? null : s;
    }
  }
}

/** Wave D: one raw value checked the way the field editor checks it (type,
    client record, option, state, sign, date floor); returns the canonical
    spelling for a client / State / dropdown, else the raw value untouched.
    Bulk edit writes strings, so only the spelling is swapped. */
export async function checkWriteValue(f: ResolvedField, raw: unknown): Promise<unknown> {
  if (raw === null || raw === undefined || raw === '') return raw;
  const checked = await checkFieldValue(f, coerceValue(f, raw));
  if (checked !== null && (f.jsonKey === 'Client' || f.jsonKey === 'State' || f.subtype === 'dropdown')) return checked;
  return raw;
}

/** One value coerced and checked exactly as the field editor stores it
    (the ClickUp fill, services/clickupFill.ts). Throws the editor's 400. */
export async function normalizeFieldValue(f: ResolvedField, raw: unknown): Promise<unknown> {
  return checkFieldValue(f, coerceValue(f, raw));
}

/**
 * Wave D (M2 / #11 / L3): a whole bag about to be INSERTed (Add work order,
 * an intake draft's Submit) checked the way the field editor checks one
 * value. Values keep the shape the form sent — only a client, a State and a
 * dropdown come back in their canonical spelling — so nothing else about how
 * a new work order is stored changes. Keys the catalogue does not know are
 * left alone (the callers only pass keys their form offers).
 */
export async function validateBagValues(bag: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...bag };
  for (const [jsonKey, raw] of Object.entries(bag)) {
    let f: ResolvedField;
    try {
      f = await resolveField(`fields.${jsonKey}`);
    } catch {
      continue;
    }
    if (!f.custom) continue;
    assertNotHistoryField([jsonKey], () => f.label);
    // 2026-11-16 (Elise): Cost and Total Invoiced are the system's on every
    // path — a new work order and a draft's Submit too.
    if (raw !== null && raw !== undefined && raw !== '') await assertMoneyNotLocked(['new'], [jsonKey]);
    const checked = await checkFieldValue(f, coerceValue(f, raw));
    // A new work order has no files yet: the lines are asked, the picture not.
    await assertPopRequestComplete(jsonKey, checked, null);
    if (checked !== null && (jsonKey === 'Client' || jsonKey === 'State' || f.subtype === 'dropdown')) out[jsonKey] = checked;
  }
  assertDateOrder(out, Object.keys(out));
  assertPenaltyDescription(out, Object.keys(out));
  assertNotFullyPaidComment(out, Object.keys(out));
  // 2026-12-21: the Sub Category is one of its Trade's (the bag's Trade).
  const sub = await checkSubcategory(out, Object.keys(out));
  if (sub !== undefined) out[WO_SUBCATEGORY_KEY] = sub;
  return out;
}

/** For the mirror column: the value cast the column expects, from the coerced
    bag value. Bag `null` clears the column too. */
function mirrorValue(cast: 'text' | 'numeric' | 'date', v: unknown): unknown {
  if (v === null) return null;
  if (cast === 'numeric') return typeof v === 'number' ? v : Number(v);
  return String(v);
}

export async function updateWorkOrderFields(
  idOrWo: string,
  values: Record<string, unknown>,
  actorId: string,
  auto?: AutoCtx,
  /** `system`: a write the system makes on its own schedule (a PM raise) —
      the assignee it carries was checked when the schedule was saved. */
  opts: { system?: boolean } = {},
) {
  const entries = Object.entries(values);
  if (entries.length === 0) throw new ApiError('BAD_REQUEST', 'Nothing to change');

  // Catalogue lookups need no lock; the bag itself is read FOR NO KEY UPDATE below.
  const patch: { jsonKey: string; value: unknown; resolved: ResolvedField }[] = [];
  for (const [key, raw] of entries) {
    const f = await resolveField(key);
    if (!f.custom) {
      throw new ApiError('BAD_REQUEST', `"${f.label}" is not an editable custom field`);
    }
    const subtype = await subtypeOf(f.key);
    if (subtype === 'formula') {
      throw new ApiError('BAD_REQUEST', `"${f.label}" is computed — it cannot be edited directly`);
    }
    if (subtype === 'attachment') {
      throw new ApiError('BAD_REQUEST', `"${f.label}" holds a file — attachments are not edited here yet`);
    }
    // Wave D (M2 / #11): the value is checked for its type — a client
    // record, an option, a state code, no negative money, no date before
    // 2000 — and stored in the record's / option's own spelling.
    const value = await checkFieldValue(f, coerceValue(f, raw));
    patch.push({ jsonKey: f.jsonKey as string, value, resolved: f });
  }
  // L3 (Wave D): a history the system keeps is never typed, super admins included.
  assertNotHistoryField(
    patch.map((p) => p.jsonKey),
    (k) => patch.find((p) => p.jsonKey === k)?.resolved.label ?? k,
  );
  if (!auto && !opts.system) {
    assertNotClientFilled(
      patch.map((p) => p.jsonKey),
      (k) => patch.find((p) => p.jsonKey === k)?.resolved.label ?? k,
    );
  }
  // The seven check-in/out fields mirror the visit log (0021) and are not
  // edited by hand any more — the message points at the CICO tab.
  assertNotVisitOwned(
    patch.map((p) => p.jsonKey),
    (k) => patch.find((p) => p.jsonKey === k)?.resolved.label ?? k,
  );

  const row = await query<{ id: string }>(
    `SELECT t.id FROM task t
      WHERE (t.id::text = $1 OR t.wo_number = $1) AND t.deleted_at IS NULL LIMIT 1`,
    [idOrWo],
  );
  if (!row.rows[0]) throw new ApiError('NOT_FOUND', 'Work order not found');
  const task = row.rows[0];
  if (!auto) {
    for (const p of patch) await assertPopRequestComplete(p.jsonKey, p.value, task.id);
  }
  // Reads that need no lock run on the pool first; the bag is read FOR NO KEY UPDATE inside the transaction.
  const log: TaskChange[] = [];
  // City / State / Zip Code read off an address this save wrote, logged
  // `via: 'address'` (services/addressFill.ts).
  const addressLog: TaskChange[] = [];
  // AM / TL / ATL re-filled from the account team after a Client or Comp
  // change, logged `via: 'client_team'` (services/clientTeams.ts).
  const teamLog: TaskChange[] = [];
  // 0228: the Client Quote a No Charge tick writes, logged `via: 'no_charge'`.
  const chargeLog: TaskChange[] = [];
  // 2026-12-27: the quote lines a new Trade re-priced (services/tradeChange.ts).
  let tradeRates: TradeRatesMoved | null = null;
  await withTransaction(async (tx) => {
    // THE lock strength for a bag write — here and in every other writer of
    // task.fields (woBulk, visits, signoff, assigneeHistory, moneySync), which
    // point back to this note: FOR NO KEY UPDATE, not FOR UPDATE. No bag write
    // changes task.id or task.wo_number, the unique-indexed columns, so NO KEY
    // UPDATE serialises bag writers among themselves exactly as FOR UPDATE
    // does, but it does not conflict with the KEY SHARE a child INSERT (a
    // comment, an attachment, a visit, an approval task, a payment request)
    // takes on the task row through its foreign key: a child insert no longer
    // waits behind a bag write, and the deadlock where two transactions each
    // hold that KEY SHARE and wait to upgrade to FOR UPDATE cannot happen.
    // The parent-first order createVisit and the sign-off writes take stays
    // as belt and braces. A SET that ever names id or wo_number takes FOR
    // UPDATE on its own and would need the explicit FOR UPDATE back — keep
    // this true when a SET list grows (tests/bag-lock.test.ts pins it).
    const locked = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [task.id],
    );
    if (!locked.rows[0]) throw new ApiError('NOT_FOUND', 'Work order not found');
    // Cost and Total Invoiced are not typed over a figure the system put
    // there — asked under the row lock, so a payment or quote write that
    // lands between the pool reads above and this lock is seen (W3-3).
    await assertMoneyNotLocked([task.id], patch.map((p) => p.jsonKey), tx);
    // 2026-11-16: the Client NTE of a work order linked to Ecotrak is the
    // sync's alone while "Ecotrak → OBI" is on (services/nteSync.ts).
    await assertNteNotSynced([task.id], patch.map((p) => p.jsonKey), tx);
    // M3 (Wave C): while the work order sits in a gated status, what the gate
    // asked for is not emptied (Parts Required in a parts status, the Cost
    // done or later). Read under the row lock, so the status cannot move.
    const st = await tx.query<{ name: string }>(
      `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
      [task.id],
    );
    assertGateHoldsFields(
      st.rows[0]?.name ?? null,
      patch,
      (k) => patch.find((p) => p.jsonKey === k)?.resolved.label ?? k,
      undefined,
      locked.rows[0].fields ?? {},
    );
    // THE locked read: before / after and the merged bag come from this row,
    // never from an earlier read, so a key another connection wrote in the
    // meantime is kept, not overwritten (W3-3).
    const fields = locked.rows[0].fields ?? {};
    const merged: Record<string, unknown> = { ...fields };
    const mirrorSets: { column: string; cast: string; value: unknown }[] = [];

    for (const p of patch) {
      const before = fields[p.jsonKey] ?? null;
      if (!changed(before, p.value)) continue;
      if (p.value === null) delete merged[p.jsonKey];
      else merged[p.jsonKey] = p.value;
      log.push({ field: `fields.${p.jsonKey}`, before, after: p.value });

      const mirror = MIRROR_BY_JSON_KEY[p.jsonKey];
      if (mirror) mirrorSets.push({ ...mirror, value: mirrorValue(mirror.cast, p.value) });
    }
    if (log.length === 0) return;

    // The address fills City, State and Zip Code; a part this same save set
    // by hand is left as typed.
    const addr = log.find((c) => c.field === `fields.${ADDRESS_KEY}`);
    if (addr && addressWritten(addr.before, addr.after)) {
      const fills = await fillFromAddress(merged, new Set(patch.map((p) => p.jsonKey)), tx);
      for (const f of fills) {
        addressLog.push({ field: `fields.${f.key}`, before: f.before, after: f.after });
        const mirror = MIRROR_BY_JSON_KEY[f.key];
        if (mirror) mirrorSets.push({ ...mirror, value: mirrorValue(mirror.cast, f.after) });
      }
    }

    // 2026-10-27 (Elise): a new Client or Comp brings its account team —
    // AM, TL, ATL and (2026-10-28) Sales Owner follow it while they are empty
    // or still hold the old team's names; a seat this same save set is left as typed.
    // 2026-10-28 (Elise: "FM and Client are the same thing"): a new FM that
    // names a client record sets the Client too, unless this same save set the
    // Client; logged with the team fills (`via: 'client_team'`).
    const fmChange = log.find((c) => c.field === 'fields.22. FM');
    let fmSetClient = false;
    if (fmChange && !patch.some((p) => p.jsonKey === 'Client')) {
      const { clientForFm } = await import('./clientTeams.js');
      const client = await clientForFm(fmChange.after);
      if (client && client !== (merged['Client'] ?? null)) {
        teamLog.push({ field: 'fields.Client', before: merged['Client'] ?? null, after: client });
        merged['Client'] = client;
        const mirror = MIRROR_BY_JSON_KEY['Client'];
        if (mirror) mirrorSets.push({ ...mirror, value: mirrorValue(mirror.cast, client) });
        fmSetClient = true;
      }
    }
    if (fmSetClient || log.some((c) => c.field === 'fields.Client' || c.field === 'fields.21. Comp')) {
      // Imported where used, as woCreate does: clientTeams sits above this module.
      const { refillTeamOnEdit } = await import('./clientTeams.js');
      const fills = await refillTeamOnEdit(
        { client: fields['Client'], comp: fields['21. Comp'] },
        merged,
        new Set(patch.map((p) => p.jsonKey)),
      );
      for (const f of fills) {
        teamLog.push({ field: `fields.${f.key}`, before: f.before, after: f.after });
        const mirror = MIRROR_BY_JSON_KEY[f.key];
        if (mirror) mirrorSets.push({ ...mirror, value: mirrorValue(mirror.cast, f.after) });
      }
      // 2026-10-30 (Elise): Client Portal Type follows the client, whatever it
      // held (2026-12-30: nobody types it), same audit row.
      const { refillPortalTypeOnEdit } = await import('./clientCico.js');
      const portal = await refillPortalTypeOnEdit(
        { client: fields['Client'], comp: fields['21. Comp'] },
        merged,
        new Set(patch.map((p) => p.jsonKey)),
      );
      if (portal) teamLog.push({ field: 'fields.Client Portal Type', before: portal.before, after: portal.after });
    }

    // 0228 (Elise, 2026-12-09): No Charge ticked writes "No Charge" into the
    // Client Quote, which the ClickUp sync carries to ClickUp; unticked empties
    // it while it still reads so. A Client Quote this same save set wins.
    const charge = log.find((c) => c.field === `fields.${NO_CHARGE_KEY}`);
    if (charge) {
      const next = noChargeClientQuote({
        before: charge.before,
        after: charge.after,
        clientQuote: merged[CLIENT_QUOTE_KEY],
        setInSave: patch.some((p) => p.jsonKey === CLIENT_QUOTE_KEY),
      });
      if (next !== undefined) {
        chargeLog.push({ field: `fields.${CLIENT_QUOTE_KEY}`, before: merged[CLIENT_QUOTE_KEY] ?? null, after: next });
        if (next === null) delete merged[CLIENT_QUOTE_KEY];
        else merged[CLIENT_QUOTE_KEY] = next;
      }
    }

    // 2026-11-03 (0120): clearing an escalation is a TL / ATL / AM's call;
    // raising one is anyone's. A rule's or the system's own write is not asked.
    const esc = log.find((c) => c.field === `fields.${ESCALATED_KEY}`);
    if (esc && flagTicked(esc.before) && !flagTicked(esc.after) && !auto && !opts.system) {
      await assertMayClearEscalation(actorId, tx);
    }
    // 2026-11-12: a dispatcher raises an emergency but does not clear one.
    const emg = log.find((c) => c.field === `fields.${EMERGENCY_KEY}`);
    if (emg && flagTicked(emg.before) && !flagTicked(emg.after) && !auto && !opts.system) {
      await assertMayClearEmergency(actorId, tx);
    }
    // 0278: in Ops Completed only a manager puts it on hold.
    const hold = log.find((c) => c.field === `fields.${ON_HOLD_KEY}`);
    if (hold && flagTicked(hold.after) && !auto && !opts.system) await assertMayPutOnHold([task.id], actorId, tx);
    // 2026-12-04: nor does a dispatcher take the recall tick off.
    const rec = log.find((c) => c.field === `fields.${RECALL_KEY}`);
    if (rec && flagTicked(rec.before) && !flagTicked(rec.after) && !auto && !opts.system) {
      await assertMayClearRecall(actorId, tx);
    }
    // 2026-12-27 (Elise): the Trade is changed by mayEditTrade's roles. A rule's
    // or the system's own write is not asked; the quote's lock is, below.
    const tradeChanged = log.some((c) => c.field === `fields.${WO_TRADE_KEY}`);
    if (tradeChanged && !auto && !opts.system) await assertMayEditTrade(actorId, tx);
    const tradeWas = tradeChanged ? await tradeBefore(tx, task.id) : null;
    // M2 (Wave D): Received on ≤ Due date, against the bag as this save leaves it.
    assertDateOrder(merged, log.map((c) => c.field.slice('fields.'.length)));
    // 2026-12-21 (Elise): a Sub Category this save writes is one of its
    // Trade's; a value already on file is not asked again.
    const subChange = log.find((c) => c.field === `fields.${WO_SUBCATEGORY_KEY}`);
    if (subChange) {
      const tr = await tx.query<{ trade: string | null }>(`SELECT trade FROM task WHERE id = $1`, [task.id]);
      const sub = await checkSubcategory(merged, [WO_SUBCATEGORY_KEY], tr.rows[0]?.trade ?? null, tx);
      if (sub !== undefined) {
        merged[WO_SUBCATEGORY_KEY] = sub;
        subChange.after = sub;
      }
    }
    // 2026-11-13 (Elise): a ticked penalty needs its explanation. A rule's
    // or the system's own write is not asked.
    if (!auto && !opts.system) assertPenaltyDescription(merged, log.map((c) => c.field.slice('fields.'.length)));
    // 2026-12-15 (Elise): Not Fully Paid needs its comment, the same way.
    if (!auto && !opts.system) assertNotFullyPaidComment(merged, log.map((c) => c.field.slice('fields.'.length)));
    // #22 / M22 (Wave D, D3): a name ADDED to the Assignee seat is an active
    // dispatcher. A rule's own write (auto) and the system's (opts.system)
    // are not a person picking — the rule / schedule is checked where it is saved.
    // A disabled account is refused on every path, the rule and the schedule
    // included (either may name someone disabled since it was saved).
    const seat = log.find((c) => c.field === 'fields.Assignee');
    if (seat && !auto && !opts.system) {
      await assertDispatchers(addedAssignees(seat.before, seat.after), 'fields.Assignee', tx);
    } else if (seat) {
      await assertNoDisabledAssignees(addedAssignees(seat.before, seat.after), 'fields.Assignee', tx);
    }
    // 2026-10-30 (Elise): a name ADDED to Completion Assignee holds the AR
    // role — the same split as the Assignee seat (a rule's own write is
    // asked only that the account is not disabled).
    const closer = log.find((c) => c.field === `fields.${COMPLETION_ASSIGNEE_KEY}`);
    if (closer && !auto && !opts.system) {
      await assertCompletionAssignees(addedAssignees(closer.before, closer.after), closer.field, tx);
    } else if (closer) {
      await assertNoDisabledAssignees(addedAssignees(closer.before, closer.after), closer.field, tx);
    }
    // 0124: a name ADDED to Support Trainee holds the OM Under Probation role.
    const trainee = log.find((c) => c.field === `fields.${SUPPORT_TRAINEE_KEY}`);
    if (trainee && !auto && !opts.system) {
      await assertSupportTrainees(addedAssignees(trainee.before, trainee.after), trainee.field, tx);
    } else if (trainee) {
      await assertNoDisabledAssignees(addedAssignees(trainee.before, trainee.after), trainee.field, tx);
    }

    // 0161: a name ADDED to OP Admin holds the `oa` role.
    const oaSeat = log.find((c) => c.field === `fields.${OA_SEAT_KEY}`);
    if (oaSeat && !auto && !opts.system) {
      await assertOaSeat(addedAssignees(oaSeat.before, oaSeat.after), oaSeat.field, tx);
    } else if (oaSeat) {
      await assertNoDisabledAssignees(addedAssignees(oaSeat.before, oaSeat.after), oaSeat.field, tx);
    }

    // Rule 11.1.1: filling the Assignee seat on a work order still waiting in
    // Incoming is the same act as accepting it, so the intake fields must be
    // filled — checked against the bag as this save leaves it.
    if (
      log.some((c) => c.field === 'fields.Assignee' && c.after !== null && String(c.after).trim() !== '') &&
      (await awaitingAcceptance(tx, task.id))
    ) {
      await assertReadyToAssign(tx, task.id, merged);
    }
    // Profit = Total Invoiced − Cost, recomputed on every write. Derived, so
    // no activity row of its own (the mirror-column rule) — the trail shows
    // the input that moved.
    applyProfitFormula(merged);
    const sets = [`fields = $1::jsonb`];
    const params: unknown[] = [JSON.stringify(merged)];
    for (const m of mirrorSets) {
      params.push(m.value);
      sets.push(`${m.column} = $${params.length}::${m.cast}`);
    }
    params.push(task.id);
    await tx.query(
      `UPDATE task SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`,
      params,
    );
    // Refused under a submitted quote (the whole save); a draft is re-priced.
    if (tradeWas) tradeRates = await followTradeChange(tx, tradeWas, actorId);
    await logTaskChanges(tx, actorId, task.id, log, auto?.by);
    if (addressLog.length > 0) await logTaskChanges(tx, actorId, task.id, addressLog, 'address');
    if (teamLog.length > 0) await logTaskChanges(tx, actorId, task.id, teamLog, 'client_team');
    if (chargeLog.length > 0) await logTaskChanges(tx, actorId, task.id, chargeLog, 'no_charge');
  });
  await notifyTradeRates(tradeRates);
  if (log.length > 0) {
    // Automations react after the commit, before the fresh detail is read.
    await dispatchAutomations(
      { taskId: task.id, kind: 'changed', changes: [...log, ...addressLog, ...teamLog, ...chargeLog] },
      auto,
    );
  }

  // The fresh detail, whether or not anything changed — saving the value a
  // field already had is a no-op, not an error (unlike bulk, where "nothing to
  // change" means the operator picked nothing in the dialog).
  return { changed: log.length, detail: await getWorkOrderDetail(task.id) };
}

/** The field_def subtype for a catalogue key, for the formula write-guard. */
async function subtypeOf(catalogueKey: string): Promise<string | null> {
  const jsonKey = catalogueKey.startsWith('fields.')
    ? catalogueKey.slice('fields.'.length)
    : catalogueKey;
  const res = await query<{ type: string }>(
    `SELECT type::text AS type FROM field_def WHERE key = $1 LIMIT 1`,
    [jsonKey],
  );
  return res.rows[0]?.type ?? null;
}

// ── Per-field history ────────────────────────────────────────────────────────

/**
 * Every change ever recorded for ONE field of ONE work order, newest first.
 * For a mirrored field the trail also includes writes that went through the
 * promoted column (a bulk edit of `billing_entity` IS a Comp change).
 */
export async function getFieldHistory(
  taskId: string,
  catalogueKey: string,
  limit: number,
): Promise<ActivityEntry[]> {
  const f = await resolveField(catalogueKey); // throws on unknown keys
  const fieldKeys = [f.custom ? `fields.${f.jsonKey}` : f.key];
  if (f.custom && f.jsonKey && MIRROR_BY_JSON_KEY[f.jsonKey]) {
    fieldKeys.push(MIRROR_BY_JSON_KEY[f.jsonKey].column);
  }

  const holes = fieldKeys.map((_, i) => `$${i + 2}`).join(', ');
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
      WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.field IN (${holes})
        AND a.created_at >= ${HISTORY_START_SQL}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $${fieldKeys.length + 2}`,
    [taskId, ...fieldKeys, limit],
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
