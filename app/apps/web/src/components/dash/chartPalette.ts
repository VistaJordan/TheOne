/* The chart palette (0042) — deliberately its own module, with NO import of
 * Recharts.
 *
 * WidgetCard needs the colours and the row shape to draw a table and to build
 * its legend, but a table must not drag a charting library onto a page that
 * has no chart on it. Anything both the card and the chart need lives here;
 * anything that draws lives in WidgetCharts, which is loaded lazily. Import
 * from the wrong side and the code-splitting quietly stops working (the
 * bundle grows by ~400KB and nothing else complains).
 *
 * Hues are handed out IN ORDER from the theme's eight chart tokens and never
 * cycled: a ninth bucket has already been folded into "other" by the API, and
 * "other" wears a neutral so it never reads as one more category.
 */

/** The first eight are every card's; 9-24 exist for a stacked card set to
    name every part (`stack_all`); past 24 they reuse them (stackSlots). */
const SLOTS = Array.from({ length: 24 }, (_, i) => `var(--chart-${i + 1})`);
/** The hues an ordinary card cycles through (colorFor). */
const BASE_SLOTS = 8;

export const CHART_OTHER = 'var(--chart-other)';

export function colorFor(index: number, value: string | null): string {
  // "Not set" is not a category: it wears the neutral so it never competes
  // with a real one for a hue.
  if (value === null) return CHART_OTHER;
  return SLOTS[index % BASE_SLOTS];
}

/** A slot handed out by stackSlots (shared); none left = the neutral. */
export function colorAt(slot: number): string {
  return SLOTS[slot] ?? CHART_OTHER;
}

/** Columns split by a second field, ready to draw. */
export interface StackedChart {
  parts: { name: string; raw: string | null; color: string; rest: boolean }[];
  columns: { name: string; raw: string | null; total: number; values: number[] }[];
  /** Short labels (days): drawn flat rather than at an angle. */
  flat: boolean;
  average: number | null;
  /** 2026-12-10 · the parts side by side instead of on top of each other. */
  grouped?: boolean;
  /** A column (by its raw value) and part (by index) left faint while the
      board is filtered by another part of this card. */
  dim?: (column: string | null, part: number) => boolean;
}

/** One drawn mark: its label, its number, the raw value behind it (for the
    drill-through), and the hue it was assigned. */
export interface ChartDatum {
  name: string;
  value: number;
  raw: string | null;
  color: string;
  /** 2026-12-10 · drawn faint: the board is filtered by another part. */
  dim?: boolean;
  /** 2026-12-10 · the line's figure on a bars-and-line card. */
  value2?: number;
}

/** The label the tail bucket carries, in one place — the card tests for it to
    decide whether a click can filter to a single value. */
export const EVERYTHING_ELSE = 'Everything else';
