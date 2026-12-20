// The order of the rows on the Work Orders list (Elise, 2026-12-20).
//
// With no column picked the list reads by Due Date, soonest first (and no
// date last), inside each group when it is grouped — the groups keep their own
// agreed order. A person may drag a row to another place; that order is their
// own (user_pref `wo.row_order`, a list of work-order ids, first to last), so
// nobody else's list moves. The API reads it and arranges the rows with
// `arrangeRows`, so paging, "select all" and the export follow it. A work
// order the order does not name (a new one, or one never on a page that was
// dragged) keeps its Due Date place. **Reset order**
// empties it. Pure: the API and the browser both read it.

export const ROW_ORDER_PREF_KEY = 'wo.row_order';
/** Ids kept in a person's order (a pref holds 32 KB); the last past it are dropped. */
export const ROW_ORDER_MAX = 700;
/** Past this many matching rows the list reads by Due Date alone. */
export const ROW_ORDER_LIST_MAX = 6000;
/** What the list reads by when no column is picked. */
export const DEFAULT_LIST_SORT = { field: 'fields.Due Date', dir: 'asc' as const };

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A stored order: work-order ids, first to last, no repeats, capped. Pure. */
export function cleanRowOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== 'string' || !ID_RE.test(v)) continue;
    const id = v.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= ROW_ORDER_MAX) break;
  }
  return out;
}

/**
 * The stored order after dragging `dragged` onto `target` on a page that
 * draws `shown` (that page's ids, in the order drawn): the page is rearranged
 * (the dragged row takes the target's place, as the drop line shows) and goes
 * back into the stored order where its first row already stood, so the rows
 * of other pages and views keep their places; a page never stored goes first.
 * Pure.
 */
export function movedRowOrder(stored: readonly string[], shown: readonly string[], dragged: string, target: string): string[] {
  const page = shown.map((s) => s.toLowerCase());
  const d = dragged.toLowerCase();
  const t = target.toLowerCase();
  const from = page.indexOf(d);
  const to = page.indexOf(t);
  if (from < 0 || to < 0 || from === to) return [...stored];
  const moved = page.filter((k) => k !== d);
  moved.splice(to, 0, d);
  const onPage = new Set(moved);
  const firstStored = stored.findIndex((s) => onPage.has(s));
  const rest = stored.filter((s) => !onPage.has(s));
  // Where the page's block goes in what is left: as many of the others as
  // stood before its first stored row.
  const at = firstStored < 0 ? 0 : stored.slice(0, firstStored).filter((s) => !onPage.has(s)).length;
  return cleanRowOrder([...rest.slice(0, at), ...moved, ...rest.slice(at)]);
}

/**
 * Every row of a list in the person's order: `usual` is every matching row in
 * the list's usual order (group first, then Due Date), each with its group
 * key; rows stay in their group. Inside a group the rows the order names take
 * the places those same rows hold in the usual order, in the order's sequence;
 * a row it does not name keeps its usual (Due Date) place. So a drag on one
 * page moves nothing on another, and a new work order lands by its Due Date.
 * Pure.
 */
export function arrangeRows(usual: readonly { id: string; group?: string | null }[], order: readonly string[]): string[] {
  const out = usual.map((r) => r.id);
  if (order.length === 0) return out;
  const rank = new Map(order.map((id, i) => [id.toLowerCase(), i]));
  // Rows arrive grouped (the group leads the sort), so a group is a run.
  let start = 0;
  while (start < usual.length) {
    const g = usual[start].group ?? null;
    let end = start;
    while (end < usual.length && (usual[end].group ?? null) === g) end++;
    const slots: number[] = [];
    for (let i = start; i < end; i++) if (rank.has(out[i].toLowerCase())) slots.push(i);
    const named = slots.map((i) => out[i]).sort((a, b) => (rank.get(a.toLowerCase()) ?? 0) - (rank.get(b.toLowerCase()) ?? 0));
    slots.forEach((slot, k) => (out[slot] = named[k]));
    start = end;
  }
  return out;
}
