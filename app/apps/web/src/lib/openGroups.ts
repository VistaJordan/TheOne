// The groups a person has open on a grouped Work Orders list (Elise,
// 2026-12-24). Groups start folded; which ones are open is remembered per list
// (saved view or built-in tab) and grouping in this browser, and how many rows
// of each were loaded only for this tab's visit, so Back returns to the same
// rows while tomorrow's list opens light again.

import { useState } from 'react';
import { GROUP_ROWS_MAX, GROUP_ROWS_STEP, OPEN_GROUPS_MAX } from '@theone/shared';

const OPEN_STORAGE_KEY = 'theone.wo.groups.open';
const ROWS_STORAGE_KEY = 'theone.wo.groups.rows';
const MAX_LISTS = 50;

/** Group key ('' = the empty group) → rows wanted. */
export type OpenGroups = Record<string, number>;

function readAll(storage: Storage, key: string): Record<string, unknown> {
  try {
    const v = JSON.parse(storage.getItem(key) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeOne(storage: Storage, key: string, list: string, value: unknown): void {
  try {
    const all = readAll(storage, key);
    delete all[list];
    if (value !== null) all[list] = value;
    // Newest last; the oldest lists are dropped past the cap.
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LISTS))) delete all[k];
    storage.setItem(key, JSON.stringify(all));
  } catch {
    /* private mode or full: the open groups last this visit only */
  }
}

export function readOpenGroups(list: string | null): OpenGroups {
  if (!list) return {};
  const names = readAll(localStorage, OPEN_STORAGE_KEY)[list];
  if (!Array.isArray(names)) return {};
  const rows = (readAll(sessionStorage, ROWS_STORAGE_KEY)[list] ?? {}) as Record<string, unknown>;
  const out: OpenGroups = {};
  for (const n of names.slice(0, OPEN_GROUPS_MAX)) {
    if (typeof n !== 'string') continue;
    const r = rows[n];
    out[n] = typeof r === 'number' && Number.isInteger(r) && r > 0 && r <= GROUP_ROWS_MAX ? r : GROUP_ROWS_STEP;
  }
  return out;
}

export function writeOpenGroups(list: string | null, open: OpenGroups): void {
  if (!list) return;
  const names = Object.keys(open);
  writeOne(localStorage, OPEN_STORAGE_KEY, list, names.length ? names : null);
  const more = Object.fromEntries(Object.entries(open).filter(([, n]) => n !== GROUP_ROWS_STEP));
  writeOne(sessionStorage, ROWS_STORAGE_KEY, list, Object.keys(more).length ? more : null);
}

/** `list` = the view and the grouping field; null = not grouped. */
export function useOpenGroups(list: string | null) {
  const [state, setState] = useState(() => ({ list, open: readOpenGroups(list) }));
  let open = state.open;
  if (state.list !== list) {
    // Another view or another grouping: its own open groups.
    open = readOpenGroups(list);
    setState({ list, open });
  }
  const save = (next: OpenGroups) => {
    setState({ list, open: next });
    writeOpenGroups(list, next);
  };
  return {
    open,
    toggle: (key: string) => {
      const next = { ...open };
      if (key in next) delete next[key];
      else if (Object.keys(next).length < OPEN_GROUPS_MAX) next[key] = GROUP_ROWS_STEP;
      save(next);
    },
    showMore: (key: string) =>
      save({ ...open, [key]: Math.min(GROUP_ROWS_MAX, (open[key] ?? 0) + GROUP_ROWS_STEP) }),
  };
}
