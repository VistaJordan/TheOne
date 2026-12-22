// Which quotes carry tax (Elise, 2026-11-04). Only Seamless (SFM) charges the
// client tax on a quote; every other billing entity's quote shows none — no
// sales tax, no per-line tax, nothing added to the total. Pure: the API's
// computeQuoteTotals and the builder's copy both read it, so the screen, the
// printed quote, the text summary and the invoice prefill agree.

/** The one billing entity (`21. Comp`) whose quotes carry tax. */
export const QUOTE_TAX_ENTITY = 'SFM';

/** True when a quote for a work order billed by this entity carries tax. */
export function quoteTaxApplies(billingEntity: string | null | undefined): boolean {
  return (billingEntity ?? '').trim().toUpperCase() === QUOTE_TAX_ENTITY;
}

/** 0255 (Elise, 2026-12-22) · a quote that carries tax is submitted only once
    its sales tax % was set. Zero is an answer; an empty box is not. */
export const QUOTE_TAX_REQUIRED_CODE = 'QUOTE_TAX_REQUIRED';
export const QUOTE_TAX_REQUIRED_TEXT = 'Set the sales tax % at the top of the quote before submitting it (0 is accepted)';

// ── What the % is charged on (Elise, 2026-12-16) ────────────────────────────
//
// A client's quotes are taxed on every line, or (Clients › Edit › "Tax material
// and equipment only") on the Material lines alone. Equipment has no type of
// its own: it is entered as Material. A Discount never lowers the taxed amount
// under the material rule. A quote keeps the rule it was first shared with
// (`quote.tax_basis`, stamped by Send to client); until then it follows the
// client's box.

// 0254 (2026-12-21) · 'none': the client's box "Don't charge sales tax". Such a
// quote carries no tax at all, as a non-SFM one does (`quoteCarriesTax`).
export type QuoteTaxBasis = 'all' | 'material' | 'none';

/** Does this quote carry tax at all? Only an SFM work order's, and not for a
    client who is not charged sales tax (0254). */
export function quoteCarriesTax(billingEntity: string | null | undefined, basis: QuoteTaxBasis | null | undefined): boolean {
  return quoteTaxApplies(billingEntity) && basis !== 'none';
}

/** Is this line's amount taxed? `part` is the old name of Material (0150). */
export function lineIsTaxed(lineType: string | null | undefined, basis: QuoteTaxBasis): boolean {
  if (basis === 'none') return false;
  return basis !== 'material' || lineType === 'material' || lineType === 'part';
}

/** The part of a section the sales tax % is charged on. */
export function taxableAmount(
  lines: readonly { line_type?: string | null; amount: number }[],
  basis: QuoteTaxBasis,
): number {
  const cents = lines.reduce((sum, l) => sum + (lineIsTaxed(l.line_type, basis) ? Math.round(l.amount * 100) : 0), 0);
  return cents / 100;
}

/** "Sales tax (8.25%)", or "Sales tax (8.25% on material)". */
export function salesTaxLabel(pct: string | number, basis: QuoteTaxBasis | undefined): string {
  return `Sales tax (${String(pct).replace(/%$/, '')}%${basis === 'material' ? ' on material' : ''})`;
}
