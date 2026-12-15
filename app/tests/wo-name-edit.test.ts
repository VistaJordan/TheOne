/* Elise, 2026-12-15 — the pencil beside the work order's name (Client WO #),
 * for an OP Admin and above; the CSV import follows the same rule. */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WO_NAME_MAX, cleanWoName, mayEditWoName, woNameProblem } from '@theone/shared';
import { importNameRows, importRefusal } from '../apps/api/src/services/woBulk';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('who edits the name', () => {
  it('is OP Admin and above', () => {
    for (const r of ['oa', 'atl', 'tl', 'am', 'admin']) expect(mayEditWoName(r, false), r).toBe(true);
    for (const r of ['om', 'senior_om', 'om_probation', 'ar', 'ap', 'qc', 'vr_officer', 'sales', 'hr', null]) {
      expect(mayEditWoName(r, false), String(r)).toBe(false);
    }
    expect(mayEditWoName('om', true)).toBe(true);
  });
});

describe('what a name is', () => {
  it('is trimmed, never blank, never endless', () => {
    expect(cleanWoName('  SUN-113 \t 766\n')).toBe('SUN-113 766');
    expect(woNameProblem('   ')).toMatch(/Type the Client WO #/);
    expect(woNameProblem('x'.repeat(WO_NAME_MAX + 1))).toMatch(/at most/);
    expect(woNameProblem('SUN-113-766')).toBeNull();
  });
});

describe('the CSV import', () => {
  const onFile = new Map([['WO-1', { ext_name: 'A-1' }], ['WO-2', { ext_name: null }]]);
  it('names only the rows whose Client WO # would change', () => {
    expect(
      importNameRows(
        [
          { wo_number: 'WO-1', ext_name: ' A-1 ' },
          { wo_number: 'WO-2', ext_name: 'B-2' },
          { wo_number: 'WO-1', ext_name: '' },
          { wo_number: 'WO-9', ext_name: 'new one' },
        ],
        onFile,
      ),
    ).toEqual(['WO-2']);
  });
  it('refuses the file for anyone below OP Admin', () => {
    const g = { outsideScope: [], statusRows: [], canSetStatus: true, isSuperAdmin: false, nameRows: ['WO-2'] };
    expect(importRefusal({ ...g, canEditName: false })?.details).toEqual({
      code: 'WO_NAME_FORBIDDEN',
      wo_numbers: ['WO-2'],
    });
    expect(importRefusal({ ...g, canEditName: true })).toBeNull();
  });
});

describe('wiring', () => {
  it('asks the role, locks the row, refuses a number already used and logs the change', () => {
    const src = read('apps/api/src/services/woName.ts');
    expect(src).toContain('mayEditWoName(actor.role, actor.isSuperAdmin)');
    expect(src).toContain('FOR NO KEY UPDATE');
    expect(src).toContain('WO_NAME_TAKEN_CODE');
    expect(src).toContain('logTaskChanges(tx');
    expect(src).not.toMatch(/SET[^`]*wo_number/);
  });
  it('resolves the work order through the scope first', () => {
    const src = read('apps/api/src/routes/workOrders.ts');
    const at = src.indexOf("app.patch('/work-orders/:id/name'");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 600)).toContain('resolveTaskId(id, p)');
  });
});
