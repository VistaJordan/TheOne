// A client whose box says "Tax material and equipment only" (0245, Elise
// 2026-12-16): the quote's sales tax is charged on its Material lines alone,
// the same on the API, in the builder, in the client text and on the invoice;
// a quote already shared keeps the tax it was shared with.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lineIsTaxed, salesTaxLabel, taxableAmount } from '../packages/shared/src/quoteTax';
import { OPS_OR_LATER_STATUS_NAMES } from '../packages/shared/src/statusGates';
import { buildAutoSummary, computeQuoteTotals } from '../apps/api/src/services/quotes';
import { computeQuoteTotals as webTotals } from '../apps/web/src/lib/quoteTotals';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

const L = (line_type: string, amount: number, tax_pct = 0) => ({
  key: `${line_type}${amount}`, line_type, description: line_type, qty: 1, rate: amount, ot: false, day: 1, amount, tax: 0, tax_pct, markup_pct: 0,
});
const incurred = [L('trip', 100), L('labor', 200), L('material', 50)];
const option = [L('labor', 400), L('material', 500), L('fee', 80), L('discount', 100)];
const section = (id: string, kind: string, lines: ReturnType<typeof L>[]) => ({
  id, key: id, kind, label: kind === 'incurred' ? 'Incurred' : 'Option A', name: kind === 'incurred' ? null : '', scope_lines: [], approved_at: null, locked: false,
  include_in_summary: true, narrative_reported: null, round: 1, approved: false,
  subtotal: lines.reduce((s, l) => s + (l.line_type === 'discount' ? -l.amount : l.amount), 0), lines,
});
const sections = [section('i', 'incurred', incurred), section('o', 'option', option)];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const api = (tax_basis?: 'all' | 'material', secs: unknown = sections) =>
  computeQuoteTotals({ sections: secs, sales_tax_pct: 10, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null, tax_basis } as any);

describe('which lines are taxed', () => {
  it('all of them, or Material (and its old name, Part)', () => {
    for (const t of ['labor', 'material', 'part', 'trip', 'fee', 'discount']) expect(lineIsTaxed(t, 'all')).toBe(true);
    expect(['labor', 'material', 'part', 'trip', 'fee', 'discount', 'service'].filter((t) => lineIsTaxed(t, 'material'))).toEqual(['material', 'part']);
    expect(taxableAmount(option, 'material')).toBe(500);
    expect(salesTaxLabel('8.25%', 'all')).toBe('Sales tax (8.25%)');
    expect(salesTaxLabel(8.25, 'material')).toBe('Sales tax (8.25% on material)');
  });
});

describe('the totals', () => {
  it('tax everything by default, as before', () => {
    const t = api();
    expect(t.sales_tax).toBe(123); // (350 + 880) × 10%
    expect(t.grand_total).toBe(1353);
    expect(t).toEqual(api('all'));
  });

  it('tax Material lines only; a discount does not lower the taxed amount', () => {
    const t = api('material');
    expect(t.incurred_taxable).toBe(50);
    expect(t.sales_tax).toBe(55); // (50 + 500) × 10%
    expect(t.grand_total).toBe(1285);
  });

  it('no material = no tax', () => {
    expect(api('material', [section('i', 'incurred', [L('labor', 200)])]).grand_total).toBe(200);
  });

  it("a line's own tax counts on Material only", () => {
    const s = [section('i', 'incurred', [L('labor', 100, 5), L('material', 100, 5)])];
    expect(api('all', s).line_tax).toBe(10);
    expect(api('material', s).line_tax).toBe(5);
  });

  it('the builder agrees to the cent', () => {
    const draft = {
      sales_tax_pct: '10', total_rule: 'incurred_plus_option', current_round: 1,
      sections: sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, qty: '1', rate: String(l.rate), tax_pct: '' })) })),
    };
    for (const basis of ['all', 'material'] as const) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = webTotals(draft as any, null, 1.5, true, basis);
      const a = api(basis);
      expect([w.grandTotal, w.salesTax]).toEqual([a.grand_total, a.sales_tax]);
    }
  });
});

describe('the client text', () => {
  it('prints each section tax on its material, adding up to the total', () => {
    const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = buildAutoSummary(ctx as any, sections as any, api('material'));
    const at = text.indexOf('PROPOSED');
    expect(text.slice(0, at)).toMatch(/Sales tax \(10% on material\)[^\n]*\$5\.00/);
    expect(text.slice(at)).toMatch(/Sales tax \(10% on material\)[^\n]*\$50\.00/);
    expect(text).toContain('$1,285.00');
  });
});

describe('a shared quote keeps its tax', () => {
  it('Send fixes the rule, and the box leaves Ops Completed jobs alone', () => {
    expect(read('apps/api/src/services/quotes.ts')).toContain('tax_basis = COALESCE(tax_basis, $5)');
    const sql = read('packages/db/migrations/0245_client_tax_materials_only.sql');
    // Every quote on file on 2026-12-16 keeps its tax; only new ones follow the box.
    expect(sql).toContain("ADD COLUMN tax_basis text DEFAULT 'all'");
    expect(sql).toContain('ALTER COLUMN tax_basis DROP DEFAULT');
    expect([...OPS_OR_LATER_STATUS_NAMES].sort()).toEqual(['Invoiced', 'Invoiced Not Paid', 'Ops Completed', 'Ready to Invoice']);
    expect(read('apps/api/src/services/portfolioExtras.ts')).toContain('q.tax_basis IS NULL');
  });

  it('the invoice prefill follows the same rule', () => {
    expect(read('apps/api/src/services/invoices.ts')).toContain("quoteTaxBasisSql('q', 't')");
  });
});
