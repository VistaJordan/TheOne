// Elise, 2026-12-30: the flag emptied in ClickUp puts an Ops Completed work
// order on hold, back in Done. Another colour changes nothing. No database.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clickUpFlagRemoved, clickUpFlagRemovedNote } from '../packages/shared/src';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const at = Date.parse('2026-12-30T15:00:00Z');
const flag = (before: unknown, after: unknown, more: object = {}) => ({
  field: 'priority', before, after, date: String(at), user: { id: 7, username: 'Pat Doe' }, ...more,
});
const low = { id: '4', priority: 'low' };
const urgent = { id: '1', priority: 'urgent' };

describe('which ClickUp changes count', () => {
  it('a flag taken off, whatever its color was', () => {
    expect(clickUpFlagRemoved([flag(low, null)])).toEqual({ by: 'Pat Doe', at: new Date(at), wasGrey: true });
    expect(clickUpFlagRemoved([flag(urgent, null)])?.wasGrey).toBe(false);
    expect(clickUpFlagRemoved([flag('low', 'none')])).not.toBeNull();
  });
  it('not another color, not empty to empty, not another field', () => {
    for (const to of ['urgent', 'high', 'normal']) expect(clickUpFlagRemoved([flag(low, { priority: to })])).toBeNull();
    expect(clickUpFlagRemoved([flag(null, null)])).toBeNull();
    expect(clickUpFlagRemoved([flag(null, low)])).toBeNull();
    expect(clickUpFlagRemoved([{ ...flag(low, null), field: 'status' }])).toBeNull();
    expect(clickUpFlagRemoved(undefined)).toBeNull();
  });
  it('the last flag change of the delivery decides', () => {
    expect(clickUpFlagRemoved([flag(low, null), flag(null, urgent)])).toBeNull();
  });
  it('not one an integration or a ClickUp automation made (OBI clears flags too)', () => {
    expect(clickUpFlagRemoved([flag(low, null, { source: 'api' })])).toBeNull();
    expect(clickUpFlagRemoved([flag(low, null, { data: { via: 'automation' } })])).toBeNull();
    expect(clickUpFlagRemoved([flag(low, null, { user: { id: -1 } })])).toBeNull();
  });
  it('the note says who and when', () => {
    expect(clickUpFlagRemovedNote({ by: 'Pat Doe', at: new Date(at), wasGrey: true })).toBe('Grey flag removed in ClickUp by Pat Doe on Dec 30, 2026');
    expect(clickUpFlagRemovedNote({ by: null, at: new Date(at), wasGrey: false })).toBe('Flag removed in ClickUp on Dec 30, 2026');
  });
});

describe('what OBI does with it', () => {
  const src = read('apps/api/src/services/clickupFlag.ts');
  it('only in Ops Completed, only if still empty, under the row lock, and never writes to ClickUp', () => {
    expect(src).toContain('isOpsCompletedStatus(row.status_name)');
    expect(src).toContain('(await flagNow()) !== null');
    expect(src).toContain('FOR NO KEY UPDATE OF t');
    expect(src).toContain('removed.at.getTime() < row.entered_at.getTime()');
    expect(src).not.toContain('clickupApi');
  });
  it('is asked for on every task change, after the statuses', () => {
    const h = read('apps/api/src/services/clickupInbound.ts');
    expect(h.indexOf('clickUpFlagRemoved(items)')).toBeGreaterThan(h.indexOf('takeReopenedTask(cuTaskId'));
  });
});
