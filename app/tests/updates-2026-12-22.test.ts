// Elise, 2026-12-22: the sales tax is set before a quote is submitted (0 is an
// answer), and one part of a section can be reset on its own.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blankLine, blankOption, fromQuote, resetDraft, resetSectionItems, salesTaxMissing, toUpdateInput, type DraftQuote } from '../apps/web/src/lib/quoteDraft';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const draft = (sales_tax_pct: string) =>
  resetDraft({ sections: [], current_round: 1, sales_tax_pct, total_rule: 'incurred_plus_option', bill_to: '', ship_to: '', document_type: 'quote' } as unknown as DraftQuote, 95);

describe('the sales tax', () => {
  it('is missing while the box is empty, and 0 is an answer', () => {
    expect(['', ' ', '%'].map((v) => salesTaxMissing({ sales_tax_pct: v }))).toEqual([true, true, true]);
    expect(['0', '0%', '8.25'].map((v) => salesTaxMissing({ sales_tax_pct: v }))).toEqual([false, false, false]);
  });
  it('is saved as set only when it was typed and reads as a percentage', () => {
    const sent = (v: string) => { const i = toUpdateInput(draft(v)); return [i.sales_tax_pct, i.sales_tax_set]; };
    expect(sent('')).toEqual([0, false]);
    expect(sent('0')).toEqual([0, true]);
    expect(sent('8.25')).toEqual([8.25, true]);
    expect(sent('abc')).toEqual([0, false]);
  });
  it('opens empty until somebody set it', () => {
    const q = (set: boolean) => ({ sections: [], current_round: 1, sales_tax_pct: 0, sales_tax_set: set, summary: { pinned: null }, totals: { total_cost: null } }) as unknown as Parameters<typeof fromQuote>[0];
    expect(fromQuote(q(false)).sales_tax_pct).toBe('');
    expect(fromQuote(q(true)).sales_tax_pct).toBe('0');
  });
  it('is asked by Submit and by Mark as correct, only on a quote that carries tax', () => {
    const quotes = src('apps/api/src/services/quotes.ts');
    expect(quotes.match(/await assertSalesTaxSet\(/g)).toHaveLength(2);
    expect(quotes).toContain('!q.sales_tax_set && quoteCarriesTax(q.billing_entity, q.tax_basis)');
  });
});

describe('Reset items', () => {
  it('puts back the Trip line on Incurred and nothing on an option, and keeps the rest', () => {
    const inc = { ...draft('0').sections[0], narrative: 'Leak', specs: 'X', scope_lines: ['Mine'], lines: [blankLine(), blankLine()] };
    const next = resetSectionItems(inc, 95);
    expect(next.lines.map((l) => [l.line_type, l.rate])).toEqual([['trip', '95.00']]);
    expect([next.narrative, next.specs, next.scope_lines]).toEqual(['Leak', 'X', ['Mine']]);
    const opt = resetSectionItems({ ...blankOption(1), scope_lines: ['Mine'], lines: [blankLine()], day_notes: ['a'] });
    expect([opt.lines, opt.day_notes, opt.scope_lines]).toEqual([[], [], ['Mine']]);
  });
});
