// Elise, 2026-12-02: sending a quote to the client writes the client's text
// (the summary) into the Client Quote field, which the ClickUp sync sends on.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(__dirname, '../apps/api/src/services/quotes.ts'), 'utf8');

describe('Client Quote is filled when the quote is sent', () => {
  it('sendQuote writes the summary after the send commits', () => {
    const body = src.slice(src.indexOf('export async function sendQuote'), src.indexOf('export const CLIENT_QUOTE_FIELD_KEY'));
    const write = body.indexOf('await setClientQuoteFromSend(taskId, summaryText, actor)');
    expect(write).toBeGreaterThan(body.indexOf("'sent_by = $3, sent_at = now()'"));
    expect(write).toBeLessThan(body.indexOf("return withStatusMove(taskId, sent, 'sent', actor)"));
    expect(body).toContain('const summaryText = pre.summary.pinned ?? pre.summary.auto');
  });

  it('writes the Client Quote field as the sender, through the field path, never throwing', () => {
    expect(src).toContain("export const CLIENT_QUOTE_FIELD_KEY = 'Client Quote'");
    const fn = src.slice(src.indexOf('async function setClientQuoteFromSend'));
    expect(fn).toContain('updateWorkOrderFields(taskId, { [`fields.${CLIENT_QUOTE_FIELD_KEY}`]: value }, actor.id)');
    expect(fn.slice(0, fn.indexOf('\n}\n'))).toContain('catch (err)');
  });

  it('the ClickUp sync does not hold the field back', () => {
    const cu = readFileSync(join(__dirname, '../apps/api/src/services/clickup.ts'), 'utf8');
    expect(cu).not.toMatch(/NOT_SENT_AUTO = new Set\([^)]*Client Quote/);
  });
});
