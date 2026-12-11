/* A stacked card set to name every part (`stack_all`, Elise 2026-12-08) names
 * every client in a taller chart (2026-12-11: no Other); the first 24 each
 * have their own colour, the rest reuse them in turn.
 * Received by day, by client is such a card, back at half width (0222). */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MAIN_DASHBOARD,
  STACK_ALL_MAX_SERIES,
  STACK_MAX_SERIES,
  STACK_MAX_SERIES_FULL,
  STACK_OTHER_LABEL,
  foldStack,
  stackSeriesMax,
  stackSlots,
} from '@theone/shared';

const src = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** One day, `n` clients, client i with i + 1 work orders. */
const clients = (n: number) => Array.from({ length: n }, (_, i) => ({ x: '2026-12-08', s: `Client ${i + 1}`, n: i + 1 }));

describe('how many clients a stacked card names', () => {
  it('a stack_all card names every part, any other 8', () => {
    expect(stackSeriesMax({ stack_all: true })).toBe(STACK_ALL_MAX_SERIES);
    expect(STACK_ALL_MAX_SERIES).toBeGreaterThanOrEqual(500);
    expect(STACK_MAX_SERIES_FULL).toBe(24);
    expect(stackSeriesMax({})).toBe(STACK_MAX_SERIES);
    expect(stackSeriesMax(undefined)).toBe(STACK_MAX_SERIES);
  });

  it('every client is named when they fit, and nothing is left for Other', () => {
    const out = foldStack(clients(20), { limit: 10, overTime: true, maxSeries: stackSeriesMax({ stack_all: true }) });
    expect(out.series).toHaveLength(20);
    expect(out.columns[0].parts[20]).toBe(0);
  });

  it('past 24 every client is still named, nothing goes to Other, and the column adds up', () => {
    const out = foldStack(clients(30), { limit: 10, overTime: true, maxSeries: stackSeriesMax({ stack_all: true }) });
    expect(out.series).toHaveLength(30);
    expect(out.series).toContain('Client 1');
    const col = out.columns[0];
    expect(col.parts[30]).toBe(0);
    expect(col.parts.reduce((a, b) => a + b, 0)).toBe(col.n);
  });

  it('an ordinary stacked card still folds past 8 into Other', () => {
    const out = foldStack(clients(12), { limit: 10, overTime: true, maxSeries: stackSeriesMax({}) });
    expect(out.series).toHaveLength(8);
    expect(out.columns[0].parts[8]).toBe(1 + 2 + 3 + 4);
  });

  it('past 24 the clients reuse the 24 colours in turn, never the neutral', () => {
    const out = foldStack(clients(30), { limit: 10, overTime: true, maxSeries: stackSeriesMax({ stack_all: true }) });
    const slots = stackSlots(out.series, [out.series]);
    expect(new Set(slots.slice(0, 24)).size).toBe(24);
    expect(slots.slice(24)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Math.min(...slots)).toBe(0);
  });

  it('gives each of the 24 its own colour', () => {
    const out = foldStack(clients(24), { limit: 10, overTime: true, maxSeries: 24 });
    const slots = stackSlots(out.series, [out.series]);
    expect(new Set(slots).size).toBe(24);
    expect(Math.min(...slots)).toBe(0);
    expect(Math.max(...slots)).toBe(23);
  });
});

describe('the card and its colours', () => {
  it('Received by day, by client ships half width naming every client, and 0222 sets the one on file', () => {
    const card = MAIN_DASHBOARD.widgets.find((w) => w.label === 'Received by day, by client');
    expect(card?.width).toBe('half');
    expect(card?.config.stack_all).toBe(true);
    const sql = src('packages/db/migrations/0222_received_by_client_half_width.sql');
    expect(sql).toMatch(/SET width = 'half'/);
    expect(sql).toContain(`config = w.config || '{"stack_all": true}'::jsonb`);
    expect(sql).toMatch(/w\.label = 'Received by day, by client'/);
  });

  it('the chart is taller when it names more than eight', () => {
    expect(src('apps/web/src/components/dash/WidgetCharts.tsx')).toContain('(chart.parts.length > 9 ? 120 : 0)');
  });

  it('the tooltip lists the most work orders first, Other last', () => {
    expect(src('apps/web/src/components/dash/WidgetCharts.tsx')).toContain(
      '.sort((x, y) => Number(x.p.name === STACK_OTHER_LABEL) - Number(y.p.name === STACK_OTHER_LABEL) || y.v - x.v)',
    );
  });

  it('the card editor keeps the setting and offers it', () => {
    const dlg = src('apps/web/src/components/dash/CardDialog.tsx');
    expect(dlg).toContain('...(stackAll ? { stack_all: true } : {})');
    expect(dlg).toContain('Name every value, in a taller chart');
  });

  it('the API asks for as many parts as the card says, the preview too', () => {
    const dash = src('apps/api/src/services/dashboards.ts');
    // 2026-12-10 · the board hands every card its page filters plus a chart click (`pages`).
    expect(dash).toContain('metricWidget(widget.config, counted, period, pages, stackSeriesMax(widget.config))');
    expect(dash).toContain('metricWidget(config, counted, period, page, stackSeriesMax(config))');
    expect(src('apps/api/src/services/woMetrics.ts')).toContain('{ limit, overTime, maxSeries }');
  });

  it('both themes define 24 chart colours, and the tail reads Other', () => {
    const tokens = src('apps/web/src/theme/tokens.css');
    for (const theme of ['day', 'night']) {
      const block = tokens.slice(tokens.indexOf(`:root[data-theme="${theme}"] {\n  --chart-1`));
      const body = block.slice(0, block.indexOf('}'));
      for (let i = 1; i <= 24; i++) expect(body, `${theme} --chart-${i}`).toMatch(new RegExp(`--chart-${i}:#[0-9a-f]{6}`));
    }
    expect(STACK_OTHER_LABEL).toBe('Other');
    expect(src('apps/web/src/components/dash/WidgetCard.tsx')).toContain('name: STACK_OTHER_LABEL');
  });
});
