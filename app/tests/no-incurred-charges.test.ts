// "No incurred charges" on the quote (migration 0229, Elise 2026-12-09): a
// tick beside the sales tax; ticked, the Incurred part is not required, is
// saved with no lines, and the client text keeps INCURRED with "No Incurred
// Charges" under it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAutoSummary } from '../apps/api/src/services/quotes';
import { quoteProblems } from '../apps/web/src/lib/quoteTotals';
import type { DraftQuote } from '../apps/web/src/lib/quoteDraft';

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const ctx = { client: 'PH', store: '12', city: 'Austin', state: 'TX', ext_name: 'WO-1', trade: 'HVAC', title: null, note_to_customer: null };
const incurred = {
  id: 'inc', kind: 'incurred', name: null, label: 'Incurred', narrative_reported: 'Tech found a leak',
  scope_lines: ['Fix it'], include_in_summary: true, position: 0, round: 1, locked: false,
  approved_at: null, rejection_note: null, specs: null, note_to_customer: null, subtotal: 0, lines: [],
} as never;
const totals = {
  total_rule: 'incurred_plus_option', incurred_subtotal: 0, sales_tax_pct: 0, option_totals: [], grand_total: 0,
} as never;

describe('No incurred charges', () => {
  it('the summary keeps INCURRED and prints "No Incurred Charges" under it, nothing else', () => {
    const text = buildAutoSummary({ ...ctx, no_incurred_charges: true }, [incurred], totals);
    const lines = text.split('\n');
    const at = lines.indexOf('INCURRED');
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe('No Incurred Charges');
    expect(text).not.toContain('leak');
    expect(text).not.toContain('Required is to');
    expect(text).not.toContain('Total incurred');
  });

  it('without the tick the incurred part prints as before', () => {
    const text = buildAutoSummary(ctx, [incurred], totals);
    expect(text).not.toContain('No Incurred Charges');
    expect(text).toContain('Total incurred');
  });

  it('ticked, the Incurred part asks for nothing', () => {
    const draft = {
      current_round: 1,
      sales_tax_pct: '0',
      no_incurred_charges: true,
      sections: [{ key: 'i', kind: 'incurred', round: 1, locked: false, narrative: '', scope_lines: [''], lines: [] }],
    } as unknown as DraftQuote;
    expect(quoteProblems(draft)).toEqual([]);
    expect(quoteProblems({ ...draft, no_incurred_charges: false }).map((p) => p.message)).toContain('Tech report is required');
  });

  it('the column, the save and the screens', () => {
    expect(read('packages/db/migrations/0229_no_incurred_charges.sql')).toContain(
      'ADD COLUMN IF NOT EXISTS no_incurred_charges boolean NOT NULL DEFAULT false',
    );
    const svc = read('apps/api/src/services/quotes.ts');
    expect(svc).toContain("const ls = section.kind === 'incurred' && noIncurred ? [] : section.lines ?? [];");
    expect(svc).toContain("if (input.no_incurred_charges !== undefined) set('no_incurred_charges', input.no_incurred_charges);");
    expect(read('apps/api/src/routes/quotes.ts')).toContain('no_incurred_charges: z.boolean().optional(),');
    expect(read('apps/web/src/components/quote/QuoteTaxBar.tsx')).toContain('No incurred charges');
    expect(read('apps/web/src/pages/QuotePrintPage.tsx')).toContain('<p>No Incurred Charges</p>');
  });
});
