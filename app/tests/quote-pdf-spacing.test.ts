// Elise, 2026-12-31 (asked through Komobi): the client's PDF keeps the empty
// lines left between "Required is to" steps and between a note's paragraphs.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUOTE_SCOPE_FIRST_LINE as FIRST, QUOTE_SCOPE_LAST_LINE as LAST, defaultScopeLines, scopeRowsForPdf } from '@theone/shared';

const css = readFileSync(new URL('../apps/web/src/styles/quote.css', import.meta.url), 'utf8');

describe('scopeRowsForPdf', () => {
  it('keeps the empty lines between steps', () => {
    expect(scopeRowsForPdf([FIRST, 'Replace the fan', '', 'Test', '  ', '', 'Report', LAST])).toEqual([
      FIRST, 'Replace the fan', '', 'Test', '', '', 'Report', LAST,
    ]);
  });
  it('drops the opening blanks nobody filled in, above the closing line', () => {
    expect(scopeRowsForPdf([FIRST, 'Replace the fan', '', '', LAST])).toEqual([FIRST, 'Replace the fan', LAST]);
  });
  it('drops blanks at either end, and prints nothing for an untouched list', () => {
    expect(scopeRowsForPdf(['', 'A', '', 'B', '', ''])).toEqual(['A', '', 'B']);
    for (const l of [defaultScopeLines(), [LAST], ['', ''], [], null]) expect(scopeRowsForPdf(l)).toEqual([]);
  });
});

it('the printed note keeps its line breaks', () => {
  expect(css).toMatch(/\.qdoc-section-note \{[^}]*white-space: pre-wrap/);
  expect(css).toMatch(/\.qdoc-note p \{[^}]*white-space: pre-line/);
  expect(css).toMatch(/\.qdoc-scope li\.qdoc-scope-gap \{ height: 1lh; \}/);
});
