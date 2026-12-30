// The Trade and the quote (Elise, 2026-12-27; rules in shared `tradeRules.ts`).
//
// Every writer that can change the Trade of a work order on file (the field
// editor, bulk edit, the CSV import, Sync from ClickUp) calls the same pair
// inside its own transaction, with the task row locked:
//
//   const was = await tradeBefore(tx, taskId);      // before the UPDATE
//   …UPDATE task…
//   const moved = await followTradeChange(tx, was, actorId);   // after it
//
// `followTradeChange` reads the row back, refuses (409) when the trade changed
// under a submitted quote, which undoes the whole save, and otherwise moves
// the draft's Labor and Trip lines to the price list's rates for the new
// trade. `notifyTradeRates(moved)` runs after the commit and never throws.

import {
  DISPATCHER_SEAT_KEYS,
  TRADE_FORBIDDEN_CODE,
  TRADE_FORBIDDEN_SENTENCE,
  TRADE_LOCKED_CODE,
  TRADE_LOCKED_SENTENCE,
  TRADE_RATE_NOTICE_KIND,
  assigneeNames,
  isDispatcherRole,
  mayEditTrade,
  sameTrade,
  tradeLockedByQuote,
  tradeRateMoves,
  tradeRateNoticeBody,
  tradeRateNoticeTitle,
  type TradeRateMove,
} from '@theone/shared';
import { query, type Queryable } from '../db.js';
import { ApiError } from '../errors.js';
import { notify } from './notices.js';
import { quoteDispatcherMakers } from './quoteEditNotices.js';
import { findLaborRate } from './rates.js';

const pool: Queryable = { query };

/** Dispatchers, OP Admin and above. Asked of a person's own change, never of a rule's or
    the system's. */
export async function assertMayEditTrade(actorId: string, q: Queryable = pool): Promise<void> {
  const res = await q.query<{ role: string | null; is_super_admin: boolean }>(
    `SELECT role, is_super_admin FROM principal WHERE id = $1`,
    [actorId],
  );
  const who = res.rows[0];
  if (who && mayEditTrade(who.role, who.is_super_admin)) return;
  throw new ApiError('FORBIDDEN', TRADE_FORBIDDEN_SENTENCE, { code: TRADE_FORBIDDEN_CODE, field: 'fields.Trade' });
}

export interface TradeRow {
  task_id: string;
  wo_number: string;
  trade: string | null;
  client: string | null;
  billing_entity: string | null;
}

export async function tradeBefore(tx: Queryable, taskId: string): Promise<TradeRow> {
  const r = await tx.query<TradeRow>(
    `SELECT id::text AS task_id, wo_number, trade, client, billing_entity FROM task WHERE id = $1`,
    [taskId],
  );
  if (!r.rows[0]) throw new ApiError('NOT_FOUND', 'Work order not found');
  return r.rows[0];
}

/** Whether the work order's quote holds its Trade (submitted, sent, approved…). */
export async function isTradeLocked(taskId: string, q: Queryable = pool): Promise<boolean> {
  const r = await q.query<{ status: string }>(`SELECT status FROM quote WHERE task_id = $1 LIMIT 1`, [taskId]);
  return tradeLockedByQuote(r.rows[0]?.status);
}

export interface TradeRatesMoved {
  taskId: string;
  woNumber: string;
  quoteId: string;
  rev: number;
  from: string | null;
  to: string | null;
  moves: TradeRateMove[];
  actorId: string;
}

export async function followTradeChange(tx: Queryable, was: TradeRow, actorId: string): Promise<TradeRatesMoved | null> {
  const now = await tradeBefore(tx, was.task_id);
  if (sameTrade(was.trade, now.trade)) return null;
  // The task row first (the caller holds it), then the quote: the order every
  // other quote write takes. Locked, so a Submit landing now waits its turn.
  const q = await tx.query<{ id: string; status: string }>(
    `SELECT id::text AS id, status FROM quote WHERE task_id = $1 LIMIT 1 FOR UPDATE`,
    [was.task_id],
  );
  const quote = q.rows[0];
  if (!quote) return null;
  if (tradeLockedByQuote(quote.status)) {
    throw new ApiError('CONFLICT', TRADE_LOCKED_SENTENCE, {
      code: TRADE_LOCKED_CODE,
      field: 'fields.Trade',
      wo_numbers: [was.wo_number],
    });
  }

  // Only what the draft may still change (`sectionHeld` in quotes.ts): not a
  // locked section, an approved option, or an earlier round.
  const lines = await tx.query<{ id: string; line_type: string; description: string | null; rate: string | number }>(
    `SELECT l.id::text AS id, l.line_type, l.description, l.rate
       FROM quote_line l JOIN quote_section s ON s.id = l.section_id
      WHERE s.quote_id = $1 AND s.deleted_at IS NULL AND s.locked IS NOT TRUE AND s.approved_at IS NULL
        AND s.round = (SELECT max(x.round) FROM quote_section x WHERE x.quote_id = $1 AND x.deleted_at IS NULL)
      ORDER BY s.position, l.position`,
    [quote.id],
  );
  if (lines.rows.length === 0) return null;
  const [oldCard, newCard] = await Promise.all([
    findLaborRate(was.billing_entity, was.client, was.trade),
    findLaborRate(now.billing_entity, now.client, now.trade),
  ]);
  const moves = tradeRateMoves(
    lines.rows.map((l) => ({ id: l.id, line_type: l.line_type, description: l.description ?? '', rate: Number(l.rate) })),
    oldCard,
    newCard,
  );
  if (moves.length === 0) return null;
  for (const m of moves) await tx.query(`UPDATE quote_line SET rate = $2 WHERE id = $1::uuid`, [m.id, m.to]);
  // A new revision: an open builder reloads rather than saving the old rate back.
  const rev = await tx.query<{ rev: number }>(
    `UPDATE quote SET rev = rev + 1, updated_at = now() WHERE id = $1 RETURNING rev`,
    [quote.id],
  );
  await tx.query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'quote_rate_changed', 'quote.rate', $3::jsonb, $4::jsonb)`,
    [
      actorId,
      was.task_id,
      JSON.stringify({ lines: moves.map((m) => ({ description: m.description, rate: m.from })) }),
      JSON.stringify({
        quote_id: quote.id,
        via: 'trade',
        trade_from: was.trade,
        trade_to: now.trade,
        lines: moves.map((m) => ({ description: m.description, from: m.from, to: m.to })),
      }),
    ],
  );
  return {
    taskId: was.task_id,
    woNumber: was.wo_number,
    quoteId: quote.id,
    rev: Number(rev.rows[0]?.rev ?? 0),
    from: was.trade,
    to: now.trade,
    moves,
    actorId,
  };
}

/** Tell the dispatcher(s): whoever sits in the Assignee and Support Trainee
    seats, and the dispatcher who made the quote. In the bell, and as a pop-up
    for whoever has pop-ups on. `notify` skips the person who did it. */
export async function notifyTradeRates(moved: TradeRatesMoved | null): Promise<void> {
  if (!moved) return;
  try {
    const wo = await query<{ seats: string[] | null; by: string | null }>(
      `SELECT ARRAY(SELECT fields->>k FROM unnest($2::text[]) AS k WHERE coalesce(fields->>k, '') <> '') AS seats,
              (SELECT display_name FROM principal WHERE id = $3::uuid) AS by
         FROM task WHERE id = $1`,
      [moved.taskId, [...DISPATCHER_SEAT_KEYS], moved.actorId],
    );
    const names = (wo.rows[0]?.seats ?? []).flatMap((v) => assigneeNames(v)).map((n) => n.trim().toLowerCase());
    const seat = names.length
      ? await query<{ id: string; role: string | null }>(
          `SELECT id::text AS id, role FROM principal
            WHERE kind = 'human' AND status <> 'disabled' AND lower(btrim(display_name)) = ANY($1::text[])`,
          [names],
        )
      : { rows: [] as { id: string; role: string | null }[] };
    const to = [...seat.rows.filter((r) => isDispatcherRole(r.role)).map((r) => r.id), ...(await quoteDispatcherMakers(moved.taskId))];
    await notify(to, {
      kind: TRADE_RATE_NOTICE_KIND,
      title: tradeRateNoticeTitle(moved.woNumber, moved.to),
      body: tradeRateNoticeBody(wo.rows[0]?.by ?? null, moved.from, moved.to, moved.moves),
      link: `/work-orders/${encodeURIComponent(moved.woNumber)}?tab=quotes`,
      actorId: moved.actorId,
      taskId: moved.taskId,
      dedupeKey: `${TRADE_RATE_NOTICE_KIND}:${moved.quoteId}:${moved.rev}`,
    });
  } catch (err) {
    console.error('[tradeChange] could not raise the notice', (err as Error).message);
  }
}
