// Elise, 2026-12-15: ticking Not Fully Paid asks for the Invoices Not Paid
// Comment. Every field save on the screens goes through `withNotPaidComment`:
// for that one tick it opens the popup (components/wo/NotPaidCommentDialog.tsx,
// mounted once in AppShell) and saves the tick and the comment together.
// Cancel saves nothing. The API refuses the tick with no comment whatever the
// screen does (`notFullyPaidProblem` in shared).

import { confirmBfi, ticksBfi } from './bfiConfirm';
import { INVOICES_NOT_PAID_COMMENT_KEY, NOT_FULLY_PAID_KEY, flagTicked } from '@theone/shared';

export interface NotPaidAsk {
  woId: string;
  answer: (comment: string | null) => void;
}

let open: ((ask: NotPaidAsk) => void) | null = null;

/** The dialog's host registers itself here. */
export function registerNotPaidDialog(fn: (ask: NotPaidAsk) => void): () => void {
  open = fn;
  return () => {
    if (open === fn) open = null;
  };
}

export interface FieldSave {
  key: string;
  value: unknown;
  /** Other fields saved in the same request. */
  also?: Record<string, unknown>;
}

/** Runs `save`, asking for the comment first when the save ticks Not Fully Paid,
    and for an OK when it ticks Bill For Incurred (2026-12-30). */
export function withNotPaidComment(woId: string, input: FieldSave, save: (input: FieldSave) => void): void {
  if (ticksBfi(input.key, input.value)) {
    void confirmBfi().then((ok) => {
      if (ok) save(input);
    });
    return;
  }
  if (input.key !== `fields.${NOT_FULLY_PAID_KEY}` || !flagTicked(input.value) || !open) {
    save(input);
    return;
  }
  open({
    woId,
    answer: (comment) => {
      if (comment !== null) save({ ...input, also: { [`fields.${INVOICES_NOT_PAID_COMMENT_KEY}`]: comment } });
    },
  });
}
