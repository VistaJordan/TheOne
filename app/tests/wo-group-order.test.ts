/**
 * The order of the groups is the person's own (Elise, 2026-12-14): on a
 * grouped Work Orders list a group's heading drags to another place; the
 * order is kept per person and per grouping field (user_pref
 * `wo.group_order`) and the API sorts by it, so paging follows it.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanGroupOrder,
  cleanGroupOrders,
  EMPTY_GROUP_KEY,
  GROUP_ORDER_MAX,
  GROUP_ORDER_PREF_KEY,
  groupOrderKey,
  movedGroupOrder,
} from '../packages/shared/src/groupOrder';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'latin1').replace(/\r\n/g, '\n');

describe('group order, pure', () => {
  it('moves a group before the target when dragged up, after it when dragged down', () => {
    const shown = ['Open', 'Waiting for Quote', 'Return Trip Needed', ''];
    expect(movedGroupOrder(shown, 'Return Trip Needed', 'Open')).toEqual(['Return Trip Needed', 'Open', 'Waiting for Quote', '']);
    expect(movedGroupOrder(shown, 'Open', 'Return Trip Needed')).toEqual(['Waiting for Quote', 'Return Trip Needed', 'Open', '']);
    expect(movedGroupOrder(shown, 'Open', 'Open')).toBe(shown);
    expect(movedGroupOrder(shown, 'Nope', 'Open')).toBe(shown);
  });
  it('the empty group is one key', () => {
    expect(groupOrderKey(null)).toBe(EMPTY_GROUP_KEY);
    expect(groupOrderKey(undefined)).toBe('');
    expect(groupOrderKey('PH')).toBe('PH');
  });
  it('reads a stored pref loosely', () => {
    expect(cleanGroupOrder(['a', 'a', 3, 'b', ''])).toEqual(['a', 'b', '']);
    expect(cleanGroupOrder('a')).toEqual([]);
    expect(cleanGroupOrder(Array.from({ length: GROUP_ORDER_MAX + 5 }, (_, i) => `g${i}`))).toHaveLength(GROUP_ORDER_MAX);
    expect(cleanGroupOrders({ status: ['Open'], client: [], x: 'no' })).toEqual({ status: ['Open'] });
    expect(cleanGroupOrders(null)).toEqual({});
    expect(cleanGroupOrders([['a']])).toEqual({});
    expect(GROUP_ORDER_PREF_KEY).toBe('wo.group_order');
  });
});

describe('group order, wiring', () => {
  it('the API reads it and sorts by it ahead of the usual order, in the list, counts and margin sort', () => {
    const route = read('apps/api/src/routes/workOrders.ts');
    expect(route).toContain('group_order: jsonParam(z.array(z.string().max(300)).max(GROUP_ORDER_MAX)).optional(),');
    expect(route).toContain('group_order: q.group_order ?? null,');
    const svc = read('apps/api/src/services/workOrders.ts');
    expect(svc).toContain("return [`array_position(${p.add(order)}::text[], COALESCE(${expr}, ''))`];");
    expect(svc.match(/pickedGroupRankSql\(f, expr, r?p\)/g)?.length).toBe(3);
  });
  it('the browser sends it as JSON and keeps it per person', () => {
    expect(read('apps/web/src/api/client.ts')).toContain("q.set(k, k === 'group_order' ? JSON.stringify(v) : v.join(','));");
    const page = read('apps/web/src/pages/WorkOrdersPage.tsx');
    expect(page).toContain('group_order: pickedGroupOrder ?? undefined,');
    expect(page).toContain('groupOrders.setOrder(view.group_by, order)');
    expect(read('apps/web/src/lib/groupOrder.ts')).toContain('setUserPref(GROUP_ORDER_PREF_KEY, next)');
    const table = read('apps/web/src/components/WorkOrdersTable.tsx');
    expect(table).toContain('onGroupOrderChange(movedGroupOrder(shownGroupKeys, dragGroup, orderKey));');
    expect(table).toContain('Reset order');
  });
});
