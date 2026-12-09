/**
 * Ecotrak → OBI, a switch per field (migration 0223, Elise 2026-12-09): the
 * panel lists every field the sync writes; off = left as it stands. Every
 * field is on by default except OBI's Status.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ECOTRAK_BAG_KEY_SWITCH,
  ECOTRAK_FIELDS,
  ECOTRAK_FIELD_SWITCH_KEYS,
  ecotrakSwitchedBag,
  resolveEcotrakFieldSwitches,
} from '../packages/shared/src/ecotrakFieldSwitches';

const root = resolve(__dirname, '..');
const ingest = readFileSync(join(root, 'apps/api/src/modules/integrations/ecotrak/ingest.ts'), 'utf8');

describe('Ecotrak field switches', () => {
  it('lists every key once, Status off by default, the rest on', () => {
    expect(ECOTRAK_FIELDS.map((f) => f.key)).toEqual([...ECOTRAK_FIELD_SWITCH_KEYS]);
    const on = resolveEcotrakFieldSwitches({});
    expect(on.status).toBe(false);
    for (const k of ECOTRAK_FIELD_SWITCH_KEYS) if (k !== 'status') expect(on[k]).toBe(true);
  });

  it('a stored value wins, except on a locked field', () => {
    const on = resolveEcotrakFieldSwitches({ status: true, nte: false, ecotrak_id: false });
    expect(on.status).toBe(true);
    expect(on.nte).toBe(false);
    expect(on.ecotrak_id).toBe(true);
  });

  it('drops the bag keys whose switch is off, keeps the rest', () => {
    const on = resolveEcotrakFieldSwitches({ address: false, client: false });
    const bag = ecotrakSwitchedBag(
      { Client: 'Flynn Group', '17. Address': '1 Main St', City: 'Austin', Store: 'Wendy 8752', 'Sales Owner': 'House' },
      on,
    );
    expect(bag).toEqual({ Store: 'Wendy 8752', 'Sales Owner': 'House' });
  });

  it('every bag key the ingest writes by name has a switch', () => {
    const keys = [...ingest.matchAll(/^\s+'([^']+)': (?:wo\.|ecotrak|externalId|tradeRule)/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(5);
    for (const k of keys) expect(ECOTRAK_BAG_KEY_SWITCH[k], k).toBeTruthy();
  });

  it('the ingest asks the switches before writing', () => {
    expect(ingest).toContain('const on = await ecotrakFieldSwitchesNow();');
    expect(ingest).toContain('const writeNte = on.nte && ecoNte !== null;');
    expect(ingest).toContain('if (on.team) await fillTeam(newBag);');
    expect(ingest).toContain('const patch: Record<string, unknown> = ecotrakSwitchedBag({ ...fields, ...extra }, on);');
  });

  it('splits the list into records and fields', () => {
    const records = ECOTRAK_FIELDS.filter((f) => f.group === 'records').map((f) => f.key);
    expect(records).toEqual(['new_work_orders', 'comments', 'sheet', 'files', 'site_asset', 'acceptance']);
  });

  it('new work orders, site / asset and acceptance follow their switches in the ingest', () => {
    expect(ingest).toContain('if (!prior && !on.new_work_orders) {');
    expect(ingest).toContain('const siteId = on.site_asset ? await upsertSite(tx, wo, client) : null;');
    expect(ingest).toContain('if (!externalUnchanged && on.acceptance) {');
    expect(ingest).toContain('if (!(await ecotrakFieldSwitchesNow()).comments) return; // 0223');
  });

  it('comments and files ask their switches wherever they are called from', () => {
    const notes = readFileSync(join(root, 'apps/api/src/services/ecotrakNotes.ts'), 'utf8');
    expect(notes).toContain('if (!(await ecotrakFieldSwitchesNow()).comments) return out;');
    const docs = readFileSync(join(root, 'apps/api/src/services/ecotrakDocuments.ts'), 'utf8');
    expect(docs).toContain("if (!sw.sheet && !sw.files) return { outcome: 'switched_off', files: 0 };");
    expect(docs).toContain('if (sw.sheet) {');
    expect(docs).toContain('for (const f of sw.files ? own : []) {');
  });

  it('the NTE lock follows the NTE switch', () => {
    const nte = readFileSync(join(root, 'apps/api/src/services/nteSync.ts'), 'utf8');
    expect(nte).toContain('if (!(await ecotrakFieldSwitchesNow()).nte) return out;');
  });
});
