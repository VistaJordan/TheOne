// A grouped Work Orders list (Elise, 2026-12-24): every group shows on one
// screen with its true count, folded; opening one loads its first
// GROUP_ROWS_STEP rows and **Show more** the next ones. The page sends the
// groups it has open (`open_groups`, a group's key → how many rows of it) and
// the API answers all of them in one read. Pure: both sides read it.

import type { WoFilterRule, WoFilterSet } from './index';

/** Rows a group loads when it opens, and what Show more adds. */
export const GROUP_ROWS_STEP = 50;
/** The most rows one group, and one grouped read, answers. */
export const GROUP_ROWS_MAX = 5000;
/** The most groups open at once. */
export const OPEN_GROUPS_MAX = 500;

const STATUS_FIELDS = new Set(['status', 'status_group']);
type Rules = Pick<WoFilterSet, 'match'> & { rules: WoFilterRule[] };

/**
 * What a filter set says about the STATUS alone, so a list grouped by Status
 * can add the statuses with no work orders at 0 without naming one the filter
 * itself leaves out (Invoiced on the Active tab would read "0", which is not
 * true). Null = the filter allows every status. AND binds tighter than OR, as
 * in compileFilters: one alternative that says nothing of the status allows
 * them all.
 */
export function statusOnlyFilters(set: Rules | null | undefined): Rules | null {
  const rules = set?.rules ?? [];
  if (!set || rules.length === 0) return null;
  const joined = rules.some((r) => r.join);
  const groups: WoFilterRule[][] = [];
  rules.forEach((r, i) => {
    const or = joined ? r.join === 'or' : set.match === 'any';
    if (i === 0 || or) groups.push([r]);
    else groups[groups.length - 1].push(r);
  });
  const out: WoFilterRule[] = [];
  for (const g of groups) {
    const kept = g.filter((r) => STATUS_FIELDS.has(r.field));
    if (kept.length === 0) return null;
    kept.forEach((r, i) => out.push({ ...r, join: i === 0 ? 'or' : 'and' }));
  }
  return { match: 'all', rules: out };
}
