// ── Late Quote ticks itself (Elise, 2026-11-16; clock changed 2026-11-19) ──
//
// The `Late Quote` penalty (Penalties section, 0094) is ticked automatically
// when the quote clock has run out: 48 working hours (weekends and holidays
// skipped) after a check-out marked Quote, with no quote submitted. It is the
// same clock as the Quote Due Date and the "Quote due" notices (Elise,
// 2026-12-27; apps/api/src/services/quoteClock.ts has when it starts and
// stops). Moving a work order to Waiting for Quote by hand starts nothing.
// The tick is signed by the "Late quotes" service principal, and an empty
// Manager Description is filled with the reason.
//
// A manager takes it off like any penalty (the dispatchers are view-only on
// the section, 0094). Once the field has been written — by this sweep or by a
// person — since the clock started, the sweep leaves it alone, so a removal
// sticks; the next check-out marked Quote starts a new clock.
//
// The database half is apps/api/src/services/lateQuote.ts.

/** The business time zone (BUSINESS_TIME_ZONE in index.ts; not imported, to keep this file leaf). */
const BUSINESS_TIME_ZONE = 'America/New_York';

export const LATE_QUOTE_KEY = 'Late Quote';
export const LATE_QUOTE_ACTOR_NAME = 'Late quotes';

/** Quote statuses that mean the quote is on its way: no clock runs. A quote
    the client already decided does not count — a later check-out marked Quote
    asks for more work to be quoted. */
export const QUOTE_ON_ITS_WAY_STATUSES: readonly string[] = [
  'pending_correction',
  'pending_approval',
  'approved',
  'sent',
];

/** What stops the quote clock for good: any of these since the visit's
    check-in (activity_log actions). */
export const QUOTE_CLOCK_STOP_ACTIONS: readonly string[] = [
  'quote_submitted_for_correction',
  'quote_submitted',
  'quote_approved',
  'quote_sent',
  'quote_client_approved',
];

export interface LateQuoteFacts {
  /** When the quote was due: the check-out marked Quote + 48 working hours
      (ISO), or null when no clock runs. */
  dueAt: string | null;
  /** The work order's status still owes a quote (isQuoteOwed). */
  quoteOwed: boolean;
  /** The work order's quote status, or null when it has none. */
  quoteStatus: string | null;
  /** Late Quote already ticked. */
  ticked: boolean;
  /** The field was written since the clock started. */
  touchedSinceStart: boolean;
}

export function shouldMarkLateQuote(f: LateQuoteFacts, now: Date = new Date()): boolean {
  if (f.ticked || f.touchedSinceStart || !f.quoteOwed || !f.dueAt) return false;
  const due = Date.parse(f.dueAt);
  if (Number.isNaN(due) || due > now.getTime()) return false;
  return f.quoteStatus === null || !QUOTE_ON_ITS_WAY_STATUSES.includes(f.quoteStatus);
}

/** The Manager Description written when it is empty. */
export function lateQuoteDescription(dueAt: string): string {
  const d = new Date(dueAt);
  const when = Number.isNaN(d.getTime())
    ? dueAt
    : d.toLocaleString('en-US', {
        timeZone: BUSINESS_TIME_ZONE,
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
  return `Late quote — not submitted within 48 working hours of Check out - Quote (due ${when} ET). Marked automatically.`;
}
