// 0168 · ClickUp → OBI and the YODA link (Elise, 2026-11-30). Pure: shared
// by the API (the webhook, the detail payload) and the web (the Finances
// card), and tested in tests/clickup-inbound.test.ts.
//
// Payments are made in Yoda for now. Yoda keeps the ClickUp task's `34. Cost`
// and its bot posts one comment per processed payment, e.g.
//   PPR: Juan Moreno / (408) 439-3263 / ACH / ( Rout: …, Acct: … ) / 371974764-DoorDash-J / $500
//   - Thank you for your hard work and dedication. Your payment request has been processed successfully.
// OBI keeps only what Payments on this work order shows: the recipient, the
// method, the purpose and the amount (the phone and the bank numbers are
// read past, never returned).

import type { PaymentMethod } from './index';

/** The second ClickUp switch in Admin › Integrations. */
export const CLICKUP_INBOUND_KEY = 'clickup_inbound' as const;

/** Yoda's quote page for one ClickUp task, by its custom id ("WO-48863"). */
export const YODA_QUOTE_URL = 'https://alphafixers.azurewebsites.net/quote';

export function yodaLink(customTaskId: string | null | undefined): string | null {
  const id = (customTaskId ?? '').trim();
  if (!id) return null;
  return `${YODA_QUOTE_URL}?customTaskId=${encodeURIComponent(id)}`;
}

/** The ClickUp field Yoda keeps the cost in (matched without case / spacing). */
export const CLICKUP_COST_FIELD_NAME = '34. Cost';

/** The ClickUp accounts whose "PPR:" comments are payments: Yoda's bot, Ion
    (user 81917863 on the Vista workspace). Anyone else typing "PPR:" files
    nothing. */
export const CLICKUP_PAYMENT_POSTER_IDS: readonly string[] = ['81917863'];

/** The ClickUp events OBI's webhook listens to. */
export const CLICKUP_INBOUND_EVENTS = ['taskUpdated', 'taskCommentPosted'] as const;

export interface PprPayment {
  /** As written (Yoda sometimes cuts a long name short). */
  recipient: string;
  method: PaymentMethod;
  /** J, M, A or D — the letter at the end of the reference. */
  purpose: 'J' | 'M' | 'A' | 'D';
  amount: number;
  /** "371974764-DoorDash-J": the client's WO #, the client, the purpose. */
  reference: string;
}

const METHOD_WORDS: Array<[RegExp, PaymentMethod]> = [
  [/^ach\b/i, 'ach'],
  [/^zelle\b/i, 'zelle'],
  [/^cash\s*app\b/i, 'cashapp'],
  [/^(paper\s+)?che(ck|que)\b/i, 'check'],
  [/^credit(\s*card)?\b/i, 'credit'],
];

export function pprMethod(raw: string): PaymentMethod | null {
  const s = raw.trim();
  for (const [re, m] of METHOD_WORDS) if (re.test(s)) return m;
  return null;
}

const AMOUNT_RE = /^\$\s*([\d,]+(?:\.\d{1,2})?)$/;

/**
 * Read one PPR comment. Null when the text is not a payment line OBI can file
 * whole (no "PPR:" start, no method it knows, no purpose letter, no amount):
 * a comment that cannot be read is skipped, never guessed.
 */
export function parsePprComment(text: string | null | undefined): PprPayment | null {
  const line = (text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^PPR\s*:/i.test(l));
  if (!line) return null;
  const parts = line
    .replace(/^PPR\s*:\s*/i, '')
    .split(/\s+\/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 4) return null;

  const amountM = AMOUNT_RE.exec(parts[parts.length - 1]);
  if (!amountM) return null;
  const amount = Math.round(Number(amountM[1].replace(/,/g, '')) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const reference = parts[parts.length - 2];
  const purposeM = /-\s*([JMAD])\s*$/i.exec(reference);
  if (!purposeM) return null;

  const recipient = parts[0];
  // The method sits between the recipient and the reference (after the phone).
  let method: PaymentMethod | null = null;
  for (const p of parts.slice(1, -2)) {
    method = pprMethod(p);
    if (method) break;
  }
  if (!recipient || !method) return null;

  return {
    recipient,
    method,
    purpose: purposeM[1].toUpperCase() as PprPayment['purpose'],
    amount,
    reference,
  };
}

/** A ClickUp currency / number field's value as a figure, or null. */
export function clickUpMoney(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** "34. Cost" and "34.Cost" are the same field. */
export function isClickUpCostField(name: string | null | undefined): boolean {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return k(name ?? '') === k(CLICKUP_COST_FIELD_NAME);
}

/** Is this ClickUp delivery signed with our webhook's secret? `expected` is
    the hex HMAC-SHA256 of the raw body; compared by the API in constant time. */
export const CLICKUP_SIGNATURE_HEADER = 'x-signature';

/** Admin › Integrations › ClickUp → OBI: the webhook and what came through it. */
export interface ClickUpInboundState {
  /** Where ClickUp would call; null off the live https site. */
  url: string | null;
  registered_at: string | null;
  last_delivery_at: string | null;
  deliveries_24h: number;
  payments_filed_30d: number;
  recent: Array<{ at: string; event: string | null; outcome: string; detail: string | null; wo_number: string | null }>;
}

export interface RegisterClickUpOutcome {
  result: 'registered' | 'already_registered';
  url: string;
}
