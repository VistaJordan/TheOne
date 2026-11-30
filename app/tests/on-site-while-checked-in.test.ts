// Elise, 2026-11-30: a work order sits On Site exactly while a technician is
// checked in. In needs a check-in, out needs a check-out; everyone is asked,
// the automatic moves are not, Cancel is blocked.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHECK_IN_REQUIRED_CODE,
  CHECK_OUT_REQUIRED_CODE,
  describeOnSiteMoveProblem,
  isOnSiteStatusName,
  onSiteMoveProblem,
} from '@theone/shared';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('onSiteMoveProblem', () => {
  it('into On Site needs an open visit of the matching type', () => {
    expect(onSiteMoveProblem('On Site (Job)', [])).toBe('check_in');
    expect(onSiteMoveProblem('On Site (Job)', ['Assessment'])).toBe('check_in');
    expect(onSiteMoveProblem('On Site (Job)', ['Job'])).toBeNull();
    expect(onSiteMoveProblem('On Site (Job)', ['Return trip'])).toBeNull();
    expect(onSiteMoveProblem('On Site (Assessment)', ['Assessment'])).toBeNull();
    expect(onSiteMoveProblem('on site (assessment)', ['Job'])).toBe('check_in');
  });
  it('anywhere else needs no visit still checked in', () => {
    expect(onSiteMoveProblem('Waiting for Parts', ['Job'])).toBe('check_out');
    expect(onSiteMoveProblem('Cancelled / Postponed', ['Assessment'])).toBe('check_out');
    expect(onSiteMoveProblem('Waiting for Parts', [])).toBeNull();
    expect(onSiteMoveProblem('Job Sched', [])).toBeNull();
  });
  it('words both refusals as missing steps', () => {
    expect(describeOnSiteMoveProblem('check_in', 'On Site (Job)')).toContain('Must check in');
    expect(describeOnSiteMoveProblem('check_out', 'Waiting for Parts')).toContain('Must check out');
    expect(describeOnSiteMoveProblem(null, 'Open')).toBeNull();
    expect(isOnSiteStatusName('On Site (Job)')).toBe(true);
    expect(isOnSiteStatusName('Open')).toBe(false);
    expect(CHECK_IN_REQUIRED_CODE).not.toBe(CHECK_OUT_REQUIRED_CODE);
  });
});

describe('where it is asked', () => {
  it('changeStatus asks a person’s move and an approved request, not the automatic moves', () => {
    const src = read('apps/api/src/services/workOrders.ts');
    expect(src).toContain(
      "const personMove = !auto && (source === undefined || (typeof source === 'object' && source.kind === 'approval_task'));",
    );
    expect(src).toContain('if (personMove) await assertOnSiteMove(tx, task_id, newStatusName);');
  });
  it('the check reads only visits still checked in', () => {
    expect(read('apps/api/src/services/statusGates.ts')).toContain(
      'checked_in_at IS NOT NULL AND checked_out_at IS NULL',
    );
  });
  it('bulk edit refuses the whole selection', () => {
    expect(read('apps/api/src/services/woBulk.ts')).toContain('onSiteMoveProblem(target.name');
  });
  it('Cancel is blocked while a technician is checked in', () => {
    const src = read('apps/api/src/services/woRecord.ts');
    expect(src).toContain('throw conflict(describeCheckOutRequired(), { code: CHECK_OUT_REQUIRED_CODE });');
  });
  it('the quote’s own moves leave the status alone while a technician is checked in', () => {
    const src = read('apps/api/src/services/quotes.ts');
    const follow = src.slice(src.indexOf('async function followQuoteEvent'), src.indexOf('async function withStatusMove'));
    expect(follow).toContain('openVisitTypes({ query }, taskId)');
    expect(follow).toContain('reason: QUOTE_MOVE_WHILE_ON_SITE_REASON');
    expect(follow.indexOf('openVisitTypes')).toBeLessThan(follow.indexOf('changeStatus('));
  });
  it('the status menu tags the pick for everyone', () => {
    const menu = read('apps/web/src/components/StatusChangeMenu.tsx');
    expect(menu).toContain("isOnSiteStatusName(s.name) ? 'Needs check-in' : 'Needs check-out'");
    expect(menu).not.toContain("mode === 'request' && !direct && gateHints?.openVisitTypes");
  });
});
