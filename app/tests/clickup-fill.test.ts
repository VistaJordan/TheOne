// OBI's empty fields filled from ClickUp, once (Elise, 2026-11-30; no migration).
// The converter and the choice of fields are tested directly; the write is
// pinned by source text (empty only, the editor's checks, no automations,
// the row lock, read only against ClickUp).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fromCuDate, fromCuFieldValue } from '../apps/api/src/lib/clickupValues';
import { CLICKUP_FILL_NEVER, fillCandidates, type FillTask } from '../apps/api/src/services/clickupFill';
import type { Resolved } from '../apps/api/src/services/clickup';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const m = (source: string, type: string, target: Resolved['target'], cu_field_id: string | null = null): Resolved =>
  ({ source, label: source.replace(/^fields\./, ''), type, target, cu_field_id, automatic: true }) as Resolved;

describe('ClickUp value → OBI value', () => {
  it('reads a drop-down by option id or by its orderindex', () => {
    const options = [{ id: 'a1', name: 'HVAC', orderindex: 0 }, { id: 'b2', name: 'Plumbing', orderindex: 1 }];
    expect(fromCuFieldValue({ id: 'f', type: 'drop_down', value: 1, type_config: { options } }, 'select')).toBe('Plumbing');
    expect(fromCuFieldValue({ id: 'f', type: 'drop_down', value: 'a1', type_config: { options } }, 'select')).toBe('HVAC');
    expect(fromCuFieldValue({ id: 'f', type: 'drop_down', value: 7, type_config: { options } }, 'select')).toBeNull();
  });

  it('labels, numbers, location, text', () => {
    const options = [{ id: 'x', name: 'One' }, { id: 'y', label: 'Two' }];
    expect(fromCuFieldValue({ id: 'f', type: 'labels', value: ['x', 'y'], type_config: { options } }, 'text')).toBe('One, Two');
    expect(fromCuFieldValue({ id: 'f', type: 'currency', value: '1250.5' }, 'money')).toBe(1250.5);
    expect(fromCuFieldValue({ id: 'f', type: 'location', value: { formatted_address: ' 1 Main St, Austin, TX 78701 ' } }, 'text')).toBe(
      '1 Main St, Austin, TX 78701',
    );
    expect(fromCuFieldValue({ id: 'f', type: 'short_text', value: '  Fix the door ' }, 'text')).toBe('Fix the door');
    expect(fromCuFieldValue({ id: 'f', type: 'text', value: '   ' }, 'text')).toBeNull();
  });

  it('a ticked box only; people never', () => {
    expect(fromCuFieldValue({ id: 'f', type: 'checkbox', value: true }, 'boolean')).toBe(true);
    expect(fromCuFieldValue({ id: 'f', type: 'checkbox', value: false }, 'boolean')).toBeNull();
    expect(fromCuFieldValue({ id: 'f', type: 'users', value: [{ id: 1, username: 'Matt' }] }, 'users')).toBeNull();
    expect(fromCuFieldValue({ id: 'f', type: 'short_text', value: 'Matt' }, 'users')).toBeNull();
  });

  it('dates come back as Chicago wall time', () => {
    // 2026-11-30T20:30:00Z = 2:30 PM in Chicago (CST)
    const ms = Date.UTC(2026, 10, 30, 20, 30);
    expect(fromCuDate(ms, true)).toBe('2026-11-30T14:30');
    expect(fromCuDate(String(ms), false)).toBe('2026-11-30');
    // 03:00Z on Dec 1 is still Nov 30 in Chicago
    expect(fromCuDate(Date.UTC(2026, 11, 1, 3, 0), false)).toBe('2026-11-30');
    expect(fromCuDate(null, false)).toBeNull();
    expect(fromCuFieldValue({ id: 'f', type: 'date', value: String(ms) }, 'datetime')).toBe('2026-11-30T14:30');
  });
});

describe('which fields are filled', () => {
  const task: FillTask = {
    id: 'cu1',
    name: 'WO-1',
    text_content: 'Leaking sink in the back',
    due_date: String(Date.UTC(2026, 11, 2, 18, 0)),
    custom_fields: [
      { id: 'nte', type: 'currency', value: 500 },
      { id: 'cost', type: 'currency', value: 320 },
      { id: 'sp', type: 'url', value: 'https://sharepoint.example/x' },
      { id: 'parts', type: 'text', value: '1. POP: x' },
      { id: 'tl', type: 'users', value: [{ id: 3 }] },
      { id: 'store', type: 'short_text', value: '#4411' },
      { id: 'blank', type: 'short_text', value: '' },
    ],
  };
  const map = [
    m('description', 'text', 'description'),
    m('fields.16. Client NTE 🔴', 'money', 'custom', 'nte'),
    m('fields.34. Cost', 'money', 'custom', 'cost'),
    m('fields.28. Sharepoint Link', 'text', 'custom', 'sp'),
    m('fields.Parts Required', 'text', 'custom', 'parts'),
    m('fields.TL', 'users', 'custom', 'tl'),
    m('fields.Store', 'text', 'custom', 'store'),
    m('fields.Trade', 'select', 'custom', 'blank'),
    m('fields.Due Date', 'datetime', 'due_date'),
    m('status', 'select', 'status'),
    m('ext_name', 'text', 'name'),
  ];

  it('takes WO Description, NTE, Store and the due date; never money, people, parts or the SharePoint Link', () => {
    const got = Object.fromEntries(fillCandidates(task, map).map((c) => [c.jsonKey, c.raw]));
    expect(got).toEqual({
      '35. WO Description': 'Leaking sink in the back',
      '16. Client NTE 🔴': 500,
      Store: '#4411',
      'Due Date': '2026-12-02T12:00',
    });
  });

  it('the never list', () => {
    for (const k of ['34. Cost', 'Total Invoiced', 'Parts Required', '28. Sharepoint Link', 'Previous Assignees', 'Profit']) {
      expect(CLICKUP_FILL_NEVER.has(k)).toBe(true);
    }
  });
});

describe('the write (source pins)', () => {
  const fill = strip(read('apps/api/src/services/clickupFill.ts'));
  const inbound = strip(read('apps/api/src/services/clickupInbound.ts'));

  it('fills only what is empty, re-asked under the row lock', () => {
    expect(fill).toMatch(/FOR NO KEY UPDATE/);
    expect(fill).toMatch(/take = checked\.filter\(\(c\) => emptyHere\(row, c\.jsonKey\)\)/);
  });

  it("checks each value as the field editor does, and the Ecotrak NTE rule", () => {
    expect(fill).toMatch(/normalizeFieldValue\(f, c\.raw\)/);
    expect(fill).toMatch(/assertNteNotSynced/);
    expect(fill).toMatch(/assertDateOrder/);
  });

  it("is signed ClickUp sync via 'clickup' and dispatches no automations", () => {
    expect(fill).toMatch(/logTaskChanges\(tx, actor, taskId, log, 'clickup'\)/);
    expect(fill).not.toMatch(/dispatchAutomations/);
    // 2026-12-01 · Profit is recomputed only when Cost or Total Invoiced was filled.
    expect(fill).toMatch(/if \(take\.some\(\(c\) => c\.jsonKey === '34\. Cost' \|\| c\.jsonKey === 'Total Invoiced'\)\) applyProfitFormula\(merged\)/);
  });

  it('tells the outbound sync the values are already on ClickUp', () => {
    expect(fill).toMatch(/UPDATE clickup_link SET pushed = pushed \|\| \$2::jsonb/);
  });

  it('runs once, from the script: nothing calls it on a schedule', () => {
    const script = strip(read('scripts/clickup-fill-once.mts'));
    expect(script).toMatch(/fillEmptyFromClickUp\(wo\.id, task, actor, map, \{ dryRun: !write, extras, fieldOnly: Boolean\(only\) \}\)/);
    expect(inbound).not.toMatch(/fillEmptyFromClickUp/);
    for (const f of ['apps/api/src/routes/webhooks.ts', 'apps/api/src/index.ts', 'apps/api/src/services/clickup.ts']) {
      expect(strip(read(f))).not.toMatch(/clickupFill/);
    }
  });

  it('never writes to ClickUp: the fill imports no ClickUp API call', () => {
    expect(fill).not.toMatch(/clickupApi/);
  });

  it('needs no migration: the script is a dry run unless --yes is passed', () => {
    const script = strip(read('scripts/clickup-fill-once.mts'));
    expect(script).toMatch(/const write = argv\.includes\('--yes'\)/);
    expect(fill).not.toMatch(/fill_version|fill_note/);
  });
});
