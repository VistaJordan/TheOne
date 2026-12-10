// The dashboards' Power BI / Excel batch (Elise, 2026-12-10): several values
// per filter, more periods, the period before, chart clicks that filter the
// board, the matrix, bars with a line, percent and ratio measures, card sizes,
// super-admin-only downloads and the dashboard by email.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  WIDGET_KINDS,
  alertTone,
  changeTone,
  changeVsPrevious,
  heatLevel,
  pageFilterValues,
  pageFiltersToSet,
  previousPeriod,
  resolvePeriod,
  selectionFilterSet,
  selectionRules,
  toggleSelection,
  widgetCsv,
  type WidgetResult,
  type WoFilterRule,
} from '@theone/shared';
import { foldMatrix } from '../apps/api/src/services/woMetrics';
import { renderDashboardEmail } from '../apps/api/src/lib/dashboardEmail';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const NOW = new Date('2026-12-10T15:00:00Z');

describe('the filter bar takes several values', () => {
  it('reads a value or a list, and writes is / is any of', () => {
    expect(pageFilterValues({ field: 'client', value: ['PH', ' ', 'Walmart'] })).toEqual(['PH', 'Walmart']);
    expect(pageFilterValues({ field: 'client', value: ' PH ' })).toEqual(['PH']);
    expect(pageFiltersToSet([{ field: 'client', value: ['PH', 'Walmart'] }, { field: 'state', value: ['TX'] }])?.rules).toEqual([
      { field: 'client', op: 'in', value: ['PH', 'Walmart'] },
      { field: 'state', op: 'eq', value: 'TX' },
    ]);
  });
});

describe('periods', () => {
  it('last 7 days and picked dates', () => {
    const w = resolvePeriod({ preset: 'last_7', offset: 0 }, NOW);
    expect(w.to).toBe('2026-12-10');
    expect(w.from).toBe('2026-12-04');
    const c = resolvePeriod({ preset: 'custom', offset: 0, from: '2026-03-09', to: '2026-03-01' }, NOW);
    expect([c.from, c.to]).toEqual(['2026-03-01', '2026-03-09']);
  });

  it('the period before: the month before, or the same length just before', () => {
    expect(previousPeriod({ preset: 'month', offset: 0 }, NOW)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(previousPeriod({ preset: 'custom', offset: 0, from: '2026-03-10', to: '2026-03-19' }, NOW)).toMatchObject({
      from: '2026-02-28',
      to: '2026-03-09',
    });
    expect(previousPeriod({ preset: 'all', offset: 0 }, NOW)).toBeNull();
  });
});

describe('colours', () => {
  it('the change is green the good way, red the other', () => {
    expect(changeVsPrevious(120, 100)).toEqual({ diff: 20, pct: 20 });
    expect(changeVsPrevious(5, 0)).toEqual({ diff: 5, pct: null });
    expect(changeVsPrevious(5, null)).toBeNull();
    expect(changeTone({}, 3)).toBe('good');
    expect(changeTone({ good: 'down' }, 3)).toBe('bad');
    expect(changeTone({ good: 'neutral' }, 3)).toBeNull();
    expect(alertTone({ alert_above: 10 }, 11)).toBe('bad');
    expect(alertTone({ alert_below: 10 }, 11)).toBe('good');
    expect(alertTone({}, 11)).toBeNull();
  });

  it('five heat steps', () => {
    expect(heatLevel(0, 0, 100)).toBe(0);
    expect(heatLevel(100, 0, 100)).toBe(4);
    expect(heatLevel(50, 0, 100)).toBe(2);
    expect(heatLevel(null, 0, 100)).toBeNull();
  });
});

describe('a chart click filters the board', () => {
  const ph: WoFilterRule[] = [{ field: 'client', op: 'eq', value: 'PH' }];
  const wm: WoFilterRule[] = [{ field: 'client', op: 'eq', value: 'Walmart' }];

  it('a click picks, the same click clears, Ctrl adds, another card starts over', () => {
    let s = toggleSelection(null, 'a', 'PH', ph, false);
    expect(s?.picks).toEqual([ph]);
    expect(toggleSelection(s, 'a', 'PH', ph, false)).toBeNull();
    s = toggleSelection(s, 'a', 'Walmart', wm, true);
    expect(s?.labels).toEqual(['PH', 'Walmart']);
    expect(toggleSelection(s, 'b', 'PH', ph, true)?.widget_id).toBe('b');
  });

  it('several parts are ORed, and one field becomes "is any of" on a list', () => {
    const s = toggleSelection(toggleSelection(null, 'a', 'PH', ph, false), 'a', 'Walmart', wm, true);
    expect(selectionFilterSet(s)?.rules).toEqual([ph[0], { ...wm[0], join: 'or' }]);
    expect(selectionRules(s)).toEqual([{ field: 'client', op: 'in', value: ['PH', 'Walmart'] }]);
    const cell = toggleSelection(null, 'm', 'PH · Open', [...ph, { field: 'status', op: 'eq', value: 'Open' }], false);
    expect(selectionFilterSet(cell)?.rules).toHaveLength(2);
  });
});

describe('the matrix', () => {
  it('folds GROUPING SETS rows into cells and totals', () => {
    const m = foldMatrix(
      [
        { r: 'PH', c: 'Open', g: 0, n: 3 },
        { r: 'PH', c: 'Done', g: 0, n: 1 },
        { r: 'BW', c: 'Open', g: 0, n: 5 },
        { r: 'PH', c: null, g: 1, n: 4 },
        { r: 'BW', c: null, g: 1, n: 5 },
        { r: null, c: 'Open', g: 2, n: 8 },
        { r: null, c: 'Done', g: 2, n: 1 },
        { r: null, c: null, g: 3, n: 9 },
      ],
      { rowTime: false, rows: 15 },
    );
    expect(m.rows).toEqual(['BW', 'PH']);
    expect(m.cols).toEqual(['Open', 'Done']);
    expect(m.cells).toEqual([[5, null], [3, 1]]);
    expect(m.row_totals).toEqual([5, 4]);
    expect(m.col_totals).toEqual([8, 1]);
  });

  it('downloads as a CSV with its totals', () => {
    const r: WidgetResult = {
      widget_id: 'm',
      total: 9,
      buckets: [],
      other: 0,
      matrix: { rows: ['BW'], cols: ['Open'], cells: [[5]], row_totals: [5], col_totals: [5], more_rows: 0, more_cols: 0, row_time: false },
    } as WidgetResult;
    expect(widgetCsv({ label: 'By client', kind: 'matrix', config: { metric: 'count' } }, r)).toBe(',Open,Total\r\nBW,5,5\r\nTotal,5,9');
  });
});

describe('the API', () => {
  const dash = read('apps/api/src/services/dashboards.ts');
  it('checks the new cards before saving them', () => {
    expect(dash).toContain('column_field');
    expect(dash).toContain("'percent'");
    expect(dash).toContain('per_field');
  });
  it('lets only super admins download a card, and logs it', () => {
    const fn = dash.slice(dash.indexOf('export async function logCardExport('));
    expect(fn).toContain('isSuperAdmin');
    expect(fn).toContain('dashboard_card_exported');
  });
  it('the card kinds are allowed by the database', () => {
    const sql = read('packages/db/migrations/0230_dashboard_email.sql');
    for (const k of WIDGET_KINDS) expect(sql, k).toContain(`'${k}'`);
  });
  it('the hourly cron sends the dashboards that are due', () => {
    expect(read('apps/api/src/routes/webhooks.ts')).toContain('runDueDashboardEmails()');
    const svc = read('apps/api/src/services/dashboardEmails.ts');
    // Claimed by moving next_run_at first, so two runs never send twice.
    expect(svc).toContain('AND next_run_at = $3::timestamptz');
    // Built as the person who set it up, never wider.
    expect(svc).toContain('actingFromPrincipal(maker)');
  });
});

describe('the screens', () => {
  const card = read('apps/web/src/components/dash/WidgetCard.tsx');
  it('a download is offered to super admins only', () => {
    expect(card).toContain('actingAs?.is_super_admin && onExported');
  });
  it('a long card scrolls inside unless told to grow', () => {
    expect(read('apps/web/src/styles/app.css')).toContain('.dash-widget.is-h-normal .dash-widget-body { max-height: 340px; overflow: auto; }');
  });
  it('the filter bar is the Work Orders chips', () => {
    // Each chip has its field's name above it, like a typed box.
    expect(read('apps/web/src/components/dash/DashboardBoard.tsx')).toMatch(/<span>\{f\.label\}<\/span>\s*<QuickFilter field=\{field\}[^>]*nameAbove/);
  });
  it('a filter rule on a field with a list of values takes several (is → is any of)', () => {
    const menu = read('apps/web/src/components/wo/list/FilterMenu.tsx');
    expect(menu).toContain("vals.length > 1 && ops.includes(many)");
    expect(menu).toContain("rule.op === 'eq' || rule.op === 'neq' || isMulti(rule.op)");
  });
  it('a card is sized by dragging its edges, and the board has no Copy link', () => {
    const card = read('apps/web/src/components/dash/WidgetCard.tsx');
    expect(card).toContain("startResize(e, 'x')");
    expect(card).toContain("startResize(e, 'y')");
    expect(card).toContain("startResize(e, 'xy')");
    expect(read('apps/api/src/services/dashboardConfig.ts')).toContain('height_px: z.number().int().min(CARD_HEIGHT_MIN).max(CARD_HEIGHT_MAX)');
    expect(read('apps/web/src/components/dash/DashboardBoard.tsx')).not.toContain('Copy link');
  });
  it('every field can cut a card', () => {
    expect(read('apps/web/src/components/dash/CardDialog.tsx')).toContain('const groupFields = fields;');
  });
});

describe('the email', () => {
  it('draws each card and links back', () => {
    const out = renderDashboardEmail({
      board: 'Sales <board>',
      period: 'December 2026',
      narrowed: true,
      cards: [
        { id: 'a', kind: 'number', label: 'Received', width: 'quarter', position: 0, config: { metric: 'count', compare: true } },
        { id: 'b', kind: 'bar', label: 'By client', width: 'half', position: 1, config: { metric: 'count', group_field: 'client' } },
        { id: 'c', kind: 'narrative', label: 'Note', width: 'full', position: 2, config: { metric: 'count', text: 'x' } },
      ],
      results: new Map<string, WidgetResult>([
        ['a', { widget_id: 'a', total: 12, previous: 10, buckets: [], other: 0 } as WidgetResult],
        ['b', { widget_id: 'b', total: 12, buckets: [{ value: 'PH', n: 7 }, { value: 'BW', n: 5 }], other: 0 } as WidgetResult],
      ]),
      link: 'https://obi.example/dashboard?board=1',
      today: '2026-12-10',
    });
    expect(out.subject).toBe('Sales <board> · 2026-12-10');
    expect(out.html).toContain('Sales &lt;board&gt;');
    expect(out.html).toContain('(+20%) vs the period before');
    expect(out.html).toContain('https://obi.example/dashboard?board=1');
    expect(out.html).not.toContain('Note');
    expect(out.text).toContain('PH: 7');
  });
});
