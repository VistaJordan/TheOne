// Elise, 2026-12-20: on the printed quote (and its PDF) the "Required is to"
// lines of Incurred and every option are one per line, with no numbers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('printed scope lines are not numbered', () => {
  it('drops the list numbers and their indent', () => {
    const css = read('apps/web/src/styles/quote.css');
    const rule = css.match(/\n\.qdoc-scope \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/list-style:\s*none/);
    expect(rule).toMatch(/padding-left:\s*0/);
  });
  it('puts a dash in front of each line', () => {
    const css = read('apps/web/src/styles/quote.css');
    expect(css).toMatch(/\.qdoc-scope li::before \{ content: '-';/);
  });
  it('leaves a clear gap between the paragraphs of a section', () => {
    const css = read('apps/web/src/styles/quote.css');
    expect(css).toMatch(/\n\.qdoc-narr \{ margin: 0 0 16px;/);
  });
  it('still draws one list item per line', () => {
    const page = read('apps/web/src/pages/QuotePrintPage.tsx');
    expect(page).toMatch(/className="qdoc-scope">\s*\{scopeRowsForClient\(section\.scope_lines\)\.map\(\(s, i\) =>\s*s === '' \? <li [^>]*qdoc-scope-gap[^>]*\/> : <li key=\{i\}>\{s\}<\/li>/);
  });
});
