// 2026-12-30 (Elise, PPH-7155-100): the Logs say whether each field of a new
// work order was chosen by a person or filled in by OBI.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFieldLogs, createOriginText, dropStaleMarks, mergeDraftOrigins, originsOf } from '@theone/shared';
import { viaLabel } from '../apps/web/src/lib/auditFormat';

const PORTAL = 'Client Portal Type';
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('what the form says', () => {
  it('chosen, from a template, or filled in', () => {
    expect(originsOf({ [PORTAL]: 'Ecotrak', AM: 'Ann', Trade: 'HVAC', Store: '' }, { [PORTAL]: 'Ecotrak' }, { Trade: 'HVAC' }))
      .toEqual({ [PORTAL]: 'chosen', AM: 'filled', Trade: 'template' });
  });
  it('a value OBI replaced and later brought back is OBI’s', () => {
    let marks: Record<string, string> = { [PORTAL]: 'Ecotrak' };
    marks = dropStaleMarks(marks, { [PORTAL]: '' });
    expect(originsOf({ [PORTAL]: 'Ecotrak' }, marks)).toEqual({ [PORTAL]: 'filled' });
  });
  it('keeps the same object while every mark holds', () => {
    const marks = { AM: 'Ann' };
    expect(dropStaleMarks(marks, { AM: 'Ann' })).toBe(marks);
  });
});

describe('the audit rows', () => {
  const rows = createFieldLogs(
    { [PORTAL]: 'Ecotrak', AM: 'Ann', City: 'Austin', Trade: 'HVAC', Store: '12', 'Date Created': 'x', Profit: 1, Blank: ' ' },
    new Set([PORTAL, 'Trade', 'Store']),
    { [PORTAL]: 'chosen', Trade: 'template' },
  );
  const of = (k: string) => rows.find((r) => r.field === `fields.${k}`)?.stamp;
  it('one per filled field, never the system stamps', () => {
    expect(rows.map((r) => r.field)).toEqual([PORTAL, 'AM', 'City', 'Trade', 'Store'].map((k) => `fields.${k}`));
  });
  it('says how each was filled', () => {
    expect(createOriginText(of(PORTAL))).toEqual({ byObi: false, text: 'chosen by hand' });
    expect(createOriginText(of('AM'))).toEqual({ byObi: true, text: 'filled in automatically from the client' });
    expect(createOriginText(of('City'))).toEqual({ byObi: true, text: 'filled in automatically from the address' });
    expect(createOriginText(of('Trade'))?.text).toContain('from a template');
  });
  it('claims nothing about a field nobody marked', () => {
    expect(createOriginText(of('Store'))).toEqual({ byObi: false, text: 'when added' });
  });
  it('any other row reads as before', () => {
    expect(createOriginText({ value: 1, via: 'ecotrak' })).toBeNull();
    expect(viaLabel(of(PORTAL))).toBeNull();
    expect(viaLabel({ via: 'client_team' })).toBe('the client');
  });
});

describe('drafts', () => {
  it('keeps who chose a field when somebody else saves the draft', () => {
    const cur = { [PORTAL]: { how: 'chosen' as const, by: 'dean' }, AM: { how: 'filled' as const, by: 'dean' } };
    const next = mergeDraftOrigins(cur, { [PORTAL]: 'Ecotrak', AM: 'Ann' }, { [PORTAL]: 'Ecotrak', AM: 'Bob', City: 'Austin' },
      { [PORTAL]: 'chosen', AM: 'chosen' }, new Set(['City']), 'maria');
    expect(next).toEqual({ [PORTAL]: { how: 'chosen', by: 'dean' }, AM: { how: 'chosen', by: 'maria' }, City: { how: 'filled', by: 'maria' } });
    const rows = createFieldLogs({ [PORTAL]: 'Ecotrak' }, new Set([PORTAL]), next);
    expect(rows[0].by).toBe('dean');
  });
  it('a changed value nobody marked says nothing', () => {
    expect(mergeDraftOrigins({ A: { how: 'chosen', by: 'x' } }, { A: '1' }, { A: '2' }, {}, new Set(), 'y')).toEqual({});
  });
});

describe('both ways in log it, inside the create’s transaction', () => {
  it.each([['woCreate.ts', 'input.origins'], ['intake.ts', 'cur.origins']])('%s', (file, src) => {
    const s = read(`apps/api/src/services/${file}`);
    expect(s).toMatch(new RegExp(`logCreateFields\\(tx, actor\\.id, taskId, createFieldLogs\\(bag, submitted, ${src.replace('.', '\\.')}`));
  });
});
