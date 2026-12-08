/* A full-width stacked card names every client it has room for (Elise,
 * 2026-12-08): up to 24, each its own colour; past that the smallest fold into
 * "Other" (no longer "Everything else" on these cards). */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MAIN_DASHBOARD,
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
  it('full width names up to 24, narrower cards 8', () => {
    expect(stackSeriesMax('full')).toBe(STACK_MAX_SERIES_FULL);
    expect(STACK_MAX_SERIES_FULL).toBe(24);
    expect(stackSeriesMax('half')).toBe(STACK_MAX_SERIES);
    expect(stackSeriesMax('quarter')).toBe(STACK_MAX_SERIES);
    expect(stackSeriesMax(undefined)).toBe(STACK_MAX_SERIES);
  });

  it('every client is named when they fit, and nothing is left for Other', () => {
    const out = foldStack(clients(20), { limit: 10, overTime: true, maxSeries: stackSeriesMax('full') });
    expect(out.series).toHaveLength(20);
    expect(out.columns[0].parts[20]).toBe(0);
  });

  it('past 24 the smallest fold into Other and the column still adds up', () => {
    const out = foldStack(clients(30), { limit: 10, overTime: true, maxSeries: stackSeriesMax('full') });
    expect(out.series).toHaveLength(24);
    expect(out.series).not.toContain('Client 1');
    const col = out.columns[0];
    expect(col.parts[24]).toBe(1 + 2 + 3 + 4 + 5 + 6);
    expect(col.parts.reduce((a, b) => a + b, 0)).toBe(col.n);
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
  it('Received by day, by client ships full width, and 0221 widens the one on file', () => {
    const card = MAIN_DASHBOARD.widgets.find((w) => w.label === 'Received by day, by client');
    expect(card?.width).toBe('full');
    const sql = src('packages/db/migrations/0221_received_by_client_full_width.sql');
    expect(sql).toMatch(/SET width = 'full'/);
    expect(sql).toMatch(/w\.label = 'Received by day, by client'/);
  });

  it('the API asks for as many parts as the card is wide', () => {
    expect(src('apps/api/src/services/dashboards.ts')).toContain(
      'metricWidget(widget.config, counted, period, page, stackSeriesMax(widget.width))',
    );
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
