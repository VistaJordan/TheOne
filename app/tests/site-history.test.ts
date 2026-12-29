/* Site history (Elise, 2026-12-27): every job at the same address, and the
   view-only door it opens to a job that is not theirs. No database. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WO_TABS, isSameSite, permAllows, siteHistoryProblem, siteKeyOf, viewOnlySentence } from '@theone/shared';
import { readsWholeSite } from '../apps/api/src/services/siteHistory';
import { woScopeSql } from '../apps/api/src/services/woScope';
import { Params } from '../apps/api/src/services/woFields';
import type { ActingPrincipal } from '../apps/api/src/services/activity';

const src = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const site = (address: string, client = 'Sun Holdings', more = {}) => siteKeyOf({ client, address, ...more });
const same = (a: string, b: string) => isSameSite(site(a), site(b));

describe('one site, however the address is written', () => {
  it.each([
    ['4620 WASHINGTON AVENUE, Houston, TX 77007', '4620 Washington Ave, Houston, TX 77007, USA'],
    ['209 Franklin Rd, Brentwood, TN 37027', '209 Franklin Road, Brentwood, TN 37027-1234'],
    ['100 N LaSalle St Ste 100, Chicago, IL 60602, USA', '100 North Lasalle St., Suite 100, Chicago, IL 60602, USA'],
    ['1007 South Congress, Suite 130, Austin, TX 78704', '1007 S Congress #130, Austin, TX 78704'],
    ['500 I-35 Frontage Rd, Austin, TX 78704', '500 Interstate 35 Frontage Road, Austin, TX 78704'],
    ['12 Fifth Ave, New York, NY 10011', '12 5th Avenue, New York, NY 10011'],
    // No suite written on one of them.
    ['1000 East Eldorado Parkway, STE 654, Little Elm, TX 75068', '1000 E Eldorado Pkwy, Little Elm, TX 75068'],
  ])('%s = %s', (a, b) => expect(same(a, b)).toBe(true));

  it.each([
    ['1003 N Clinton St, Defiance, OH 43512', '1003 S Clinton St, Defiance, OH 43512'],
    ['100 Main St, Dallas, TX 75201', '102 Main St, Dallas, TX 75201'],
    ['100 Main St, Dallas, TX 75201', '100 Main St, Irving, TX 75060'],
    ['100 Main St Ste 1, Dallas, TX 75201', '100 Main St Ste 2, Dallas, TX 75201'],
  ])('%s is not %s', (a, b) => expect(same(a, b)).toBe(false));

  it('needs the same client, a ZIP and a street', () => {
    const a = '100 Main St, Dallas, TX 75201';
    expect(isSameSite(site(a), site(a, ' sun  holdings '))).toBe(true);
    expect(isSameSite(site(a), site(a, 'PH'))).toBe(false);
    expect(site('100 Main St, Dallas, TX')).toBeNull();
    expect(isSameSite(site('100 Main St, Dallas, TX', 'Sun Holdings', { zip: '75201' }), site(a))).toBe(true);
    expect(site('Dallas, TX 75201')).toBeNull();
    expect(site(a, '')).toBeNull();
    expect(isSameSite(null, null)).toBe(false);
  });

  it('reads an address with no commas, and keeps a street named Space', () => {
    expect(isSameSite(site('4620 Washington Ave Houston TX 77007', 'x', { city: 'Houston' }), site('4620 Washington Avenue, Houston, TX 77007', 'x'))).toBe(true);
    expect(site('200 Space Center Blvd, Houston, TX 77058')?.unit).toBeNull();
  });
});

describe('what the list says', () => {
  it('takes the problem line of a synced description', () => {
    expect(siteHistoryProblem('Problem: Ice machine down\nType: Repair\nAsset: Ice', null)).toBe('Ice machine down');
    expect(siteHistoryProblem('Door  will not\nclose', null)).toBe('Door will not close');
    expect(siteHistoryProblem('', 'The title')).toBe('The title');
  });
  it('names whose job it is', () => {
    expect(viewOnlySentence({ dispatcher: 'Sam Ortiz' })).toContain('belongs to Sam Ortiz');
    expect(viewOnlySentence({ dispatcher: null })).toContain('not assigned to you');
  });
  it('is a card on Overview under Assignment history, behind its own row in Roles', () => {
    expect(WO_TABS.find((t) => t.id === 'site-history')?.label).toBe('Site history');
    const page = src('apps/web/src/pages/WorkOrderDetailPage.tsx');
    expect(page.indexOf('<SiteHistoryCard')).toBeGreaterThan(page.indexOf('<AssignmentHistoryCard'));
    expect(page).not.toContain('TabButton id={SITE_HISTORY_TAB}');
  });
});

const person = (scope: Record<string, boolean>, more: Partial<ActingPrincipal> = {}, extra = {}): ActingPrincipal => ({
  id: 'p', name: 'Dana Reed', kind: 'human', role: 'om', roleLabel: null, isSuperAdmin: false,
  perms: { role: { work_orders: { view: true, edit: true }, 'work_orders/scope': scope, ...extra }, overrides: {} },
  can: {} as ActingPrincipal['can'],
  ...more,
});

describe('view only', () => {
  it('widens Only theirs alone', () => {
    expect(readsWholeSite(person({ view: false }))).toBe(true);
    expect(readsWholeSite(person({ view: true }))).toBe(false);
    // By entity, Only their clients, a list of sites.
    expect(readsWholeSite(person({ view: false, approve: true }))).toBe(false);
    expect(readsWholeSite(person({ view: false }, {}, { 'work_orders/scope/clients_only': { view: true } }))).toBe(false);
    expect(readsWholeSite(person({ view: false }, { siteRestricted: true }))).toBe(false);
  });
  it('leaves view and nothing else', () => {
    const set = { role: { work_orders: { view: true, edit: true, create: true, delete: true, approve: true } }, overrides: {}, view_only: true };
    expect(permAllows(set, 'work_orders', 'view')).toBe(true);
    for (const a of ['create', 'edit', 'delete', 'approve'] as const) expect(permAllows(set, 'work_orders', a)).toBe(false);
  });
  it('adds that one work order to the scope, for that request', () => {
    const p = new Params();
    expect(woScopeSql(person({ view: false }, { viewOnlyTaskId: 'T1' }), p)).toMatch(/ OR t\.id = \$2\)$/);
    expect(p.values).toEqual(['Dana Reed', 'T1']);
    expect(woScopeSql(person({ view: false }), new Params())).not.toContain('t.id =');
  });
  it('is opened by a read alone; the writes keep the 403', () => {
    const a = src('apps/api/src/services/activity.ts');
    expect(a).toContain("reading: req.method === 'GET' || req.method === 'HEAD'");
    expect(a).toContain('if (!actor?.reading || !(res.rows[0].in_reach || (await mayReadSameSite(res.rows[0].id, actor)))) throw outOfScope();');
    // The gates every write by id goes through know nothing of it.
    expect(src('apps/api/src/services/recordScope.ts')).not.toContain('mayReadSameSite');
    const page = src('apps/web/src/pages/WorkOrderDetailPage.tsx');
    expect(page).toContain('<ViewOnly on={viewOnly}>');
  });
});
