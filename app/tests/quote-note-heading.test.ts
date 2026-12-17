// UAT (Elise, 2026-11-25): a section's note to the customer is headed
// "Note to customer:" in the client text and on the printed quote, as the
// specs are headed "Specs:".
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoSummary, computeQuoteTotals } from '../apps/api/src/services/quotes';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('note to customer heading', () => {
  it('heads each section note in the client text', () => {
    const line = (amount: number) => ({ line_type: 'labor', description: 'Labor tech 1', qty: 1, rate: amount, ot: false, day: 1, amount, tax_pct: 0, markup_pct: 0 });
    const base = { name: null, scope_lines: [], approved_at: null, locked: false, include_in_summary: true, narrative_reported: null, specs: null };
    const sections = [
      { ...base, id: 'i', kind: 'incurred', label: 'Incurred', subtotal: 200, lines: [line(200)], note_to_customer: 'Incurred note here' },
      { ...base, id: 'o', kind: 'option', label: 'Option A', subtotal: 100, lines: [line(100)], note_to_customer: 'Option note here' },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const totals = computeQuoteTotals({ sections: sections as any, sales_tax_pct: 0, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null } as any);
    const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = buildAutoSummary(ctx as any, sections as any, totals);
    expect(text).toMatch(/Note to customer:\nIncurred note here/);
    expect(text).toMatch(/Note to customer:\nOption note here/);
  });

  it('prints report, scope, note, specs, then the priced lines, and one grand total (Elise, 2026-12-17)', () => {
    const line = (description: string) => ({ line_type: 'labor', description, qty: 1, rate: 100, ot: false, day: 1, amount: 100, tax_pct: 0, markup_pct: 0 });
    const section = (kind: string) => ({
      id: kind, kind, label: 'Option A', name: null, approved_at: null, locked: false, include_in_summary: true, subtotal: 100,
      narrative_reported: `${kind} report`, scope_lines: [`${kind} scope`], specs: `${kind} spec`, note_to_customer: `${kind} note`, lines: [line(`Labor ${kind} line`)],
    });
    const sections = [section('incurred'), section('option')];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const totals = computeQuoteTotals({ sections: sections as any, sales_tax_pct: 0, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null } as any);
    const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = buildAutoSummary(ctx as any, sections as any, totals);
    for (const kind of ['incurred', 'option']) {
      const at = [`${kind} report`, `${kind} scope`, `${kind} note`, `${kind} spec`, `${kind} line`].map((s) => text.indexOf(s));
      expect(at.every((n) => n >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
    expect(text.match(/grand total/gi)).toHaveLength(1);
    const src = read('apps/web/src/pages/QuotePrintPage.tsx');
    const block = src.slice(src.indexOf('function LinesBlock'));
    const order = ['section.narrative_reported &&', 'className="qdoc-scope"', 'Note to customer:</b>', '<b>Specs:</b>', 'className="qdoc-table"'].map((s) => block.indexOf(s));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('prints the sales tax once when there is no proposed work (Elise, 2026-12-17)', () => {
    const sections = [{
      id: 'i', kind: 'incurred', label: 'Incurred', name: null, approved_at: null, locked: false, include_in_summary: true, subtotal: 100,
      narrative_reported: null, scope_lines: [], specs: null, note_to_customer: null,
      lines: [{ line_type: 'material', description: 'Relay', qty: 1, rate: 100, ot: false, day: 1, amount: 100, tax_pct: 0, markup_pct: 0 }],
    }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const totals = computeQuoteTotals({ sections: sections as any, sales_tax_pct: 8.25, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null } as any);
    const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = buildAutoSummary(ctx as any, sections as any, totals);
    expect(text.match(/Sales tax/g)).toHaveLength(1);
    expect(text.trimEnd()).toMatch(/GRAND TOTAL +\$108\.25$/);
  });

  it('heads the note on the printed quote', () => {
    const src = read('apps/web/src/pages/QuotePrintPage.tsx');
    expect(src).toContain('<b className="qdoc-note-label">Note to customer:</b>{section.note_to_customer}');
    expect(src).toContain('<b className="qdoc-note-label">Note to customer:</b>{incurred.note_to_customer}');
    expect(src).toContain('<h3>Note to customer</h3>');
    // Elise, 2026-12-14: the note starts on the line under its bold heading.
    expect(read('apps/web/src/styles/quote.css')).toMatch(/\.qdoc-note-label \{ display: block;/);
  });
});
