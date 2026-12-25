// The import fills Client Portal Type from the client (Elise, 2026-12-25):
// imported work orders came in with none, so no portal rule reached them.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fillImportedPortalType } from '../apps/api/src/services/woBulk';

const KEY = 'Client Portal Type';
const ENTRIES = [
  { client: 'CAVA', billing_entity: '', portal_type: 'ServiceChannel' },
  { client: 'Qdoba', billing_entity: 'SFM', portal_type: 'ServiceChannel' },
];
const fill = (bag: Record<string, unknown>, cols: Record<string, unknown> = {}) => {
  fillImportedPortalType(bag, cols, ENTRIES);
  return bag[KEY];
};

describe('fillImportedPortalType', () => {
  it('takes the client portal from the bag or from the columns', () => {
    expect(fill({ Client: 'Qdoba', '21. Comp': 'SFM' })).toBe('ServiceChannel');
    expect(fill({}, { client: 'qdoba', billing_entity: 'SFM' })).toBe('ServiceChannel');
    expect(fill({ Client: 'CAVA' })).toBe('ServiceChannel');
  });
  it('keeps what the file says, and fills nothing for an unknown client', () => {
    expect(fill({ Client: 'Qdoba', '21. Comp': 'SFM', [KEY]: 'Email' })).toBe('Email');
    expect(fill({ Client: 'Baldor Foods' })).toBeUndefined();
    expect(fill({})).toBeUndefined();
  });
  it('runs on the rows the import creates', () => {
    const src = readFileSync(resolve(__dirname, '../apps/api/src/services/woBulk.ts'), 'utf8');
    expect(src).toContain('fillImportedPortalType(plan.fields, plan.cols, portalTypes)');
  });
});
