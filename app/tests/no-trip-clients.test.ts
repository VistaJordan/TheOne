// Elise, 2026-12-27 · a client whose trip is $0 in Prices (Sun Holdings, RMH)
// is never charged for a trip. A blank trip is still typed by hand.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardChargesNoTrip, isTripChargeLine, quoteNoTripText } from '../packages/shared/src/quoteDefaults';
import { applyTemplate, blankLine, fromQuote, resetDraft, resetSectionItems, tripLine, withoutTrips, type DraftLine, type DraftQuote } from '../apps/web/src/lib/quoteDraft';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const line = (line_type: DraftLine['line_type'], description: string, rate: string): DraftLine => ({ ...blankLine(), line_type, description, rate });
const quote = (trip_rate: number | null) =>
  fromQuote({ sections: [], current_round: 1, totals: {}, summary: { pinned: null }, labor_rate: { trip_rate } } as unknown as Parameters<typeof fromQuote>[0]);

describe('$0 is a price, blank is not', () => {
  it('only a $0 trip means never charged', () => {
    expect(cardChargesNoTrip({ trip_rate: 0 })).toBe(true);
    expect(cardChargesNoTrip({ trip_rate: null })).toBe(false);
    expect(cardChargesNoTrip({ trip_rate: 75 })).toBe(false);
    expect(cardChargesNoTrip(null)).toBe(false);
  });
  it('a trip charge under any type, not a part that starts with the word', () => {
    expect(isTripChargeLine({ line_type: 'trip', description: 'Second visit' })).toBe(true);
    expect(isTripChargeLine({ line_type: 'fee', description: ' Trip charge ' })).toBe(true);
    expect(isTripChargeLine({ line_type: 'service', description: 'Trip' })).toBe(true);
    expect(isTripChargeLine({ line_type: 'material', description: 'Trip breaker' })).toBe(false);
    expect(isTripChargeLine({ line_type: 'labor', description: 'Trip' })).toBe(false);
  });
  it('names the client', () => expect(quoteNoTripText('RMH')).toMatch(/^RMH is never charged for a trip/));
});

describe('the builder', () => {
  it('opens and resets with no Trip line; other clients keep theirs', () => {
    for (const [rate, n] of [[0, 0], [75, 1], [null, 1]] as const) {
      const d = quote(rate);
      expect(d.sections[0].lines).toHaveLength(n);
      expect(resetDraft(d, rate).sections[0].lines).toHaveLength(n);
      expect(resetSectionItems(d.sections[0], rate).lines).toHaveLength(n);
    }
  });
  it('takes off the empty trip only, never a typed price', () => {
    const labor = line('labor', 'Labor tech 1', '89.00');
    const typed = line('trip', 'Trip', '75.00');
    expect(withoutTrips([tripLine(0), typed, labor], true)).toEqual([typed, labor]);
    expect(withoutTrips([typed, labor])).toEqual([labor]);
    const same = [labor];
    expect(withoutTrips(same)).toBe(same);
  });
  it('a template leaves its trip behind', () => {
    const l = (line_type: string, description: string, rate: number) => ({ line_type, description, qty: 1, rate, day: 1, ot: false, uom: null, tax_pct: 0 });
    const body = { sections: [{ kind: 'incurred', name: 'x', narrative_reported: null, scope_lines: [], include_in_summary: true, lines: [l('trip', 'Trip', 75), l('labor', 'Labor tech 1', 89)] }] } as unknown as Parameters<typeof applyTemplate>[1];
    const d: DraftQuote = quote(0);
    expect(applyTemplate(d, body, 0).sections[0].lines.map((x) => x.line_type)).toEqual(['labor']);
    expect(applyTemplate(d, body, 75).sections[0].lines.map((x) => x.line_type)).toEqual(['trip', 'labor']);
  });
});

describe('the API', () => {
  const svc = read('apps/api/src/services/quotes.ts');
  it('creates no Trip line, refuses one on save, and again on Submit, Mark as correct and Send', () => {
    expect(svc).toContain("cardChargesNoTrip(card) ? [] : sections.rows.filter((r) => r.kind === 'incurred')");
    expect(svc).toContain('if (input.sections) await assertNoTripAdded(taskId, cur.id, input.sections);');
    expect(svc.match(/await assertNoTripCharged\(taskId, cur\.status\);/g)).toHaveLength(3);
  });
});
