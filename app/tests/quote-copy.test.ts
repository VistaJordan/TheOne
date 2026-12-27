/* 2026-12-27 (Elise): the quote text copied with no numbers in front of the
 * "Required is to" steps, one step per line. */
import { describe, expect, it } from 'vitest';
import { summaryWithoutNumbers } from '@theone/shared';

const text = [
  'INCURRED', '', 'Tech reported that 2 valves leak.', '', 'Required is to:',
  ' 1. Full inspection of the working area', ' 2. Replace 3. 5 in pipe', '10. Clean the working area',
  '', 'Note to customer:', '1. This number is theirs', '', '  Trip                          $75.00', '',
  'PROPOSED', '', 'Required is to:', ' 1. Install the pump', '', 'GRAND TOTAL                    $75.00',
].join('\n');

describe('Copy without numbers', () => {
  const out = summaryWithoutNumbers(text);

  it('keeps each step on its own line, in every section, with no number', () => {
    expect(out).toContain('Required is to:\nFull inspection of the working area\nReplace 3. 5 in pipe\nClean the working area\n\nNote');
    expect(out).toContain('Required is to:\nInstall the pump\n\nGRAND');
  });

  it('touches nothing else', () => {
    expect(out).toContain('1. This number is theirs');
    expect(out).toContain('  Trip                          $75.00');
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
  });

  it('joins a step an older pinned text broke over two lines', () => {
    expect(summaryWithoutNumbers('Required is to:\n 1. Full inspection of the working\n    area\n 2. Clean up\n\nSpecs:')).toBe(
      'Required is to:\nFull inspection of the working area\nClean up\n\nSpecs:',
    );
  });
});
