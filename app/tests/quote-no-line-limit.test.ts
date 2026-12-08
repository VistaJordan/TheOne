import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUOTE_TOTAL_MAX, quoteTotalMaxSentence } from '@theone/shared';

const routes = readFileSync('apps/api/src/routes/quotes.ts', 'utf8');
const service = readFileSync('apps/api/src/services/quotes.ts', 'utf8');

describe('quotes: any number of lines, $5M total (Elise, 2026-12-08)', () => {
  it('no cap on sections, lines or scope lines', () => {
    expect(routes).not.toMatch(/scope_lines: z\.array\(z\.string\(\)\.trim\(\)\.max\(1000\)\)\.max\(/);
    expect(routes).not.toMatch(/lines: z\.array\(lineSchema\)\.max\(/);
    expect(routes).not.toMatch(/sections: z\.array\(sectionSchema\)(\.min\(1\))?\.max\(/);
    expect(routes).toMatch(/bodyLimit: QUOTE_BODY_LIMIT/);
  });
  it('the total stops at $5,000,000', () => {
    expect(QUOTE_TOTAL_MAX).toBe(5_000_000);
    expect(quoteTotalMaxSentence(6_000_000)).toContain('$5,000,000');
    expect(service).toMatch(/top > QUOTE_TOTAL_MAX/);
  });
});

describe('multi-day jobs have no last day (Elise, 2026-12-08)', () => {
  it('the server takes any day and the builder offers one past the latest', async () => {
    expect(routes).toMatch(/day: z\.number\(\)\.int\(\)\.min\(1\)\.nullable\(\)/);
    const { dayChoices } = await import('../apps/web/src/lib/quoteDraft');
    const line = (day_value: string) => ({ line_type: 'labor', day_value }) as never;
    const choices = dayChoices([line('1'), line('14'), line('1')], 2);
    expect(choices.length).toBe(15);
    expect(choices[14]).toBe('15');
  });
});
