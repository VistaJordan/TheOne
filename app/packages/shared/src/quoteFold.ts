// Elise, 2026-12-09 · proposed work becomes incurred work.
//
// When a manager marks a quote under the NTE as correct, or the client approves
// one (above the NTE), the option being done is MOVED into the Incurred
// section: its lines, its "Required is to…" lines, its specs and its note. The
// option itself is removed, so the quote shows one Incurred list and an empty
// proposed part. The quote keeps its corrected / client-approved status (the
// Ops Completed gate is not held up); **Add proposed work** opens a new empty
// option and puts the quote back in draft, to be submitted for correction
// again, until the work order reaches Ops Completed.
//
// Pure: the API's fold (services/quotes.ts `foldOptionIntoIncurred`) and the
// tests read these.

import { QUOTE_SCOPE_LAST_LINE } from './quoteDefaults';

/** The builder's button that opens the next proposed part. */
export const ADD_PROPOSED_WORK_LABEL = 'Add proposed work';

/** Mark as correct on a quote under the NTE with several options. */
export const QUOTE_CORRECT_OPTION_REQUIRED_TEXT =
  'This quote has several options — pick the one being done (open the quote to choose)';

/** The chip the builder draws once the work moved. */
export const PROPOSED_MOVED_TO_INCURRED_TEXT = 'Proposed work moved to Incurred';

/** Did the dispatcher put anything in this option? Lines, or a scope line
    with text. An empty option is never moved and never asks to be picked. */
export function optionHasContent(section: {
  lines?: readonly unknown[] | null;
  scope_lines?: readonly (string | null | undefined)[] | null;
}): boolean {
  if ((section.lines?.length ?? 0) > 0) return true;
  return (section.scope_lines ?? []).some((l) => typeof l === 'string' && l.trim() !== '');
}

/**
 * Incurred's scope lines with the option's added: each non-blank option line
 * not already there (case and spacing ignored), placed before Incurred's
 * closing "Clean the working area" when it ends with it, else at the end.
 * Blank lines of the option are dropped; Incurred's own are kept as they are.
 */
export function mergeScopeLines(
  incurred: readonly (string | null | undefined)[],
  option: readonly (string | null | undefined)[],
): string[] {
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const out = incurred.map((l) => (typeof l === 'string' ? l : ''));
  const seen = new Set(out.filter((l) => l.trim() !== '').map(key));
  const adding: string[] = [];
  for (const raw of option) {
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const k = key(raw);
    if (seen.has(k)) continue;
    seen.add(k);
    adding.push(raw.trim());
  }
  if (adding.length === 0) return out;
  // Where the closing line sits (the last line with text).
  let lastText = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].trim() !== '') {
      lastText = i;
      break;
    }
  }
  if (lastText >= 0 && key(out[lastText]) === key(QUOTE_SCOPE_LAST_LINE)) {
    return [...out.slice(0, lastText), ...adding, ...out.slice(lastText)];
  }
  return [...out, ...adding];
}

/**
 * Elise, 2026-12-16 · the client may approve several options of a round. They
 * price as ONE option: the first picked one takes the lines of them all, the
 * other picked ones drop out, so the total is incurred + all of them, taxed
 * once. With one picked the sections come back as they were.
 */
export function mergePickedOptions<S extends { lines: readonly unknown[] }>(
  sections: readonly S[],
  picked: (section: S) => boolean,
): S[] {
  const chosen = sections.filter(picked);
  if (chosen.length < 2) return [...sections];
  const lines = chosen.flatMap((s) => [...s.lines]);
  return sections
    .filter((s) => s === chosen[0] || !chosen.includes(s))
    .map((s) => (s === chosen[0] ? ({ ...s, lines } as S) : s));
}

/** "Option A", "Option A and Option B", "Option A, Option B and Option C". */
export function joinOptionLabels(labels: readonly string[]): string {
  if (labels.length < 2) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** Two free texts as one: both kept, on their own lines; a blank side drops
    out; the same text twice is kept once. Null when nothing is left. */
export function joinSectionText(a: string | null | undefined, b: string | null | undefined): string | null {
  const x = (a ?? '').trim();
  const y = (b ?? '').trim();
  if (!x) return y || null;
  if (!y || x === y) return x;
  return `${x}\n${y}`;
}
