// Elise, 2026-12-21: on Approvals (and Incoming), a click anywhere on a row
// opens its work order, not only the WO # link; the row's own controls keep
// their clicks.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(__dirname, '../apps/web/src/pages/ApprovalsPage.tsx'), 'utf8').replace(/\r\n/g, '\n');

describe('Approvals rows open the work order', () => {
  it('the row navigates through linkTo(woHref) and reads as clickable', () => {
    expect(src).toContain('const rowLink = linkTo(woHref);');
    expect(src).toContain('onClick={(e) => fromRow(e) && rowLink.onClick(e)}');
    expect(src).toContain("'is-clickable',");
  });
  it('buttons, links, fields, copy chips and pencil panels keep their own clicks', () => {
    const m = src.match(/const ROW_OWN_CLICK =\s*'([^']+)'/);
    expect(m).not.toBeNull();
    for (const sel of ['a', 'button', 'input', 'select', '.cedit-acts', '.cedit-panel']) {
      expect(m![1].split(',').map((s) => s.trim())).toContain(sel);
    }
    expect(src).toContain('e.currentTarget.contains(target)');
  });
});
