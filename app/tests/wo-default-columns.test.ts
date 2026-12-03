/**
 * Work Orders (Elise, 2026-12-03): the default columns, and the order of the
 * groups when the list is grouped by status. A saved view keeps its own columns.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHASE_BY_STATUS_NAME, STATUS_GROUPING_ORDER } from '@theone/shared';
import { DEFAULT_COLUMNS, groupRankSql } from '../apps/api/src/services/woFields';
import { DEFAULT_VIEW, viewOf } from '../apps/web/src/lib/woView';
import type { SavedView } from '../apps/web/src/api/client';

const root = resolve(__dirname, '..');

describe('the default columns', () => {
  it('are the same ten, in order, in the browser and on the API', () => {
    expect(DEFAULT_VIEW.columns).toEqual([
      'wo_number', 'fields.Due Date', 'client', 'city', 'state', 'fields.20. Last Update',
      'nte', 'fields.34. Cost', 'trade', 'fields.35. WO Description',
    ]);
    expect(DEFAULT_COLUMNS).toEqual(DEFAULT_VIEW.columns);
  });
  it('leave a saved view as it was saved', () => {
    const saved = { columns: ['wo_number', 'status'], filters: null, group_by: null, sort: null } as unknown as SavedView;
    expect(viewOf(saved).columns).toEqual(['wo_number', 'status']);
    expect(viewOf({ ...saved, columns: [] }).columns).toContain('home_list');
  });
});

describe('grouped by status', () => {
  it('names only statuses that exist', () => {
    for (const n of STATUS_GROUPING_ORDER) expect(PHASE_BY_STATUS_NAME).toHaveProperty([n]);
  });
  it('ranks status groups only, and every list read asks', () => {
    expect(groupRankSql('client')).toEqual([]);
    expect(groupRankSql('status')[0]).toContain("ARRAY['open', 'waiting for quote', 'return trip needed', 'approved'");
    const src = readFileSync(join(root, 'apps/api/src/services/workOrders.ts'), 'utf8');
    expect(src.match(/groupRankSql\(f\.group_by/g)).toHaveLength(3);
  });
});
