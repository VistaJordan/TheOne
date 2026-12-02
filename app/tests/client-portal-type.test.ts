/**
 * Client Portal Type offers 7-Eleven and follows the client's check-in row
 * (Elise, 2026-10-30; migration 0113, shared clientCico.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickClientPortalType, pickClientTeam, portalTypeFromCico, portalTypeOption } from '@theone/shared';

const OPTIONS = ['Ecotrak', 'Corrigo', 'ServiceChannel', '7-Eleven'];
const root = join(__dirname, '..');

describe('portalTypeOption', () => {
  it('matches spellings to the option', () => {
    expect(portalTypeOption('7-11', OPTIONS)).toBe('7-Eleven');
    expect(portalTypeOption('7 eleven', OPTIONS)).toBe('7-Eleven');
    expect(portalTypeOption('EcoTrack', OPTIONS)).toBe('Ecotrak');
    expect(portalTypeOption('Service Channel', OPTIONS)).toBe('ServiceChannel');
    expect(portalTypeOption('Metryx', OPTIONS)).toBeNull();
    expect(portalTypeOption('', OPTIONS)).toBeNull();
  });
});

describe('portalTypeFromCico', () => {
  it('reads a Portal row', () => {
    expect(portalTypeFromCico({ method: 'Portal', portal: '7-11', detail: '' }, OPTIONS)).toBe('7-Eleven');
    expect(portalTypeFromCico({ method: 'Portal', portal: 'Corrigo', detail: null }, OPTIONS)).toBe('Corrigo');
  });
  it('reads the portal the sheet put in front of an IVR detail', () => {
    expect(portalTypeFromCico({ method: 'IVR', portal: null, detail: 'Service Channel · (516) 500-7776' }, OPTIONS)).toBe('ServiceChannel');
  });
  it('fills nothing for an email row or a portal the list lacks', () => {
    expect(portalTypeFromCico({ method: 'Email', portal: null, detail: null }, OPTIONS)).toBeNull();
    expect(portalTypeFromCico({ method: 'Portal', portal: 'Metryx', detail: 'Picture + manager name' }, OPTIONS)).toBeNull();
    expect(portalTypeFromCico(null, OPTIONS)).toBeNull();
  });
  it('picks the row by client and Comp like the account team', () => {
    const rows = [{ client: '7-11', billing_entity: 'SFM', portal_type: '7-Eleven' }];
    expect(pickClientTeam(rows, '7-11', 'SFM')?.portal_type).toBe('7-Eleven');
    expect(pickClientTeam(rows, '7-11', null)?.portal_type).toBe('7-Eleven');
    expect(pickClientTeam(rows, '7-11', 'AF')).toBeNull();
  });
});

describe('migration and seed keep in step', () => {
  it('both offer 7-Eleven', () => {
    const mig = readFileSync(join(root, 'packages/db/migrations/0113_portal_type_7eleven.sql'), 'utf8');
    const seed = readFileSync(join(root, 'packages/db/src/seed.ts'), 'utf8');
    expect(mig).toContain("'7-Eleven'");
    expect(seed).toMatch(/key: 'Client Portal Type'.*'7-Eleven'/);
  });
});

describe("the client record's Portal type comes first (0193, Elise 2026-12-02)", () => {
  const entries = [
    { client: 'Lids', billing_entity: '', portal_type: 'Email' },
    { client: 'PH', billing_entity: 'SFM', portal_type: 'ServiceChannel' },
    { client: 'Both', billing_entity: '', portal_type: 'Corrigo' },
    { client: 'Both', billing_entity: 'SFM', portal_type: 'Ecotrak' },
  ];
  it('fills Email for Lids, whatever the Comp, with no check-in row', () => {
    expect(pickClientPortalType(entries, 'Lids', 'SFM')).toBe('Email');
    expect(pickClientPortalType(entries, ' lids ', null)).toBe('Email');
    expect(pickClientPortalType(entries, 'Lids', 'BKR')).toBe('Email');
  });
  it('the record wins over the check-in row; a client with only a row keeps it', () => {
    expect(pickClientPortalType(entries, 'Both', 'SFM')).toBe('Corrigo');
    expect(pickClientPortalType(entries, 'PH', 'SFM')).toBe('ServiceChannel');
    expect(pickClientPortalType(entries, 'PH', 'BKR')).toBeNull();
    expect(pickClientPortalType(entries, '', 'SFM')).toBeNull();
  });
  it('Email is an option, in the migration and the seed', () => {
    expect(portalTypeOption('email', ['Ecotrak', 'Email'])).toBe('Email');
    const mig = readFileSync(join(root, 'packages/db/migrations/0193_portal_type_email.sql'), 'utf8');
    expect(mig).toContain("to_jsonb('Email'::text)");
    expect(readFileSync(join(root, 'packages/db/src/seed.ts'), 'utf8')).toMatch(/key: 'Client Portal Type'.*'Email'/);
  });
  it('every fill reads the record first: create, edit, email intake and the form', () => {
    const svc = readFileSync(join(root, 'apps/api/src/services/clientCico.ts'), 'utf8');
    expect(svc).toMatch(/SELECT name AS client, portal_type FROM client/);
    expect((svc.match(/await portalEntries()/g) ?? []).length).toBe(3);
    expect(readFileSync(join(root, 'apps/web/src/components/wo/list/CreateWorkOrderDialog.tsx'), 'utf8')).toContain('pickClientPortalType(configured.client_portal_types');
  });
});
