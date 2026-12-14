// Proposed work becomes incurred work (Elise, 2026-12-09): a quote under the
// NTE marked as correct, or one the client approved, has the option being done
// moved into Incurred; Add proposed work opens the next option until the work
// order reaches Ops Completed.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADD_PROPOSED_WORK_LABEL,
  allowedWoActions,
  joinSectionText,
  mergeScopeLines,
  optionHasContent,
  QUOTE_SCOPE_FIRST_LINE,
  QUOTE_SCOPE_LAST_LINE,
} from '@theone/shared';

const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('what counts as proposed work', () => {
  it('lines or a scope line with text; blanks are nothing', () => {
    expect(optionHasContent({ lines: [{}], scope_lines: [] })).toBe(true);
    expect(optionHasContent({ lines: [], scope_lines: ['', '  ', 'Replace the compressor'] })).toBe(true);
    expect(optionHasContent({ lines: [], scope_lines: ['', ' '] })).toBe(false);
    expect(optionHasContent({})).toBe(false);
  });
});

describe('scope lines join Incurred', () => {
  it('go before the closing line, without repeats or blanks', () => {
    const incurred = [QUOTE_SCOPE_FIRST_LINE, 'Diagnose the unit', '', QUOTE_SCOPE_LAST_LINE];
    const option = [QUOTE_SCOPE_FIRST_LINE, 'Replace the compressor', '', ' clean the working area ', 'diagnose  the unit'];
    expect(mergeScopeLines(incurred, option)).toEqual([
      QUOTE_SCOPE_FIRST_LINE,
      'Diagnose the unit',
      '',
      'Replace the compressor',
      QUOTE_SCOPE_LAST_LINE,
    ]);
  });
  it('go at the end when Incurred does not close with the default line', () => {
    expect(mergeScopeLines(['Make safe'], ['Replace the part'])).toEqual(['Make safe', 'Replace the part']);
    expect(mergeScopeLines([], ['Replace the part'])).toEqual(['Replace the part']);
  });
  it('change nothing when the option adds nothing', () => {
    expect(mergeScopeLines(['A', ''], ['', 'a'])).toEqual(['A', '']);
  });
});

describe('specs, notes and the technician report join too', () => {
  it('both kept on their own lines; blanks and repeats drop out', () => {
    expect(joinSectionText('Unit A', 'Unit B')).toBe('Unit A\nUnit B');
    expect(joinSectionText(null, ' Unit B ')).toBe('Unit B');
    expect(joinSectionText('Unit A', '')).toBe('Unit A');
    expect(joinSectionText('Same', 'Same')).toBe('Same');
    expect(joinSectionText('', null)).toBeNull();
  });
});

describe('proposed work can be added until Ops Completed', () => {
  it('opens in Done, BFI and Dispatcher Completed; closes from Ops Completed', () => {
    expect(allowedWoActions('Done', 'Done')['quote.new_round'].allowed).toBe(true);
    expect(allowedWoActions('BFI', 'Done')['quote.new_round'].allowed).toBe(true);
    expect(allowedWoActions('Dispatcher Completed', 'Done')['quote.new_round'].allowed).toBe(true);
    expect(allowedWoActions('Waiting for Quote', 'Quote')['quote.new_round'].allowed).toBe(true);
    expect(allowedWoActions('Ops Completed', 'Done')['quote.new_round'].allowed).toBe(false);
    expect(allowedWoActions('Invoiced', 'Invoiced')['quote.new_round'].allowed).toBe(false);
  });
});

describe('the API', () => {
  const q = src('apps/api/src/services/quotes.ts');
  it('Mark as correct under the NTE moves the option, after the activity row kept it', () => {
    const approve = q.slice(q.indexOf('export async function approveQuote('), q.indexOf('async function afterOpsCheck('));
    expect(approve).toContain("path === 'unte' && !bfi ? await optionToFold(taskId, actor, optionIndex) : null");
    expect(approve).toContain('foldOptionIntoIncurred(tx, quoteId, foldId, actor.id, true)');
    expect(q).toContain('if (afterLog) await afterLog(tx, cur.id);');
  });
  it('the client approval moves the approved option', () => {
    const client = q.slice(q.indexOf('export async function clientApproveQuote('), q.indexOf('async function setNteFromApproval('));
    expect(client).toContain('foldOptionIntoIncurred(tx, quoteId, option.id, actor.id, false)');
  });
  it('several options under the NTE ask which one (by its place in the round)', () => {
    expect(q).toContain('throw badRequest(QUOTE_CORRECT_OPTION_REQUIRED_TEXT, {');
    expect(src('apps/api/src/routes/quotes.ts')).toContain('option_index: z.number().int().min(0).max(100).nullish()');
  });
  it('the fold moves the lines, the scope and the texts, then removes the option', () => {
    const fold = q.slice(q.indexOf('async function foldOptionIntoIncurred('), q.indexOf('/**\n * client_approved | client_declined → draft'));
    expect(fold).toContain('SET section_id = $1::uuid');
    expect(fold).toContain('mergeScopeLines(');
    expect(fold).toContain('joinSectionText(i.note_to_customer, o.note_to_customer)');
    expect(fold).toContain('locked = true, deleted_at = now()');
    expect(fold).toContain('no_incurred_charges = false');
  });
  it('Add proposed work opens from a corrected quote under the NTE, not one waiting to be sent', () => {
    const round = q.slice(q.indexOf('export async function startNewRound('));
    expect(round).toContain("['client_approved', 'client_declined', 'approved']");
    expect(round).toContain("correction_path !== 'unte'");
  });
});

describe('ECO-8149738: a new round never loses the work already on the quote', () => {
  const q = src('apps/api/src/services/quotes.ts');
  const round = q.slice(q.indexOf('export async function startNewRound('));
  it('locks every section on the quote before the new option opens', () => {
    expect(round).toContain('UPDATE quote_section SET locked = true WHERE quote_id = $1 AND deleted_at IS NULL');
  });
  it('moves the option of a quote corrected before the fold existed', () => {
    expect(round).toContain('if (legacyFold) await foldOptionIntoIncurred(tx, quoteId, legacyFold, actor.id, true);');
  });
  it('a save that would take the Incurred part away is refused and rolled back', () => {
    const update = q.slice(q.indexOf('export async function updateQuote('), q.indexOf('async function snapshotQuote('));
    expect(update).toContain("This save would remove the Incurred part of the quote");
    expect(update).toContain('if (input.sections !== undefined && hadIncurred)');
  });
});

describe('the builder', () => {
  const b = src('apps/web/src/pages/QuoteBuilderPage.tsx');
  it('draws Add proposed work and the option picker', () => {
    expect(ADD_PROPOSED_WORK_LABEL).toBe('Add proposed work');
    expect(b).toContain("{path === 'unte' && !bfiJob && addProposed('lockTipRound')}");
    expect(b).toContain('Which option is being done?');
    expect(b).toContain('approveMutation.mutate(pickIndex)');
  });
});
