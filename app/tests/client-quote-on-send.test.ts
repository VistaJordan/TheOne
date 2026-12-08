// Elise, 2026-12-02: sending a quote to the client writes the client's text
// (the summary) into the Client Quote field, which the ClickUp sync sends on.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(__dirname, '../apps/api/src/services/quotes.ts'), 'utf8');

describe('Client Quote is filled when the quote is sent', () => {
  it('sendQuote writes the summary after the send commits', () => {
    const body = src.slice(src.indexOf('export async function sendQuote'), src.indexOf('export const CLIENT_QUOTE_FIELD_KEY'));
    const write = body.indexOf('await setClientQuoteFromSend(taskId, clientQuoteFieldText(pre.summary.pinned, pre.summary.auto), actor)');
    expect(write).toBeGreaterThan(body.indexOf("'sent_by = $3, sent_at = now(), correction_path = $4'"));
    expect(write).toBeLessThan(body.indexOf("withStatusMove(taskId, sent, 'sent', actor)"));
    expect(body).toContain('const summaryText = pre.summary.pinned ?? pre.summary.auto');
  });

  it('writes the Client Quote field as the sender, through the field path, never throwing', () => {
    expect(src).toContain("export const CLIENT_QUOTE_FIELD_KEY = 'Client Quote'");
    const fn = src.slice(src.indexOf('async function setClientQuoteFromSend'));
    expect(fn).toContain('updateWorkOrderFields(taskId, { [`fields.${CLIENT_QUOTE_FIELD_KEY}`]: value }, actor.id)');
    expect(fn.slice(0, fn.indexOf('\n}\n'))).toContain('catch (err)');
  });

  it('drops the summary header: only the quote goes in the field', async () => {
    const { clientQuoteFieldText } = await import('../apps/api/src/services/quotes');
    const auto = 'FLYNN GROUP #Planet Fitness — POMPTON LAKES, NJ\nRef Flynn-59-047 · Plumbing\nBoth toilets clogged\n\nINCURRED\nTech reported that the drain lines are clogged\n\nRequired is to:\n 1. Full inspection';
    const body = 'INCURRED\nTech reported that the drain lines are clogged\n\nRequired is to:\n 1. Full inspection';
    expect(clientQuoteFieldText(null, auto)).toBe(body);
    // a pinned text with the same header loses it; any other pinned text is kept whole
    expect(clientQuoteFieldText(auto, auto)).toBe(body);
    expect(clientQuoteFieldText('My own text\n\nINCURRED', auto)).toBe('My own text\n\nINCURRED');
    // no header at all (sparse work order): nothing is cut
    const bare = '\nINCURRED\nTrip $75.00\n\nTotal incurred $75.00';
    expect(clientQuoteFieldText(null, bare)).toBe(bare.trim());
  });

  it('entering Ops Completed writes it too, whichever path moved the work order', () => {
    const fn = src.slice(src.indexOf('export async function fillClientQuoteOnOpsCompleted'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body).toContain('isOpsCompletedStatus(');
    expect(body).toContain('if (!quoteCorrected(cur?.status)) return;');
    expect(body).toContain('await setClientQuoteFromSend(event.taskId, clientQuoteFieldText(quote.summary.pinned, quote.summary.auto), actor)');
    const engine = readFileSync(join(__dirname, '../apps/api/src/services/automations.ts'), 'utf8');
    expect(engine).toContain('await fillClientQuoteOnOpsCompleted(event)');
  });

  it('the ClickUp sync does not hold the field back', () => {
    const cu = readFileSync(join(__dirname, '../apps/api/src/services/clickup.ts'), 'utf8');
    expect(cu).not.toMatch(/NOT_SENT_AUTO = new Set\([^)]*Client Quote/);
  });
});
