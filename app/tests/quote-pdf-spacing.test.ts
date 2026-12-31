// Elise, 2026-12-31 (asked through Komobi): the client's PDF and the quote text keep the empty
// lines left between "Required is to" steps and between a note's paragraphs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUOTE_SCOPE_FIRST_LINE as FIRST, QUOTE_SCOPE_LAST_LINE as LAST, defaultScopeLines, scopeRowsForClient, summaryWithoutNumbers } from '@theone/shared';
import { buildAutoSummary, computeQuoteTotals } from '../apps/api/src/services/quotes';

const css = readFileSync(new URL('../apps/web/src/styles/quote.css', import.meta.url), 'utf8');

describe('scopeRowsForClient', () => {
  it('keeps the empty lines between steps', () => {
    expect(scopeRowsForClient([FIRST, 'Replace the fan', '', 'Test', '  ', '', 'Report', LAST])).toEqual([
      FIRST, 'Replace the fan', '', 'Test', '', '', 'Report', LAST,
    ]);
  });
  it('drops the opening blanks nobody filled in, above the closing line', () => {
    expect(scopeRowsForClient([FIRST, 'Replace the fan', '', '', LAST])).toEqual([FIRST, 'Replace the fan', LAST]);
  });
  it('drops blanks at either end, and prints nothing for an untouched list', () => {
    expect(scopeRowsForClient(['', 'A', '', 'B', '', ''])).toEqual(['A', '', 'B']);
    for (const l of [defaultScopeLines(), [LAST], ['', ''], [], null]) expect(scopeRowsForClient(l)).toEqual([]);
  });
});

it('the printed note keeps its line breaks', () => {
  expect(css).toMatch(/\.qdoc-section-note \{[^}]*white-space: pre-wrap/);
  expect(css).toMatch(/\.qdoc-note p \{[^}]*white-space: pre-line/);
  expect(css).toMatch(/\.qdoc-scope li\.qdoc-scope-gap \{ height: 1lh; \}/);
});

describe('the quote text', () => {
  const line = { line_type: 'labor', description: 'Labor tech 1', qty: 1, rate: 100, ot: false, day: 1, amount: 100, tax_pct: 0, markup_pct: 0 };
  const sections = ['incurred', 'option'].map((kind) => ({
    id: kind, kind, label: 'Option A', name: null, approved_at: null, locked: false, include_in_summary: true, narrative_reported: null, specs: null, subtotal: 100, lines: [line],
    scope_lines: [FIRST, 'Replace the fan', '', 'Test', '', LAST], note_to_customer: 'One.\n\nTwo.\nThree.\n\n\nFour.\n',
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const totals = computeQuoteTotals({ sections: sections as any, sales_tax_pct: 0, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null } as any);
  const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const text = buildAutoSummary(ctx as any, sections as any, totals);
  const note = 'Note to customer:\nOne.\n\nTwo.\nThree.\n\n\nFour.\n\n  ';

  it('keeps the gaps, and a gap takes no number', () => {
    const steps = `Required is to:\n 1. ${FIRST}\n 2. Replace the fan\n\n 3. Test\n 4. ${LAST}\n\n${note}`;
    expect(text.split(steps)).toHaveLength(3);
  });
  it('Copy without numbers drops the numbers after a gap too', () => {
    const steps = `Required is to:\n${FIRST}\nReplace the fan\n\nTest\n${LAST}\n\n${note}`;
    expect(summaryWithoutNumbers(text).split(steps)).toHaveLength(3);
  });
  it('a numbered line that is not the next step is left alone', () => {
    const t = 'Required is to:\n 1. A\n\n  2. Pump kit   $5.00';
    expect(summaryWithoutNumbers(t)).toBe('Required is to:\nA\n\n  2. Pump kit   $5.00');
  });
});
