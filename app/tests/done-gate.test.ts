/* Completion in two statuses (Elise, 2026-12-03). Done needs only the
 * check-out; Ops Completed needs everything else the dispatcher owes; billing
 * starts from Ops Completed. The vocabulary half, the database half as source
 * text (services/statusGates.ts), and what follows: the ClickUp flag, the
 * quote and the migration. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DONE_STATUS_NAME,
  FINAL_COST_KEY,
  OPS_COMPLETED_STATUS_NAME,
  costFilled,
  describeStatusGate,
  gateHoldingField,
  opsGateMissing,
  quoteCorrected,
  statusGateFor,
  statusGateTag,
  statusNameToday,
} from '../packages/shared/src/statusGates';
import { completionProofMissing } from '../packages/shared/src/attachments';
import { PHASE_BY_STATUS_NAME, allowedWoActions } from '../packages/shared/src/index';
import { CLICKUP_GREY_FLAG, flagMove } from '../apps/api/src/lib/clickupValues';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('which gate stands in front of which status', () => {
  it('Done asks for the check-out, Ops Completed for the rest, billing for Ops Completed', () => {
    expect(statusGateFor(DONE_STATUS_NAME)).toBe('done');
    expect(statusGateFor('  done ')).toBe('done');
    expect(statusGateFor(OPS_COMPLETED_STATUS_NAME, 'Done')).toBe('ops');
    expect(statusGateFor('Ready to Invoice', 'Done')).toBe('billing');
    expect(statusGateFor('Ready to Invoice', 'Ops Completed')).toBeNull();
    expect(statusGateFor('Invoiced', 'Ready to Invoice')).toBeNull();
    expect(statusGateFor('Job Sched')).toBeNull();
  });
  it('history rows from before the rename still read as Done', () => {
    expect(statusNameToday('Done / Incurred')).toBe('Done');
    expect(statusNameToday('Open')).toBe('Open');
    expect(PHASE_BY_STATUS_NAME['Ops Completed']).toBe('Done');
  });
});

describe('what Ops Completed needs', () => {
  const ok = { visitComplete: true, quoteFilled: true, quoteSubmitted: true, quoteCorrected: true, clientApprovalOwed: false, paid: true, proof: { bfi: false, approvedKinds: ['after', 'signoff'] } };
  it('is empty when everything is in place', () => {
    expect(opsGateMissing(ok)).toEqual([]);
  });
  it('lists what is absent, in order', () => {
    expect(opsGateMissing({ visitComplete: false, quoteFilled: false, quoteSubmitted: false, quoteCorrected: false, clientApprovalOwed: false, paid: false, proof: { bfi: null, approvedKinds: [] } })).toEqual([
      'visit', 'quote', 'payment', 'after_photo', 'signoff',
    ]);
    expect(opsGateMissing({ ...ok, quoteSubmitted: false, quoteCorrected: false })).toEqual(['quote_submitted']);
    expect(opsGateMissing({ ...ok, quoteCorrected: false })).toEqual(['quote_corrected']);
    expect(opsGateMissing({ ...ok, clientApprovalOwed: true })).toEqual(['quote_client_approved']);
  });
  it('a standard job needs the after photo and the sign-off; a BFI job the before photo and the sign-off', () => {
    expect(completionProofMissing(false, ['after'])).toEqual(['signoff']);
    expect(completionProofMissing(false, ['before', 'signoff'])).toEqual(['after_photo']);
    expect(completionProofMissing('true', ['after', 'signoff'])).toEqual(['bfi_proof']);
    expect(completionProofMissing(true, ['before', 'signoff'])).toEqual([]);
  });
  it('a submitted quote is not enough: a manager has corrected it', () => {
    for (const q of [null, 'draft', 'pending_correction', 'pending_approval']) expect(quoteCorrected(q), String(q)).toBe(false);
    for (const q of ['approved', 'sent', 'client_approved', 'client_declined']) expect(quoteCorrected(q), q).toBe(true);
  });
});

describe('costFilled', () => {
  it('rejects nothing, blanks and words; zero and money-shaped text count', () => {
    for (const v of [null, undefined, '', '   ', 'TBD', true, NaN]) expect(costFilled(v)).toBe(false);
    for (const v of [0, 1610, '0', '$1,610.00', ' 250 ']) expect(costFilled(v)).toBe(true);
    expect(FINAL_COST_KEY).toBe('34. Cost');
  });
});

describe('the sentence and the tag name only what is missing', () => {
  it('one line per step', () => {
    expect(describeStatusGate('done', 'Done')).toBe('Missing step:\n- Must CICO');
    expect(describeStatusGate('billing', 'Ready to Invoice')).toBe('Missing step:\n- Must be Ops Completed first');
    expect(describeStatusGate('ops', 'Ops Completed', ['quote_submitted', 'signoff'])).toBe(
      'Missing steps:\n- Must submit the quote\n- Must add the approved sign-off',
    );
  });
  it('keeps the tags short', () => {
    expect(statusGateTag('done', ['visit'])).toBe('Needs check-out');
    expect(statusGateTag('ops', ['quote_corrected'])).toBe('Needs quote corrected');
    expect(statusGateTag('ops', ['visit', 'quote'])).toBe('Not ready');
    expect(statusGateTag('billing', ['ops_completed'])).toBe('Needs Ops Completed');
    expect(statusGateTag('quote')).toBe('Needs quote');
    expect(statusGateTag('parts')).toBe('Needs parts');
  });
});

describe('the quote can still be written in Done', () => {
  it('open in Done, closed from Ops Completed on', () => {
    for (const a of ['quote.create', 'quote.edit', 'quote.submit'] as const) {
      expect(allowedWoActions('Done', 'Done')[a].allowed, a).toBe(true);
      expect(allowedWoActions('Ops Completed', 'Done')[a].allowed, a).toBe(false);
    }
  });
});

describe('ClickUp: the status stays, the flag turns grey', () => {
  it('grey once on Ops Completed, kept while billed, taken off when it goes back to work', () => {
    expect(CLICKUP_GREY_FLAG).toBe(4);
    expect(flagMove('Ops Completed', false)).toBe('grey');
    expect(flagMove('Ops Completed', true)).toBeNull();
    expect(flagMove('Ready to Invoice', true)).toBeNull();
    expect(flagMove('Done', true)).toBe('clear');
    expect(flagMove('Open', true)).toBe('clear');
    // A flag OBI did not set is never touched.
    expect(flagMove('Done', false)).toBeNull();
    expect(flagMove('Open', false)).toBeNull();
  });
  it('moved back out of Ops Completed, the grey comes off whoever set it (Elise, 2026-12-29)', () => {
    for (const s of ['Done', 'BFI', 'Dispatcher Completed', 'Open']) expect(flagMove(s, false, true)).toBe('clear');
    expect(flagMove('Invoiced', false, true)).toBeNull();
    const svc = read('apps/api/src/services/clickup.ts');
    // Once per move back: a flag set afterwards is somebody's own.
    expect(svc).toContain('pushed[FLAG_KEY] !== seen');
    expect(svc).toContain('await followFlag(t.id, id, t.status_name, pushed)');
  });
  it("clears only a flag that is still grey", () => {
    const svc = read('apps/api/src/services/clickup.ts');
    expect(svc).toContain('if (Number(now.priority?.id) === CLICKUP_GREY_FLAG) await updateTask(cuTaskId, { priority: null });');
  });
});

describe('0194', () => {
  const sql = read('packages/db/migrations/0194_ops_completed.sql');
  it('marks the work orders already there before renaming the status', () => {
    expect(sql.indexOf('SET done_before_ops = true')).toBeLessThan(sql.indexOf("SET name = 'Done'"));
    expect(sql).toContain('BEFORE UPDATE OF status_id ON task');
  });
  it('they are billed from Done; nobody else is', () => {
    const gates = read('apps/api/src/services/statusGates.ts');
    expect(gates).toContain("return isDoneStatus(currentStatusName) && pending.done_before_ops ? [] : ['ops_completed'];");
  });
});
