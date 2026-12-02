// "Technician buys the materials" (Elise, 2026-12-02, migration 0190): ticked,
// Waiting for Parts and Please Order Parts go ahead with no parts request
// (both since 2026-12-02), and the tick and the request cannot both be emptied.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PARTS_REQUIRED_KEY, TECH_BUYS_PARTS_KEY, gateHoldingField, partsGateMet, techBuysTicked } from '@theone/shared';

describe('the parts gate with the tech-buys tick', () => {
  it('lets Waiting for Parts through on the tick alone', () => {
    expect(partsGateMet('Waiting for Parts', null, true)).toBe(true);
    expect(partsGateMet('waiting for parts', '', 'true')).toBe(true);
    expect(partsGateMet('Waiting for Parts', null, false)).toBe(false);
  });

  it('lets Please Order Parts go ahead on the tick too (2026-12-02)', () => {
    expect(partsGateMet('Please Order Parts', null, true)).toBe(true);
    expect(partsGateMet('Please Order Parts', null, null)).toBe(false);
    expect(partsGateMet('Please Order Parts', 'Compressor', null)).toBe(true);
  });

  it('reads the tick as a checkbox', () => {
    expect(techBuysTicked(true)).toBe(true);
    expect(techBuysTicked('TRUE')).toBe(true);
    expect(techBuysTicked(false)).toBe(false);
    expect(techBuysTicked(null)).toBe(false);
  });

  it('holds what the status stands on: the request or the tick', () => {
    // Waiting for Parts on the tick: emptying the request is fine…
    expect(gateHoldingField('Waiting for Parts', PARTS_REQUIRED_KEY, null, { [TECH_BUYS_PARTS_KEY]: true })).toBeNull();
    // …but unticking with no request is not.
    expect(gateHoldingField('Waiting for Parts', TECH_BUYS_PARTS_KEY, false, { [PARTS_REQUIRED_KEY]: null })).toBe('parts');
    expect(gateHoldingField('Waiting for Parts', TECH_BUYS_PARTS_KEY, false, { [PARTS_REQUIRED_KEY]: 'Valve' })).toBeNull();
    // Please Order Parts stands on the tick too.
    expect(gateHoldingField('Please Order Parts', PARTS_REQUIRED_KEY, null, { [TECH_BUYS_PARTS_KEY]: true })).toBeNull();
    expect(gateHoldingField('Job Sched', TECH_BUYS_PARTS_KEY, false, {})).toBeNull();
  });

  it('every path asks it: the move, bulk edit, the editor, the status menu, and the field exists', () => {
    const r = (f: string) => readFileSync(f, 'utf8');
    expect(r('apps/api/src/services/statusGates.ts')).toContain('partsGateMet(targetStatusName');
    expect(r('apps/api/src/services/woBulk.ts')).toContain('!partsGateMet(');
    expect(r('apps/api/src/services/woFieldValues.ts')).toContain('locked.rows[0].fields ?? {},');
    expect(r('apps/web/src/components/StatusChangeMenu.tsx')).toContain('partsGateMet(target, h.partsValue, h.techBuys)');
    expect(r('packages/db/migrations/0190_tech_buys_materials.sql')).toContain(`'${TECH_BUYS_PARTS_KEY}'`);
    expect(r('packages/db/src/seed.ts')).toContain(`key: '${TECH_BUYS_PARTS_KEY}'`);
  });
});
