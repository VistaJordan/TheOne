// Elise, 2026-12-08 · the client filters on every page offer only clients on
// file (Clients tab). A name typed on a work order that is no client record,
// and an FM dropdown option that is no client of ours (JDE, RCS, FmUSA…), is
// not offered.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepClientsOnFile, keepFmOptionsOnFile } from '../apps/api/src/services/woFields';

const src = (p: string) => readFileSync(resolve(__dirname, '../apps/api/src', p), 'utf8');

describe('client filters list clients on file only', () => {
  it('keeps names that are client records, ignoring case and spaces, once each', () => {
    expect(keepClientsOnFile(['Wingstop', 'JDE', ' wingstop ', 'AMC', ''], ['AMC', 'Wingstop'])).toEqual(['Wingstop', 'AMC']);
  });

  it('keeps an FM option only when a client on file is it, directly or through the ClickUp alias', () => {
    const opts = [
      { value: 'Powerhouse', label: 'Powerhouse' },
      { value: 'JDE', label: 'JDE' },
      { value: 'RCS', label: 'RCS' },
      { value: 'Wingstop', label: 'Wingstop' },
    ];
    const kept = keepFmOptionsOnFile(opts, ['PH', 'Wingstop']);
    const values = kept.map((o) => o.value);
    expect(values).toContain('Wingstop');
    expect(values).toContain('Powerhouse');
    expect(values).not.toContain('JDE');
    expect(values).not.toContain('RCS');
  });

  it('shows each FM option under the name in the Clients tab, value unchanged, once per client', () => {
    const opts = [
      { value: 'Powerhouse', label: 'Powerhouse' },
      { value: 'KINDERCARE', label: 'KINDERCARE' },
    ];
    const kept = keepFmOptionsOnFile(opts, ['PH', 'KinderCare']);
    expect(kept).toEqual([
      { value: 'KINDERCARE', label: 'KinderCare' },
      { value: 'Powerhouse', label: 'PH' },
    ]);
    expect(kept.map((o) => o.label)).not.toContain('Powerhouse');
  });

  it('the catalogue narrows the Client and FM options', () => {
    const s = src('services/woFields.ts');
    expect(s).toMatch(/coreClient\.options = coreClient\.options\.filter/);
    expect(s).toMatch(/f\.key === 'fields\.22\. FM'[\s\S]{0,160}keepFmOptionsOnFile/);
  });

  it.each(['services/portfolio.ts', 'services/purchasing.ts', 'services/vendorExtras.ts', 'services/vendorMap.ts', 'services/woCreate.ts'])(
    '%s offers only clients on file',
    (file) => {
      expect(src(file)).toMatch(/clients: keepClientsOnFile\(/);
    },
  );
});
