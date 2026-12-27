/* 2026-12-27 (Jack) — what a dispatcher may not do on an approved check-out or
 * a completed job is not drawn, instead of greyed out. Managers see it all. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { newVisitHidden } from '../packages/shared/src';

const card = readFileSync(new URL('../apps/web/src/components/wo/CicoCard.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const completed = [{ status: 'checked_out', checkout_outcome: 'completed' as const }];

describe('New visit', () => {
  it('is hidden from the dispatchers on a completed job', () => {
    for (const role of ['om', 'senior_om', 'om_probation']) {
      expect(newVisitHidden({ role }, 'Done', completed)).toBe(true);
      expect(newVisitHidden({ role }, 'Ops Completed', [])).toBe(true);
      expect(newVisitHidden({ role }, 'Job Sched', completed)).toBe(false);
      expect(newVisitHidden({ role }, 'Done', [{ status: 'checked_out', checkout_outcome: 'return' }])).toBe(false);
    }
  });
  it('stays for managers', () => {
    for (const role of ['oa', 'tl', 'atl', 'am', 'admin']) expect(newVisitHidden({ role }, 'Ops Completed', completed)).toBe(false);
    expect(newVisitHidden({ role: 'om', isSuperAdmin: true }, 'Done', completed)).toBe(false);
  });
  it('the card keeps the sentence that says why', () => {
    expect(card).toContain('{!newVisitHidden(person, wo.status?.name, visits) && (');
    expect(card).toContain('{checkInBlockedText && <span className="cv-hint">');
  });
});

describe('an approved check-out', () => {
  it('draws no lists, pencil or trash can for whoever is locked out of it', () => {
    expect(card).toContain('const mayChange = canEdit && locked === null;');
    expect(card.match(/\{mayChange && /g)).toHaveLength(4);
  });
});
