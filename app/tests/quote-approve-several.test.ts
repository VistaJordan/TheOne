// The client may approve several options of a quote at once (Elise,
// 2026-12-16): their work all moves into Incurred, and the total is the
// incurred work plus every approved option, taxed once.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { joinOptionLabels, mergePickedOptions } from '../packages/shared/src/quoteFold';
import { computeQuoteTotals } from '../apps/api/src/services/quotes';
import { computeQuoteTotals as webTotals } from '../apps/web/src/lib/quoteTotals';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const L = (rate: number) => ({ key: `l${rate}`, line_type: 'labor', description: 'x', qty: 1, rate, ot: false, day: 1, tax_pct: 0, markup_pct: 0 });
const S = (id: string, kind: string, rate: number) => ({
  id, key: id, kind, label: id, name: '', include_in_summary: true, round: 1, approved: false, scope_lines: [], lines: [L(rate)],
});
const sections = [S('inc', 'incurred', 100.05), S('a', 'option', 200.05), S('b', 'option', 300.05), S('c', 'option', 999)];
const both = (s: { id: string }) => s.id === 'a' || s.id === 'b';
const base = { sales_tax_pct: 8.25, total_rule: 'incurred_plus_option', approved_section_id: 'a', nte: null, total_cost: null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const api = (secs: unknown) => computeQuoteTotals({ ...base, sections: secs } as any);

describe('several options priced together', () => {
  it('adds the incurred work once and taxes the whole once', () => {
    const t = api(mergePickedOptions(sections, both));
    const want = Math.round(600.15 * 1.0825 * 100) / 100;
    expect(t.option_totals.find((o) => o.section_id === 'a')?.grand_total).toBe(want);
  });
  it('equals the quote once both are folded into Incurred', () => {
    const merged = api(mergePickedOptions(sections, both));
    const folded = api([{ ...sections[0], lines: [L(100.05), L(200.05), L(300.05)] }]);
    expect(merged.grand_total).toBe(folded.grand_total);
  });
  it('the builder shows the same figure', () => {
    const merged = mergePickedOptions(
      sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, qty: '1', rate: String(l.rate), tax_pct: '', day: '1' })) })),
      both,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = webTotals({ sections: merged, sales_tax_pct: '8.25', total_rule: 'incurred_plus_option', current_round: 1 } as any);
    expect(t.options.find((o) => o.key === 'a')?.grandTotal).toBe(api(mergePickedOptions(sections, both)).grand_total);
  });
  it('leaves the quote alone with one option picked', () => {
    expect(mergePickedOptions(sections, (s) => s.id === 'b')).toEqual(sections);
  });
  it('names the options in one sentence', () => {
    expect(joinOptionLabels(['Option A'])).toBe('Option A');
    expect(joinOptionLabels(['Option A', 'Option B'])).toBe('Option A and Option B');
    expect(joinOptionLabels(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('recording it', () => {
  const q = src('apps/api/src/services/quotes.ts');
  const f = q.slice(q.indexOf('export async function clientApproveQuote('), q.indexOf('async function setNteFromApproval('));
  it('approves and folds every picked option, and removes only the others', () => {
    expect(f).toContain('for (const option of picked) await foldOptionIntoIncurred(');
    expect(f).toContain('WHERE id = ANY($2::uuid[])');
    expect(f).toContain('id <> ALL($3::uuid[])');
    expect(f).toContain('picked.length !== asked.size');
    expect(f).toContain('await setNteFromApproval(taskId, amount, actor)');
  });
  it('still takes a single section_id', () => {
    expect(src('apps/api/src/routes/quotes.ts')).toContain('section_id: z.string().uuid().optional(),');
    expect(f).toContain('input.section_id ? [input.section_id] : []');
  });
  it('is ticked in the builder and in the move to Approved', () => {
    expect(src('apps/web/src/pages/QuoteBuilderPage.tsx')).toContain('section_ids: ids,');
    expect(src('apps/web/src/components/ApprovedMoveDialog.tsx')).toContain('section_ids: picked');
  });
});
