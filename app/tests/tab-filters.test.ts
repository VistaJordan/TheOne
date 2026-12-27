/**
 * Every list keeps its filters (Elise, 2026-12-27): lib/tabStore.ts and
 * hooks/useTabFilters.ts, per browser tab and per person.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryToKeep, readTab, rememberedQuery, tabKey, writeTab } from '../apps/web/src/lib/tabStore';

const web = join(resolve(__dirname, '..'), 'apps/web/src');
const src = (f: string) => readFileSync(join(web, f), 'utf8').replace(/\r\n/g, '\n');

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

describe('what a tab remembers', () => {
  it('is one person’s, and nothing is a miss', () => {
    writeTab(tabKey('a', 'payments.lane'), 'process');
    expect(readTab(tabKey('a', 'payments.lane'))).toBe('process');
    expect(readTab(tabKey('b', 'payments.lane'))).toBeUndefined();
  });
  it('is nothing when the storage is off or holds rubbish', () => {
    sessionStorage.setItem('x', '{');
    expect(readTab('x')).toBeUndefined();
    vi.stubGlobal('sessionStorage', undefined);
    writeTab('x', 1);
    expect(readTab('x')).toBeUndefined();
  });
});

describe('filters in the address', () => {
  it('come back on a bare address only', () => {
    expect(rememberedQuery('', false, 'kind=tech')).toBe('kind=tech');
    expect(rememberedQuery('client=PH', false, 'kind=tech')).toBe('');
    expect(rememberedQuery('', true, 'kind=tech')).toBe('');
    expect(rememberedQuery('', false, undefined)).toBe('');
  });
  it('are kept, except on a one-time link', () => {
    expect(queryToKeep('kind=tech&page=2', ['holo'])).toBe('kind=tech&page=2');
    expect(queryToKeep('', ['holo'])).toBe('');
    expect(queryToKeep('holo=1', ['holo'])).toBeNull();
  });
});

describe('the pages', () => {
  it.each([
    ['pages/VendorsPage.tsx'], ['pages/SitesPage.tsx'], ['pages/AssetsPage.tsx'], ['pages/ClientsPage.tsx'],
    ['pages/NotificationsPage.tsx'], ['pages/PricesPage.tsx'], ['pages/PurchasingPage.tsx'], ['pages/MaintenancePage.tsx'],
  ])('%s keeps its address filters', (f) => {
    expect(src(f)).toContain('useTabSearchParams(');
    expect(src(f)).not.toContain('= useSearchParams()');
  });
  it.each([
    ['pages/ApprovalsPage.tsx'], ['pages/PaymentsPage.tsx'], ['pages/QuotesPage.tsx'], ['components/rcv/InvoicingTab.tsx'],
    ['pages/ContractsPage.tsx'], ['pages/PlannedMaintenancePage.tsx'], ['pages/admin/AdminAuditPage.tsx'],
    ['pages/admin/ClickUpChangesPage.tsx'], ['pages/admin/ClickUpMonitorPage.tsx'],
  ])('%s keeps its filters', (f) => expect(src(f)).toMatch(/useTabState[<(]/));
  it('Approvals: a link to one work order leaves the person’s own filters alone', () => {
    const s = src('pages/ApprovalsPage.tsx');
    expect(s).toContain("const linked = sp.has('q') || sp.has('view');");
    expect(s).toContain("key={linked ? 'linked' : 'own'}");
  });
});
