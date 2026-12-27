// Elise, 2026-12-17 (0246): a multi-day option has one optional text box per
// day, printed beside "Day N" in the client text and on the printed quote.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { dayNotesToSave, quoteDayGroups } from '@theone/shared';
import { buildAutoSummary, computeQuoteTotals } from '../apps/api/src/services/quotes';
import { sectionSchema } from '../apps/api/src/routes/quotes';
import { blankLine, blankOption, dayGapMap, moveDayNotes, resetDraft, toUpdateInput, type DraftQuote } from '../apps/web/src/lib/quoteDraft';
import { QuoteDocument } from '../apps/web/src/pages/QuotePrintPage';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const line = (id: string, day: number, type = 'labor') => ({
  id, line_type: type, description: `${type} ${id}`, qty: 1, rate: 100, ot: false, day, day_value: `Day ${day}`, amount: 100, tax: 0, tax_pct: 0, markup_pct: 0, uom: null, position: 0,
});
const section = (kind: string, lines: unknown[], day_notes: string[] = []) => ({
  id: kind, kind, label: kind === 'option' ? 'Option A' : 'Incurred', name: null, narrative_reported: null, scope_lines: [], specs: null, note_to_customer: null,
  day_notes, include_in_summary: true, approved_at: null, locked: false, round: 1, subtotal: lines.length * 100, lines,
});
const draftLine = (day: string) => ({ ...blankLine(), line_type: 'labor' as const, description: 'Labor tech 1', rate: '100', day_value: day });

describe('what a day note is', () => {
  it('is kept per day in use, and never for a one-day job', () => {
    expect(dayNotesToSave(['a', ' ', 'c', 'old'], 3)).toEqual(['a', '', 'c']);
    expect(dayNotesToSave(['a', ''], 2)).toEqual(['a']);
    expect(dayNotesToSave(['a'], 1)).toEqual([]);
  });

  it('follows its day when a removed day closes the gap', () => {
    const map = dayGapMap([draftLine('1'), draftLine('3')]);
    expect(moveDayNotes(['one', 'two', 'three'], map!)).toEqual(['one', 'three']);
    expect(dayGapMap([draftLine('1'), draftLine('2')])).toBeNull();
  });

  it('is sent with an option and accepted by the save', () => {
    const base = resetDraft({ sections: [], current_round: 1, sales_tax_pct: '0', total_rule: 'incurred_plus_option', bill_to: '', ship_to: '', document_type: 'quote' } as unknown as DraftQuote);
    const opt = { ...blankOption(), lines: [draftLine('1'), draftLine('2')], day_notes: ['', 'Parts arrive'] };
    const sent = toUpdateInput({ ...base, sections: [base.sections[0], opt] }).sections[1];
    expect(sent.day_notes).toEqual(['', 'Parts arrive']);
    expect(sectionSchema.parse(sent).day_notes).toEqual(['', 'Parts arrive']);
    expect(sectionSchema.parse({ kind: 'option' }).day_notes).toBeUndefined();
  });
});

describe('where it prints', () => {
  const lines = [line('b', 2), line('a', 1), line('t', 1, 'trip')];
  const sections = [section('incurred', [line('i', 1)]), section('option', lines, ['', 'Parts arrive'])];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const totals = computeQuoteTotals({ sections: sections as any, sales_tax_pct: 0, total_rule: 'incurred_plus_option', approved_section_id: null, nte: null, total_cost: null } as any);

  it('beside the day in the client text; a day with no note reads as before', () => {
    const ctx = { client: null, store: null, city: null, state: null, ext_name: null, trade: null, title: null, note_to_customer: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = buildAutoSummary(ctx as any, sections as any, totals);
    expect(text).toMatch(/^ {2}Day 1$/m);
    expect(text).toMatch(/^ {2}Day 2 — Parts arrive$/m);
  });

  it('beside the day on the printed quote, only for a multi-day option', () => {
    const quote = { sections, totals, current_round: 1, document_type: 'quote', document: { kind: 'proposal', number: 1 }, rev: 1, currency: 'USD', updated_at: '2026-12-17T12:00:00Z', rates: {}, tax_applies: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const html = renderToStaticMarkup(createElement(QuoteDocument as any, { quote, wo: undefined, tpl: null } as any));
    expect(html).toContain('<b>Day 1</b></td>');
    expect(html).toContain('<b>Day 2</b> — Parts arrive');
    expect(html.match(/<b>Day /g)).toHaveLength(2);
    expect(html.indexOf('labor a')).toBeLessThan(html.indexOf('labor b'));
    expect(html.indexOf('labor b')).toBeLessThan(html.indexOf('<b>Other items</b>'));
    expect(html.indexOf('<b>Other items</b>')).toBeLessThan(html.indexOf('trip t'));
    expect(quoteDayGroups([line('a', 1)], ['x'])).toBeNull();
  });

  it('is stored on the section, read back, kept in the history and in templates', () => {
    expect(read('packages/db/migrations/0246_quote_day_notes.sql')).toContain("ADD COLUMN IF NOT EXISTS day_notes jsonb NOT NULL DEFAULT '[]'::jsonb");
    const src = read('apps/api/src/services/quotes.ts');
    expect(src).toContain('JSON.stringify(section.day_notes ?? [])');
    expect(src.match(/day_notes: toStringArray\(s\.day_notes\)/g)).toHaveLength(4);
    expect(read('apps/api/src/routes/quotes.ts')).toContain('day_notes: s.day_notes ?? [],');
  });
});
