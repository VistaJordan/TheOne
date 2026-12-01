// The quote's Total Cost on the Money rail takes a typed figure as well as
// TBD (Elise, 2026-12-01).
import { describe, expect, it } from 'vitest';
import { draftTotalCost, toUpdateInput, type DraftQuote } from '../apps/web/src/lib/quoteDraft';

const base = (over: Partial<DraftQuote>): DraftQuote => ({
  sections: [],
  current_round: 1,
  sales_tax_pct: '0',
  total_rule: 'incurred_plus_option',
  bill_to: '',
  is_cost_tbd: false,
  summary_pinned: null,
  document_type: 'quote',
  ship_to: '',
  ...over,
});

describe('Total Cost typed in the quote builder', () => {
  it('reads money, blank as no cost, and leaves a bad value unsent', () => {
    expect(draftTotalCost(base({ total_cost: '$1,250.50' }))).toBe(1250.5);
    expect(draftTotalCost(base({ total_cost: '0' }))).toBe(0);
    expect(draftTotalCost(base({ total_cost: '' }))).toBeNull();
    expect(draftTotalCost(base({ total_cost: 'abc' }))).toBeUndefined();
    expect(draftTotalCost(base({}))).toBeUndefined();
  });

  it('is saved with the quote, but not while TBD', () => {
    expect(toUpdateInput(base({ total_cost: '800' })).total_cost).toBe(800);
    expect(toUpdateInput(base({ total_cost: '' })).total_cost).toBeNull();
    expect('total_cost' in toUpdateInput(base({ total_cost: '800', is_cost_tbd: true }))).toBe(false);
    expect('total_cost' in toUpdateInput(base({ total_cost: 'x' }))).toBe(false);
  });
});
