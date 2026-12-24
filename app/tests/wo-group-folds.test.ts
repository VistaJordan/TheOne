/**
 * A grouped Work Orders list shows every group (Elise, 2026-12-24): folded,
 * each with its true count, a status with no work orders at 0; opening one
 * loads its first 50 rows and Show more the next. The open groups are
 * remembered per list and grouping, in this browser.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GROUP_ROWS_MAX, GROUP_ROWS_STEP, statusOnlyFilters, type WoFilterRule } from '@theone/shared';
import { readOpenGroups, writeOpenGroups } from '../apps/web/src/lib/openGroups';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');
const rule = (field: string, value: unknown, join?: 'and' | 'or') =>
  ({ field, op: 'eq', value, ...(join ? { join } : {}) }) as WoFilterRule;

describe('which empty statuses show', () => {
  it('no filter, or one that says nothing of the status, allows every status', () => {
    expect(statusOnlyFilters(null)).toBeNull();
    expect(statusOnlyFilters({ match: 'all', rules: [] })).toBeNull();
    expect(statusOnlyFilters({ match: 'all', rules: [rule('client', 'PH')] })).toBeNull();
  });
  it('keeps the status half of an AND', () => {
    expect(statusOnlyFilters({ match: 'all', rules: [rule('client', 'PH'), rule('status_group', 'active')] })?.rules).toEqual([
      rule('status_group', 'active', 'or'),
    ]);
  });
  it('an alternative without a status allows every status', () => {
    expect(statusOnlyFilters({ match: 'any', rules: [rule('client', 'PH'), rule('status', 'Open')] })).toBeNull();
    expect(
      statusOnlyFilters({ match: 'all', rules: [rule('status', 'Open'), rule('client', 'PH', 'and'), rule('trade', 'HVAC', 'or')] }),
    ).toBeNull();
  });
  it('keeps each alternative of an OR apart', () => {
    expect(statusOnlyFilters({ match: 'any', rules: [rule('status', 'Open'), rule('status', 'Done')] })?.rules.map((r) => r.join)).toEqual(['or', 'or']);
  });
});

describe('the open groups are remembered', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
  };
  const g = globalThis as { localStorage?: Storage; sessionStorage?: Storage };
  const before = { l: g.localStorage, s: g.sessionStorage };
  beforeEach(() => {
    g.localStorage = store();
    g.sessionStorage = store();
  });
  afterEach(() => {
    g.localStorage = before.l;
    g.sessionStorage = before.s;
  });

  it('starts folded; keeps each list its own, the empty group included', () => {
    expect(readOpenGroups('all|status')).toEqual({});
    writeOpenGroups('all|status', { Open: GROUP_ROWS_STEP, '': GROUP_ROWS_STEP });
    expect(readOpenGroups('all|status')).toEqual({ Open: 50, '': 50 });
    expect(readOpenGroups('all|client')).toEqual({});
    expect(readOpenGroups(null)).toEqual({});
  });
  it('how far a group was loaded lasts the visit only', () => {
    writeOpenGroups('all|status', { Open: 150 });
    expect(readOpenGroups('all|status')).toEqual({ Open: 150 });
    g.sessionStorage = store();
    expect(readOpenGroups('all|status')).toEqual({ Open: 50 });
    expect(GROUP_ROWS_MAX).toBeGreaterThan(GROUP_ROWS_STEP);
  });
  it('folding the last one forgets the list', () => {
    writeOpenGroups('all|status', { Open: 50 });
    writeOpenGroups('all|status', {});
    expect(readOpenGroups('all|status')).toEqual({});
  });
});

describe('wiring', () => {
  it('the API reads every open group in one query and adds the empty statuses', () => {
    const svc = read('apps/api/src/services/workOrders.ts');
    expect(svc).toContain('row_number() OVER (PARTITION BY ${g} ORDER BY ${orderSql}) AS n');
    expect(svc).toContain("whole && f.group_by === 'status' ? withEmptyStatuses(f, out) : out");
    const route = read('apps/api/src/routes/workOrders.ts');
    expect(route).toContain('open_groups: q.open_groups ?? null,');
    expect(route).toContain('if (hideGroup) delete item.group_key;');
  });
  it('the page has no pager while grouped, and Select group takes the whole group', () => {
    const page = read('apps/web/src/pages/WorkOrdersPage.tsx');
    expect(page).toContain('const page = groupBy ? { open_groups: openGroups.open } : { limit: pageSize, offset };');
    expect(page).toContain('listMatchingWorkOrderIds({ ...criteria, in_group: { key } })');
    expect(page).toContain("useOpenGroups(groupBy ? `${activeViewId ?? 'all'}|${groupBy}` : null)");
  });
});
