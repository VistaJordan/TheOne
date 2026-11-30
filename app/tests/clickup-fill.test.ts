// Fill from ClickUp (Elise, 2026-11-30): the work orders already in OBI get
// their EMPTY fields filled from ClickUp, once. Pure conversions tested
// directly; the rules (read only on ClickUp, empty fields nobody changed)
// pinned by source text.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fromCuValue, ourOption, emptyValue } from '../apps/api/src/lib/clickupFill';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const none = new Map<number, string>();

const dd = (value: unknown) => ({
  id: 'f1',
  name: 'Trade',
  type: 'drop_down',
  value,
  type_config: { options: [{ id: 'a', name: 'HVAC', orderindex: 0 }, { id: 'b', name: '2. Plumbing', orderindex: 1 }] },
});

describe('ClickUp values read back for OBI', () => {
  it('a drop-down answers its orderindex (or id) and lands on our option’s spelling', () => {
    expect(fromCuValue(dd(0), 'select', ['HVAC', 'Plumbing'], none)).toMatchObject({ kind: 'value', value: 'HVAC' });
    expect(fromCuValue(dd('b'), 'select', ['HVAC', 'Plumbing'], none)).toMatchObject({ kind: 'value', value: 'Plumbing' });
    expect(fromCuValue(dd(1), 'select', ['HVAC'], none)).toMatchObject({ kind: 'skip' });
    expect(fromCuValue(dd(1), 'text', undefined, none)).toMatchObject({ kind: 'value', value: '2. Plumbing' });
  });

  it('the alias table is read backwards (ClickUp’s "Powerhouse" is our "PH")', () => {
    expect(ourOption('22. FM', 'Powerhouse', ['PH', 'Walmart'])).toBe('PH');
    expect(ourOption('22. FM', 'Nobody', ['PH'])).toBeNull();
  });

  it('dates: a day in Chicago, or the wall time to the minute', () => {
    const ms = String(Date.UTC(2026, 10, 30, 3, 30)); // Nov 29, 9:30 PM in Chicago
    expect(fromCuValue({ id: 'd', name: 'Due', type: 'date', value: ms }, 'date', undefined, none)).toMatchObject({ value: '2026-11-29' });
    expect(fromCuValue({ id: 'd', name: 'Due', type: 'date', value: ms }, 'datetime', undefined, none)).toMatchObject({ value: '2026-11-29T21:30' });
  });

  it('money, checkboxes, locations and people', () => {
    expect(fromCuValue({ id: 'm', name: 'NTE', type: 'currency', value: '1,250.5' }, 'money', undefined, none)).toMatchObject({ value: 1250.5 });
    expect(fromCuValue({ id: 'c', name: 'BFI', type: 'checkbox', value: 'true' }, 'boolean', undefined, none)).toMatchObject({ value: true });
    // An unticked box fills nothing.
    expect(fromCuValue({ id: 'c', name: 'BFI', type: 'checkbox', value: false }, 'boolean', undefined, none)).toEqual({ kind: 'blank' });
    expect(
      fromCuValue({ id: 'l', name: 'Address', type: 'location', value: { formatted_address: '1 Main St, Austin, TX 78701' } }, 'text', undefined, none),
    ).toMatchObject({ value: '1 Main St, Austin, TX 78701' });
    const people = new Map([[7, 'Jordan Brown']]);
    expect(fromCuValue({ id: 'u', name: 'TL', type: 'users', value: [{ id: 7, username: 'Jordan' }] }, 'users', undefined, people)).toMatchObject({
      value: 'Jordan Brown',
    });
    expect(fromCuValue({ id: 'u', name: 'TL', type: 'users', value: [{ id: 9, username: 'Gone' }] }, 'users', undefined, people)).toMatchObject({
      kind: 'skip',
    });
  });

  it('blank is blank', () => {
    expect(fromCuValue({ id: 't', name: 'Store', type: 'short_text', value: '  ' }, 'text', undefined, none)).toEqual({ kind: 'blank' });
    expect(emptyValue('')).toBe(true);
    expect(emptyValue(0)).toBe(false);
    expect(emptyValue(false)).toBe(false);
  });
});

describe('the fill', () => {
  const svc = strip(read('apps/api/src/services/clickupFill.ts'));

  it('only reads ClickUp: no write call is imported', () => {
    const imp = /import\s*\{([^}]*)\}\s*from\s*'\.\.\/lib\/clickupApi\.js'/.exec(svc)?.[1] ?? '';
    for (const w of ['createTask', 'updateTask', 'setField', 'clearField', 'postTaskComment', 'uploadTaskAttachment', 'createWebhook']) {
      expect(imp).not.toContain(w);
    }
  });

  it('fills only a field that is empty and that no person changed in OBI', () => {
    expect(svc).toMatch(/touchedByPeople/);
    expect(svc).toMatch(/p\.kind = 'human'/);
    expect(svc).toMatch(/if \(!emptyHere\(w, rd\.jsonKey, touched\)\) continue;/);
    // Checked again under the row lock before writing.
    expect(svc).toMatch(/FOR NO KEY UPDATE/);
    expect(svc).toMatch(/if \(!emptyValue\(merged\[key\]\)/);
  });

  it('never fills the figures the system keeps, and fires no automations', () => {
    expect(svc).toMatch(/SYSTEM_MONEY_KEYS, \.\.\.VISIT_OWNED_KEYS, \.\.\.COMPUTED_KEYS/);
    expect(svc).not.toMatch(/dispatchAutomations/);
    expect(svc).toMatch(/logTaskChanges\(tx, actorId, taskId, log, 'clickup'\)/);
  });

  it('is an admin’s, behind Admin › Integrations edit', () => {
    expect(svc).toMatch(/requirePerm\(user, INTEGRATIONS_PERM_KEY, 'edit'/);
    expect(read('apps/api/src/routes/adminIntegrations.ts')).toContain("'/admin/integrations/clickup/fill'");
  });
});
