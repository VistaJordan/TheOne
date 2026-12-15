// Reopened in ClickUp (Elise, 2026-12-02): a task leaving a finished status
// for a live one is followed by OBI. Pure rules + source pins; no database.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clickUpBillingMove, clickUpInvoicedExtras, isClickUpInvoicedNotPaid, clickUpReopenChoices, clickUpReopenMove, clickUpTaskChoice, isClickUpFinishedStatus, CLICKUP_FINISHED_STATUS_NAMES } from '../packages/shared/src/clickupInbound.js';
import { dueOnReceivedDay, obiStatusNameFor } from '../apps/api/src/services/clickupReopen.js';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const status = (before: string, after: string) => ({ field: 'status', before: { status: before }, after: { status: after } });

const OBI = [
  'Open', 'Assessment Sched', 'On Site (Assessment)', 'Job Sched', 'On Site (Job)', 'PM Sched', 'Return Trip Needed',
  'Waiting for Quote', 'Quote Ready', 'Waiting for Parts', 'Please Order Parts', 'Waiting for Advice', 'Waiting for Approval',
  'Approved', 'Ready to Invoice', 'Done', 'Invoiced', 'Invoiced Not Paid', 'Cancelled / Postponed',
];

describe('which ClickUp statuses are finished', () => {
  it('the seven of the Done and Closed groups, however they are written', () => {
    expect(CLICKUP_FINISHED_STATUS_NAMES).toHaveLength(7);
    for (const s of ['!! READY TO INVOICE', 'DONE/INCURRED', 'Paid', 'done not invoiced', 'INVOICED', '!! CANCELED/POSTPONED', 'Canceled', 'cancelled']) {
      expect(isClickUpFinishedStatus(s), s).toBe(true);
    }
  });
  it('live statuses are not, nor "invoiced not paid"', () => {
    for (const s of ['open', 'return trip needed', '<< invoiced not paid >>', 'job scheduled', '', null]) {
      expect(isClickUpFinishedStatus(s), String(s)).toBe(false);
    }
  });
});

describe('only a move out of a finished status is watched', () => {
  it('finished → live is the move', () => {
    expect(clickUpReopenMove([status('done/incurred', 'open')])).toEqual({ from: 'done/incurred', to: 'open' });
    expect(clickUpReopenMove([status('!! canceled/postponed', 'return trip needed')])).toEqual({ from: '!! canceled/postponed', to: 'return trip needed' });
  });
  it('live → live, live → finished and finished → finished are not', () => {
    expect(clickUpReopenMove([status('open', 'job scheduled')])).toBeNull();
    expect(clickUpReopenMove([status('job ongoing', 'done/incurred')])).toBeNull();
    expect(clickUpReopenMove([status('done/incurred', 'invoiced')])).toBeNull();
  });
  it('other changes, or none, are not', () => {
    expect(clickUpReopenMove(undefined)).toBeNull();
    expect(clickUpReopenMove([{ field: 'custom_field', custom_field: { name: '34. Cost' } }])).toBeNull();
    expect(clickUpReopenMove([{ field: 'status' }])).toBeNull();
  });
  it('the last status change of a delivery decides', () => {
    expect(clickUpReopenMove([status('done/incurred', 'open'), status('open', 'done/incurred')])).toBeNull();
  });
});

describe("ClickUp's status → OBI's", () => {
  it('through the alias table, else by name', () => {
    expect(obiStatusNameFor('open', OBI)).toBe('Open');
    expect(obiStatusNameFor('RETURN TRIP NEEDED', OBI)).toBe('Return Trip Needed');
    expect(obiStatusNameFor('job ongoing', OBI)).toBe('On Site (Job)');
    expect(obiStatusNameFor('assessment scheduled', OBI)).toBe('Assessment Sched');
    expect(obiStatusNameFor('!! waiting for approval', OBI)).toBe('Waiting for Approval');
    expect(obiStatusNameFor('<< invoiced not paid >>', OBI)).toBe('Invoiced Not Paid');
  });
  it('emergency is Open; a status OBI lacks is nothing', () => {
    expect(obiStatusNameFor('emergency', OBI)).toBe('Open');
    expect(obiStatusNameFor('some new status', OBI)).toBeNull();
    expect(obiStatusNameFor('', OBI)).toBeNull();
  });
});

describe('what keeps the rest as it was', () => {
  const svc = read('apps/api/src/services/clickupReopen.ts');
  const inbound = read('apps/api/src/services/clickupInbound.ts');
  it('the reopen file never calls ClickUp', () => {
    expect(svc).not.toMatch(/clickupApi/);
    expect(svc).not.toMatch(/\bfetch\(/);
  });
  it('every write is stamped via clickup, which the outbound sync never forwards', () => {
    const calls = svc.match(/logTaskChanges\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) expect(c).toMatch(/'clickup'\)$/);
    expect(read('apps/api/src/lib/clickupValues.ts')).toMatch(/CLICKUP_BACKGROUND_VIAS[^\n]*'clickup'/);
  });
  it('a work order made here is linked to its task in the same transaction', () => {
    expect(svc).toMatch(/INSERT INTO clickup_link \(task_id, clickup_task_id, clickup_url, clickup_custom_id, matched_existing, dirty\)/);
  });
  it("brings the task's SharePoint Link when the work order is created, never when it only moves status", () => {
    const create = svc.slice(svc.indexOf('async function createFromTask'));
    expect(create).toMatch(/if \(link\) bag\[SHAREPOINT_LINK_FIELD_KEY\] = link;/);
    // Before the audit rows are built, so the link is in the Logs too.
    expect(create.indexOf('bag[SHAREPOINT_LINK_FIELD_KEY]')).toBeLessThan(create.indexOf('const filled ='));
    expect(svc.slice(svc.indexOf('export async function moveStatus'), svc.indexOf('async function createFromTask'))).not.toMatch(/SHAREPOINT_LINK/);
  });
  it('runs only behind the ClickUp → OBI switch, and only for a reopen move', () => {
    const at = inbound.indexOf('clickUpReopenMove(items)');
    expect(at).toBeGreaterThan(inbound.indexOf("integrationOnNow('clickup_inbound')"));
    expect(inbound).toMatch(/if \(!costChanged && !reopen && !billing\) \{\s*outcome = 'ignored';/);
    expect(inbound).toMatch(/if \(reopen\) \{/);
  });
  it('the automation entry point is untouched by it', () => {
    const auto = inbound.slice(inbound.indexOf('export async function handleClickUpAutomation'), inbound.indexOf('export async function recheckClickUpPayments'));
    expect(auto).not.toMatch(/Reopen/i);
  });
});

describe('invoicing statuses come to OBI (2026-12-15)', () => {
  it('a move into Ready to Invoice, Invoiced Not Paid or Invoiced is followed, from any status', () => {
    expect(clickUpBillingMove([status('done/incurred', '!! ready to invoice')])).toEqual({ from: 'done/incurred', to: '!! ready to invoice' });
    expect(clickUpBillingMove([status('invoiced', '<< invoiced not paid >>')])).toEqual({ from: 'invoiced', to: '<< invoiced not paid >>' });
    expect(clickUpBillingMove([status('job ongoing', 'INVOICED')])?.to).toBe('INVOICED');
  });
  it('no other status is, and the last change decides', () => {
    expect(clickUpBillingMove(undefined)).toBeNull();
    for (const to of ['done/incurred', 'paid', 'done not invoiced', 'open']) expect(clickUpBillingMove([status('invoiced', to)]), to).toBeNull();
    expect(clickUpBillingMove([status('open', 'invoiced'), status('invoiced', 'open')])).toBeNull();
  });
  it('each has an OBI status', () => {
    expect(['!! ready to invoice', '<< invoiced not paid >>', 'invoiced'].map((s) => obiStatusNameFor(s, OBI))).toEqual(['Ready to Invoice', 'Invoiced Not Paid', 'Invoiced']);
  });
  it('creates one only at Invoiced Not Paid, for the ticked FMs and Comps, never from the Trash', () => {
    const svc = read('apps/api/src/services/clickupReopen.ts');
    const fn = svc.slice(svc.indexOf('export async function takeBillingStatus'), svc.indexOf('export async function moveStatus'));
    expect(fn).toMatch(/await moveStatus\(/);
    expect(fn).not.toMatch(/INSERT|UPDATE task/);
    const create = fn.indexOf('createFromTask(');
    for (const guard of ["if (!isClickUpInvoicedNotPaid(cuNow)) return { outcome: 'not_ours'", 'is in Trash', 'await untickedChoice(task)']) {
      expect(fn.indexOf(guard), guard).toBeGreaterThan(0);
      expect(fn.indexOf(guard), guard).toBeLessThan(create);
    }
    expect(['<< invoiced not paid >>', 'Invoiced Not Paid', 'invoiced', '!! ready to invoice', null].map(isClickUpInvoicedNotPaid)).toEqual([true, true, false, false, false]);
    // What ClickUp holds is noted, so nothing is sent back and a later OBI move is.
    expect(fn).toMatch(/UPDATE clickup_link SET pushed = jsonb_set/);
    expect(read('apps/api/src/services/clickupInbound.ts')).toMatch(/const reopen = billing \? null : clickUpReopenMove\(items\)/);
  });
});

describe('what a new Invoiced Not Paid job brings beyond the map', () => {
  const sales = (value: unknown) => ({ name: 'Sales Owner', value, type_config: { options: [{ id: 'a', name: 'Ro', orderindex: 0 }, { id: 'b', name: 'Teresa', orderindex: 1 }] } });
  it('the money, the INC number and Ro as Rocio', () => {
    expect(clickUpInvoicedExtras([{ name: '34. Cost', value: '899' }, { name: 'Total Invoiced', value: 3225.92 }, { name: '38. WKO#', value: ' INC28247745 ' }, sales(0)])).toEqual({
      cost: 899, totalInvoiced: 3225.92, portalId: 'INC28247745', salesOwner: 'Rocio',
    });
  });
  it('a zero cost is a cost; what the task lacks is nothing; another salesperson goes by the map', () => {
    expect(clickUpInvoicedExtras([{ name: '34. Cost', value: '0' }, sales('b')])).toEqual({ cost: 0, totalInvoiced: null, portalId: null, salesOwner: null });
    expect(clickUpInvoicedExtras(undefined)).toEqual({ cost: null, totalInvoiced: null, portalId: null, salesOwner: null });
  });
});

describe("ClickUp's due date with no time of day", () => {
  it('due the day it was received is the end of that day', () => {
    expect(dueOnReceivedDay('2026-12-02T10:00', '2026-12-02T03:00')).toBe('2026-12-02T23:59');
  });
  it('a later due date, an earlier day, or a date with no time is left as it is', () => {
    expect(dueOnReceivedDay('2026-12-02T09:00', '2026-12-07T03:00')).toBeNull();
    expect(dueOnReceivedDay('2026-12-02T09:00', '2026-12-01T03:00')).toBeNull();
    expect(dueOnReceivedDay('2026-12-02T09:00', '2026-12-02T15:00')).toBeNull();
    expect(dueOnReceivedDay('2026-12-02', '2026-12-02')).toBeNull();
    expect(dueOnReceivedDay(null, undefined)).toBeNull();
  });
});

describe('0203 · only the FMs and Comps ticked in Admin', () => {
  const options = [{ id: 'b', name: 'PH', orderindex: 0 }, { id: 'a', name: 'Flynn', orderindex: 1 }];
  const fm = (value: unknown) => [{ name: '22. FM', value, type_config: { options } }];

  it('everything starts ticked, a new FM too; only the unticked are kept', () => {
    expect(clickUpReopenChoices('fm', [{ name: '22. FM', options }], ['b'])).toEqual([
      { id: 'a', name: 'Flynn', on: true },
      { id: 'b', name: 'PH', on: false },
      { id: 'none', name: 'No FM on the task', on: true },
    ]);
    expect(clickUpReopenChoices('fm', [{ name: 'Trade' }], [])).toEqual([]);
  });

  it("reads the task's FM by option id or by its place in the list", () => {
    expect(clickUpTaskChoice('fm', fm('a'))).toEqual({ id: 'a', name: 'Flynn' });
    expect(clickUpTaskChoice('fm', fm(0))).toEqual({ id: 'b', name: 'PH' });
    for (const none of [fm(null), fm(''), [], undefined]) expect(clickUpTaskChoice('fm', none).id).toBe('none');
  });

  it('the Comp has its own list, from its own field', () => {
    const comp = [{ id: 'x', name: 'SFM', orderindex: 0 }];
    expect(clickUpReopenChoices('comp', [{ name: '22. FM', options }, { name: '21. Comp', options: comp }], ['none', 'x'])).toEqual([
      { id: 'x', name: 'SFM', on: false },
      { id: 'none_comp', name: 'No Comp on the task', on: true },
    ]);
    expect(clickUpTaskChoice('comp', [...fm('a'), { name: '21. Comp', value: 0, type_config: { options: comp } }]).id).toBe('x');
    expect(clickUpTaskChoice('comp', fm('a')).id).toBe('none_comp');
  });

  it('is asked before anything is moved or created', () => {
    const s = read('apps/api/src/services/clickupReopen.ts');
    expect(s.indexOf('reopen_fms_off')).toBeGreaterThan(0);
    expect(s.indexOf('reopen_fms_off')).toBeLessThan(s.indexOf('await moveStatus('));
  });
});
