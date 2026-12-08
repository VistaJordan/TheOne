// 2026-12-08 (Elise) · Mark as correct ticks the work order's Quote Check box,
// sending the quote back unticks it; the ClickUp sync carries both to
// ClickUp's Quote Check. Source pins; the
// suite opens no database.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const quotes = src('apps/api/src/services/quotes.ts');
const clickup = src('apps/api/src/services/clickup.ts');
const seed = src('packages/db/src/seed.ts');

function fn(file: string, signature: string): string {
  const start = file.indexOf(signature);
  expect(start, `${signature} exists`).toBeGreaterThan(-1);
  const next = file.indexOf('\nexport ', start + signature.length);
  return file.slice(start, next === -1 ? undefined : next);
}

describe('Mark as correct ticks Quote Check', () => {
  it('approveQuote ticks it on every correction path, after the transition', () => {
    const body = fn(quotes, 'export async function approveQuote(');
    const tick = body.indexOf('await setQuoteCheck(taskId, true, actor)');
    expect(tick).toBeGreaterThan(body.indexOf("'quote_approved'"));
    expect(tick).toBeLessThan(body.indexOf("if (path !== 'unte') return quote"));
  });

  it('writes the field as the manager, through the field path, and never throws', () => {
    expect(quotes).toContain("export const QUOTE_CHECK_FIELD_KEY = 'Quote Check'");
    const body = quotes.slice(quotes.indexOf('async function setQuoteCheck('));
    const own = body.slice(0, body.indexOf('\n}\n'));
    expect(own).toContain('updateWorkOrderFields(taskId, { [`fields.${QUOTE_CHECK_FIELD_KEY}`]: value }, actor.id)');
    expect(own).toContain('catch (err)');
  });

  it('sending the quote back to the dispatcher unticks it, after the transition', () => {
    const body = fn(quotes, 'export async function rejectQuote(');
    const untick = body.indexOf('await setQuoteCheck(taskId, false, actor)');
    expect(untick).toBeGreaterThan(body.indexOf("'quote_rejected'"));
    expect(untick).toBeLessThan(body.indexOf('withStatusMove('));
  });

  it('the field exists as a checkbox and the ClickUp sync does not hold it back', () => {
    expect(seed).toMatch(/key: 'Quote Check',\s+label: 'Quote Check',\s+type: 'checkbox'/);
    const notSent = clickup.match(/const NOT_SENT_AUTO = new Set\(\[([^\]]*)\]\)/)?.[1] ?? '';
    expect(notSent).not.toContain('Quote Check');
  });
});
