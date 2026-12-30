/* Who changes a work order's Trade, until when, and what it does to the quote
   (Elise, 2026-12-27). Pure; the database half is apps/api
   services/tradeChange.ts.

     * The dispatchers, OP Admin and above change it (2026-12-30: the
       dispatchers again, 0286), when their role's Trade row says edit: OM Under
       Probation's says no. Raising a work order still takes a Trade
       from whoever raises it.
     * Only while the quote is not submitted: no quote, or a quote in draft. A
       quote sent back to the dispatcher, taken back or unlocked is a draft
       again, so the Trade opens again with it.
     * The quote's Labor and Trip lines take the price list's rates for the new
       trade, and the dispatcher is told. */

import { quoteCardRate, type QuoteRateCard } from './quoteDefaults';

/** Who the Trade can be opened to; the role's own Trade row (Admin › Roles) is
    asked as well. A super admin always may. */
export const TRADE_EDIT_ROLES: readonly string[] = ['om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin'];

export function mayEditTrade(role: string | null | undefined, isSuperAdmin: boolean): boolean {
  return isSuperAdmin || (role != null && TRADE_EDIT_ROLES.includes(role));
}

export const TRADE_FORBIDDEN_CODE = 'TRADE_FORBIDDEN';
export const TRADE_FORBIDDEN_SENTENCE = 'Only a dispatcher, OP Admin, ATL, TL, AM, Admin or super admin can change the Trade.';

/** True while the quote holds the Trade: it exists and is past draft. */
export function tradeLockedByQuote(quoteStatus: string | null | undefined): boolean {
  return quoteStatus != null && quoteStatus !== 'draft';
}

export const TRADE_LOCKED_CODE = 'TRADE_LOCKED_BY_QUOTE';
export const TRADE_LOCKED_SENTENCE =
  'The quote is already submitted, so the Trade cannot be changed. It can be changed again once the quote is back in draft (sent back to the dispatcher or taken back to edit).';

export function sameTrade(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

export interface TradePriceLine {
  id: string;
  line_type: string;
  description: string;
  rate: number;
}

export interface TradeRateMove {
  id: string;
  description: string;
  from: number;
  to: number;
}

const cents = (n: number) => Math.round(n * 100);

/**
 * The lines whose rate follows the trade: Labor and Trip, moved to the new
 * trade's price-list rate. A line that did not carry the old trade's list rate
 * was priced on purpose (a manager, an approved rate change) and stays; when
 * the list had no rate for the old trade there was nothing to depart from, so
 * the line takes the new one. No rate for the new trade = the line stays.
 */
export function tradeRateMoves(
  lines: readonly TradePriceLine[],
  oldCard: QuoteRateCard | null | undefined,
  newCard: QuoteRateCard | null | undefined,
): TradeRateMove[] {
  const out: TradeRateMove[] = [];
  for (const l of lines) {
    if (l.line_type !== 'labor' && l.line_type !== 'trip') continue;
    const to = quoteCardRate(l, newCard);
    if (to === null || cents(to) === cents(l.rate)) continue;
    const listed = quoteCardRate(l, oldCard);
    if (listed !== null && cents(l.rate) !== 0 && cents(listed) !== cents(l.rate)) continue;
    out.push({ id: l.id, description: l.description.trim() || (l.line_type === 'trip' ? 'Trip' : 'Labor'), from: l.rate, to });
  }
  return out;
}

// ── Telling the dispatcher ──────────────────────────────────────────────────

export const TRADE_RATE_NOTICE_KIND = 'quote_rate_by_trade';

/** "The rate changed on WO-12: the trade is now Appliance". */
export function tradeRateNoticeTitle(woNumber: string, trade: string | null): string {
  return `The rate changed on ${woNumber}: the trade is now ${trade?.trim() || 'empty'}`;
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Who changed the trade, and each distinct rate (three, then a count). */
export function tradeRateNoticeBody(by: string | null, from: string | null, to: string | null, moves: readonly TradeRateMove[]): string {
  const lines = [...new Set(moves.map((m) => `${m.description} ${usd(m.from)} → ${usd(m.to)}`))];
  const shown = lines.slice(0, 3).join(', ');
  const more = lines.length > 3 ? ` and ${lines.length - 3} more` : '';
  return `${by?.trim() || 'Someone'} changed the trade from ${from?.trim() || 'empty'} to ${to?.trim() || 'empty'}, so the quote now has: ${shown}${more}.`;
}
