// 0216 (Elise, 2026-12-08) · each client names its ClickUp spelling and its
// SharePoint folder on its own record; the ClickUp sync reads the record first.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { clickUpClientAlias, clickUpNameForClient, findOptionFor, setClientClickUpNames } from '../apps/api/src/lib/clickupValues';

const fm = [{ name: 'Flynn' }, { name: 'GreenThumbIndustries' }, { name: 'Brand New FM' }, { name: 'CHEESECAKE FACTORY  ' }, { name: 'Wingstop' }];

afterEach(() => setClientClickUpNames([]));

describe('the client record decides its ClickUp name', () => {
  it('sends the record’s ClickUp name to "22. FM"', () => {
    setClientClickUpNames([{ name: 'Acme Holdings', clickup_name: 'Brand New FM' }]);
    expect(clickUpNameForClient('acme holdings')).toBe('Brand New FM');
    expect(findOptionFor('22. FM', fm, 'Acme Holdings')?.name).toBe('Brand New FM');
  });

  it('a record with none falls back to the built-in table, then the name', () => {
    expect(findOptionFor('22. FM', fm, 'Flynn Group')?.name).toBe('Flynn');
    expect(findOptionFor('22. FM', fm, 'Wingstop')?.name).toBe('Wingstop');
  });

  it('the record wins over the built-in table', () => {
    setClientClickUpNames([{ name: 'Flynn Group', clickup_name: 'Brand New FM' }]);
    expect(findOptionFor('22. FM', fm, 'Flynn Group')?.name).toBe('Brand New FM');
  });

  it('a trimmed name still finds an option ClickUp spells with trailing spaces', () => {
    setClientClickUpNames([{ name: 'Cheesecake Factory', clickup_name: 'CHEESECAKE FACTORY' }]);
    expect(findOptionFor('22. FM', fm, 'Cheesecake Factory')?.name).toBe('CHEESECAKE FACTORY  ');
  });

  it('other fields are untouched', () => {
    setClientClickUpNames([{ name: 'Rocio', clickup_name: 'Nope' }]);
    expect(findOptionFor('Sales Owner', [{ name: 'Ro' }], 'Rocio')?.name).toBe('Ro');
  });
});

describe('ClickUp’s value read back as the client', () => {
  const records = [
    { name: 'Acme Holdings', is_active: true, clickup_name: 'Brand New FM' },
    { name: 'Flynn Group', is_active: true, clickup_name: null },
    { name: 'Old Co', is_active: false, clickup_name: 'OldCo' },
  ];
  it('by the record’s ClickUp name, then the table', () => {
    expect(clickUpClientAlias('brand new fm', records)).toBe('Acme Holdings');
    expect(clickUpClientAlias('BrandNewFM', records)).toBe('Acme Holdings');
    expect(clickUpClientAlias('Flynn', records)).toBe('Flynn Group');
    expect(clickUpClientAlias('OldCo', records)).toBeNull();
  });
  it('a record that names its own ClickUp spelling is not found by the table’s', () => {
    const moved = [{ name: 'Flynn Group', is_active: true, clickup_name: 'FlynnNew' }];
    expect(clickUpClientAlias('Flynn', moved)).toBeNull();
    expect(clickUpClientAlias('FlynnNew', moved)).toBe('Flynn Group');
  });
});

describe('wiring', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  it('getConfig reloads the clients’ ClickUp names before any wants()', () => {
    const src = read('apps/api/src/services/clickup.ts');
    const i = src.indexOf('export async function getConfig');
    expect(src.slice(i, src.indexOf('\n}', i))).toMatch(/setClientClickUpNames/);
  });
  it('the client queries that feed clickUpClientAlias carry clickup_name', () => {
    expect(read('apps/api/src/services/dataRules.ts')).toMatch(/clickup_name FROM client WHERE deleted_at IS NULL/);
    expect(read('apps/api/src/services/clickupFill.ts')).toMatch(/AS clickup_name FROM client/);
    expect(read('apps/api/src/services/clickupReopen.ts')).toMatch(/AS clickup_name FROM client/);
  });
  it('the record, the form and the migration', () => {
    expect(read('packages/db/migrations/0216_client_clickup_name.sql')).toMatch(/ALTER TABLE client ADD COLUMN IF NOT EXISTS clickup_name text/);
    const svc = readFileSync('apps/api/src/services/portfolioExtras.ts', 'latin1');
    expect(svc).toMatch(/\['sharepoint_folder', 'SharePoint folder'\],\s*\['clickup_name', 'ClickUp FM name'\]/);
    expect(svc).toMatch(/clickup_names: cuNames/);
    const page = read('apps/web/src/pages/ClientsPage.tsx');
    expect(page).toMatch(/'ClickUp FM name'/);
    expect(page).toMatch(/\['SharePoint folder', d\.sharepoint_folder\], \['ClickUp FM name', d\.clickup_name\]/);
    // The Clients list shows both as columns.
    expect(page).toMatch(/<th>SharePoint folder<\/th>\s*<th>ClickUp FM name<\/th>/);
    expect(svc).toMatch(/sharepoint_folder: r\.sharepoint_folder,\s*clickup_name: r\.clickup_name,\s*tax_materials_only: r\.tax_materials_only === true,\s*no_sales_tax: r\.no_sales_tax === true,\s*is_active/);
  });
});
