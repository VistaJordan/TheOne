// A rate change request finds its line by what the line is (Elise, 2026-12-01):
// every save of the quote rewrites its lines under new ids, so the id saved
// with the request is gone after the next autosave — the approval used to say
// "A line in the request was removed from the quote" when nothing was removed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findRateChangeLine, type RateChangeCandidate, type RateChangeLine } from '@theone/shared';

const asked: RateChangeLine = {
  line_id: 'old-id',
  line_type: 'labor',
  description: 'Labor tech 1',
  section: 'Proposed',
  current_rate: 89,
  requested_rate: 99,
};
const line = (o: Partial<RateChangeCandidate>): RateChangeCandidate => ({
  id: 'x',
  line_type: 'labor',
  description: 'Labor tech 1',
  rate: 89,
  section_kind: 'option',
  section_round: 1,
  section_position: 1,
  line_position: 0,
  ...o,
});

describe('findRateChangeLine', () => {
  it('takes the saved id when it is still there', () => {
    expect(findRateChangeLine(asked, [line({ id: 'old-id' })])?.id).toBe('old-id');
  });

  it('finds the same line under its new id after a save', () => {
    const found = findRateChangeLine(asked, [line({ id: 'trip', line_type: 'trip', description: 'Trip', section_kind: 'incurred', section_position: 0 }), line({ id: 'new-id' })]);
    expect(found?.id).toBe('new-id');
  });

  it('tells Incurred from the option on a request raised before positions were kept', () => {
    const onFile = [line({ id: 'inc', section_kind: 'incurred', section_position: 0 }), line({ id: 'opt' })];
    expect(findRateChangeLine(asked, onFile)?.id).toBe('opt');
    expect(findRateChangeLine({ ...asked, section: 'Incurred' }, onFile)?.id).toBe('inc');
  });

  it('uses the section and place when the request kept them', () => {
    const onFile = [line({ id: 'a', section_position: 1 }), line({ id: 'b', section_position: 2 })];
    expect(findRateChangeLine({ ...asked, section_round: 1, section_position: 2, line_position: 0 }, onFile)?.id).toBe('b');
  });

  it('answers null when the line is really gone, or two lines cannot be told apart', () => {
    expect(findRateChangeLine(asked, [line({ id: 'y', description: 'Helper' })])).toBeNull();
    expect(findRateChangeLine(asked, [line({ id: 'a', line_position: 0 }), line({ id: 'b', line_position: 1 })])).toBeNull();
  });

  it('the approval and its staleness check both use it', () => {
    const src = readFileSync('apps/api/src/services/quoteRateChange.ts', 'utf8');
    expect(src).toContain('(detail.lines ?? []).some((l) => !findRateChangeLine(l, onFile))');
    expect(src).toContain('const found = findRateChangeLine(asked, onFile);');
  });
});
