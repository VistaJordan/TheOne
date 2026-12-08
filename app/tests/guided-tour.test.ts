// 0172 · Guided tour (Elise, 2026-11-30): an Admin › Settings switch; while it
// is on, dispatchers, ATL, TL and AM are walked through the pages and
// work-order tabs their role can see, once per switch-on.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOUR_ROLE_CODES, tourDue, tourEligible } from '@theone/shared';
import { buildTourSteps } from '../apps/web/src/lib/tourSteps';

const read = (...p: string[]) => readFileSync(resolve(__dirname, '..', ...p), 'utf8');

describe('who takes the tour', () => {
  it('is the three dispatcher tiers, ATL, TL and AM — never admin or a super admin', () => {
    expect([...TOUR_ROLE_CODES].sort()).toEqual(['am', 'atl', 'om', 'om_probation', 'senior_om', 'tl']);
    for (const r of TOUR_ROLE_CODES) expect(tourEligible(r, false)).toBe(true);
    expect(tourEligible('admin', false)).toBe(false);
    expect(tourEligible('oa', false)).toBe(false);
    expect(tourEligible('tl', true)).toBe(false);
    expect(tourEligible(null, false)).toBe(false);
  });
});

describe('when it shows', () => {
  const on = { enabled: true, since: '2026-11-30T12:00:00.000Z' };
  const tl = { role: 'tl', isSuperAdmin: false };
  it('only while switched on', () => {
    expect(tourDue({ enabled: false, since: on.since }, tl, null)).toBe(false);
    expect(tourDue(on, tl, null)).toBe(true);
  });
  it('once per switch-on: seen before it went on = shown again, after = not', () => {
    expect(tourDue(on, tl, '2026-11-29T00:00:00.000Z')).toBe(true);
    expect(tourDue(on, tl, '2026-11-30T12:05:00.000Z')).toBe(false);
  });
  it('never to a role outside the list', () => {
    expect(tourDue(on, { role: 'admin', isSuperAdmin: false }, null)).toBe(false);
    expect(tourDue(on, { role: 'am', isSuperAdmin: true }, null)).toBe(false);
  });
});

describe('the steps follow the role', () => {
  const grants = (allowed: string[]) => (path: string) =>
    allowed.some((a) => path === a || path.startsWith(`${a}/`));

  it('a dispatcher sees only the pages and tabs their grants open', () => {
    const can = grants(['work_orders', 'quotes', 'approvals', 'assistant']);
    const steps = buildTourSteps({ can: (p) => can(p), role: 'om', woNumber: 'WO-1' });
    const ids = steps.map((s) => s.id);
    expect(ids[0]).toBe('welcome');
    expect(ids[ids.length - 1]).toBe('done');
    expect(ids).toContain('wo-tab-cico');
    expect(ids).toContain('page-approvals');
    expect(ids).not.toContain('page-payments');
    expect(ids).not.toContain('page-vendors');
    // Every page step opens its own page.
    for (const s of steps.filter((x) => x.id.startsWith('page-'))) expect(s.route).toBe(`/${s.id.slice(5)}`);
  });

  it('with no work order to show, the tab steps are left out', () => {
    const steps = buildTourSteps({ can: () => true, role: 'tl', woNumber: null });
    expect(steps.some((s) => s.id.startsWith('wo-tab-'))).toBe(false);
  });
});

describe('wiring', () => {
  it('the API reads and writes the real person, never while viewing as', () => {
    const routes = read('apps', 'api', 'src', 'routes', 'tour.ts');
    expect(routes).toMatch(/isImpersonating\) return \{ show: false/);
    expect(routes).toMatch(/recordTour\(req\.auth\.user\.id/);
    expect(routes).toMatch(/adminPermKey\('settings'\), 'edit'/);
    expect(read('apps', 'api', 'src', 'app.ts')).toMatch(/app\.register\(tourRoutes/);
  });
  it('the shell mounts the tour and offers Take a tour beside the search', () => {
    const shell = read('apps', 'web', 'src', 'components', 'AppShell.tsx');
    expect(shell).toMatch(/<GuidedTour \/>/);
    expect(shell).toMatch(/className="topbar-tour"/);
    expect(shell).toMatch(/Take a tour/);
    expect(read('apps', 'web', 'src', 'pages', 'admin', 'AdminSections.tsx')).toMatch(/<GuidedTourCard \/>/);
  });
  it('the migration creates both tables', () => {
    const sql = read('packages', 'db', 'migrations', '0172_guided_tour.sql');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS tour_setting/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS principal_tour/);
  });
});
