/* 0278 (Elise, 2026-12-29) — On hold: more is still to be added to the job, so
 * it does not move to Dispatcher Completed or Ops Completed by itself, and one
 * already in Dispatcher Completed goes back to Done (or BFI). */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FIELD_SECTIONS,
  ON_HOLD_KEY,
  ON_HOLD_NOTE_KEY,
  describeStatusGate,
  dispatcherCompletedReady,
  fieldPermKey,
  onHoldProblem,
  opsGateMissing,
} from '../packages/shared/src';
import { finishedStatusTarget } from '../apps/api/src/services/opsAuto';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const ready = {
  visitComplete: true,
  quoteFilled: true,
  quoteSubmitted: true,
  quoteCorrected: true,
  clientApprovalOwed: false,
  paid: true,
  proof: { bfi: false, approvedKinds: ['after', 'signoff'] },
};
const base = { quoteStatus: 'approved', personLeft: null, backTo: 'Done' };

describe('a job on hold', () => {
  it('is never ready for Ops Completed or Dispatcher Completed', () => {
    expect(opsGateMissing(ready)).toEqual([]);
    expect(opsGateMissing({ ...ready, onHold: true })).toEqual(['on_hold']);
    const waiting = opsGateMissing({ ...ready, quoteCorrected: false, onHold: true });
    expect(dispatcherCompletedReady(waiting, 'pending_correction')).toBe(false);
  });
  it('stays in Done and BFI, whatever else is in', () => {
    for (const current of ['Done', 'BFI']) {
      expect(finishedStatusTarget({ ...base, current, missing: ['on_hold'] })).toBeNull();
      expect(finishedStatusTarget({ ...base, current, missing: ['on_hold', 'quote_corrected'], quoteStatus: 'pending_correction' })).toBeNull();
      expect(finishedStatusTarget({ ...base, current, missing: [] })).toBe('Ops Completed');
    }
  });
  it('goes back from Dispatcher Completed to where it came from', () => {
    for (const backTo of ['Done', 'BFI']) {
      expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: ['on_hold', 'quote_corrected'], quoteStatus: 'pending_correction', backTo })).toBe(backTo);
      expect(finishedStatusTarget({ ...base, current: 'Dispatcher Completed', missing: ['on_hold'], backTo })).toBe(backTo);
    }
  });
  it('goes back from Ops Completed too, and nothing else moves out of it', () => {
    for (const backTo of ['Done', 'BFI']) {
      expect(finishedStatusTarget({ ...base, current: 'Ops Completed', missing: ['on_hold'], backTo })).toBe(backTo);
    }
    expect(finishedStatusTarget({ ...base, current: 'Ops Completed', missing: ['quote_corrected'], quoteStatus: 'pending_correction' })).toBeNull();
  });
  it('in Ops Completed is a manager\'s or a super admin\'s; once invoicing starts, nobody\'s', () => {
    for (const role of ['atl', 'tl', 'am', 'admin']) expect(onHoldProblem('Ops Completed', role, false)).toBeNull();
    for (const role of ['om_probation', 'om', 'senior_om', 'oa', null]) {
      expect(onHoldProblem('Ops Completed', role, false)).toContain('Only an ATL, TL, AM or Admin');
      expect(onHoldProblem('Done', role, false)).toBeNull();
      expect(onHoldProblem('Dispatcher Completed', role, false)).toBeNull();
    }
    expect(onHoldProblem('Ops Completed', null, true)).toBeNull();
    expect(onHoldProblem('Ready to Invoice', 'admin', true)).toContain('already being invoiced');
  });
  it('says why a move by hand is refused', () => {
    expect(describeStatusGate('ops', 'Ops Completed', ['on_hold'])).toContain('Must remove the hold');
  });
});

describe('where it is wired', () => {
  it('a change of the tick asks the mover at once, and a hold taken off beats an earlier move by hand', () => {
    const a = read('apps/api/src/services/automations.ts');
    expect(a.indexOf('await autoFinishedStatus(event.taskId)')).toBeGreaterThan(0);
    // Before the "no rules" early return, or it would never run without rules.
    expect(a.indexOf('await autoFinishedStatus(event.taskId)')).toBeLessThan(a.indexOf('if (rules.rows.length === 0) return;'));
    expect(read('apps/api/src/services/opsAuto.ts')).toContain('AND h.field = $5 AND h.id > a.id) THEN NULL');
  });
  it('who may tick it is asked in the editor and in bulk', () => {
    expect(read('apps/api/src/services/woFieldValues.ts')).toContain('await assertMayPutOnHold([task.id], actorId, tx)');
    expect(read('apps/api/src/services/woBulk.ts')).toContain('await assertMayPutOnHold(ids, actorId)');
  });
  it('the way back is not refused for a missing check-out', () => {
    expect(read('apps/api/src/services/workOrders.ts')).toContain("if (source !== 'on_hold') await assertStatusGate(");
  });
  it('the fields: Overview section, never client-safe, seed in step, not sent to ClickUp', () => {
    const mig = read('packages/db/migrations/0278_on_hold.sql');
    const seed = read('packages/db/src/seed.ts');
    for (const k of [ON_HOLD_KEY, ON_HOLD_NOTE_KEY]) {
      expect(fieldPermKey(`fields.${k}`)).toBe(`work_orders/fields/overview/fields.${k}`);
      expect(FIELD_SECTIONS.some((s) => s.keys.includes(`fields.${k}`))).toBe(true);
      expect(mig).toContain(`'work_orders/fields/overview/fields.${k}'`);
      expect(seed).toContain(`{ key: '${k}',`);
      expect(read('apps/api/src/services/clickup.ts')).toContain(`'fields.${k}'`);
    }
    expect(mig).toContain("client_safe = false WHERE key IN ('On Hold', 'On Hold Note')");
    expect(mig).toContain("('om_probation', 'om', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin')");
  });
});
