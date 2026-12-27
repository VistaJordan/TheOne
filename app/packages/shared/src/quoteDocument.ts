// What a quote is called on the client's document and its file (Elise,
// 2026-12-27): "Onsite Increase 1" for an increase asked with the technician on
// site, "Proposal 1" for every other quote. The number goes up each time one is
// SENT to the client; proposals and increases count apart, per work order.
//
//   kind    asked when the quote is submitted, corrected or sent. An increase
//           stays one after the technician checks out (quote.doc_kind, 0268).
//   number  a quote not sent yet shows the number its next send will take.
import type { QuotePath } from './quotePath';

export const QUOTE_DOC_KINDS = ['proposal', 'increase'] as const;
export type QuoteDocKind = (typeof QUOTE_DOC_KINDS)[number];

export interface QuoteDocumentRef {
  kind: QuoteDocKind;
  number: number;
}

export const QUOTE_DOC_KIND_LABELS: Record<QuoteDocKind, string> = {
  proposal: 'Proposal',
  increase: 'Onsite Increase',
};

/** The kind of a quote not sent yet. A draft follows the work order as it
    stands; from the submit on an increase never turns back into a proposal. */
export function quoteDocKind(isDraft: boolean, stored: QuoteDocKind | null | undefined, path: QuotePath): QuoteDocKind {
  if (path === 'ios') return 'increase';
  return isDraft ? 'proposal' : (stored ?? 'proposal');
}

/** "Proposal 1", "Onsite Increase 2". */
export function quoteDocumentTitle(doc: QuoteDocumentRef): string {
  return `${QUOTE_DOC_KIND_LABELS[doc.kind]} ${doc.number}`;
}

/** "Proposal 1 - WOT1969609": by the client's WO #, never ours; by the quote
    number when the client gave none. */
export function quoteDocumentName(doc: QuoteDocumentRef, clientWo: string | null | undefined, quoteNumber: string | null | undefined): string {
  return [quoteDocumentTitle(doc), clientWo?.trim() || quoteNumber?.trim()].filter(Boolean).join(' - ');
}

/** One step of a quote kept before 0268, oldest first. */
export interface QuoteDocStep {
  event: 'submitted' | 'approved' | 'sent' | 'decided';
  /** A technician was on site at that moment. */
  on_site: boolean;
}

/** The names of versions kept before the name itself was (0268), worked out
    from the order things happened in. The migration's back-fill follows the
    same rule. */
export function quoteDocRefs(steps: QuoteDocStep[]): QuoteDocumentRef[] {
  const sent: Record<QuoteDocKind, number> = { proposal: 0, increase: 0 };
  let kind: QuoteDocKind = 'proposal';
  let last: QuoteDocumentRef | null = null;
  return steps.map((s) => {
    if (s.event === 'decided') return last ?? { kind, number: 1 };
    if (s.event === 'submitted') kind = s.on_site ? 'increase' : 'proposal';
    else if (s.on_site) kind = 'increase';
    const ref = { kind, number: sent[kind] + 1 };
    if (s.event === 'sent') {
      sent[kind] += 1;
      last = ref;
    }
    return ref;
  });
}
