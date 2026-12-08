// Elise, 2026-12-08: every dashboard card leaves cancelled work orders out
// until the person unticks "Hide cancelled"; their view remembers it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CANCELLED_STATUS_FALLBACK, EMPTY_DASHBOARD_VIEW, normalizeDashboardView, pageFiltersToSet } from '@theone/shared';

describe('Hide cancelled on the dashboards', () => {
  it('is on for everyone until they untick it', () => {
    expect(EMPTY_DASHBOARD_VIEW.show_cancelled).toBe(false);
    expect(normalizeDashboardView({}).show_cancelled).toBe(false);
    expect(normalizeDashboardView({ show_cancelled: 'yes' }).show_cancelled).toBe(false);
    expect(normalizeDashboardView({ show_cancelled: true }).show_cancelled).toBe(true);
  });

  it('adds one "status not in" rule beside the filter bar', () => {
    expect(pageFiltersToSet([], CANCELLED_STATUS_FALLBACK)).toEqual({
      match: 'all',
      rules: [{ field: 'status', op: 'not_in', value: ['Cancelled / Postponed', 'Cancelled'] }],
    });
    expect(pageFiltersToSet([{ field: 'client', value: ' 7-11 ' }], ['Cancelled'])?.rules).toEqual([
      { field: 'client', op: 'eq', value: '7-11' },
      { field: 'status', op: 'not_in', value: ['Cancelled'] },
    ]);
    expect(pageFiltersToSet([])).toBeNull();
  });

  it('the board draws the tick and asks with it', () => {
    const src = readFileSync(new URL('../apps/web/src/components/dash/DashboardBoard.tsx', import.meta.url), 'utf8');
    expect(src).toContain('<span>Hide cancelled</span>');
    expect(src).toContain('pageFiltersToSet(filters, view.show_cancelled ? [] : cancelled)');
    expect(src).toContain('.filter(isCancelStatusName)');
  });
});
