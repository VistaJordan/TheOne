// UAT round 1, Wave D (migration 0086): the database half of data quality.
//
//   #11  the Client on a work order (field editor, bulk edit, Add work order,
//        intake, PM schedules, CSV import) is the name of an ACTIVE client
//        record, matched case-insensitively and stored in the record's own
//        spelling — never free text. `ensureClientRecords` is what the Ecotrak
//        ingest calls after its commit, so a client Ecotrak names gets its
//        record (the sync itself writes only our database).
//   #22 / M22  an assignee being ADDED to the seat is an active human whose
//        role is a dispatcher (D3: `isDispatcherRole`).
//   M2   field values by type (`checkFieldValue`): a dropdown value is one of
//        its options, a State a US code, money not negative, no date before
//        2000; and Received on ≤ Due date (`assertDateOrder`).
//   L3   history fields (`HISTORY_FIELD_KEYS`) are refused for everyone.
//
// The pure vocabulary is packages/shared/src/dataQuality.ts. Every refusal is
// a 400 with `details.code` and `details.field`.

import {
  PARTS_TAGS_KEY,
  partsTagsValue,
  unknownPartsTags,
  ADDRESS_ZIP_KEY,
  ASSIGNEE_DISABLED_CODE,
  ASSIGNEE_NOT_DISPATCHER_CODE,
  assigneeDisabledMessage,
  CLIENT_FIELD_KEY,
  CLIENT_NOT_ON_FILE_CODE,
  COMPLETION_ASSIGNEE_KEY,
  COMPLETION_ASSIGNEE_NOT_AR_CODE,
  COMPLETION_ASSIGNEE_ROLE_CODES,
  SUPPORT_TRAINEE_KEY,
  OA_SEAT_KEY,
  OA_ROLE_CODE,
  OA_SEAT_NOT_OA_CODE,
  oaSeatNotOaMessage,
  SUPPORT_TRAINEE_NOT_PROBATION_CODE,
  SUPPORT_TRAINEE_ROLE_CODES,
  supportTraineeNotProbationMessage,
  completionAssigneeNotArMessage,
  DISPATCHER_ROLE_CODES,
  DUE_DATE_KEY,
  EMERGENCY_CLEAR_CODE,
  EMERGENCY_CLEAR_SENTENCE,
  ESCALATION_CLEAR_CODE,
  ESCALATION_CLEAR_SENTENCE,
  HISTORY_FIELD_KEYS,
  CLICKUP_OWNED_FIELD_KEYS,
  CLIENT_FILLED_FIELD_KEYS,
  clientFilledFieldMessage,
  clickUpOwnedFieldMessage,
  RECEIVED_ON_KEY,
  STATE_FIELD_KEY,
  VALIDATION_CODE,
  assigneeNotDispatcherMessage,
  clientKey,
  clientNotOnFileMessage,
  dateFloorProblem,
  dateOrderProblem,
  historyFieldMessage,
  matchClientRecord,
  matchOption,
  mayClearEmergency,
  mayClearRecall,
  RECALL_CLEAR_CODE,
  RECALL_CLEAR_SENTENCE,
  RECALL_KEY,
  mayClearEscalation,
  normalizeUsState,
  normalizeZip,
  INVOICES_NOT_PAID_COMMENT_KEY,
  notFullyPaidProblem,
  penaltyDescriptionProblem,
  PENALTY_DESCRIPTION_KEY,
  CLOSED_ENTITIES,
  WO_SUBCATEGORY_KEY,
  WO_TRADE_KEY,
  subcategoriesOfTrade,
  subcategoryCheck,
  ON_HOLD_KEY,
  ON_HOLD_TOO_LATE_CODE,
  onHoldProblem,
} from '@theone/shared';
import { query, type Queryable } from '../db.js';
import { ApiError } from '../errors.js';
import type { ResolvedField } from './woFields.js';

const pool: Queryable = { query };

// ── #11 · clients ────────────────────────────────────────────────────────────

export async function clientRecordNames(q: Queryable = pool): Promise<{ name: string; is_active: boolean; clickup_name: string | null }[]> {
  const res = await q.query<{ name: string; is_active: boolean; clickup_name: string | null }>(
    `SELECT name, is_active, NULLIF(btrim(clickup_name), '') AS clickup_name FROM client WHERE deleted_at IS NULL`,
  );
  return res.rows;
}

/** The record's spelling of `typed`, or a 400 `CLIENT_NOT_ON_FILE`. A blank
    value is returned as null (clearing the client is the caller's call). */
export async function canonicalClient(
  typed: string | null | undefined,
  field = CLIENT_FIELD_KEY,
  q: Queryable = pool,
): Promise<string | null> {
  const s = String(typed ?? '').trim();
  if (s === '') return null;
  const hit = matchClientRecord(s, await clientRecordNames(q));
  if (!hit) {
    throw new ApiError('BAD_REQUEST', clientNotOnFileMessage(s), {
      code: CLIENT_NOT_ON_FILE_CODE,
      field,
      client: s,
    });
  }
  return hit;
}

/** A client record for every name not on file yet (the 0062 join: case and
    outer spaces). Idempotent; never throws — a failure here must not undo
    the ingest that called it. Returns how many were created. */
export async function ensureClientRecords(names: readonly (string | null | undefined)[]): Promise<number> {
  const wanted = new Map<string, string>();
  for (const n of names) {
    const s = String(n ?? '').trim();
    if (s && !wanted.has(clientKey(s))) wanted.set(clientKey(s), s);
  }
  if (wanted.size === 0) return 0;
  try {
    const res = await query(
      `INSERT INTO client (name)
       SELECT n FROM unnest($1::text[]) AS x(n)
        WHERE NOT EXISTS (SELECT 1 FROM client c WHERE c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(btrim(x.n)))
       ON CONFLICT DO NOTHING`,
      [[...wanted.values()]],
    );
    return res.rowCount ?? 0;
  } catch (err) {
    console.error('[dataRules] ensureClientRecords failed', (err as Error).message);
    return 0;
  }
}

/** 2026-12-23 · a client OBI adds by itself is on the audit trail like one a
    person adds, signed "Client list". Never throws. */
export async function logAdoptedClients(rows: readonly { id: string; name: string }[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    const { logAdminEvent } = await import('./adminAudit.js');
    const { serviceActorId } = await import('./serviceActors.js');
    const actorId = await serviceActorId('Client list', 'CL');
    for (const r of rows) {
      await logAdminEvent({
        actorId,
        entity: 'client',
        entityId: r.id,
        action: 'client_created',
        after: { name: r.name, reason: 'Named on a work order, a site or a planned maintenance schedule and not on file yet' },
      });
    }
  } catch (err) {
    console.error('[dataRules] logAdoptedClients failed', (err as Error).message);
  }
}

/** Every client NAMED on a work order, a site or a PM schedule gets its
    record (the 0062 adoption, widened to schedules). What the Ecotrak ingest
    calls after its commits, so a client Ecotrak sends for the first time is
    on the list before anyone opens the work order. Never throws. */
export async function adoptClientsFromRecords(): Promise<number> {
  try {
    const res = await query<{ id: string; name: string }>(
      `INSERT INTO client (name)
       SELECT DISTINCT ON (lower(btrim(n))) btrim(n)
         FROM (
           SELECT client AS n FROM task
            WHERE deleted_at IS NULL AND btrim(COALESCE(client, '')) <> ''
              -- 0205 · an old work order of a closed entity brings no client back.
              AND upper(btrim(COALESCE(billing_entity, ''))) <> ALL ($1::text[])
           UNION
           SELECT y.client FROM (
             SELECT client FROM site WHERE deleted_at IS NULL AND btrim(COALESCE(client, '')) <> ''
             UNION
             SELECT client FROM pm_schedule WHERE btrim(COALESCE(client, '')) <> ''
           ) y
            -- nor does the site record of a client that was removed.
            WHERE NOT EXISTS (SELECT 1 FROM client d WHERE d.deleted_at IS NOT NULL AND lower(btrim(d.name)) = lower(btrim(y.client)))
         ) x
        WHERE NOT EXISTS (SELECT 1 FROM client c WHERE c.deleted_at IS NULL AND lower(btrim(c.name)) = lower(btrim(x.n)))
        ORDER BY lower(btrim(n))
       ON CONFLICT DO NOTHING
       RETURNING id::text AS id, name`,
      [[...CLOSED_ENTITIES]],
    );
    await logAdoptedClients(res.rows);
    return res.rowCount ?? 0;
  } catch (err) {
    console.error('[dataRules] adoptClientsFromRecords failed', (err as Error).message);
    return 0;
  }
}

// ── #22 / M22 · dispatchers ──────────────────────────────────────────────────

/** Each name must be an active human whose role is a dispatcher (D3).
    Returns the names in their display spelling; 400
    `ASSIGNEE_NOT_DISPATCHER` naming the ones that are not. */
export async function assertDispatchers(
  names: readonly string[],
  field = 'Assignee',
  q: Queryable = pool,
): Promise<string[]> {
  return assertRoleHolders(names, DISPATCHER_ROLE_CODES, field, ASSIGNEE_NOT_DISPATCHER_CODE, assigneeNotDispatcherMessage, q);
}

/** Each Completion Assignee must be an active human with the AR role
    (Elise, 2026-10-30); 400 `COMPLETION_ASSIGNEE_NOT_AR` otherwise. */
export async function assertCompletionAssignees(
  names: readonly string[],
  field = `fields.${COMPLETION_ASSIGNEE_KEY}`,
  q: Queryable = pool,
): Promise<string[]> {
  return assertRoleHolders(
    names,
    COMPLETION_ASSIGNEE_ROLE_CODES,
    field,
    COMPLETION_ASSIGNEE_NOT_AR_CODE,
    completionAssigneeNotArMessage,
    q,
  );
}

/** Each Support Trainee must be an active human with the OM Under Probation
    role (0124, Elise 2026-11-04); 400 `SUPPORT_TRAINEE_NOT_PROBATION` otherwise. */
export async function assertSupportTrainees(
  names: readonly string[],
  field = `fields.${SUPPORT_TRAINEE_KEY}`,
  q: Queryable = pool,
): Promise<string[]> {
  return assertRoleHolders(
    names,
    SUPPORT_TRAINEE_ROLE_CODES,
    field,
    SUPPORT_TRAINEE_NOT_PROBATION_CODE,
    supportTraineeNotProbationMessage,
    q,
  );
}

/** Each OP Admin named on a work order must be an active human with the
    `oa` role (0161, Elise 2026-11-19); 400 `OA_SEAT_NOT_OA` otherwise. */
export async function assertOaSeat(
  names: readonly string[],
  field = `fields.${OA_SEAT_KEY}`,
  q: Queryable = pool,
): Promise<string[]> {
  return assertRoleHolders(names, [OA_ROLE_CODE], field, OA_SEAT_NOT_OA_CODE, oaSeatNotOaMessage, q);
}

/** Each name must be an active human holding one of `roles`. Returns the
    names in their display spelling, else a 400 with `code` naming the rest. */
async function assertRoleHolders(
  names: readonly string[],
  roles: readonly string[],
  field: string,
  code: string,
  message: (bad: readonly string[]) => string,
  q: Queryable,
): Promise<string[]> {
  if (names.length === 0) return [];
  const res = await q.query<{ name: string }>(
    `SELECT display_name AS name FROM principal
      WHERE kind = 'human' AND status <> 'disabled' AND role = ANY($1::text[])
        AND lower(btrim(display_name)) = ANY($2::text[])`,
    [[...roles], names.map((n) => n.trim().toLowerCase())],
  );
  const byKey = new Map(res.rows.map((r) => [r.name.trim().toLowerCase(), r.name]));
  const bad = names.filter((n) => !byKey.has(n.trim().toLowerCase()));
  if (bad.length > 0) {
    throw new ApiError('BAD_REQUEST', message(bad), { code, field, assignees: bad });
  }
  return names.map((n) => byKey.get(n.trim().toLowerCase()) as string);
}

/** The names that belong to a disabled account and to no account that is
    not disabled (display names are not unique) — lower-cased keys. */
export async function disabledAssigneeKeys(names: readonly string[], q: Queryable = pool): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const res = await q.query<{ k: string }>(
    `SELECT lower(btrim(display_name)) AS k FROM principal
      WHERE lower(btrim(display_name)) = ANY($1::text[])
      GROUP BY 1
     HAVING bool_and(status = 'disabled')`,
    [names.map((n) => n.trim().toLowerCase())],
  );
  return new Set(res.rows.map((r) => r.k));
}

/** The lighter check for writers that need not name a dispatcher (a rule's
    own write, the PM raise): a disabled account is still refused, 400
    `ASSIGNEE_DISABLED`. */
export async function assertNoDisabledAssignees(
  names: readonly string[],
  field = 'Assignee',
  q: Queryable = pool,
): Promise<void> {
  const disabled = await disabledAssigneeKeys(names, q);
  const bad = names.filter((n) => disabled.has(n.trim().toLowerCase()));
  if (bad.length > 0) {
    throw new ApiError('BAD_REQUEST', assigneeDisabledMessage(bad), {
      code: ASSIGNEE_DISABLED_CODE,
      field,
      assignees: bad,
    });
  }
}

// ── M2 / L3 · one field value ────────────────────────────────────────────────

const refuse = (field: ResolvedField, message: string, extra: Record<string, unknown> = {}) =>
  new ApiError('BAD_REQUEST', message, { code: VALIDATION_CODE, field: field.key, ...extra });

/** 2026-11-03 (Elise, 0120): anyone may raise an escalation; only a TL, an
    ATL or an AM (Admin and super admins too) takes one down. Asked of the
    person a save acts as, never of a rule's or the system's own write. */
export async function assertMayClearEscalation(actorId: string, q: Queryable = pool): Promise<void> {
  const res = await q.query<{ role: string | null; is_super_admin: boolean }>(
    `SELECT role, is_super_admin FROM principal WHERE id = $1`,
    [actorId],
  );
  const who = res.rows[0];
  if (!who || mayClearEscalation(who.role, who.is_super_admin)) return;
  throw new ApiError('FORBIDDEN', ESCALATION_CLEAR_SENTENCE, {
    code: ESCALATION_CLEAR_CODE,
    field: 'fields.Escalated',
  });
}

/** 0278: in Ops Completed only a manager or a super admin puts a job on hold
    (it goes back to Done or BFI); once it is being invoiced nobody does. */
export async function assertMayPutOnHold(taskIds: readonly string[], actorId: string, q: Queryable = pool): Promise<void> {
  const res = await q.query<{ wo_number: string; name: string; role: string | null; is_super_admin: boolean | null }>(
    `SELECT t.wo_number, s.name, p.role, p.is_super_admin
       FROM task t JOIN status s ON s.id = t.status_id
       LEFT JOIN principal p ON p.id = $2
      WHERE t.id = ANY($1::uuid[])`,
    [taskIds, actorId],
  );
  const refused = res.rows.flatMap((r) => {
    const why = onHoldProblem(r.name, r.role, r.is_super_admin === true);
    return why ? [{ wo: r.wo_number, why }] : [];
  });
  if (refused.length === 0) return;
  const same = refused.filter((r) => r.why === refused[0].why).map((r) => r.wo);
  throw new ApiError('CONFLICT', taskIds.length === 1 ? refused[0].why : `${refused[0].why} (${same.slice(0, 5).join(', ')})`, {
    code: ON_HOLD_TOO_LATE_CODE,
    field: `fields.${ON_HOLD_KEY}`,
    wo_numbers: refused.map((r) => r.wo),
  });
}

/** Elise, 2026-11-12: a dispatcher may tick Emergency but not untick it.
    Asked of the person a save acts as, never of a rule's or the system's own write. */
export async function assertMayClearEmergency(actorId: string, q: Queryable = pool): Promise<void> {
  const res = await q.query<{ role: string | null; is_super_admin: boolean }>(
    `SELECT role, is_super_admin FROM principal WHERE id = $1`,
    [actorId],
  );
  const who = res.rows[0];
  if (!who || mayClearEmergency(who.role, who.is_super_admin)) return;
  throw new ApiError('FORBIDDEN', EMERGENCY_CLEAR_SENTENCE, {
    code: EMERGENCY_CLEAR_CODE,
    field: 'fields.Emergency',
  });
}

/** Elise, 2026-12-04: a dispatcher may tick "Is this WO a recall?" but not
    untick it. Never asked of a rule's or the system's own write. */
export async function assertMayClearRecall(actorId: string, q: Queryable = pool): Promise<void> {
  const res = await q.query<{ role: string | null; is_super_admin: boolean }>(
    `SELECT role, is_super_admin FROM principal WHERE id = $1`,
    [actorId],
  );
  const who = res.rows[0];
  if (!who || mayClearRecall(who.role, who.is_super_admin)) return;
  throw new ApiError('FORBIDDEN', RECALL_CLEAR_SENTENCE, { code: RECALL_CLEAR_CODE, field: `fields.${RECALL_KEY}` });
}

/** 2026-12-30 (Elise): Client Portal Type is the client's, never typed on a
    work order. Not asked of a rule's own write, nor of the system's fills. */
export function assertNotClientFilled(jsonKeys: readonly string[], labelOf: (k: string) => string = (k) => k): void {
  const k = jsonKeys.find((x) => CLIENT_FILLED_FIELD_KEYS.includes(x));
  if (k) throw new ApiError('BAD_REQUEST', clientFilledFieldMessage(labelOf(k)), { code: VALIDATION_CODE, field: `fields.${k}` });
}

/** L3: a history field is not written by hand, whoever asks. Since 0176 the
    same for a field ClickUp owns (the SharePoint Link). */
export function assertNotHistoryField(jsonKeys: readonly string[], labelOf: (k: string) => string = (k) => k): void {
  for (const k of jsonKeys) {
    if (CLICKUP_OWNED_FIELD_KEYS.includes(k)) {
      throw new ApiError('BAD_REQUEST', clickUpOwnedFieldMessage(labelOf(k)), {
        code: VALIDATION_CODE,
        field: `fields.${k}`,
        clickup_owned: k,
      });
    }
    if (HISTORY_FIELD_KEYS.includes(k)) {
      throw new ApiError('BAD_REQUEST', historyFieldMessage(labelOf(k)), {
        code: VALIDATION_CODE,
        field: `fields.${k}`,
        history_field: k,
      });
    }
  }
}

/**
 * Checks ONE coerced custom-field value (null = clearing, always allowed) and
 * returns what to store — the client record's or the option's own spelling,
 * an upper-case State. Throws 400 VALIDATION naming the field.
 */
export async function checkFieldValue(f: ResolvedField, value: unknown, q: Queryable = pool): Promise<unknown> {
  if (value === null || value === undefined) return null;
  const jsonKey = f.jsonKey ?? '';
  if (jsonKey === CLIENT_FIELD_KEY) return canonicalClient(String(value), f.key, q);
  // 0236 · the Parts tab's Tags: ClickUp's tag names only, stored in their order.
  if (jsonKey === PARTS_TAGS_KEY) {
    const unknown = unknownPartsTags(value);
    if (unknown.length) throw refuse(f, `"${unknown.join('", "')}" ${unknown.length === 1 ? 'is not a ClickUp tag' : 'are not ClickUp tags'}`, { value });
    return partsTagsValue(String(value).split(','));
  }
  if (jsonKey === STATE_FIELD_KEY) {
    const st = normalizeUsState(value);
    if (!st) throw refuse(f, `"${f.label}" needs a US state code (for example TX)`);
    return st;
  }
  if (jsonKey === ADDRESS_ZIP_KEY) {
    const zip = normalizeZip(value);
    if (!zip) throw refuse(f, `"${f.label}" takes digits only: a 5-digit ZIP (for example 77002) or ZIP+4 (77002-1234)`);
    return zip;
  }
  if (f.type === 'money' && typeof value === 'number' && value < 0) {
    throw refuse(f, `"${f.label}" cannot be negative`);
  }
  if ((f.type === 'date' || f.type === 'datetime') && typeof value === 'string') {
    const p = dateFloorProblem(f.label, value);
    if (p) throw refuse(f, p);
  }
  if (f.subtype === 'dropdown' && f.options && f.options.length > 0) {
    const hit = matchOption(f.options, value);
    if (!hit) throw refuse(f, `"${String(value)}" is not one of the choices for "${f.label}"`, { value });
    return hit;
  }
  return value;
}

/** Received on ≤ Due date, asked only when the patch touches one of the two
    (a bag loaded before the rule keeps what it has until someone edits it). */
/** 2026-11-13 (Elise): a ticked penalty needs the Manager description —
    against the bag as the save leaves it, only when the save touches the
    Penalties keys. 400 VALIDATION on the description. */
export function assertPenaltyDescription(merged: Record<string, unknown>, touched: readonly string[]): void {
  const p = penaltyDescriptionProblem(merged, touched);
  if (p) throw new ApiError('BAD_REQUEST', p, { code: VALIDATION_CODE, field: `fields.${PENALTY_DESCRIPTION_KEY}` });
}

/** 2026-12-15 (Elise): Not Fully Paid ticked needs the Invoices Not Paid Comment. */
export function assertNotFullyPaidComment(merged: Record<string, unknown>, touched: readonly string[]): void {
  const p = notFullyPaidProblem(merged, touched);
  if (p) throw new ApiError('BAD_REQUEST', p, { code: VALIDATION_CODE, field: `fields.${INVOICES_NOT_PAID_COMMENT_KEY}` });
}

/** The active sub-categories of every trade, keyed by the trade in lower case
    (the shape `WoCreateForm.subcategories` carries). */
export async function activeSubcategoryMap(q: Queryable = pool): Promise<Record<string, string[]>> {
  const map: Record<string, string[]> = {};
  for (const g of await activeSubcategoryGroups(q)) map[g.trade.trim().toLowerCase()] = [...(map[g.trade.trim().toLowerCase()] ?? []), ...g.names];
  return map;
}

/** The same list grouped by trade as the admin wrote it, in order. */
export async function activeSubcategoryGroups(q: Queryable = pool): Promise<{ trade: string; names: string[] }[]> {
  const res = await q.query<{ trade: string; name: string }>(
    `SELECT trade, name FROM wo_subcategory WHERE is_active ORDER BY lower(trade), position, lower(name)`,
  );
  const groups: { trade: string; names: string[] }[] = [];
  for (const r of res.rows) {
    const last = groups[groups.length - 1];
    if (last && last.trade.trim().toLowerCase() === r.trade.trim().toLowerCase()) last.names.push(r.name);
    else groups.push({ trade: r.trade.trim(), names: [r.name] });
  }
  return groups;
}

/**
 * 2026-12-21 (Elise): a Sub Category WRITTEN by this save is one of its
 * Trade's active sub-categories (the bag's Trade as the save leaves it, else
 * the `trade` column). Asked only when the save touches Sub Category with a
 * value, so a value already on a work order stays as it is. Answers the
 * list's spelling to store, or `undefined` when nothing is asked; a misfit is
 * 400 VALIDATION on the field.
 */
export async function checkSubcategory(
  merged: Record<string, unknown>,
  touched: readonly string[],
  tradeColumn: string | null = null,
  q: Queryable = pool,
): Promise<string | undefined> {
  if (!touched.includes(WO_SUBCATEGORY_KEY)) return undefined;
  const raw = merged[WO_SUBCATEGORY_KEY];
  if (raw === null || raw === undefined || String(raw).trim() === '') return undefined;
  const bagTrade = String(merged[WO_TRADE_KEY] ?? '').trim();
  const trade = bagTrade !== '' ? bagTrade : String(tradeColumn ?? '').trim();
  const verdict = subcategoryCheck(subcategoriesOfTrade(await activeSubcategoryMap(q), trade), trade, raw);
  if (!verdict.ok) {
    throw new ApiError('BAD_REQUEST', verdict.message, { code: VALIDATION_CODE, field: `fields.${WO_SUBCATEGORY_KEY}`, value: raw });
  }
  return verdict.value ?? undefined;
}

export function assertDateOrder(merged: Record<string, unknown>, touched: readonly string[]): void {
  if (!touched.includes(RECEIVED_ON_KEY) && !touched.includes(DUE_DATE_KEY)) return;
  const p = dateOrderProblem(merged[RECEIVED_ON_KEY], merged[DUE_DATE_KEY]);
  if (p) {
    throw new ApiError('BAD_REQUEST', p, {
      code: VALIDATION_CODE,
      field: `fields.${touched.includes(DUE_DATE_KEY) ? DUE_DATE_KEY : RECEIVED_ON_KEY}`,
    });
  }
}
