// Elise, 2026-12-27 · Due Today: a job waiting for parts, advice or approval is
// not an escalation; finished and cancelled jobs are on none of the lists.
import { describe, expect, it } from 'vitest';
import type { WoFilterRule } from '@theone/shared';
import { dueTodayFilters, type DueSection } from '../apps/web/src/lib/dueToday';

const DAY = '2026-12-27';
type Row = { status: string; status_group: string; [k: string]: string };

/** The filter set as the API reads it: AND binds tighter than OR. */
function shows(row: Row, section: DueSection, extra: WoFilterRule[] = []): boolean {
  const groups: WoFilterRule[][] = [];
  for (const r of dueTodayFilters(section, DAY, true, ['Open', 'Waiting for Quote'], extra).rules) {
    if (r.join === 'and') groups[groups.length - 1].push(r);
    else groups.push([r]);
  }
  const test = (r: WoFilterRule) => {
    const v = row[r.field];
    const list = r.value as string[];
    switch (r.op) {
      case 'eq': return v === r.value;
      case 'neq': return v !== r.value;
      case 'lte': return v !== undefined && v <= (r.value as string);
      case 'in': return list.includes(v);
      case 'not_in': return !list.includes(v);
      default: throw new Error(`op ${r.op}`);
    }
  };
  return groups.some((g) => g.every(test));
}
const row = (status: string, status_group: string, dates: Record<string, string>): Row => ({ status, status_group, ...dates });
const late = { 'fields.Due Date': '2026-12-20' };

describe('Due Today', () => {
  it('waiting for parts, advice or approval is not an escalation, nor in All', () => {
    for (const s of ['Waiting for Parts', 'Waiting for Advice', 'Waiting for Approval', 'Job Sched', 'On Site (Job)']) {
      expect(shows(row(s, 'pending', late), 'escalations'), s).toBe(false);
      expect(shows(row(s, 'pending', late), 'all'), s).toBe(false);
    }
  });
  it('they still show on the day the parts arrive or a visit is scheduled', () => {
    const parts = row('Waiting for Parts', 'pending', { 'fields.Parts Arrival Date': DAY });
    const visit = row('Waiting for Approval', 'pending', { 'fields.Scheduled Date': DAY });
    expect(shows(parts, 'parts') && shows(parts, 'all')).toBe(true);
    expect(shows(visit, 'scheduled') && shows(visit, 'all')).toBe(true);
  });
  it('late work that is still ours stays', () => {
    for (const [s, g] of [['Open', 'open'], ['Return Trip Needed', 'active'], ['Approved', 'active'], ['Quote Ready', 'pending']]) {
      expect(shows(row(s, g, late), 'escalations'), s).toBe(true);
    }
  });
  it('finished and cancelled jobs are on no list, whatever their dates', () => {
    const dates = { ...late, 'fields.Scheduled Date': DAY, 'fields.Parts Arrival Date': DAY, 'fields.Quote Due Date': DAY };
    for (const [s, g] of [['Done', 'done'], ['Ready to Invoice', 'done'], ['Invoiced', 'done'], ['Invoiced Not Paid', 'active'], ['Cancelled / Postponed', 'closed']]) {
      for (const sec of ['all', 'escalations', 'scheduled', 'quote', 'parts'] as DueSection[]) expect(shows(row(s, g, dates), sec), `${s} ${sec}`).toBe(false);
    }
  });
  it('the quick filters still narrow every section', () => {
    const r = row('Open', 'open', { ...late, client: 'WKS' });
    expect(shows(r, 'all', [{ field: 'client', op: 'eq', value: 'WKS' }])).toBe(true);
    expect(shows(r, 'all', [{ field: 'client', op: 'eq', value: '7-11' }])).toBe(false);
  });
});
