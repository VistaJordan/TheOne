// The three ways a quote is corrected (Elise, 2026-12-03). Which one it takes
// follows from its total, the client NTE and whether a technician is on site:
//
//   unte      total at or under the NTE. A manager corrects it and that is the
//             end: it never goes to the client. An empty quote is under NTE.
//   ios       above the NTE with the technician on site ("increase on site").
//             The work order's status does not move while they are there.
//   off_site  above the NTE, nobody on site: Quote Ready, then Waiting for
//             Approval once it is sent.
//
// Marking a quote correct and sending it are two clicks; above the NTE a quote
// is sent only once it is correct. The quote keeps its own statuses
// (QuoteStatus) and `quote.correction_path` (0197) says how they read.
import type { QuoteStatus } from './index';

export type QuotePath = 'unte' | 'ios' | 'off_site';

const cents = (n: number) => Math.round(n * 100);

/** The path for a quote as it stands. No NTE on file = the client is asked. */
export function quotePathFor(total: number, nte: number | null | undefined, onSite: boolean): QuotePath {
  if (!(total > 0)) return 'unte';
  if (nte !== null && nte !== undefined && Number.isFinite(nte) && cents(total) <= cents(nte)) return 'unte';
  return onSite ? 'ios' : 'off_site';
}

/** The path a quote is shown with: worked out live while it is a draft, kept
    from the submit after that. A quote corrected under an NTE that has since
    been lowered goes to the client after all. */
export function effectiveQuotePath(
  status: QuoteStatus,
  stored: QuotePath | null | undefined,
  live: QuotePath,
): QuotePath {
  if (status === 'draft' || !stored) return live;
  if (status === 'approved' && stored === 'unte') return live;
  return stored;
}

/** Elise, 2026-12-14 · a BFI job's quote: corrected by a manager and never
    decided by the client, so it reads as BFI until the manager has corrected
    it, then BFI corrected. */
export const QUOTE_BFI_CORRECTED_LABEL = 'BFI corrected';
export const QUOTE_BFI_PENDING_LABEL = 'Pending BFI correction';

export function quoteStatusLabel(status: QuoteStatus, path?: QuotePath | null, bfi = false): string {
  if (bfi) {
    if (status === 'pending_correction' || status === 'pending_approval' || status === 'sent') return QUOTE_BFI_PENDING_LABEL;
    if (status === 'approved') return QUOTE_BFI_CORRECTED_LABEL;
  }
  switch (status) {
    case 'draft':
      return 'Draft';
    case 'pending_correction':
      if (path === 'unte') return 'Pending UNTE correction';
      return path === 'ios' ? 'Pending IOS correction' : 'Pending quote correction';
    case 'pending_approval':
      return 'Pending approval';
    case 'approved':
      return path === 'unte' ? 'UNTE corrected' : 'Corrected, ready to send';
    case 'sent':
      return path === 'ios' ? 'Pending IOS approval' : 'Waiting for approval';
    case 'client_approved':
      return 'Approved';
    case 'client_declined':
      return 'Client declined';
  }
}

export const QUOTE_INCREASE_LABEL = 'Request increase on site';
/** Elise, 2026-12-27 · Mark as correct on an NTE increase takes a note. */
export const QUOTE_INCREASE_NOTE_LABEL = 'Note (optional)';
export const QUOTE_INCREASE_NOTE_HINT =
  'The dispatcher sees it with the decision. It is also a reply to the request in the Teams group.';
export const QUOTE_SUBMIT_CORRECTION_LABEL = 'Submit for correction';

/** What Submit reads: above the NTE with the technician on site it asks for the increase. */
export function quoteSubmitLabelFor(path: QuotePath | null | undefined): string {
  return path === 'ios' ? QUOTE_INCREASE_LABEL : QUOTE_SUBMIT_CORRECTION_LABEL;
}

export const QUOTE_NOT_CORRECTED_CODE = 'QUOTE_NOT_CORRECTED';
export const QUOTE_NOT_CORRECTED_TEXT = 'Mark the quote as correct first, then send it to the client';
export const QUOTE_UNDER_NTE_CODE = 'QUOTE_UNDER_NTE';
export const QUOTE_UNDER_NTE_TEXT = 'This quote is under the NTE, so it does not go to the client';

export const QUOTE_BFI_NOT_SENT_CODE = 'QUOTE_BFI_NOT_SENT';
export const QUOTE_BFI_NOT_SENT_TEXT = 'This is a BFI job: the quote is corrected by a manager and does not go to the client';
