/** Fixes of 2026-12-03, second batch (Elise): SharePoint From client folder,
    date order, Incoming columns, the technician on a check-in, Overview. */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIELD_SECTIONS, INCOMING_COLUMNS, SHAREPOINT_FROM_CLIENT_FOLDER, visitTechMissingText } from '@theone/shared';

const read = (p: string) => readFileSync(join(resolve(__dirname, '..'), p), 'utf8').replace(/\r\n/g, '\n');

describe('updates of 2026-12-03, second batch', () => {
  it('only a From client file goes to (and makes) the From client folder', () => {
    expect(SHAREPOINT_FROM_CLIENT_FOLDER).toBe('From client');
    const sp = read('apps/api/src/services/sharepoint.ts');
    expect(sp).toContain("a.kind === 'client' ? `${folder.path}/${SHAREPOINT_FROM_CLIENT_FOLDER}` : folder.path");
    expect(sp).toContain('if (into !== folder.path) await ensureFolderPath(driveId, into);');
  });

  it('the dates read created, received, due', () => {
    const keys = FIELD_SECTIONS.find((s) => s.slug === 'dates')!.keys;
    const at = ['fields.Date Created', 'fields.Date-Time Received', 'fields.Due Date'].map((k) => keys.indexOf(k));
    expect(at[0]).toBeGreaterThanOrEqual(0);
    expect(at).toEqual([at[0], at[0] + 1, at[0] + 2]);
  });

  it('a new work order shows Date Created first too', () => {
    const form = read('apps/web/src/components/wo/list/CreateWorkOrderDialog.tsx');
    expect(form.indexOf('<DateCreatedField')).toBeGreaterThan(0);
    expect(form.indexOf('<DateCreatedField')).toBeLessThan(form.indexOf('{s.fields.map((f) => ('));
    const draft = read('apps/web/src/pages/IntakePage.tsx');
    expect(draft).toMatch(/<DateCreatedField id="intake-created" \/>\s+\{INTAKE_FORM_FIELDS\.map/);
  });

  it('both Incoming tables have the same columns, in the order asked', () => {
    expect(INCOMING_COLUMNS.map((c) => c.label)).toEqual([
      'Due date', 'NTE', 'Address', 'Store', 'Trade', 'WO description', 'Client AFM', 'SP link', 'Assignee', 'FM', 'Comp',
    ]);
    for (const f of ['apps/web/src/pages/ApprovalsPage.tsx', 'apps/web/src/components/UnassignedSection.tsx']) {
      expect(read(f)).toContain('<IncomingCell');
    }
    expect(read('apps/api/src/services/approvals.ts')).toContain('canViewField(allow, k)');
  });

  it('a check-in names the technician and their phone', () => {
    expect(visitTechMissingText('Sam', '(409) 555-0143')).toBeNull();
    expect(visitTechMissingText(' ', null)).toBe('Add the technician’s name and phone number to check in');
    expect(visitTechMissingText('Sam', '')).toBe('Add the technician’s phone number to check in');
    expect(read('apps/api/src/services/visits.ts').match(/requireTech\(/g)!.length).toBe(3);
  });

  it('Job details shows the trade and the last update', () => {
    const card = read('apps/web/src/components/wo/OverviewDetailsCard.tsx');
    expect(card).toContain("'fields.Trade'");
    expect(card).toContain("'fields.20. Last Update'");
  });
});
