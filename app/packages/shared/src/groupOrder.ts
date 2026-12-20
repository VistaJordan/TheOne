// The order of the groups on a grouped Work Orders list, picked by dragging
// (Elise, 2026-12-14). Each person keeps their own order (user_pref
// `wo.group_order`), one per grouping field (`status`, `client`, …), so the
// same order shows on every view and tab grouped by that field and nobody
// else's list moves. The API sorts by it (`group_order` on the list read), so
// paging follows the order too; a group the order does not name (a new client,
// a status added later) comes after the named ones, in its usual place.
// Pure: the API and the browser both read it.

export const GROUP_ORDER_PREF_KEY = 'wo.group_order';
/** The "(empty)" group, as the order stores it (an empty value and no value
    are one group to a reader). */
export const EMPTY_GROUP_KEY = '';
/** Groups past this are left in their usual place. */
export const GROUP_ORDER_MAX = 500;
const KEY_MAX = 300;

/** One grouping's order: the group keys, first to last, no repeats. Pure. */
export function cleanGroupOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== 'string' || v.length > KEY_MAX || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= GROUP_ORDER_MAX) break;
  }
  return out;
}

/** The stored pref read as {grouping field → order}; anything else dropped. */
export function cleanGroupOrders(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [field, order] of Object.entries(value as Record<string, unknown>)) {
    const clean = cleanGroupOrder(order);
    if (field && clean.length) out[field] = clean;
  }
  return out;
}

/** A group's key as the order stores it: null and '' are the empty group. */
export function groupOrderKey(key: string | null | undefined): string {
  return key == null ? EMPTY_GROUP_KEY : key;
}

/**
 * The order after dropping `dragged` on `target`: `shown` is every group in
 * the order the list draws them now (the whole set, not one page), and the
 * dragged one takes the target's place — before it when dragged up, after it
 * when dragged down, as the drop line shows. Pure.
 */
export function movedGroupOrder(shown: string[], dragged: string, target: string): string[] {
  const from = shown.indexOf(dragged);
  const to = shown.indexOf(target);
  if (from < 0 || to < 0 || from === to) return shown;
  const next = shown.filter((k) => k !== dragged);
  next.splice(to, 0, dragged);
  return next;
}

/**
 * Elise, 2026-12-20 · a person's order with every group it does not name put
 * in its usual place: right after the nearest group before it (in `usual`)
 * that the order holds, else right before the nearest one after it, else at
 * the end. A group the order already names keeps its place. So a status that
 * had no work orders when the person dragged the groups shows where it
 * belongs once it gets some, not at the bottom. Pure.
 */
export function completeGroupOrder(order: readonly string[], usual: readonly string[]): string[] {
  const out = [...order];
  const has = new Set(out);
  for (let i = 0; i < usual.length; i++) {
    const g = usual[i];
    if (has.has(g)) continue;
    let at = -1;
    for (let j = i - 1; j >= 0 && at < 0; j--) {
      const k = out.indexOf(usual[j]);
      if (k >= 0) at = k + 1;
    }
    for (let j = i + 1; j < usual.length && at < 0; j++) {
      const k = out.indexOf(usual[j]);
      if (k >= 0) at = k;
    }
    if (at < 0) at = out.length;
    out.splice(at, 0, g);
    has.add(g);
  }
  return out;
}
