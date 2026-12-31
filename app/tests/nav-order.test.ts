// The top bar's tabs in each person's own order (Elise, 2026-12-10).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyNavOrder, cleanNavOrder, inboxForPayments, moveNavTab, NAV_ORDER_PREF_KEY, rowTabs } from '../apps/web/src/lib/navOrder';

const id = (s: string) => s;
const DEFAULT = ['Work Orders', 'Clients', 'Prices', 'Payments', 'Approvals'];

describe('tab order per person', () => {
  it('reads a stored value of any shape as a clean list', () => {
    expect(cleanNavOrder(null)).toEqual([]);
    expect(cleanNavOrder('Clients')).toEqual([]);
    expect(cleanNavOrder(['Prices', 3, ' Clients ', 'Prices', ''])).toEqual(['Prices', 'Clients']);
  });

  it('Dashboard is always in the row (Elise, 2026-12-27)', () => {
    const w = [100, 100, 100, 100, 100];
    expect(rowTabs(w, 4, -1, 250, 310)).toEqual([0, 1, 4]); // added after the two, nobody pushed out
    expect(rowTabs(w, 4, -1, 250, 260)).toEqual([0, 4]); // no room past the limit: takes one place
    expect(rowTabs(w, 4, -1, 50, 50)).toEqual([4]);
    expect(readFileSync(resolve('apps/web/src/components/AppShell.tsx'), 'utf8')).toContain("const ALWAYS_IN_ROW = 'Dashboard';");
  });

  it('everyone gets one more tab past the limit, the next in their order (Elise, 2026-12-31)', () => {
    const w = [100, 100, 100, 100, 100];
    expect(rowTabs(w, -1, -1, 250, 900)).toEqual([0, 1, 2]);
    expect(rowTabs(w, 1, -1, 250, 900)).toEqual([0, 1, 2]); // Dashboard already in the row
    expect(rowTabs(w, 4, -1, 250, 900)).toEqual([0, 1, 2, 4]); // Dashboard stays last
    expect(rowTabs(w, 2, -1, 250, 900)).toEqual([0, 1, 3, 2]); // the next one skips Dashboard
    expect(rowTabs(w, -1, -1, 900, 900)).toEqual([0, 1, 2, 3, 4]);
  });

  it('for super admins the one more tab is Approvals, beside More', () => {
    const w = [100, 100, 100, 100, 100];
    expect(rowTabs(w, 2, 3, 250, 900)).toEqual([0, 1, 2, 3]);
    expect(rowTabs(w, 4, 2, 250, 900)).toEqual([0, 1, 4, 2]); // their own order: still last
    expect(rowTabs(w, 4, 3, 250, 310)).toEqual([0, 4, 3]); // always shown, a tab before it gives way
    expect(rowTabs(w, 4, 1, 250, 900)).toEqual([0, 1, 2, 4]); // already in the row: the next one instead
    const shell = readFileSync(resolve('apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(shell).toContain("const SUPER_ADMIN_LAST = 'Approvals';");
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

  it('the Innovation Inbox stands where Payments was, Payments last', () => {
    expect(inboxForPayments(['Work Orders', 'Payments', 'Approvals', 'Innovation Inbox', 'Vendors'], id)).toEqual([
      'Work Orders', 'Innovation Inbox', 'Approvals', 'Vendors', 'Payments',
    ]);
    expect(inboxForPayments(['Work Orders', 'Payments'], id)).toEqual(['Work Orders', 'Payments']);
    expect(inboxForPayments(['Work Orders', 'Innovation Inbox'], id)).toEqual(['Work Orders', 'Innovation Inbox']);
  });

  it('the top bar reads and writes the person\'s own pref', () => {
    expect(NAV_ORDER_PREF_KEY).toBe('nav.order');
    // 2026-12-31 · renamed: an order saved under the old label keeps its place.
    expect(cleanNavOrder(['Clients', 'Innovation inbox', 'Prices'])).toEqual(['Clients', 'Innovation Inbox', 'Prices']);
    const shell = readFileSync(resolve(__dirname, '../apps/web/src/components/AppShell.tsx'), 'utf8');
    expect(shell).toContain('applyNavOrder(defaultRow, navOrder.order');
    expect(shell).toContain('Reset tab order');
  });
});
