/* What an Ecotrak work order fills in OBI (Elise, 2026-12-01), mapped from
 * the old Ecotrak → ClickUp automation: Trade as a FIELD, Comp, Due Date,
 * the Store's name, the Problem / Type / Asset description, the client under
 * our record's name — and the backfill of work orders nobody is assigned to. */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  ECOTRAK_COMP,
  ecotrakDescription,
  ecotrakFillWhenEmpty,
  ecotrakStore,
  ecotrakWallTime,
  resolveEcotrakClient,
} from '../apps/api/src/modules/integrations/ecotrak/ecotrakFields';
import { INTAKE_REQUIRED_FIELDS } from '@theone/shared';

const records = [
  { name: 'Flynn', is_active: true },
  { name: 'Flynn Restaurant Group', is_active: true },
  { name: 'Sizzling Platter', is_active: true },
  { name: "Mimi's Cafe", is_active: true },
  { name: 'Wingstop', is_active: true },
  { name: 'MOD Pizza', is_active: true },
  { name: 'Old Client', is_active: false },
];

describe('the client lands on our record', () => {
  it('an alias wins over a record adopted under Ecotrak’s own spelling', () => {
    expect(resolveEcotrakClient('Flynn Restaurant Group', records)).toBe('Flynn');
    expect(resolveEcotrakClient('Wingstop Restaurants Inc.', records)).toBe('Wingstop');
  });
  it('matches through case, spaces, punctuation and a curly apostrophe', () => {
    expect(resolveEcotrakClient('mod pizza', records)).toBe('MOD Pizza');
    expect(resolveEcotrakClient('SizzlingPlatter', records)).toBe('Sizzling Platter');
    expect(resolveEcotrakClient('Mimi’s Cafe', records)).toBe("Mimi's Cafe");
  });
  it('answers null for a client with no active record (the caller keeps Ecotrak’s name)', () => {
    expect(resolveEcotrakClient('Brand New Client', records)).toBeNull();
    expect(resolveEcotrakClient('Old Client', records)).toBeNull();
    expect(resolveEcotrakClient(null, records)).toBeNull();
  });
});

describe('the fields', () => {
  it('writes the description as Problem / Type / Asset, skipping blanks', () => {
    expect(ecotrakDescription({ description: 'Leaking', problem_type: 'Will Not Hold Temp.', asset_type_name: 'Walk-in Cooler' }))
      .toBe('Problem: Leaking\nType: Will Not Hold Temp.\nAsset: Walk-in Cooler');
    expect(ecotrakDescription({ description: ' ', problem_type: 'Door', asset_type_name: null })).toBe('Type: Door');
    expect(ecotrakDescription({})).toBeNull();
  });
  it('takes the location’s name for the Store, the number only without one', () => {
    expect(ecotrakStore({ location: { name: " Wendy's Franklin 8752 ", store_number: '8752' } })).toBe("Wendy's Franklin 8752");
    expect(ecotrakStore({ location: { name: '', store_number: '8752' } })).toBe('8752');
    expect(ecotrakStore({ location: null })).toBeNull();
  });
  it('reads Ecotrak’s UTC stamps as Chicago wall time', () => {
    expect(ecotrakWallTime('2025-07-01T21:21:00.000+0000')).toBe('2025-07-01T16:21');
    expect(ecotrakWallTime('2025-12-01T02:05:00Z')).toBe('2025-11-30T20:05');
    expect(ecotrakWallTime(null)).toBeNull();
  });
  it('fills Comp always, Trade when mapped, Received on, and the Due Date from the ETA', () => {
    const f = ecotrakFillWhenEmpty({ date_created: '2026-11-30T18:00:00Z', current_eta: '2026-12-02T15:00:00.000+0000' }, 'Refrigeration');
    expect(f).toEqual({
      '21. Comp': ECOTRAK_COMP,
      Trade: 'Refrigeration',
      'Date-Time Received': '2026-11-30T12:00',
      'Due Date': '2026-12-02T09:00',
    });
    expect(ECOTRAK_COMP).toBe('SFM');
  });
  it('leaves out an unmapped trade and an ETA before the day it was received', () => {
    const f = ecotrakFillWhenEmpty({ date_created: '2026-11-30T18:00:00Z', current_eta: '2026-11-28T15:00:00Z' }, null);
    expect(f).toEqual({ '21. Comp': 'SFM', 'Date-Time Received': '2026-11-30T12:00' });
  });
  it('uses the very keys "Fill before assigning" reads', () => {
    const gate = new Set(INTAKE_REQUIRED_FIELDS.map((x) => x.key));
    for (const k of ['21. Comp', 'Trade', 'Due Date', 'Date-Time Received']) expect(gate.has(k)).toBe(true);
  });
});

describe('the ingest', () => {
  const src = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/ingest.ts', import.meta.url), 'utf8');
  it('fills the empty fields only while nobody is assigned, never over a value', () => {
    expect(src).toContain("if (bagBlank(bag0['Assignee'])) {");
    expect(src).toContain('if (bagBlank(bag0[k])) extra[k] = v;');
  });
  it('fills the account team on create and on an unassigned refresh', () => {
    expect(src).toContain('await fillTeam(newBag);');
    expect(src).toContain('await fillTeam(merged);');
  });
  it('backfills only unassigned, live work orders whose Comp is still empty', () => {
    const i = src.indexOf('async function backfillFields');
    const body = src.slice(i, src.indexOf('async function fillCompOnly'));
    expect(body).toContain("btrim(COALESCE(t.fields->>'Assignee', '')) = ''");
    expect(body).toContain("btrim(COALESCE(t.fields->>'21. Comp', '')) = ''");
    expect(body).toContain("t.status_group IN ('open', 'active', 'pending')");
    expect(body).toContain('await processOrders(client, conn, orders, res, true);');
  });
});
