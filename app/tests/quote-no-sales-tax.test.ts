// A client whose box says "Don't charge sales tax" (0254, Elise 2026-12-21):
// its quotes carry no tax at all — no Sales tax bar at the top of the builder,
// nothing added to the totals, the client text, the print or the invoice — and
// a quote already shared keeps the tax it was shared with.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lineIsTaxed, quoteCarriesTax, taxableAmount } from '../packages/shared/src/quoteTax';
import { computeQuoteTotals } from '../apps/api/src/services/quotes';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('a client not charged sales tax', () => {
  it('no line is taxed and the quote carries no tax', () => {
    for (const t of ['labor', 'material', 'part', 'trip', 'fee']) expect(lineIsTaxed(t, 'none')).toBe(false);
    expect(taxableAmount([{ line_type: 'material', amount: 100 }], 'none')).toBe(0);
    expect(quoteCarriesTax('SFM', 'none')).toBe(false);
    expect(quoteCarriesTax('SFM', 'all')).toBe(true);
    expect(quoteCarriesTax('SFM', 'material')).toBe(true);
    expect(quoteCarriesTax('BKR', 'all')).toBe(false);
  });

  it('totals add no tax', () => {
    const lines = [{ key: 'a', line_type: 'material', description: 'x', qty: 1, rate: 100, ot: false, day: 1, amount: 100, tax: 0, tax_pct: 5, markup_pct: 0 }];
    const sec = { id: 'i', key: 'i', kind: 'incurred', label: 'Incurred', name: null, scope_lines: [], approved_at: null, locked: false, include_in_summary: true, narrative_reported: null, round: 1, approved: false, subtotal: 100, lines };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = computeQuoteTotals({ sections: [sec], sales_tax_pct: 10, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null, tax_basis: 'none' } as any);
    expect([t.sales_tax, t.line_tax, t.grand_total]).toEqual([0, 0, 100]);
  });

  it('the migration, the SQL basis and the API follow the box', () => {
    const mig = read('packages/db/migrations/0254_client_no_sales_tax.sql');
    expect(mig).toMatch(/ADD COLUMN no_sales_tax boolean NOT NULL DEFAULT false/);
    expect(mig).toMatch(/tax_basis IN \('all', 'material', 'none'\)/);
    const quotes = read('apps/api/src/services/quotes.ts');
    expect(quotes).toMatch(/tbn\.no_sales_tax[\s\S]*THEN 'none'/);
    expect(quotes).not.toMatch(/tax_applies: quoteTaxApplies\(/);
    expect(read('apps/api/src/services/invoices.ts')).toMatch(/quoteCarriesTax\(res\.rows\[0\]\?\.billing_entity, res\.rows\[0\]\?\.tax_basis\)/);
    const clients = read('apps/api/src/services/portfolioExtras.ts');
    expect(clients).toMatch(/before\.no_sales_tax \? 'none'/);
    expect(read('apps/api/src/routes/portfolio.ts')).toMatch(/no_sales_tax: z\.boolean\(\)\.optional\(\)/);
  });

  it('Clients › Edit draws the box', () => {
    const page = read('apps/web/src/pages/ClientsPage.tsx');
    expect(page).toContain('Don’t charge sales tax');
    expect(page).toMatch(/checked=\{d\.no_sales_tax\}/);
  });
});
