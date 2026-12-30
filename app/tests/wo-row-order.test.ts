// Elise, 2026-12-20 · the Work Orders page reads by Due Date (soonest first)
// inside the agreed groups, a row drags to another place (the person's own
// order, user_pref `wo.row_order`), and Reset order puts it back.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIST_SORT,
  ROW_ORDER_MAX,
  ROW_ORDER_PREF_KEY,
  arrangeRows,
  cleanRowOrder,
  movedRowOrder,
} from '@theone/shared';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, D, E, F] = [1, 2, 3, 4, 5, 6].map(id);
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

describe('cleanRowOrder', () => {
  it('keeps ids only, once each, lower-cased', () => {
    expect(cleanRowOrder([A, 'nope', A.toUpperCase(), 3, B])).toEqual([A, B]);
    expect(cleanRowOrder(null)).toEqual([]);
  });
  it('fits in one pref (32 KB)', () => {
    const many = Array.from({ length: ROW_ORDER_MAX + 50 }, (_, i) => id(i + 1));
    const kept = cleanRowOrder(many);
    expect(kept).toHaveLength(ROW_ORDER_MAX);
    expect(JSON.stringify(kept).length).toBeLessThan(32 * 1024);
  });
});

describe('movedRowOrder', () => {
  it('moves the dragged row to the target place, up or down', () => {
    expect(movedRowOrder([], [A, B, C, D], D, B)).toEqual([A, D, B, C]);
    expect(movedRowOrder([], [A, B, C, D], A, C)).toEqual([B, C, A, D]);
  });
  it('puts the page back where it stood among the stored rows', () => {
    // E and F were dragged on another page, before this page's rows.
    expect(movedRowOrder([E, A, B, F], [A, B, C], C, A)).toEqual([E, C, A, B, F]);
  });
  it('changes nothing for a drop on itself', () => {
    expect(movedRowOrder([A, B], [A, B], A, A)).toEqual([A, B]);
  });
});

describe('arrangeRows', () => {
  const usual = (ids: string[], group = '') => ids.map((i) => ({ id: i, group }));

  it('is the usual (Due Date) order with nothing dragged', () => {
    expect(arrangeRows(usual([A, B, C]), [])).toEqual([A, B, C]);
  });

  it('swaps the dragged rows among their own places; the rest keep their Due Date place', () => {
    // C dragged above A: they trade places, B and D do not move.
    expect(arrangeRows(usual([A, B, C, D]), [C, A])).toEqual([C, B, A, D]);
    // A new work order due soonest (E) is still at the top.
    expect(arrangeRows(usual([E, A, B, C]), [C, A])).toEqual([E, C, B, A]);
  });

  it('a whole page dragged stays exactly as dragged', () => {
    const page = movedRowOrder([], [A, B, C, D], D, A);
    expect(arrangeRows(usual([A, B, C, D, E, F]), page)).toEqual([D, A, B, C, E, F]);
  });

  it('never moves a row out of its group, and groups keep their order', () => {
    const rows = [...usual([A, B], 'Open'), ...usual([C, D], 'Job Sched')];
    expect(arrangeRows(rows, [D, B, C, A])).toEqual([B, A, D, C]);
  });
});

describe('wiring', () => {
  it('defaults to Due Date, soonest first, only on the Work Orders page', () => {
    expect(DEFAULT_LIST_SORT).toEqual({ field: 'fields.Due Date', dir: 'asc' });
    const svc = read('apps/api/src/services/workOrders.ts');
    expect(svc).toMatch(/if \(sort \|\| !dueDate\) return compileSort\(sort, p\)/);
    expect(read('apps/api/src/routes/workOrders.ts')).toMatch(/due_date_default: !!q\.manual_order/);
    expect(read('apps/web/src/pages/WorkOrdersPage.tsx')).toMatch(/manual_order: view\.sort \? undefined : true/);
  });

  it('reads the order from the signed-in person, not the page', () => {
    const route = read('apps/api/src/routes/workOrders.ts');
    expect(route).toMatch(/getPref\(req\.auth\.user\.id, ROW_ORDER_PREF_KEY\)/);
    expect(ROW_ORDER_PREF_KEY).toBe('wo.row_order');
    // The list, "select all" and the export all follow it.
    expect(route.match(/row_order: (q\.all \|\| q\.shared \? null : )?await rowOrderFor\(req, q\)/g)?.length).toBe(3);
  });

  it('draws Reset order and the row grip', () => {
    const page = read('apps/web/src/pages/WorkOrdersPage.tsx');
    expect(page).toMatch(/Reset order/);
    expect(read('apps/web/src/components/WorkOrdersTable.tsx')).toMatch(/Drag to move this work order/);
  });
});
