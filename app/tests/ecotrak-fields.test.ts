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
import { INTAKE_REQUIRED_FIELDS, reportMoments } from '@theone/shared';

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
  it('reads Ecotrak’s UTC stamps as Eastern wall time', () => {
    expect(ecotrakWallTime('2025-07-01T21:21:00.000+0000')).toBe('2025-07-01T17:21');
    expect(ecotrakWallTime('2025-12-01T02:05:00Z')).toBe('2025-11-30T21:05');
    expect(ecotrakWallTime(null)).toBeNull();
  });
  it('fills Comp always, Trade when mapped, Received on, and the Due Date from the ETA', () => {
    const f = ecotrakFillWhenEmpty({ date_created: '2026-11-30T18:00:00Z', current_eta: '2026-12-02T15:00:00.000+0000' }, 'Refrigeration');
    expect(f).toEqual({
      '21. Comp': ECOTRAK_COMP,
      Trade: 'Refrigeration',
      'Date-Time Received': '2026-11-30T13:00',
      'Due Date': '2026-12-02T10:00',
    });
    expect(ECOTRAK_COMP).toBe('SFM');
  });
  it('leaves out an unmapped trade and an ETA before the day it was received', () => {
    const f = ecotrakFillWhenEmpty({ date_created: '2026-11-30T18:00:00Z', current_eta: '2026-11-28T15:00:00Z' }, null);
    expect(f).toEqual({ '21. Comp': 'SFM', 'Date-Time Received': '2026-11-30T13:00' });
  });
  it('a new one reads both dates off the history: assigned = Received on, accepted = Date Created (2026-12-23)', () => {
    const step = (at: string, field: string, to: string, companyName: string) => ({ dateCreated: at, user: { companyName }, historyChanges: [{ field, to }] });
    const m = reportMoments([
      step('2026-12-06T21:40:00Z', 'Status Updated', 'Accepted', 'Seamlessfm LLC'),
      step('2026-12-06T21:33:00Z', 'serviceProvider', 'Seamlessfm LLC', 'The client'),
      step('2026-12-01T15:00:00Z', 'Status Updated', 'Accepted', 'Another vendor'),
    ] as Parameters<typeof reportMoments>[0], '2026-11-30T20:19:00Z');
    expect(ecotrakWallTime(m.assigned_at)).toBe('2026-12-06T16:33');
    expect(ecotrakWallTime(m.accepted_at)).toBe('2026-12-06T16:40');
    const ingest = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/ingest.ts', import.meta.url), 'utf8');
    // Read once, for a new work order only; a refresh never writes Date Created.
    expect(ingest).toContain('prior ? null : await newWorkOrderMoments(ecotrak, wo)');
    expect(ingest).toContain('if (moments?.assigned) assignedAt = moments.assigned;');
    expect(ingest.match(/K_DATE_CREATED\]/g)).toHaveLength(1);
    expect(ingest).not.toContain("'Date Created'");
  });
  it('Received on is when it was assigned to us, not when the client raised it (2026-12-08)', () => {
    // 8127273: raised 30 Nov 3:19 PM, first seen waiting for us 6 Dec 4:33 PM (Eastern).
    const f = ecotrakFillWhenEmpty(
      { date_created: '2026-11-30T20:19:00Z', current_eta: '2026-12-09T15:00:00Z' },
      null,
      new Date('2026-12-06T21:33:00Z'),
    );
    expect(f['Date-Time Received']).toBe('2026-12-06T16:33');
    expect(f['Due Date']).toBe('2026-12-09T10:00');
    // An ETA before the assignment day is left out, as before.
    const g = ecotrakFillWhenEmpty({ date_created: '2026-11-30T20:19:00Z', current_eta: '2026-12-02T15:00:00Z' }, null, new Date('2026-12-06T21:33:00Z'));
    expect(g['Due Date']).toBeUndefined();
    const ingest = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/ingest.ts', import.meta.url), 'utf8');
    expect(ingest).toContain('ecotrakFillWhenEmpty(wo, generalTrade, assignedAt)');
    expect(ingest).toMatch(/payload->>'date_updated' AS updated, received_at FROM cmms_event_raw[\s\S]{0,300}ORDER BY received_at, id/);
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
  it('falls back to the last payload on file when Ecotrak no longer shows the work order', () => {
    expect(src).toContain('(await client.fetchWorkOrder(row.external_id)) ?? (await lastPayload(conn.id, row.external_id))');
  });
  it('lands a payload once a day, not once a minute', () => {
    expect(src).toContain("AND received_at > now() - interval '1 day' AND payload = $3::jsonb)");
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
    expect(body).toContain("OR (${tradeTest} AND btrim(COALESCE(t.fields->>'Trade', '')) = '' AND btrim(COALESCE(t.trade, '')) <> ''");
    // 0223 · each test only while its field's switch is on.
    expect(body).toContain('if (!on.comp && !on.trade) return;');
    expect(body).toContain("t.status_group IN ('open', 'active', 'pending')");
    expect(body).toContain('await processOrders(client, conn, orders, res, true);');
  });
});

// ── 2026-12-01 · Handyman when the trade is unknown; the sheet and files ────

import { ecotrakGeneralTrade } from '../apps/api/src/modules/integrations/ecotrak/ecotrakFields';
import { buildEcotrakWoPdf, sanitizeWinAnsi, sniffFileType } from '../apps/api/src/modules/integrations/ecotrak/ecotrakPdf';

describe('an unknown trade is Handyman', () => {
  it('keeps the map’s answer, falls back to Handyman, and leaves no trade empty', () => {
    expect(ecotrakGeneralTrade('Refrigeration - Walk-in')).toBe('Refrigeration');
    expect(ecotrakGeneralTrade('Plumber')).toBe('Plumbing');
    expect(ecotrakGeneralTrade('Something Ecotrak Invented')).toBe('Handyman');
    expect(ecotrakGeneralTrade('')).toBeNull();
    expect(ecotrakGeneralTrade(null)).toBeNull();
  });
});

describe('the Ecotrak sheet', () => {
  // A 1×1 PNG.
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  const wo = {
    id: 8112197, status: 'ACCEPTED', trade: 'Refrigeration', problem_type: 'Will Not Hold Temp.',
    description: 'Walk-in is warm — “urgent” 🙂', priority_type: 'L2 - Same Day', not_to_exceed: '750',
    customer: { customer_name: 'MOD Pizza' },
    location: { name: 'MOD Pizza 123', store_number: '123', address1: '1 Main St', city: 'Austin', state: 'Texas', zip: '78701' },
    asset: { id: 5, name: 'Walk-in Cooler', model_number: 'X1' },
    date_created: '2026-11-30T18:00:00Z', current_eta: '2026-12-02T15:00:00.000+0000',
  };
  it('builds a PDF with and without pictures, and survives one it cannot draw', async () => {
    const plain = await buildEcotrakWoPdf(wo);
    expect(sniffFileType(plain)).toBe('pdf');
    const withPhotos = await buildEcotrakWoPdf(wo, [{ bytes: png, caption: 'Front' }, { bytes: new Uint8Array(20) }], { otherDocCount: 2 });
    expect(sniffFileType(withPhotos)).toBe('pdf');
    expect(withPhotos.length).toBeGreaterThan(plain.length);
  });
  it('drops what the standard font cannot print', () => {
    expect(sanitizeWinAnsi('“hi” — 🙂 café')).toBe('"hi" -  café');
  });
  it('tells a picture and a PDF by their first bytes', () => {
    expect(sniffFileType(png)).toBe('png');
    expect(sniffFileType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe('jpg');
    expect(sniffFileType(new Uint8Array(20))).toBeNull();
  });
});

describe('the Ecotrak files on Drive', () => {
  const svc = readFileSync(new URL('../apps/api/src/services/ecotrakDocuments.ts', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/client.ts', import.meta.url), 'utf8');
  const ingest = readFileSync(new URL('../apps/api/src/modules/integrations/ecotrak/ingest.ts', import.meta.url), 'utf8');
  it('are filed once per work order, as approved From client files', () => {
    expect(svc).toContain('if (await ecotrakFilesFiled(taskId, actorId)) return');
    expect(svc.match(/kind: 'client'/g)?.length).toBe(2);
    expect(svc.match(/approved: true/g)?.length).toBe(2);
  });
  it('take a file up to 30 MB, past the 4 MB a browser upload carries', () => {
    expect(svc).toContain('export const ECOTRAK_FILE_MAX_BYTES = 30 * 1024 * 1024;');
    expect(svc.match(/maxBytes: ECOTRAK_FILE_MAX_BYTES/g)?.length).toBe(2);
    const att = readFileSync(new URL('../apps/api/src/services/attachments.ts', import.meta.url), 'utf8');
    expect(att).toContain('if (bytes.length > (input.maxBytes ?? ATTACHMENT_MAX_BYTES))');
  });
  it('only read from Ecotrak, and never send our token to a link that is not Ecotrak’s', () => {
    expect(client).toContain('/api/workorders/${encodeURIComponent(externalId)}/document');
    expect(client).toContain('/api/assets/${encodeURIComponent(assetId)}/attachments');
    expect(client).toContain('const ours = url.startsWith(`${this.cfg.baseUrl}/`);');
    expect(client.match(/method:\s*'POST'/g)?.length ?? 0).toBe(1);
  });
  it('follow a new work order, and catch up the open ones', () => {
    expect(ingest).toContain('settle.created.push({ taskId, wo });');
    expect(ingest).toContain('await backfillDocuments(client, conn, res);');
  });
});
