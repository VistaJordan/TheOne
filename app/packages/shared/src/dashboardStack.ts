// Columns stacked by a second field (Elise, 2026-12-04): work orders received
// per day, split by client. The API hands over one row per (column, part) and
// this folds them: the newest (or biggest) columns, the biggest parts, and one
// "Other" part for the rest, so every column still adds up.
//
// 2026-12-08 (Elise): a card the whole width of the board names every part it
// can (up to STACK_MAX_SERIES_FULL, one hue each); only past that do the
// smallest fold into Other. A narrower card keeps STACK_MAX_SERIES.

/** One hue per named part on a half or quarter card; the rest wear the neutral (chartPalette.ts). */
export const STACK_MAX_SERIES = 8;
/** A full-width card has room for this many named parts (the palette's slots). */
export const STACK_MAX_SERIES_FULL = 24;
/** The tail part's name on a stacked card. */
export const STACK_OTHER_LABEL = 'Other';

/** How many named parts a stacked card of this width draws. */
export function stackSeriesMax(width: string | null | undefined): number {
  return width === 'full' ? STACK_MAX_SERIES_FULL : STACK_MAX_SERIES;
}

export interface WidgetStackColumn {
  value: string | null;
  n: number;
  /** One figure per series, then the rest. */
  parts: number[];
}

export interface WidgetStack {
  series: (string | null)[];
  columns: WidgetStackColumn[];
}

export interface StackRow {
  x: string | null;
  s: string | null;
  n: number;
}

const blank = (v: string | null) => (v === null || v.trim() === '' ? null : v);

export function foldStack(
  rows: StackRow[],
  opts: { limit: number; overTime: boolean; maxSeries?: number },
): WidgetStack & { other: number } {
  const byColumn = new Map<string | null, number>();
  for (const r of rows) byColumn.set(blank(r.x), (byColumn.get(blank(r.x)) ?? 0) + r.n);
  const all = [...byColumn.entries()].sort((a, b) =>
    opts.overTime ? String(b[0]).localeCompare(String(a[0])) : b[1] - a[1] || String(a[0]).localeCompare(String(b[0])),
  );
  const kept = all.slice(0, opts.limit);
  const other = all.slice(opts.limit).reduce((n, [, v]) => n + v, 0);
  if (opts.overTime) kept.reverse(); // newest kept, read left to right

  const shown = new Set(kept.map(([v]) => v));
  const bySeries = new Map<string | null, number>();
  for (const r of rows) if (shown.has(blank(r.x))) bySeries.set(blank(r.s), (bySeries.get(blank(r.s)) ?? 0) + r.n);
  const series = [...bySeries.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, opts.maxSeries ?? STACK_MAX_SERIES)
    .map(([v]) => v);

  const at = new Map(series.map((v, i) => [v, i]));
  const columns = new Map(kept.map(([value, n]) => [value, { value, n, parts: Array<number>(series.length + 1).fill(0) }]));
  for (const r of rows) {
    const col = columns.get(blank(r.x));
    if (col) col.parts[at.get(blank(r.s)) ?? series.length] += r.n;
  }
  return { series, columns: [...columns.values()], other };
}

/**
 * Which hue each part wears, the same on every card of a board: a client that
 * is green by day is green by week. `boards` holds every card's parts for one
 * field, biggest first; a card's leftovers take the hues it is not using.
 */
export function stackSlots(mine: (string | null)[], everyCard: (string | null)[][]): number[] {
  const home = new Map<string, number>();
  const deepest = Math.max(0, ...everyCard.map((c) => c.length));
  for (let rank = 0; rank < Math.min(deepest, STACK_MAX_SERIES_FULL); rank++) {
    for (const card of everyCard) {
      const v = card[rank];
      if (v != null && !home.has(v) && home.size < STACK_MAX_SERIES_FULL) home.set(v, home.size);
    }
  }
  const used = new Set(mine.map((v) => (v === null ? undefined : home.get(v))).filter((n) => n !== undefined));
  const free = Array.from({ length: STACK_MAX_SERIES_FULL }, (_, i) => i).filter((i) => !used.has(i));
  return mine.map((v) => (v === null ? -1 : (home.get(v) ?? free.shift() ?? -1)));
}
