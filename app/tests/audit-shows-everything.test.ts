/* Elise, 2026-12-23: the audit log says what happened in every section. A row
 * saved with one side only (nothing before, or nothing after) shows what it
 * holds instead of a dash, a client's Change history says what changed, a
 * client OBI adds by itself is logged, and what an import from ClickUp could
 * not take stays in the work order's Logs. Source pins for the API half: the
 * suite opens no database. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { leftOutOf, oneSidedDetails, snapshotChanges } from '../apps/web/src/lib/auditFormat';
import { historyLines, historyTitle } from '../apps/web/src/components/portfolio/PortfolioParts';

const src = (rel: string) => readFileSync(new URL(`../apps/api/src/services/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('client change history', () => {
  const off = { action: 'client_updated', before: { name: 'Trulieve', is_active: true }, after: { name: 'Trulieve', is_active: false } };

  it('names turning a client off and on', () => {
    expect(historyTitle(off)).toBe('Marked inactive');
    expect(historyTitle({ ...off, before: off.after, after: off.before })).toBe('Marked active');
    expect(historyLines(off)).toEqual(['Active: yes → no']);
  });

  it('says what any other edit changed', () => {
    const h = { action: 'client_updated', before: { name: 'Trulieve', portal_type: null }, after: { name: 'Trulieve', portal_type: 'Email' } };
    expect(historyTitle(h)).toBe('Client edited');
    expect(historyLines(h)).toEqual(['Client portal: — → Email']);
  });
});

describe('Admin › Audit rows saved with one side', () => {
  it('lists what the row holds, without internal ids', () => {
    const items = oneSidedDetails(null, { file_name: 'A1.png', visit_id: 'x', byte_size: 12 });
    expect(items.map((i) => `${i.label}: ${i.to}`)).toEqual(['File name: A1.png', 'Byte size: 12']);
    expect(oneSidedDetails({ file_name: 'B3.jpeg' }, null)).toHaveLength(1);
    expect(oneSidedDetails(null, true)).toEqual([]);
    expect(oneSidedDetails(null, null)).toEqual([]);
  });

  it('a quote kept whole shows its total and lines', () => {
    const items = oneSidedDetails(null, { quote_id: 'x', quote: { grand_total: 1496.72, lines: ['Incurred · Labor'], sections: [{}] } });
    expect(items.map((i) => i.label)).toEqual(['Grand total', 'Lines']);
  });

  it('keeps two-sided rows as from → to', () => {
    expect(snapshotChanges({ is_active: true }, { is_active: false })[0]).toMatchObject({ label: 'Active', from: 'yes', to: 'no' });
  });
});

describe('what ClickUp held and OBI did not take', () => {
  it('reads the reasons off the row', () => {
    expect(leftOutOf({ left_out: ['FM: "Trulieve" is not a client on file', ''] })).toEqual(['FM: "Trulieve" is not a client on file']);
    expect(leftOutOf(null)).toEqual([]);
  });

  it('the import and the sync both log it', () => {
    expect(src('clickupImport.ts')).toContain("await logLeftOut(id, actor.id, 'import', leftOut)");
    expect(src('clickupImport.ts')).toContain("'clickup_values_left_out'");
    expect(src('clickupSync.ts')).toContain("await logLeftOut(wo.id, actor.id, 'sync', leftOut)");
  });
});

it('a client OBI adds by itself is logged on both paths', () => {
  expect(src('dataRules.ts')).toContain('await logAdoptedClients(res.rows)');
  expect(src('portfolioExtras.ts')).toContain('await logAdoptedClients(made.rows)');
});
