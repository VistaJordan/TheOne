// 2026-11-30: a ClickUp export spells some clients the way ClickUp's "22. FM"
// list does ("7-Eleven", "GreenThumbIndustries"). The import reads the sync's
// own alias table backwards to find our record ("7-11", "Green Thumb").
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { clickUpClientAlias } from '../apps/api/src/lib/clickupValues';

const records = [
  { name: '7-11', is_active: true },
  { name: 'Green Thumb', is_active: true },
  { name: 'Flynn Group', is_active: true },
  { name: 'PH', is_active: false },
  { name: 'IRC', is_active: true },
];

describe('the import finds a client under its ClickUp spelling', () => {
  it('reads the alias table from ClickUp back to our record', () => {
    expect(clickUpClientAlias('7-Eleven', records)).toBe('7-11');
    expect(clickUpClientAlias('GreenThumbIndustries', records)).toBe('Green Thumb');
    expect(clickUpClientAlias('flynn', records)).toBe('Flynn Group');
    // The export's Client column spells it with spaces, the FM option without.
    expect(clickUpClientAlias('Innovative Renal Care', records)).toBe('IRC');
    expect(clickUpClientAlias('InnovativeRenalCare', records)).toBe('IRC');
  });

  it('finds our record spelled with spaces ClickUp leaves out, when only one answers (2026-12-02)', () => {
    const more = [...records, { name: 'Biscuit Ville', is_active: true }, { name: 'Mo Bettahs', is_active: true }, { name: 'MoBettahs', is_active: true }];
    expect(clickUpClientAlias('Biscuitville', more)).toBe('Biscuit Ville');
    expect(clickUpClientAlias('BISCUIT-VILLE', more)).toBe('Biscuit Ville');
    // Two records answer: no guess.
    expect(clickUpClientAlias('mobettahs', more)).toBeNull();
  });

  it('never lands on an inactive client, nor guesses a name the table lacks', () => {
    expect(clickUpClientAlias('Powerhouse', records)).toBeNull();
    expect(clickUpClientAlias('Wingstop', records)).toBeNull();
  });

  it('the import asks it after the exact and the loose match', () => {
    const src = readFileSync(new URL('../apps/api/src/services/woBulk.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/looseKey\(rec\.name\) === looseKey\(cell\)\)\?\.name \?\?\s*clickUpClientAlias\(cell, records\)/);
  });
});
