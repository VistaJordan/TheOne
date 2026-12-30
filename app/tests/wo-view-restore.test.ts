/**
 * Work Orders keeps its filters (Elise, 2026-12-27): the pinned view opens once
 * per browser tab, and each tab keeps its own working view.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_VIEW,
  loadStoredView,
  markPinnedViewOpened,
  pinnedViewOpened,
  saveStoredView,
  type StoredView,
} from '../apps/web/src/lib/woView';

const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const openTab = () => vi.stubGlobal('sessionStorage', storage());
const filtered = (value: string): StoredView => ({
  viewId: null,
  state: { ...DEFAULT_VIEW, filters: { match: 'all', rules: [{ field: 'client', op: 'eq', value }] } },
});

beforeEach(() => {
  vi.stubGlobal('localStorage', storage());
  openTab();
});
afterEach(() => vi.unstubAllGlobals());

describe('the pinned view', () => {
  it('opens once per tab and per person', () => {
    expect(pinnedViewOpened('a')).toBe(false);
    markPinnedViewOpened('a');
    expect(pinnedViewOpened('a')).toBe(true);
    expect(pinnedViewOpened('b')).toBe(false);
    openTab();
    expect(pinnedViewOpened('a')).toBe(false);
  });
  it('is asked by the list before it switches, and marked when it does', () => {
    const src = readFileSync(join(resolve(__dirname, '..'), 'apps/web/src/pages/WorkOrdersPage.tsx'), 'utf8').replace(/\r\n/g, '\n');
    expect(src).toContain('useRef(Boolean(linkedFilters) || linkedShared || pinnedViewOpened(userId))');
    expect(src).toContain('pinApplied.current = true;\n    markPinnedViewOpened(userId);');
  });
});

describe('the working view', () => {
  it('is the tab’s own; a new tab starts from the last one saved', () => {
    const tabA = storage();
    const tabB = storage();
    vi.stubGlobal('sessionStorage', tabA);
    saveStoredView(filtered('Flynn Group'));
    vi.stubGlobal('sessionStorage', tabB);
    expect(loadStoredView()).toEqual(filtered('Flynn Group'));
    saveStoredView(filtered('PH'));
    vi.stubGlobal('sessionStorage', tabA);
    expect(loadStoredView()).toEqual(filtered('Flynn Group'));
    openTab();
    expect(loadStoredView()).toEqual(filtered('PH'));
  });
  it('still comes back when the tab storage is off', () => {
    vi.stubGlobal('sessionStorage', undefined);
    saveStoredView(filtered('PH'));
    expect(loadStoredView()).toEqual(filtered('PH'));
    expect(pinnedViewOpened('a')).toBe(false);
  });
});
