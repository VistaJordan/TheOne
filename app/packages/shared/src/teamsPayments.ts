// 0275 · Payment requests read from Teams (Elise, 2026-12-27). Pure: shared by
// the API (services/teamsPayments.ts) and the web (Payments on this work
// order), tested in tests/teams-payments.test.ts.
//
// Payments are requested through the PPR link (Yoda), which posts one line in
// the team's Teams group:
//   PPR: Juan Moreno / (408) 439-3263 / ACH / ( Rout: …, Acct: … ) / 371974764-DoorDash-J / $500 // DPA signed
// The group answers with reactions: a thumbs up = approved for AP to pay, a
// stop sign or an X = refused, a clock = AP is checking something. Yoda posts
// the ClickUp comment once it is paid (clickupInbound.ts), which files the
// payment; the Teams line then becomes part of that payment's line.
//
// The phone and the bank numbers are read past, never returned or stored.

import { parsePprComment, type PprPayment } from './clickupInbound';
import type { PaymentMethod } from './index';

export const TEAMS_PAYMENTS_KEY = 'teams_payments' as const;

export const TEAMS_PAYMENT_STATUSES = ['requested', 'pending', 'approved', 'refused', 'paid_outside'] as const;
export type TeamsPaymentStatus = (typeof TEAMS_PAYMENT_STATUSES)[number];

export const TEAMS_PAYMENT_STATUS_LABEL: Record<TeamsPaymentStatus, string> = {
  requested: 'Requested',
  pending: 'Pending',
  approved: 'Approved',
  refused: 'Refused',
  paid_outside: 'Paid outside Yoda',
};

export const TEAMS_PAYMENT_STATUS_HINT: Record<TeamsPaymentStatus, string> = {
  requested: 'Requested in Teams, nobody has answered yet',
  pending: 'AP is checking something before it is paid',
  approved: 'Approved in Teams, waiting for AP to pay',
  refused: 'Refused in Teams',
  paid_outside: 'Paid directly by the person named in the note, not through Yoda',
};

/** One reaction on the message, as Teams gives it. */
export interface TeamsReaction {
  type: string;
  at: string;
  userId: string | null;
}

/** What one reaction says, or null when it says nothing (a heart, a laugh). */
export function reactionMeaning(type: string): 'approved' | 'refused' | 'pending' | null {
  const t = type.replace(/[\uFE0E\uFE0F]/g, '').trim();
  if (t.startsWith('👍') || t.toLowerCase() === 'like') return 'approved';
  if (['🛑', '✖', '❌', '❎', '🚫', '⛔'].includes(t)) return 'refused';
  const cp = t.codePointAt(0) ?? 0;
  // Every clock face, and the watch / hourglass family.
  if ((cp >= 0x1f550 && cp <= 0x1f567) || ['⏰', '⏱', '⏲', '⌚', '⌛', '⏳', '🕰'].includes(t)) return 'pending';
  return null;
}

/** "Paid by Joey", "Ordered by Yaren": somebody paid it themselves, so Yoda
    never posts a payment for it. */
export function paidOutsideYoda(note: string | null): boolean {
  return /\b(?:paid|ordered)\s+by\s+\S/i.test(note ?? '');
}

/**
 * Where a request stands. The LAST reaction that means something decides (a
 * clock followed by a thumbs up is approved); the sender's own reaction does
 * not count, nobody approves their own request. A note that says who paid it
 * decides unless the request was refused.
 */
export function teamsPaymentStatus(reactions: readonly TeamsReaction[], senderId: string | null, note: string | null): TeamsPaymentStatus {
  let last: { at: number; means: 'approved' | 'refused' | 'pending' } | null = null;
  for (const r of reactions) {
    if (senderId && r.userId === senderId) continue;
    const means = reactionMeaning(r.type);
    const at = Date.parse(r.at) || 0;
    if (means && (!last || at >= last.at)) last = { at, means };
  }
  if (last?.means === 'refused') return 'refused';
  if (paidOutsideYoda(note)) return 'paid_outside';
  return last?.means ?? 'requested';
}

export interface TeamsPprRead extends Omit<PprPayment, 'phone'> {
  /** What was written after the amount ("DPA signed"), long numbers masked. */
  note: string | null;
}

export type TeamsPprResult =
  | { kind: 'ppr'; ppr: TeamsPprRead }
  /** A PPR line that is not a request: a refund, or a $0 correction. */
  | { kind: 'not_a_request' }
  | { kind: 'unreadable' }
  /** Not a PPR line at all. */
  | { kind: 'other' };

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** A Teams message's HTML as text. A quoted message is an attachment, so a
    reply never carries the request it quotes. */
export function teamsMessageText(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<attachment[^>]*>[\s\S]*?<\/attachment>/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
      const cp = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/[\u00a0\u200b]/g, ' ')
    .trim();
}

/** A note never keeps what could be a phone, a card or an account number. A
    work-order number written with its letters (WOT2237090) stays. */
export function maskNumbers(text: string): string {
  return text.replace(/(?<!\b(?:WOT|WO-|BV)\d*)\d[\d\s().-]{5,}\d/g, (s) => (s.replace(/\D/g, '').length >= 7 ? '•••' : s));
}

/** Read one message of the group. */
export function readTeamsPpr(text: string): TeamsPprResult {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^PPR\s*:/i.test(l));
  if (!line) return { kind: 'other' };
  // "… / $700 // They might ask for a fee": the amount, then the note.
  const m = /^(.*\s\/\s+)\$\s*(-?)\s*([\d,]+(?:\.\d*)?)\s*(?:\/\/\s*(.*))?$/.exec(line);
  if (!m) return { kind: 'unreadable' };
  const [, head, minus, digits, rest] = m;
  const amount = Number(digits.replace(/,/g, ''));
  if (minus || amount === 0) return { kind: 'not_a_request' };
  const read = parsePprComment(`${head}$${amount.toFixed(2)}`);
  if (!read) return { kind: 'unreadable' };
  const { phone: _phone, ...ppr } = read;
  const note = maskNumbers((rest ?? '').trim()).slice(0, 300);
  return { kind: 'ppr', ppr: { ...ppr, recipient: maskNumbers(ppr.recipient), note: note || null } };
}

/**
 * The work-order numbers a reference may name, best first. Yoda writes
 * "<client WO #>-<client>-<purpose>", and both the number and the client may
 * hold dashes ("SUN-20586-620-SunHoldings-J", "WOT2173286-7-Eleven-J"), so
 * every cut is offered, longest first; the caller takes the first on file. A
 * cut that leaves digits behind is not offered ("1139" out of
 * "1139-123-Trulieve" is another job).
 */
export function referenceNumbers(reference: string): string[] {
  const body = reference.replace(/\s*-\s*[A-Z](?:\d+(?:\.\d+)?)?\s*$/i, '').trim();
  const parts = body.split('-');
  const out: string[] = [];
  for (let i = parts.length; i >= 1; i--) {
    const head = parts.slice(0, i).join('-').trim();
    const rest = parts.slice(i).join('-').trim();
    if (!/\d/.test(head)) continue;
    if (/^\d/.test(rest) && !/^7\s*-\s*(?:eleven|11)/i.test(rest)) continue;
    out.push(head);
  }
  return out;
}

/** One request read from Teams, as Payments on this work order draws it. */
export interface TeamsPaymentRequest {
  id: string;
  recipient: string;
  method: PaymentMethod;
  /** J, M, A or D. */
  purpose: PprPayment['purpose'];
  amount: number;
  /** As written: "371974764-DoorDash-J1". */
  reference: string;
  note: string | null;
  status: TeamsPaymentStatus;
  requested_by: string | null;
  requested_at: string;
  /** The payment it became once Yoda paid it, else null. */
  payment_request_id: string | null;
  /** Somebody said the Cost already counts it. */
  in_cost: boolean;
}

/** What the Teams lines add up to that the Cost does not hold yet: everything
    not refused, not paid through Yoda (ClickUp's cost carries those) and not
    marked as already in the cost. */
export function notInCostYet(rows: readonly TeamsPaymentRequest[]): number {
  const cents = rows
    .filter((r) => !r.payment_request_id && !r.in_cost && r.status !== 'refused')
    .reduce((sum, r) => sum + Math.round(r.amount * 100), 0);
  return cents / 100;
}

/** Admin › Integrations › Payment requests from Teams. */
export interface TeamsPaymentsOverview {
  group_name: string;
  started_at: string | null;
  last_run_at: string | null;
  last_run_ok: boolean | null;
  last_run_note: string | null;
  counts: Record<TeamsPaymentStatus | 'paid', number>;
  /** Messages OBI could not put on a work order, newest first. */
  problems: { id: string; at: string; who: string | null; reference: string | null; amount: number | null; problem: string; link: string }[];
}

export function teamsMessageLink(chatId: string, messageId: string): string {
  return `https://teams.microsoft.com/l/message/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}?context=${encodeURIComponent('{"contextType":"chat"}')}`;
}
