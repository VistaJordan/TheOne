// The top bar's tabs in each person's own order (Elise, 2026-12-10).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyNavOrder, cleanNavOrder, moveNavTab, NAV_ORDER_PREF_KEY } from '../apps/web/src/lib/navOrder';

const id = (s: string) => s;
const DEFAULT = ['Work Orders', 'Clients', 'Prices', 'Payments', 'Approvals'];

describe('tab order per person', () => {
  it('reads a stored value of any shape as a clean list', () => {
    expect(cleanNavOrder(null)).toEqual([]);
    expect(cleanNavOrder('Clients')).toEqual([]);
    expect(cleanNavOrder(['Prices', 3, ' Clients ', 'Prices', ''])).toEqual(['Prices', 'Clients']);
  });

  it('no saved order = the usual order', () => {
    expect(applyNavOrder(DEFAULT, [], id)).toEqual(DEFAULT);
  });

  it('Clients dragged after Prices stays there', () => {
    const order = moveNavTab(DEFAULT, 1, 2);
    expect(order).toEqual(['Work Orders', 'Prices', 'Clients', 'Payments', 'Approvals']);
    expect(applyNavOrder(DEFAULT, order, id)).toEqual(order);
  });

  it('a page the saved order does not name keeps its place after its usual neighbour', () => {
    const saved = ['Prices', 'Work Orders', 'Payments', 'Approvals'];
    expect(applyNavOrder(DEFAULT, saved, id)).toEqual(['Prices', 'Work Orders', 'Clients', 'Payments', 'Approvals']);
  });

  it('a saved page the person can no longer open is skipped', () => {
    expect(applyNavOrder(['Work Orders', 'Clients'], ['Vendors', 'Clients', 'Work Orders'], id)).toEqual([
      'Clients',
      'Work Orders',
    ]);
  });

  it('a move out of range changes nothing', () => {
    expect(moveNavTab(DEFAULT, 0, 9)).toBe(DEFAULT);
    expect(moveNavTab(DEFAULT, 2, 2)).toBe(DEFAULT);
  });

  it('the top bar reads and writes the person\'s own pref', () => {
    expect(NAV_ORDER_PREF_KEY).toBe('nav.order');
    const shell = readFileSync(resolve(__dirname, '../apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(shell).toContain('applyNavOrder(defaultRow, navOrder.order');
    expect(shell).toContain('Reset tab order');
  });
});
