// The order of the top bar's tabs, per person (Elise, 2026-12-10). A tab
// dragged to another place stays there for that person on every machine
// (user_pref `nav.order`, keyed by the person signed in); everyone else keeps
// their own order. The stored value is the tab labels in order, nothing else.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getUserPref, setUserPref } from '../api/client';

export const NAV_ORDER_PREF_KEY = 'nav.order';
const MAX = 60;

/** Tabs renamed since an order was saved: the old label keeps its place. */
const RENAMED_TABS: Record<string, string> = { 'Innovation inbox': 'Innovation Inbox' };

/** A stored value of any shape read as a clean list of labels (non-strings
    and repeats dropped). Pure, exported for the test. */
export function cleanNavOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    if (typeof v !== 'string') continue;
    const t = v.trim();
    const s = RENAMED_TABS[t] ?? t;
    if (s === '' || out.includes(s)) continue;
    out.push(s);
    if (out.length >= MAX) break;
  }
  return out;
}

/** The tabs in the person's order: those named in `order` first, in that
    order; any tab the order does not name (a page added since, a new grant)
    keeps its place after the tab it follows by default. Pure. */
export function applyNavOrder<T>(items: T[], order: string[], labelOf: (t: T) => string): T[] {
  if (order.length === 0) return items;
  const byLabel = new Map(items.map((t) => [labelOf(t), t]));
  const out: T[] = order.flatMap((l) => (byLabel.has(l) ? [byLabel.get(l)!] : []));
  items.forEach((t, i) => {
    if (order.includes(labelOf(t))) return;
    // After the default predecessor that is already placed, else first.
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.indexOf(items[j]);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, t);
  });
  return out;
}

/** The default row of super admins and the Innovation Team (Elise, 2026-12-31):
    the Innovation Inbox where Payments was, Payments last, so it is under More
    once the row is full. Without either page nothing moves. Pure. */
export function inboxForPayments<T>(items: T[], labelOf: (t: T) => string): T[] {
  const inbox = items.find((t) => labelOf(t) === 'Innovation Inbox');
  const payments = items.find((t) => labelOf(t) === 'Payments');
  if (!inbox || !payments) return items;
  return [...items.filter((t) => t !== inbox).map((t) => (t === payments ? inbox : t)), payments];
}

/** `labels` with the one at `from` moved to `to`. Pure. */
export function moveNavTab(labels: string[], from: number, to: number): string[] {
  if (from < 0 || from >= labels.length || to < 0 || to >= labels.length || from === to) return labels;
  const next = [...labels];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** The tabs the row shows, as indexes in the order they are drawn: the leading
    ones that fit in `limit`, then `pinned` (Dashboard, -1 = none), which is
    always in the row, then one more tab past the limit (Elise, 2026-12-31).
    That one is `lastTab` (Approvals for super admins), drawn last so it sits
    beside More; without it, or when it is already among the leading ones, the
    next tab in the person's order, if the bar has the room. Past the limit
    the row may use the bar up to `wide`; only when even that is too narrow do
    pinned and lastTab take the place of the tabs before them. Pure. */
export function rowTabs(widths: number[], pinned: number, lastTab: number, limit: number, wide: number): number[] {
  let x = 0;
  let n = 0;
  while (n < widths.length && x + widths[n] <= limit) x += widths[n++];
  const nextOne = lastTab < n;
  const kept = () => [pinned, lastTab].filter((i) => i >= n);
  const total = () => x + kept().reduce((a, i) => a + widths[i], 0);
  while (n > 0 && total() > wide) x -= widths[--n];
  const row = [...Array.from({ length: n }, (_, i) => i), ...kept()];
  if (!nextOne) return row;
  const next = widths.findIndex((_, i) => !row.includes(i));
  if (next < 0 || total() + widths[next] > wide) return row;
  // The next in order goes before Dashboard, which stays last.
  return [...row.slice(0, n), next, ...row.slice(n)];
}

/** `prefKey`: another strip of tabs keeps its own order (the client dashboard's sections, 0256). */
export function useNavOrder(enabled: boolean, prefKey: string = NAV_ORDER_PREF_KEY) {
  const QUERY_KEY = ['pref', prefKey] as const;
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => cleanNavOrder((await getUserPref<unknown>(prefKey)).value),
    enabled,
    staleTime: 5 * 60_000,
  });
  const save = useMutation({
    mutationFn: (next: string[]) => setUserPref(prefKey, next.length ? next : null),
    // Drawn at once; a failed save puts the order back as the server has it.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      const prev = qc.getQueryData<string[]>(QUERY_KEY);
      qc.setQueryData(QUERY_KEY, next);
      return { prev };
    },
    onError: (_e, _next, ctx) => {
      if (ctx?.prev) qc.setQueryData(QUERY_KEY, ctx.prev);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return {
    order: q.data ?? [],
    /** False until the stored order has been asked for. */
    ready: !q.isPending,
    setOrder: (next: string[]) => save.mutate(next),
    reset: () => save.mutate([]),
  };
}
