/* The Dashboard for everyone (Elise, 2026-12-04): the Main Dashboard, each
 * person's own view of it, stacked columns, and dates that move. */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  EMPTY_DASHBOARD_VIEW,
  MAIN_DASHBOARD,
  PREBUILT_DASHBOARDS,
  RELATIVE_DATE_RE,
  WIDGET_KINDS,
  applyDashboardView,
  foldStack,
  moveCard,
  normalizeDashboardView,
  stackSlots,
  widgetNamedFields,
  type DashboardWidget,
} from '@theone/shared';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const card = (id: string): DashboardWidget => ({ id, dashboard_id: 'd', kind: 'number', label: id, config: { metric: 'count' }, width: 'quarter', position: 0 });
const SHARED = ['a', 'b', 'c'].map(card);

describe('my view', () => {
  it('hides, changes, adds and orders without touching the shared cards', () => {
    const mine = { kind: 'bar' as const, label: 'Mine', config: { metric: 'count' as const, group_field: 'client' }, width: 'half' as const };
    const out = applyDashboardView('d', SHARED, {
      ...EMPTY_DASHBOARD_VIEW, hidden: ['a'], changed: { b: mine }, added: [{ id: 'mine-1', ...mine, label: 'New' }], order: ['mine-1', 'c'],
    });
    expect(out.map((w) => [w.id, w.label])).toEqual([['mine-1', 'New'], ['c', 'c'], ['b', 'Mine']]);
    expect(SHARED.map((w) => w.label)).toEqual(['a', 'b', 'c']);
  });

  it('shows a card the team adds later', () => {
    expect(applyDashboardView('d', [...SHARED, card('new')], { ...EMPTY_DASHBOARD_VIEW, order: ['c', 'a', 'b'] }).map((w) => w.id)).toEqual(['c', 'a', 'b', 'new']);
  });

  it('drops the parts of a stored view that do not fit', () => {
    const v = normalizeDashboardView(
      { hidden: ['a', 3], added: [{ id: 'mine-1', kind: 'nope', label: 'x', config: {} }, { id: 'a', kind: 'bar', label: 'x', config: {} }], changed: { b: { kind: 'bar', label: 'B', config: { bad: 1 } } }, period: { preset: 'decade' } },
      (c) => !(c as { bad?: number }).bad,
    );
    expect(v).toEqual({ ...EMPTY_DASHBOARD_VIEW, hidden: ['a'] });
    expect(normalizeDashboardView(null)).toEqual(EMPTY_DASHBOARD_VIEW);
  });

  it('moves a card to where another stands', () => {
    expect(moveCard(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(moveCard(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
  });
});

describe('stacked columns', () => {
  it('keeps the newest days, left to right, and every column adds up', () => {
    const rows = ['2026-12-01', '2026-12-02', '2026-12-03'].flatMap((x) => Array.from({ length: 10 }, (_, i) => ({ x, s: `c${i}`, n: 10 - i })));
    const out = foldStack(rows, { limit: 2, overTime: true });
    expect(out.columns.map((c) => c.value)).toEqual(['2026-12-02', '2026-12-03']);
    expect(out.series).toHaveLength(8);
    for (const c of out.columns) expect(c.parts.reduce((a, b) => a + b, 0)).toBe(c.n);
    expect(out.other).toBe(55);
  });

  it('gives a value the same colour on every card, and no two parts one colour', () => {
    const cards = [['x', 'y', null], ['y', 'z', 'x']];
    const [one, two] = cards.map((c) => stackSlots(c, cards));
    expect(one[0]).toBe(two[2]);
    expect(one[1]).toBe(two[0]);
    expect(one[2]).toBe(-1);
    expect(new Set(two).size).toBe(3);
  });

  it('a card split by a field the viewer may not see answers nothing', () => {
    expect(widgetNamedFields({ stack_field: 'fields.34. Cost' })).toContain('fields.34. Cost');
  });
});

describe('the Main Dashboard', () => {
  it('is shipped first, and its dates move with the calendar', () => {
    expect(PREBUILT_DASHBOARDS[0]).toBe(MAIN_DASHBOARD);
    for (const w of MAIN_DASHBOARD.widgets) {
      for (const r of w.config.filters?.rules ?? []) {
        if (/date/i.test(r.field)) expect(String(r.value), w.label).toMatch(RELATIVE_DATE_RE);
      }
    }
  });

  it('0206 opens it to every role, names every shipped board, and allows every card kind', () => {
    const sql = read('packages/db/migrations/0206_main_dashboard.sql');
    for (const d of PREBUILT_DASHBOARDS) expect(sql, d.key).toContain(`'${d.key}'`);
    // The card kinds' CHECK was last rewritten by 0230 (matrix, combo).
    const kinds = read('packages/db/migrations/0230_dashboard_email.sql');
    for (const k of WIDGET_KINDS) expect(kinds, k).toContain(`'${k}'`);
    expect(sql).toContain("b.key = 'dashboard/boards/main' OR (r.code = 'admin' AND b.shipped)");
  });

  it('building needs the section, sharing needs the create grant', () => {
    const s = read('apps/api/src/services/dashboards.ts');
    const share = s.slice(s.indexOf('async function applySharing('), s.indexOf('export async function shareOptions('));
    expect(share).toContain('requireDashboardCreate(viewer);');
    expect(s.match(/requireDashboardCreate\(viewer\);/g)).toHaveLength(2);
  });
});

describe('a saved filter the person is not offered', () => {
  it('is left out, so the cards do not all read 0', async () => {
    const { offeredPageFilters } = await import('@theone/shared');
    const options: Record<string, { value: string }[]> = { billing_entity: [{ value: 'SFM' }], trade: [{ value: 'HVAC' }] };
    const saved = [
      { field: 'billing_entity', value: 'BKR' },
      { field: 'trade', value: 'HVAC' },
      { field: 'fields.Store', value: '12' },
    ];
    expect(offeredPageFilters(saved, (k) => options[k]).map((f) => f.field)).toEqual(['trade', 'fields.Store']);
  });
});
