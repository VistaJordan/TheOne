/** Approvals › For me for an Operations Admin (Elise, 2026-12-16). */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inForMeLane } from '@theone/shared';

const root = resolve(__dirname, '..');
const read = (f: string) => readFileSync(join(root, f), 'utf8');
const dean = { role: 'oa', name: 'Dean Benson', super_admin: false };

describe('inForMeLane', () => {
  it('an Operations Admin: open rows on the work orders naming them, decided by them or not', () => {
    expect(inForMeLane({ open: true, mine: false, op_admin: 'Dean Benson' }, dean)).toBe(true);
    expect(inForMeLane({ open: true, mine: false, op_admin: 'Tom Riley, dean benson' }, dean)).toBe(true);
    expect(inForMeLane({ open: true, mine: true, op_admin: 'Tom Riley' }, dean)).toBe(false);
    expect(inForMeLane({ open: true, mine: false, op_admin: null }, dean)).toBe(false);
    expect(inForMeLane({ open: false, mine: false, op_admin: 'Dean Benson' }, dean)).toBe(false);
  });
  it('everyone else: what waits on them to decide, as before', () => {
    const tl = { role: 'tl', name: 'Dean Benson', super_admin: false };
    expect(inForMeLane({ open: true, mine: false, op_admin: 'Dean Benson' }, tl)).toBe(false);
    expect(inForMeLane({ open: true, mine: true, op_admin: null }, tl)).toBe(true);
    expect(inForMeLane({ open: true, mine: true, op_admin: null }, { ...dean, super_admin: true })).toBe(true);
  });
});

describe('wiring', () => {
  it('every row kind carries the OP Admin, and the badge counts the same lane', () => {
    for (const f of ['approvals', 'quotes', 'payments']) {
      expect(read(`apps/api/src/services/${f}.ts`)).toContain("t.fields->>'OP Admin' AS wo_op_admin");
    }
    expect(read('apps/web/src/api/client.ts')).toContain('/quotes?inbox=1');
    expect(read('apps/api/src/routes/quotes.ts')).toContain('{ waitingFirst: true }');
    expect(read('apps/web/src/pages/ApprovalsPage.tsx')).toContain('if (intake) return shown;');
    expect(read('apps/api/src/services/approvals.ts')).toContain('to_decide: await opAdminWaiting(viewer, allow)');
  });
});
