// 0275 · Payment requests read from the team's Teams group (Elise,
// 2026-12-27). Once a minute, riding the email-intake cron: ask Teams only for
// the messages that changed since the last look (new, edited, reacted to,
// deleted), put each PPR on its work order, and keep where it stands. When
// Yoda posts the payment on ClickUp (0169) the request is tied to that
// payment, so the work order shows one line.
//
// For information only: nothing here pays, approves, touches the Cost or
// enters the payment queue. The message text is never stored; no phone and no
// bank numbers either.

import {
  INTEGRATIONS_PERM_KEY,
  PAYMENT_PROCESS_PERM_KEY,
  TEAMS_PAYMENTS_KEY,
  TEAMS_PAYMENT_STATUSES,
  notInCostYet,
  purposeBase,
  readTeamsPpr,
  referenceNumbers,
  teamsMessageLink,
  teamsMessageText,
  teamsPaymentStatus,
  type TeamsPaymentRequest,
  type TeamsPaymentStatus,
  type TeamsPaymentsOverview,
} from '@theone/shared';
import { config } from '../config.js';
import { query, withTransaction } from '../db.js';
import { ApiError, notFound } from '../errors.js';
import { chatChangesSince, type TeamsChatMessage } from '../lib/teamsRead.js';
import type { ActingPrincipal } from './activity.js';
import { integrationOnNow, integrationOnSince } from './integrations.js';
import { requirePerm, type PermissionBearer } from './permissions.js';
import { assertTaskInScope } from './recordScope.js';
import { serviceActorId } from './serviceActors.js';

const actorId = () => serviceActorId('Teams payments', 'TP');

/** Re-read this much before the last look: a message can surface late. */
const OVERLAP_MS = 2 * 60_000;
const LEASE = '3 minutes';
/** A request whose work order is not in OBI yet is looked for again this long. */
const REMATCH = '14 days';

const NO_WORK_ORDER = 'No work order in OBI has this number';
const SEVERAL = 'Several work orders have this number';
const UNREADABLE = 'OBI could not read this message';

// ── The run ──────────────────────────────────────────────────────────────────

export interface TeamsPaymentsRun {
  ran: boolean;
  read?: number;
  error?: string;
}

/** Never throws. */
export async function runTeamsPayments(): Promise<TeamsPaymentsRun> {
  let leased = false;
  try {
    if (config.demoMode || !(await integrationOnNow(TEAMS_PAYMENTS_KEY))) return { ran: false };
    const since = (await integrationOnSince(TEAMS_PAYMENTS_KEY)) ?? new Date();
    const lease = await query<{ chat_id: string; started_at: Date; read_up_to: Date | null }>(
      `UPDATE teams_payment_setting SET run_started_at = now(), started_at = COALESCE(started_at, $1)
        WHERE id = 'config' AND (run_started_at IS NULL OR run_started_at < now() - interval '${LEASE}')
        RETURNING chat_id, started_at, read_up_to`,
      [since],
    );
    const s = lease.rows[0];
    if (!s) return { ran: false };
    leased = true;
    const start = new Date(s.started_at);
    const from = s.read_up_to ? new Date(new Date(s.read_up_to).getTime() - OVERLAP_MS) : start;
    const messages = await chatChangesSince(s.chat_id, from);
    let upTo = s.read_up_to ? new Date(s.read_up_to).getTime() : start.getTime();
    // Oldest first, so the lines land in the order they were asked.
    for (const m of [...messages].sort((a, b) => Date.parse(a.createdDateTime) - Date.parse(b.createdDateTime))) {
      upTo = Math.max(upTo, Date.parse(m.lastModifiedDateTime) || 0);
      if (Date.parse(m.createdDateTime) < start.getTime()) continue; // before it went live
      await takeMessage(s.chat_id, m);
    }
    await rematch();
    await linkPaid();
    await query(
      `UPDATE teams_payment_setting SET run_started_at = NULL, read_up_to = $1, last_run_at = now(), last_run_ok = true, last_run_note = NULL WHERE id = 'config'`,
      [new Date(upTo)],
    );
    return { ran: true, read: messages.length };
  } catch (e) {
    const error = (e as Error).message;
    console.warn('[teams payments]', error);
    if (leased) {
      // read_up_to stays: the next run starts again from the same place.
      await query(
        `UPDATE teams_payment_setting SET run_started_at = NULL, last_run_at = now(), last_run_ok = false, last_run_note = $1 WHERE id = 'config'`,
        [error.slice(0, 300)],
      ).catch(() => undefined);
    }
    return { ran: leased, error };
  }
}

interface Row {
  id: string;
  task_id: string | null;
  status: TeamsPaymentStatus;
  recipient: string | null;
  method: string | null;
  purpose: string | null;
  amount: string | null;
  reference: string | null;
  note: string | null;
  problem: string | null;
}

async function takeMessage(chatId: string, m: TeamsChatMessage): Promise<void> {
  const had = (
    await query<Row>(
      `SELECT id::text, task_id::text, status, recipient, method, purpose, amount::text, reference, note, problem
         FROM teams_payment WHERE chat_id = $1 AND message_id = $2 AND deleted_at IS NULL`,
      [chatId, m.id],
    )
  ).rows[0];
  const read = m.deletedDateTime ? ({ kind: 'other' } as const) : readTeamsPpr(teamsMessageText(m.body?.content));

  // Deleted, or edited into something that is not a request: the line goes.
  if (read.kind === 'other' || read.kind === 'not_a_request') {
    if (had) await query(`UPDATE teams_payment SET deleted_at = now(), updated_at = now() WHERE id = $1`, [had.id]);
    return;
  }

  const ppr = read.kind === 'ppr' ? read.ppr : null;
  const status = teamsPaymentStatus(
    (m.reactions ?? []).map((r) => ({ type: r.reactionType, at: r.createdDateTime, userId: r.user?.user?.id ?? null })),
    m.from?.user?.id ?? null,
    ppr?.note ?? null,
  );
  // Its work order is looked for when it is new, or its number was edited.
  const found =
    !ppr ? { taskId: null, problem: UNREADABLE }
    : had?.task_id && had.reference === ppr.reference ? { taskId: had.task_id, problem: null }
    : await workOrderFor(ppr.reference);
  const next = {
    task_id: found.taskId,
    status,
    recipient: ppr?.recipient ?? null,
    method: ppr?.method ?? null,
    purpose: ppr?.purpose ?? null,
    amount: ppr ? ppr.amount.toFixed(2) : null,
    reference: ppr?.reference ?? null,
    note: ppr?.note ?? null,
    problem: found.problem,
  };
  if (had && (Object.keys(next) as (keyof typeof next)[]).every((k) => had[k] === next[k])) return;

  const actor = await actorId();
  await withTransaction(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO teams_payment (chat_id, message_id, posted_at, posted_by, task_id, status, recipient, method, purpose, amount, reference, note, problem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (chat_id, message_id) DO UPDATE SET
         task_id = EXCLUDED.task_id, status = EXCLUDED.status, recipient = EXCLUDED.recipient, method = EXCLUDED.method,
         purpose = EXCLUDED.purpose, amount = EXCLUDED.amount, reference = EXCLUDED.reference, note = EXCLUDED.note,
         problem = EXCLUDED.problem, deleted_at = NULL, updated_at = now()
       RETURNING id::text`,
      [chatId, m.id, m.createdDateTime, m.from?.user?.displayName ?? null, next.task_id, next.status, next.recipient, next.method,
       next.purpose, next.amount, next.reference, next.note, next.problem],
    );
    if (next.task_id) await log(tx, actor, next.task_id, r.rows[0].id, had && had.task_id === next.task_id ? had : null, next);
  });
}

type Tx = { query: typeof query };

async function log(tx: Tx, actor: string, taskId: string, id: string, before: Partial<Row> | null, after: Partial<Row>): Promise<void> {
  const shot = (r: Partial<Row>) => ({ status: r.status, payee: r.recipient, amount: r.amount === null ? null : Number(r.amount), purpose: r.purpose, method: r.method, note: r.note });
  await tx.query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'teams_payment', $3, $4::jsonb, $5::jsonb)`,
    [actor, taskId, `teams_payment:${id}`, before ? JSON.stringify(shot(before)) : null, JSON.stringify({ ...shot(after), reference: after.reference, via: 'teams' })],
  );
}

interface Found {
  taskId: string | null;
  problem: string | null;
}

async function workOrderFor(reference: string): Promise<Found> {
  return (await workOrdersFor([reference])).get(reference)!;
}

/** The one live work order each reference names: the longest number on file. */
async function workOrdersFor(references: readonly string[]): Promise<Map<string, Found>> {
  const numbersOf = new Map(references.map((ref) => [ref, referenceNumbers(ref).map((n) => n.toLowerCase())]));
  const r = await query<{ id: string; n: string }>(
    `SELECT DISTINCT t.id::text AS id, x.n
       FROM unnest($1::text[]) AS x(n)
       JOIN task t ON t.deleted_at IS NULL AND (lower(btrim(t.ext_name)) = x.n OR lower(btrim(t.wo_number)) = x.n)`,
    [[...new Set([...numbersOf.values()].flat())]],
  );
  const onFile = new Map<string, string[]>();
  for (const x of r.rows) onFile.set(x.n, [...(onFile.get(x.n) ?? []), x.id]);
  const out = new Map<string, Found>();
  for (const [ref, numbers] of numbersOf) {
    const hits = onFile.get(numbers.find((n) => onFile.has(n)) ?? '') ?? [];
    out.set(ref, hits.length === 1 ? { taskId: hits[0], problem: null } : { taskId: null, problem: hits.length > 1 ? SEVERAL : NO_WORK_ORDER });
  }
  return out;
}

/** A work order that reached OBI after its request. */
async function rematch(): Promise<void> {
  const rows = await query<Row>(
    `SELECT id::text, task_id::text, status, recipient, method, purpose, amount::text, reference, note, problem
       FROM teams_payment
      WHERE task_id IS NULL AND reference IS NOT NULL AND deleted_at IS NULL AND posted_at > now() - interval '${REMATCH}'
      ORDER BY posted_at`,
  );
  if (rows.rows.length === 0) return;
  const byRef = await workOrdersFor(rows.rows.map((r) => r.reference!));
  for (const row of rows.rows) {
    const found = byRef.get(row.reference!)!;
    if (!found.taskId) continue;
    const actor = await actorId();
    await withTransaction(async (tx) => {
      await tx.query(`UPDATE teams_payment SET task_id = $2, problem = NULL, updated_at = now() WHERE id = $1`, [row.id, found.taskId]);
      await log(tx, actor, found.taskId!, row.id, null, row);
    });
  }
}

interface PaidRow {
  id: string;
  task_id: string;
  purpose: string | null;
  amount: string;
  paid_at: Date;
  reference: string | null;
}
interface OpenRow {
  id: string;
  task_id: string;
  purpose: string | null;
  amount: string;
  posted_at: Date;
  reference: string | null;
  status: TeamsPaymentStatus;
}

/** Which request a paid payment answers, or null. Exported for the test. The
    same reference, or the same amount for the same kind of work; never one
    posted after the payment. A refused request is taken last (it was usually
    posted again), an exact amount before another, then the oldest. */
export function requestForPayment(p: PaidRow, open: readonly OpenRow[]): OpenRow | null {
  const paidAt = new Date(p.paid_at).getTime() + 5 * 60_000;
  const norm = (s: string | null) => (s ?? '').replace(/\s+/g, '').toLowerCase();
  const scored = open
    .filter((o) => o.task_id === p.task_id && new Date(o.posted_at).getTime() <= paidAt)
    .map((o) => {
      const amount = Math.round(Number(o.amount) * 100) === Math.round(Number(p.amount) * 100);
      const ref = norm(o.reference) !== '' && norm(o.reference) === norm(p.reference);
      const kind = o.purpose !== null && (purposeBase(p.purpose) === 'D' ? 'J' : purposeBase(p.purpose)) === (o.purpose === 'D' ? 'J' : o.purpose);
      return { o, amount, ref, ok: ref || (amount && kind) };
    })
    .filter((x) => x.ok)
    .sort(
      (a, b) =>
        Number(a.o.status === 'refused') - Number(b.o.status === 'refused') ||
        Number(b.ref && b.amount) - Number(a.ref && a.amount) ||
        Number(b.amount) - Number(a.amount) ||
        new Date(a.o.posted_at).getTime() - new Date(b.o.posted_at).getTime(),
    );
  return scored[0]?.o ?? null;
}

/** Tie the payments ClickUp filed to the requests they answer. Also called as
    a payment is filed, so the work order never shows both. */
export async function linkPaid(taskId: string | null = null): Promise<void> {
  const open = await query<OpenRow>(
    `SELECT id::text, task_id::text, purpose, amount::text, posted_at, reference, status FROM teams_payment
      WHERE payment_request_id IS NULL AND deleted_at IS NULL AND task_id IS NOT NULL AND ($1::uuid IS NULL OR task_id = $1::uuid)`,
    [taskId],
  );
  if (open.rows.length === 0) return;
  const paid = await query<PaidRow>(
    `SELECT pr.id::text, pr.task_id::text, pr.purpose, pr.amount::text, pr.created_at AS paid_at,
            (SELECT a.after->>'reference' FROM activity_log a
              WHERE a.entity_type = 'task' AND a.entity_id = pr.task_id::text AND a.action = 'payment_from_clickup'
                AND a.after->>'payment_request_id' = pr.id::text LIMIT 1) AS reference
       FROM payment_request pr
      WHERE pr.source = 'clickup' AND pr.deleted_at IS NULL AND pr.task_id = ANY($1::uuid[])
        AND pr.created_at >= (SELECT started_at FROM teams_payment_setting WHERE id = 'config')
        AND NOT EXISTS (SELECT 1 FROM teams_payment tp WHERE tp.payment_request_id = pr.id)
      ORDER BY pr.created_at`,
    [[...new Set(open.rows.map((o) => o.task_id))]],
  );
  let left = open.rows;
  for (const p of paid.rows) {
    const hit = requestForPayment(p, left);
    if (!hit) continue;
    await query(
      `UPDATE teams_payment SET payment_request_id = $2, updated_at = now()
        WHERE id = $1 AND payment_request_id IS NULL AND NOT EXISTS (SELECT 1 FROM teams_payment x WHERE x.payment_request_id = $2)`,
      [hit.id, p.id],
    );
    left = left.filter((o) => o.id !== hit.id);
  }
}

// ── On the work order ────────────────────────────────────────────────────────

const LIST_SQL = `SELECT tp.id::text AS id, tp.recipient, tp.method, tp.purpose, tp.amount::float8 AS amount, tp.reference, tp.note, tp.status,
       tp.posted_by AS requested_by, tp.posted_at AS requested_at, tp.payment_request_id::text AS payment_request_id,
       tp.in_cost_at IS NOT NULL AS in_cost
  FROM teams_payment tp
  LEFT JOIN payment_request pr ON pr.id = tp.payment_request_id
 WHERE tp.deleted_at IS NULL AND tp.amount IS NOT NULL AND pr.deleted_at IS NULL`;

/** The requests read from Teams on one work order, newest first, and what they
    add up to beyond the Cost. */
export async function teamsPaymentsFor(taskId: string): Promise<{ items: TeamsPaymentRequest[]; not_in_cost: number }> {
  const r = await query<TeamsPaymentRequest & { requested_at: Date | string }>(`${LIST_SQL} AND tp.task_id = $1 ORDER BY tp.posted_at DESC`, [taskId]);
  const items = r.rows.map((x) => ({ ...x, requested_at: new Date(x.requested_at).toISOString() }));
  return { items, not_in_cost: notInCostYet(items) };
}

/** The same, or nothing while the switch is off (or before 0275 has run). */
export async function teamsPaymentsShown(taskId: string): Promise<{ items: TeamsPaymentRequest[]; not_in_cost: number }> {
  try {
    if (await integrationOnNow(TEAMS_PAYMENTS_KEY)) return await teamsPaymentsFor(taskId);
  } catch (e) {
    console.warn('[teams payments] list:', (e as Error).message);
  }
  return { items: [], not_in_cost: 0 };
}

/** AP: the Cost already counts this one (or not). Changes no figure but the
    "Not in the cost yet" total. */
export async function setTeamsPaymentInCost(id: string, inCost: boolean, actor: ActingPrincipal): Promise<TeamsPaymentRequest> {
  requirePerm(actor, PAYMENT_PROCESS_PERM_KEY, 'edit', 'Only AP can say whether the cost counts this payment');
  const row = (await query<{ task_id: string | null; linked: boolean; in_cost: boolean }>(
    `SELECT task_id::text, payment_request_id IS NOT NULL AS linked, in_cost_at IS NOT NULL AS in_cost FROM teams_payment WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  )).rows[0];
  if (!row?.task_id) throw notFound('Payment request not found');
  await assertTaskInScope(row.task_id, actor);
  if (row.linked) throw new ApiError('CONFLICT', 'This one was paid through Yoda: the cost follows ClickUp');
  if (row.in_cost !== inCost) {
    await withTransaction(async (tx) => {
      const u = await tx.query(
        `UPDATE teams_payment SET in_cost_at = CASE WHEN $2 THEN now() END, in_cost_by = CASE WHEN $2 THEN $3::uuid END, updated_at = now()
          WHERE id = $1 AND (in_cost_at IS NOT NULL) <> $2 RETURNING id`,
        [id, inCost, actor.id],
      );
      if (u.rows.length === 0) return;
      await tx.query(
        `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'teams_payment_in_cost', $3, $4::jsonb, $5::jsonb)`,
        [actor.id, row.task_id, `teams_payment:${id}`, JSON.stringify({ in_cost: !inCost }), JSON.stringify({ in_cost: inCost })],
      );
    });
  }
  const { items } = await teamsPaymentsFor(row.task_id);
  const item = items.find((x) => x.id === id);
  if (!item) throw notFound('Payment request not found');
  return item;
}

// ── Admin › Integrations ─────────────────────────────────────────────────────

export async function teamsPaymentsOverview(viewer: PermissionBearer): Promise<TeamsPaymentsOverview> {
  requirePerm(viewer, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [s, c, p] = await Promise.all([
    query<{ group_name: string; started_at: Date | null; last_run_at: Date | null; last_run_ok: boolean | null; last_run_note: string | null }>(
      `SELECT group_name, started_at, last_run_at, last_run_ok, last_run_note FROM teams_payment_setting WHERE id = 'config'`,
    ),
    query<{ status: TeamsPaymentStatus | 'paid'; n: number }>(
      `SELECT CASE WHEN payment_request_id IS NOT NULL THEN 'paid' ELSE status END AS status, count(*)::int AS n
         FROM teams_payment WHERE deleted_at IS NULL AND problem IS NULL GROUP BY 1`,
    ),
    query<{ id: string; at: Date; who: string | null; reference: string | null; amount: number | null; problem: string; chat_id: string; message_id: string }>(
      `SELECT id::text, posted_at AS at, posted_by AS who, reference, amount::float8 AS amount, problem, chat_id, message_id
         FROM teams_payment WHERE deleted_at IS NULL AND problem IS NOT NULL AND posted_at > now() - interval '30 days'
        ORDER BY posted_at DESC LIMIT 50`,
    ),
  ]);
  const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
  const counts = Object.fromEntries([...TEAMS_PAYMENT_STATUSES, 'paid'].map((k) => [k, c.rows.find((r) => r.status === k)?.n ?? 0])) as TeamsPaymentsOverview['counts'];
  const row = s.rows[0];
  return {
    group_name: row?.group_name ?? '',
    started_at: iso(row?.started_at),
    last_run_at: iso(row?.last_run_at),
    last_run_ok: row?.last_run_ok ?? null,
    last_run_note: row?.last_run_note ?? null,
    counts,
    problems: p.rows.map(({ chat_id, message_id, ...r }) => ({ ...r, at: iso(r.at)!, link: teamsMessageLink(chat_id, message_id) })),
  };
}
