// Elise, 2026-12-20 · a status missing from a person's dragged order (it had
// no work orders when they dragged) takes its agreed place, not the bottom.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATUS_GROUPING_ORDER, completeGroupOrder } from '@theone/shared';

const USUAL = [...STATUS_GROUPING_ORDER, 'Ready to Invoice', 'Invoiced', 'Cancelled / Postponed'];

describe('completeGroupOrder', () => {
  it('leaves the usual order alone when nothing was dragged', () => {
    expect(completeGroupOrder([], USUAL)).toEqual(USUAL);
  });

  it('keeps what the person dragged and slots the rest in by their neighbours', () => {
    // Elay's saved order lacks Waiting for Advice, BFI, Dispatcher Completed…
    const elay = ['Open', 'Assessment Sched', 'On Site (Assessment)', 'On Site (Job)', 'Job Sched', 'Return Trip Needed',
      'Waiting for Quote', 'Approved', 'Waiting for Parts', 'Done', 'Waiting for Approval', 'Quote Ready', 'Ops Completed',
      'Ready to Invoice', 'Invoiced', 'Cancelled / Postponed'];
    const out = completeGroupOrder(elay, USUAL);
    expect(out.filter((g) => elay.includes(g))).toEqual(elay);
    expect(new Set(out)).toEqual(new Set([...USUAL, ...elay]));
    // Waiting for Advice follows Waiting for Approval, its agreed neighbour.
    expect(out.indexOf('Waiting for Advice')).toBe(out.indexOf('Waiting for Approval') + 1);
    // BFI and Dispatcher Completed follow Done, not the bottom.
    expect(out.slice(out.indexOf('Done') + 1, out.indexOf('Done') + 3)).toEqual(['BFI', 'Dispatcher Completed']);
    expect(out[out.length - 1]).toBe('Cancelled / Postponed');
  });

  it('a missing first group goes before its nearest neighbour', () => {
    expect(completeGroupOrder(['Return Trip Needed', 'Waiting for Quote'], ['Open', 'Waiting for Quote', 'Return Trip Needed']))
      .toEqual(['Return Trip Needed', 'Open', 'Waiting for Quote']);
  });

  it('the list, the counts and the margin sort all fill the gaps for Status', () => {
    const src = readFileSync(join(__dirname, '../apps/api/src/services/workOrders.ts'), 'utf8');
    expect(src).toContain("if (f.group_by === 'status') order = completeGroupOrder(order, await statusesInUsualOrder());");
    expect(src.match(/await pickedGroupRankSql\(/g)?.length).toBe(3);
  });
});
