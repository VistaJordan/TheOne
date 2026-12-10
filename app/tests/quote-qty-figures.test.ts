import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { numericInputValue } from '@theone/shared';

// Elise, 2026-12-07: the quote's QTY took special characters. QTY and the unit
// price now keep only digits and one point as they are typed (decimals allowed:
// 1.5 labor hours).
describe('quote line QTY and unit price take figures only', () => {
  it('drops letters and symbols, keeps one decimal point', () => {
    expect(numericInputValue('1.5')).toBe('1.5');
    expect(numericInputValue('2#@!a')).toBe('2');
    expect(numericInputValue('1.2.3')).toBe('1.23');
    expect(numericInputValue('1.2345')).toBe('1.23');
    expect(numericInputValue('-3')).toBe('3');
    expect(numericInputValue('$12.345', { money: true })).toBe('12.34');
  });

  it('the line table filters both boxes', () => {
    const src = readFileSync('apps/web/src/components/quote/LineItemsTable.tsx', 'utf8');
    expect(src).toContain('qty: numericInputValue(e.target.value)');
    expect(src).toContain('rate: numericInputValue(e.target.value, { money: true })');
  });
});
