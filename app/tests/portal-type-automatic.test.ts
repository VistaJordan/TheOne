// 2026-12-30 (Elise): Client Portal Type is filled in from the client and typed
// by nobody, on Add work order, a draft, the field editor and bulk edit.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@theone/db', () => ({ query, pool: { query }, withTransaction: vi.fn() }));

import { CLIENT_FILLED_FIELD_KEYS, woCreateMissing, type WoCreateForm } from '@theone/shared';
import { refillPortalTypeOnEdit, setPortalTypeFromClient } from '../apps/api/src/services/clientCico';

const KEY = 'Client Portal Type';
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

beforeEach(() => {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM field_def')) return { rows: [{ options: ['Ecotrak', 'Corrigo', 'Email', 'SeamGo'] }] };
    if (sql.includes('FROM client_cico_method')) return { rows: [] };
    return { rows: [{ client: 'Planned Parenthood', portal_type: 'Email' }, { client: 'Riser Fitness', portal_type: 'SeamGo' }, { client: 'EMCOR', portal_type: 'Corrigo' }] };
  });
});

describe('a new work order', () => {
  it('takes the client’s portal over the one that was sent', async () => {
    const bag: Record<string, unknown> = { Client: 'Planned Parenthood', [KEY]: 'Ecotrak' };
    await setPortalTypeFromClient(bag);
    expect(bag[KEY]).toBe('Email');
  });
  it('stays empty when the client has none', async () => {
    const bag: Record<string, unknown> = { Client: 'Sun Holdings', [KEY]: 'Ecotrak' };
    await setPortalTypeFromClient(bag);
    expect(KEY in bag).toBe(false);
  });
  it('fills SeamGo', async () => {
    const bag: Record<string, unknown> = { Client: 'Riser Fitness' };
    await setPortalTypeFromClient(bag);
    expect(bag[KEY]).toBe('SeamGo');
  });
  it('a required portal never blocks Create', () => {
    const form = { fields: [{ key: KEY, label: KEY, mode: 'required' }, { key: 'Store', label: 'Store', mode: 'required' }] } as unknown as WoCreateForm;
    expect(woCreateMissing(form, {}, '1')).toEqual(['Store']);
  });
});

describe('changing the client', () => {
  const refill = async (from: string, bag: Record<string, unknown>) => {
    await refillPortalTypeOnEdit({ client: from, comp: 'SFM' }, bag, new Set(['Client']));
    return bag[KEY];
  };
  it('takes the new client’s portal, whatever was there', async () => {
    expect(await refill('Riser Fitness', { Client: 'EMCOR', [KEY]: 'SeamGo' })).toBe('Corrigo');
    expect(await refill('Planned Parenthood', { Client: 'EMCOR', [KEY]: 'Ecotrak' })).toBe('Corrigo');
  });
  it('clears the old client’s portal when the new one has none', async () => {
    expect(await refill('EMCOR', { Client: 'Sun Holdings', [KEY]: 'Corrigo' })).toBeUndefined();
  });
  it('a work order that came from Ecotrak keeps Ecotrak', async () => {
    expect(await refill('EMCOR', { Client: 'Riser Fitness', [KEY]: 'Ecotrak', 'Ecotrak ID': '9' })).toBe('Ecotrak');
  });
});

describe('nobody types it', () => {
  it('the API refuses it on edit and in bulk', () => {
    expect([...CLIENT_FILLED_FIELD_KEYS]).toEqual([KEY]);
    expect(read('apps/api/src/services/woFieldValues.ts')).toMatch(/if \(!auto && !opts\.system\) \{\n    assertNotClientFilled\(/);
    expect(read('apps/api/src/services/woBulk.ts')).toContain('assertNotClientFilled(customPatch.map((c) => c.key))');
  });
  it('every editor draws it read-only', () => {
    for (const f of ['fieldEdit.tsx', 'AllFieldsPanel.tsx', 'list/BulkBar.tsx', ]) {
      expect(read(`apps/web/src/components/wo/${f}`)).toMatch(/CLIENT_FILLED_FIELD_KEYS(\]|\.some)/);
    }
    expect(read('apps/web/src/components/wo/list/CreateWorkOrderDialog.tsx')).toMatch(/f\.key === PORTAL_TYPE_KEY[\s\S]{0,120}readOnly/);
  });
  it('SeamGo is an option, in the migration and the seed', () => {
    expect(read('packages/db/migrations/0285_portal_type_seamgo.sql')).toContain("to_jsonb('SeamGo'::text)");
    expect(read('packages/db/src/seed.ts')).toMatch(/key: 'Client Portal Type'.*'SeamGo'/);
  });
});
