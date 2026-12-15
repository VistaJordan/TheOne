// Reopened in ClickUp (Elise, 2026-12-02).
//
// While "ClickUp → OBI" is on, a task that leaves one of ClickUp's finished
// statuses (Ready to Invoice, Done/Incurred, Paid, Done Not Invoiced,
// Invoiced, Canceled / Postponed, Canceled — `clickUpReopenMove` in shared)
// for any other status is followed by OBI:
//   * the work order is in OBI → it takes the status ClickUp shows now;
//   * it is not → it is created from the task: the status, and every field
//     the sync's map sends to ClickUp read back the other way (the fill's own
//     reading), the people ClickUp assigned, then Cost through the
//     inbound's own writer.
// Nothing else is watched: a move between two live statuses, or into a
// finished one, is dropped by the caller before any ClickUp read.
//
// What keeps the rest as it was:
//   * READ ONLY against ClickUp — the task was read by the caller; nothing
//     here calls ClickUp at all.
//   * Every row is written `via: 'clickup'`, signed "ClickUp sync": the
//     outbound sync takes such a change as already in ClickUp (rule 4) and
//     sends nothing back. A work order created here is linked to its task in
//     the same transaction, so the outbound sync never makes a second task.
//   * The status is ClickUp's fact, so OBI's gates, the portal step order and
//     request mode are not asked (as for a status the Ecotrak sync brings in).
//   * A move OBI itself just sent comes back as a delivery: when a person
//     moved the status in OBI within the last few minutes, ClickUp's is taken
//     as that echo and changes nothing.
//   * Unsure = nothing done, with the reason on the panel: a ClickUp status
//     OBI has no status for, a task answering to several work orders, a work
//     order in Trash.

import {
  ADDRESS_KEY,
  CLICKUP_REOPEN_FILTERS,
  SHAREPOINT_LINK_FIELD_KEY,
  clickUpInvoicedExtras,
  clickUpLinkValue,
  clickUpStatusKey,
  clickUpTaskChoice,
  isClickUpBillingStatus,
  isClickUpFinishedStatus,
  isClickUpInvoicedNotPaid,
  isClickUpSharePointField,
} from '@theone/shared';
import { query, withTransaction } from '../db.js';
import { CLICKUP_PERSON_ALIASES, CLICKUP_STATUS_ALIASES, clickUpClientAlias } from '../lib/clickupValues.js';
import { fillFromAddress } from './addressFill.js';
import { getConfig, peopleMap, wants, wantSig, type TaskRow } from './clickup.js';
import { fillCandidates, fillMap, type FillTask } from './clickupFill.js';
import { assertDateOrder } from './dataRules.js';
import { stampDateCreated } from './dateCreated.js';
import { applyProfitFormula } from './money.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';
import { normalizeFieldValue } from './woFieldValues.js';
import { resolveField } from './woFields.js';

/** The ClickUp task as GET /task/{id} answers it — what this file reads. */
export interface ReopenTask extends FillTask {
  custom_id?: string | null;
  url?: string | null;
  status?: { status?: string | null } | null;
  assignees?: Array<{ id?: number | string; username?: string | null; email?: string | null }>;
}

export type ReopenOutcome = 'status_updated' | 'status_same' | 'work_order_created' | 'reopen_skipped';

export interface ReopenResult {
  outcome: ReopenOutcome;
  taskId: string | null;
  detail: string | null;
  /** True when this call made the work order (the caller then reads Cost
      onto it). */
  created: boolean;
}

/** A person's own status move this recent is taken as the cause of ClickUp's. */
export const REOPEN_ECHO_MINUTES = 3;

const K = {
  client: 'Client',
  comp: '21. Comp',
  city: 'City',
  state: 'State',
  trade: 'Trade',
  description: '35. WO Description',
  nte: '16. Client NTE 🔴',
  received: 'Date-Time Received',
  due: 'Due Date',
  assignee: 'Assignee',
} as const;

/** OBI's status for a ClickUp status name: the alias table the sync and the
    import read, else the same name. ClickUp's "emergency" is Open (0148: the
    emergency is a tick, not a status). Pure. */
export function obiStatusNameFor(cuStatus: string, obiNames: readonly string[]): string | null {
  const key = clickUpStatusKey(cuStatus);
  if (!key) return null;
  if (key === 'emergency') return obiNames.find((n) => clickUpStatusKey(n) === 'open') ?? null;
  const alias = Object.entries(CLICKUP_STATUS_ALIASES).find(([cu]) => clickUpStatusKey(cu) === key)?.[1];
  const want = clickUpStatusKey(alias ?? cuStatus);
  return obiNames.find((n) => clickUpStatusKey(n) === want) ?? null;
}

interface StatusRow {
  id: string;
  name: string;
  status_group: string;
}

async function obiStatusFor(cuStatus: string): Promise<StatusRow | null> {
  const r = await query<StatusRow>(`SELECT id::text AS id, name, status_group::text AS status_group FROM status`);
  const name = obiStatusNameFor(cuStatus, r.rows.map((s) => s.name));
  return r.rows.find((s) => s.name === name) ?? null;
}

/** Work orders (Trash included) this task could be, beyond the sync's link and
    the custom id the caller already asked: our WO # or the client's number
    equal to the task's custom id or name. */
async function candidatesFor(task: ReopenTask): Promise<{ id: string; wo_number: string; deleted: boolean }[]> {
  const keys = [task.custom_id, task.name].map((s) => (s ?? '').trim().toUpperCase()).filter((s) => s.length >= 3);
  if (keys.length === 0) return [];
  const r = await query<{ id: string; wo_number: string; deleted: boolean }>(
    `SELECT id::text AS id, wo_number, (deleted_at IS NOT NULL) AS deleted
       FROM task
      WHERE upper(btrim(wo_number)) = ANY($1::text[]) OR upper(btrim(COALESCE(ext_name, ''))) = ANY($1::text[])
      LIMIT 5`,
    [[...new Set(keys)]],
  );
  return r.rows;
}

/** Why this task's FM or Comp keeps it out of OBI; null = both are ticked. */
async function untickedChoice(task: ReopenTask): Promise<string | null> {
  const off = (await getConfig()).reopen_fms_off ?? [];
  for (const filter of ['fm', 'comp'] as const) {
    const choice = clickUpTaskChoice(filter, task.custom_fields);
    if (off.includes(choice.id)) return `Not ticked in the ${CLICKUP_REOPEN_FILTERS[filter].label} list: ${choice.name}`;
  }
  return null;
}

/**
 * Follow one reopened task. `knownTaskId` is the work order the caller already
 * found (the sync's link, else custom id = our WO #). Never calls ClickUp.
 */
export async function takeReopenedTask(
  cuTaskId: string,
  task: ReopenTask,
  move: { from: string; to: string },
  knownTaskId: string | null,
  actorId: string,
): Promise<ReopenResult> {
  const skip = (detail: string, taskId: string | null = knownTaskId): ReopenResult => ({ outcome: 'reopen_skipped', taskId, detail, created: false });

  // What ClickUp shows NOW decides, not what the delivery said: it may have
  // moved again since (back to a finished status = nothing to follow).
  const cuNow = (task.status?.status ?? '').trim() || move.to;
  if (isClickUpFinishedStatus(cuNow) || isClickUpBillingStatus(cuNow)) return skip(`ClickUp shows "${cuNow}" again`);
  // 0203 · only the FMs and Comps ticked in Admin › Integrations › ClickUp → OBI.
  const unticked = await untickedChoice(task);
  if (unticked) return skip(unticked);
  const target = await obiStatusFor(cuNow);
  if (!target) return skip(`OBI has no status for ClickUp's "${cuNow}"`);

  let taskId = knownTaskId;
  if (!taskId) {
    const found = await candidatesFor(task);
    const live = found.filter((f) => !f.deleted);
    if (live.length > 1) return skip(`Several work orders answer to this task (${live.map((f) => f.wo_number).join(', ')})`, null);
    if (live.length === 1) taskId = live[0].id;
    else if (found.length > 0) return skip(`${found[0].wo_number} is in Trash`, null);
  }

  if (taskId) {
    // Elise, 2026-12-11 · a quote approved on a job already done keeps the
    // job in Done (or wherever it finished): ClickUp's "!! approved" is the
    // quote's news, not a reopen.
    if (target.name.trim().toLowerCase() === 'approved') {
      const g = await query<{ status_group: string; name: string }>(
        `SELECT s.status_group::text AS status_group, s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
        [taskId],
      );
      const cur = g.rows[0];
      if (cur && (cur.status_group === 'done' || cur.status_group === 'closed')) {
        return skip(`The job is in ${cur.name}: an approved quote leaves it there`, taskId);
      }
    }
    const r = await moveStatus(taskId, target, actorId, move.from);
    return { ...r, taskId, created: false };
  }
  return createFromTask(cuTaskId, task, target, move, actorId);
}

/**
 * Elise, 2026-12-15 · the task moved to Ready to Invoice, Invoiced Not Paid or
 * Invoiced on ClickUp: the work order takes that status, and nothing else is
 * written on it. One OBI does not have is created, with every field the task
 * holds, only when the task is at Invoiced Not Paid and its FM and Comp are
 * ticked in Admin › Integrations › ClickUp → OBI. `knownTaskId` as in
 * takeReopenedTask.
 */
export async function takeBillingStatus(
  task: ReopenTask,
  move: { from: string | null; to: string },
  knownTaskId: string | null,
  actorId: string,
): Promise<{ outcome: ReopenOutcome | 'not_ours'; taskId: string | null; detail: string | null; created: boolean }> {
  const skip = (detail: string, id: string | null) => ({ outcome: 'reopen_skipped' as const, taskId: id, detail, created: false });
  // What ClickUp shows now decides: it may have moved again since.
  const cuNow = (task.status?.status ?? '').trim() || move.to;
  if (!isClickUpBillingStatus(cuNow)) return skip(`ClickUp shows "${cuNow}" now`, knownTaskId);
  const target = await obiStatusFor(cuNow);
  let taskId = knownTaskId;
  if (!taskId) {
    const found = await candidatesFor(task);
    const live = found.filter((f) => !f.deleted);
    if (live.length > 1) return skip(`Several work orders answer to this task (${live.map((f) => f.wo_number).join(', ')})`, null);
    if (live.length === 1) taskId = live[0].id;
    else {
      if (!isClickUpInvoicedNotPaid(cuNow)) return { outcome: 'not_ours', taskId: null, detail: null, created: false };
      if (found.length > 0) return skip(`${found[0].wo_number} is in Trash`, null);
      const unticked = await untickedChoice(task);
      if (unticked) return skip(unticked, null);
      if (!target) return skip(`OBI has no status for ClickUp's "${cuNow}"`, null);
      return createFromTask(task.id, task, target, { from: move.from ?? '', to: cuNow }, actorId);
    }
  }
  if (!target) return skip(`OBI has no status for ClickUp's "${cuNow}"`, taskId);
  // A move made in OBI comes back as the status the work order already has, so
  // it changes nothing; anything else is ClickUp's news (no echo window).
  const moved = await moveStatus(taskId, target, actorId, move.from, false);
  // The outbound sync now knows ClickUp holds this status: it sends nothing
  // back, and a later move in OBI is sent.
  await query(`UPDATE clickup_link SET pushed = jsonb_set(COALESCE(pushed, '{}'::jsonb), '{status}', to_jsonb($2::text), true) WHERE task_id = $1`, [
    taskId,
    wantSig({ key: 'status', target: 'status', value: cuNow }),
  ]);
  return { ...moved, taskId, created: false };
}

/** The work order takes ClickUp's status: one audited row `via: 'clickup'`. */
export async function moveStatus(
  taskId: string,
  target: StatusRow,
  actorId: string,
  cuFrom: string | null,
  /** False when a person asked for the sync: their click is not an echo. */
  skipEcho = true,
): Promise<{ outcome: ReopenOutcome; detail: string | null }> {
  let change: TaskChange | null = null;
  let echo = false;
  await withTransaction(async (tx) => {
    const cur = await tx.query<{ status_id: string; status_name: string; cancelled_at: Date | null; cancel_reason: string | null }>(
      `SELECT t.status_id::text AS status_id, s.name AS status_name, t.cancelled_at, t.cancel_reason
         FROM task t JOIN status s ON s.id = t.status_id
        WHERE t.id = $1 AND t.deleted_at IS NULL FOR NO KEY UPDATE OF t`,
      [taskId],
    );
    const row = cur.rows[0];
    if (!row || row.status_id === target.id) return;
    // OBI's own move coming back from ClickUp is not news.
    const recent = await tx.query<{ via: string | null }>(
      `SELECT after->>'via' AS via FROM activity_log
        WHERE entity_type = 'task' AND entity_id = $1::text AND action = 'status_changed'
          AND created_at > now() - make_interval(mins => $2)
        ORDER BY id DESC LIMIT 1`,
      [taskId, REOPEN_ECHO_MINUTES],
    );
    if (skipEcho && recent.rows[0] && recent.rows[0].via !== 'clickup') {
      echo = true;
      return;
    }
    await tx.query(
      `UPDATE task SET status_id = $2::uuid, status_group = $3,
              cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL, cancelled_from_status_id = NULL,
              updated_at = now()
        WHERE id = $1`,
      [taskId, target.id, target.status_group],
    );
    change = {
      field: 'status_id',
      before: { status_id: row.status_id, status_name: row.status_name },
      after: { status_id: target.id, status_name: target.name, ...(cuFrom ? { clickup_from: cuFrom } : {}) },
    };
    await logTaskChanges(tx, actorId, taskId, [change], 'clickup');
    if (row.cancelled_at) {
      await logTaskChanges(tx, actorId, taskId, [{ field: 'Cancelled', before: row.cancel_reason, after: null }], 'clickup');
    }
  });
  if (echo) return { outcome: 'status_same', detail: `OBI's own status move, just made` };
  if (!change) return { outcome: 'status_same', detail: null };
  await afterStatusMove(taskId, change);
  return { outcome: 'status_updated', detail: `Status → ${target.name}` };
}

/** What every status move is followed by: the rules, then the clocks. */
async function afterStatusMove(taskId: string, change: TaskChange): Promise<void> {
  try {
    const { dispatchAutomations } = await import('./automations.js');
    await dispatchAutomations({ taskId, kind: 'changed', changes: [change] });
  } catch (e) {
    console.warn('[clickup reopen] automations:', e instanceof Error ? e.message : e);
  }
  try {
    const { evaluateForTask } = await import('./obligations.js');
    await evaluateForTask(taskId);
  } catch {
    /* the clocks catch up on their own run */
  }
}

/** A due stamp earlier than the received stamp but on the SAME day: the end
    of that day ("2026-12-02T23:59"); anything else null (leave it). Pure. */
export function dueOnReceivedDay(received: unknown, due: unknown): string | null {
  const r = typeof received === 'string' ? received : '';
  const d = typeof due === 'string' ? due : '';
  if (!/^\d{4}-\d{2}-\d{2}T/.test(r) || !/^\d{4}-\d{2}-\d{2}T/.test(d)) return null;
  return d.slice(0, 10) === r.slice(0, 10) && d < r ? `${d.slice(0, 10)}T23:59` : null;
}

/** The task's mapped fields as a work-order bag, each value checked the way
    the field editor checks it; one that does not fit is left out with a note. */
export async function bagFromTask(task: ReopenTask): Promise<{ bag: Record<string, unknown>; notes: string[] }> {
  const notes: string[] = [];
  const bag: Record<string, unknown> = {};
  let clientRows: { name: string; is_active: boolean; clickup_name: string | null }[] | null = null;
  for (const c of fillCandidates(task, await fillMap(task))) {
    try {
      const f = await resolveField(`fields.${c.jsonKey}`);
      if (!f.custom) continue;
      let value: unknown;
      try {
        value = await normalizeFieldValue(f, c.raw);
      } catch (e) {
        // ClickUp's "22. FM" spells some clients its own way (Powerhouse = PH).
        if (c.jsonKey !== K.client) throw e;
        clientRows ??= (await query<{ name: string; is_active: boolean; clickup_name: string | null }>(`SELECT name, is_active, NULLIF(btrim(clickup_name), '') AS clickup_name FROM client`)).rows;
        const alias = clickUpClientAlias(String(c.raw), clientRows);
        if (!alias) throw e;
        value = await normalizeFieldValue(f, alias);
      }
      if (value !== null && value !== undefined) bag[c.jsonKey] = value;
    } catch (e) {
      notes.push(`${c.label} left out: ${(e as Error).message}`.slice(0, 200));
    }
  }
  // ClickUp's due date with no time of day sits at 4 AM Eastern, so a job due
  // the day it was received reads as due before it: it is due that day.
  const endOfDay = dueOnReceivedDay(bag[K.received], bag[K.due]);
  if (endOfDay) bag[K.due] = endOfDay;
  // Received on ≤ Due date: a pair ClickUp has the wrong way round loses the due date.
  try {
    assertDateOrder(bag, Object.keys(bag));
  } catch (e) {
    if (bag[K.due] !== undefined) {
      notes.push(`Due Date left out: ${(e as Error).message}`.slice(0, 200));
      delete bag[K.due];
    }
  }
  return { bag, notes };
}

/** ClickUp's assignees as OBI display names: active people, matched by email
    (a ClickUp account under another email through the alias table). */
export async function assigneeNamesFor(task: ReopenTask): Promise<{ names: string[]; unmatched: string[] }> {
  const names: string[] = [];
  const unmatched: string[] = [];
  for (const a of task.assignees ?? []) {
    const email = (a.email ?? '').trim().toLowerCase();
    const ours = [email, ...Object.entries(CLICKUP_PERSON_ALIASES).filter(([, cu]) => cu.toLowerCase() === email).map(([o]) => o.toLowerCase())].filter(Boolean);
    const r = ours.length
      ? await query<{ display_name: string }>(
          `SELECT display_name FROM principal
            WHERE lower(email) = ANY($1::text[]) AND status = 'active' AND kind::text = 'human'
            ORDER BY (lower(email) = $2) DESC LIMIT 1`,
          [ours, email],
        )
      : { rows: [] as { display_name: string }[] };
    if (r.rows[0]) {
      if (!names.includes(r.rows[0].display_name)) names.push(r.rows[0].display_name);
    } else unmatched.push((a.username ?? a.email ?? String(a.id ?? '?')).toString());
  }
  return { names, unmatched };
}

function titleOf(description: string | null, fallback: string): string {
  const line = (description ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return fallback;
  return line.length > 120 ? line.slice(0, 120) : line;
}

/** A job that arrives already invoiced brings its money and the fields the
    sync's map leaves out; each still has to fit OBI's own field. */
async function addInvoicedExtras(task: ReopenTask, bag: Record<string, unknown>, notes: string[]): Promise<void> {
  const x = clickUpInvoicedExtras(task.custom_fields);
  if (x.cost !== null) bag['34. Cost'] = x.cost;
  if (x.totalInvoiced !== null) bag['Total Invoiced'] = x.totalInvoiced;
  for (const [key, raw] of [['Portal ID', x.portalId], ['Sales Owner', x.salesOwner]] as const) {
    if (raw === null || bag[key] !== undefined) continue;
    try {
      bag[key] = await normalizeFieldValue(await resolveField(`fields.${key}`), raw);
      const at = notes.findIndex((n) => n.startsWith(`${key} left out`));
      if (at >= 0) notes.splice(at, 1);
    } catch (e) {
      notes.push(`${key} left out: ${(e as Error).message}`.slice(0, 200));
    }
  }
}

/** OBI did not have it: the work order is made from the task. */
async function createFromTask(
  cuTaskId: string,
  task: ReopenTask,
  target: StatusRow,
  move: { from: string; to: string },
  actorId: string,
): Promise<ReopenResult> {
  const name = (task.name ?? '').trim();
  // Our WO # is ClickUp's custom id (as the import maps them), the client's
  // number the task's name.
  const woNumber = (task.custom_id ?? '').trim() || name;
  if (!woNumber) return { outcome: 'reopen_skipped', taskId: null, detail: 'The task has no custom id and no name', created: false };

  const { bag, notes } = await bagFromTask(task);
  if (isClickUpInvoicedNotPaid(move.to)) await addInvoicedExtras(task, bag, notes);
  if (typeof bag[ADDRESS_KEY] === 'string' && (bag[ADDRESS_KEY] as string).trim() !== '') {
    await fillFromAddress(bag, new Set(Object.keys(bag)));
  }
  const people = await assigneeNamesFor(task);
  if (people.names.length) bag[K.assignee] = people.names.join(', ');
  if (people.unmatched.length) notes.push(`No OBI account for ${people.unmatched.join(', ')}`);
  {
    const { fillFromClientTeam } = await import('./clientTeams.js');
    await fillFromClientTeam(bag);
    const { fillPortalType } = await import('./clientCico.js');
    await fillPortalType(bag);
  }
  // 2026-12-04 (Elise) · its folder was made from ClickUp, so the task's
  // SharePoint Link comes with it. Only here, on the create.
  const link = clickUpLinkValue((task.custom_fields ?? []).find((f) => isClickUpSharePointField(f.name))?.value);
  if (link) bag[SHAREPOINT_LINK_FIELD_KEY] = link;
  const filled = Object.entries(bag)
    .filter(([, v]) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === ''))
    .map(([k, v]) => ({ field: `fields.${k}`, before: null, after: v }));
  applyProfitFormula(bag);
  stampDateCreated(bag);

  const str = (k: string) => (typeof bag[k] === 'string' && (bag[k] as string).trim() !== '' ? (bag[k] as string).trim() : null);
  const description = str(K.description);
  const nte = typeof bag[K.nte] === 'number' ? (bag[K.nte] as number) : null;
  let taskId = '';
  try {
    await withTransaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO task
           (wo_number, ext_name, title, description, client, city, state, trade,
            billing_entity, nte, priority, date_received, home_list_id,
            status_id, status_group, fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, NULL, $11::date, NULL, $12, $13, $14::jsonb)
         RETURNING id::text AS id`,
        [
          woNumber,
          name || woNumber,
          titleOf(description, name || woNumber),
          description,
          str(K.client),
          str(K.city),
          str(K.state),
          str(K.trade),
          str(K.comp),
          nte,
          String(bag[K.received] ?? '').slice(0, 10) || null,
          target.id,
          target.status_group,
          JSON.stringify(bag),
        ],
      );
      taskId = ins.rows[0].id;
      await tx.query(
        `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'created', NULL, NULL, $3::jsonb)`,
        [
          actorId,
          taskId,
          JSON.stringify({
            wo_number: woNumber,
            source: 'clickup',
            clickup_task_id: cuTaskId,
            clickup_status_from: move.from,
            clickup_status: target.name,
            ...(notes.length ? { left_out: notes } : {}),
          }),
        ],
      );
      await logTaskChanges(tx, actorId, taskId, filled, 'clickup');
      // Linked to its task from the first moment: the outbound sync finds a
      // task already there and never makes another.
      await tx.query(
        `INSERT INTO clickup_link (task_id, clickup_task_id, clickup_url, clickup_custom_id, matched_existing, dirty)
         VALUES ($1, $2, $3, $4, true, false)
         ON CONFLICT (task_id) DO NOTHING`,
        [taskId, cuTaskId, task.url ?? null, (task.custom_id ?? '').trim() || null],
      );
    });
  } catch (e) {
    // The number was taken in between (another delivery, or a person).
    if ((e as { code?: string }).code === '23505') {
      return { outcome: 'reopen_skipped', taskId: null, detail: `${woNumber} is already in OBI`, created: false };
    }
    throw e;
  }

  await markEverythingOnClickUp(taskId);
  {
    // Its folder was made from ClickUp, so OBI makes no second one.
    const { skipWorkOrderFolders } = await import('./sharepoint.js');
    await skipWorkOrderFolders([taskId], 'Brought in from ClickUp: its folder was made there');
  }
  try {
    const { dispatchAutomations } = await import('./automations.js');
    await dispatchAutomations({ taskId, kind: 'created' });
  } catch (e) {
    notes.push(`Rules: ${(e as Error).message}`.slice(0, 200));
  }
  return {
    outcome: 'work_order_created',
    taskId,
    detail: [`${woNumber} created in ${target.name}`, ...notes].join(' · '),
    created: true,
  };
}

/** Tell the outbound sync that everything this work order holds is on its
    ClickUp task already (it came from there). Best effort: the audit rows are
    `via: 'clickup'`, which the sync leaves alone anyway. */
async function markEverythingOnClickUp(taskId: string): Promise<void> {
  try {
    const cfg = await getConfig();
    const r = await query<TaskRow>(
      `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at
         FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
      [taskId],
    );
    if (!r.rows[0]) return;
    const [map, people] = await Promise.all([fillMap({ id: '' }, cfg), peopleMap(cfg.cu_members ?? [])]);
    const pushed: Record<string, unknown> = {};
    for (const w of wants(r.rows[0], map, cfg, people.idByName)) if (w.value !== undefined) pushed[w.key] = wantSig(w);
    await query(`UPDATE clickup_link SET pushed = $2::jsonb, baseline = $2::jsonb WHERE task_id = $1`, [taskId, JSON.stringify(pushed)]);
  } catch (e) {
    console.warn('[clickup reopen] pushed:', e instanceof Error ? e.message : e);
  }
}
