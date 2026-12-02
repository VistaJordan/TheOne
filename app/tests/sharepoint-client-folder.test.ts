// 2026-12-02 (Elise) · never a second SharePoint folder for a client, and a
// work order's folder found by its number when it is already there.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchClientFolder, matchWoFolder, sharePointNameKey } from '../packages/shared/src/sharepoint';

const SFM = [
  'Bashas', 'AMERCO', 'Flynn', '7-Eleven', 'Green Thumb Industries', 'The Cheesecake Factory', 'MOD PIZZA', 'QDOBA',
  'OXXO - SouthwestConvenienceStores', 'Polo Campero', 'Mobettahs', 'PCRK Group', 'Biscuitville', 'Menards Casper',
  'Innovative Rental Care', 'Innovative Renal Care', 'Sun Holdings', 'Wingstop', 'First watch',
];

describe('matchClientFolder', () => {
  it('takes the same name, whatever the case or punctuation', () => {
    expect(matchClientFolder('Sun Holdings', SFM)).toEqual({ kind: 'same', folder: 'Sun Holdings' });
    expect(matchClientFolder('MOD Pizza', SFM)).toEqual({ kind: 'same', folder: 'MOD PIZZA' });
    expect(matchClientFolder("Basha's", SFM)).toEqual({ kind: 'same', folder: 'Bashas' });
    expect(matchClientFolder("Mobettah's", SFM)).toEqual({ kind: 'same', folder: 'Mobettahs' });
    expect(matchClientFolder('Biscuit Ville', SFM)).toEqual({ kind: 'same', folder: 'Biscuitville' });
  });

  it('stops on a folder that only looks like the client', () => {
    expect(matchClientFolder('Pollo Campero', SFM)).toEqual({ kind: 'close', folders: ['Polo Campero'] });
    expect(matchClientFolder('Menards', SFM)).toEqual({ kind: 'close', folders: ['Menards Casper'] });
    expect(matchClientFolder('Flynn Group', SFM)).toEqual({ kind: 'close', folders: ['Flynn'] });
    expect(matchClientFolder('PCRK', SFM)).toEqual({ kind: 'close', folders: ['PCRK Group'] });
    expect(matchClientFolder('OXXO', SFM).kind).toBe('close');
  });

  it('finds nothing for a name no rule could link (IRC, 7-11)', () => {
    expect(matchClientFolder('IRC', SFM)).toEqual({ kind: 'none' });
    expect(matchClientFolder('7-11', SFM)).toEqual({ kind: 'none' });
  });

  it('reads & as and', () => {
    expect(sharePointNameKey('Sites & Assets')).toBe(sharePointNameKey('Sites and Assets'));
  });
});

describe('matchWoFolder', () => {
  const inFlynn = ['WO#8133555, Hurricane,WV', 'WO#81335551, Other, OR', 'wo # 8133476, Tualatin, OR', 'Invoices'];
  it('finds the work order by its number, however the rest is written', () => {
    expect(matchWoFolder('8133555', inFlynn)).toBe('WO#8133555, Hurricane,WV');
    expect(matchWoFolder('8133476', inFlynn)).toBe('wo # 8133476, Tualatin, OR');
  });
  it('never takes a longer number that starts the same', () => {
    expect(matchWoFolder('813355', inFlynn)).toBeNull();
    expect(matchWoFolder('9999', inFlynn)).toBeNull();
  });
});

describe('the filing asks before it makes a client folder', () => {
  const sp = readFileSync('apps/api/src/services/sharepoint.ts', 'utf8');
  it('resolves the client folder before the path is made', () => {
    expect(sp).toMatch(/const path = await resolveClientFolder\(driveId, plan, actorId\);[\s\S]*?ensureFolderPath\(driveId, row\.path\)/);
  });
  it('makes no client folder on its own: close and none both stop', () => {
    expect(sp).toMatch(/if \(m\.kind === 'close'\) throw new Error\(closeClientFolderMessage/);
    expect(sp).toMatch(/throw new Error\(missingClientFolderMessage\(plan\.client\.name, plan\.entityPath\)\)/);
  });
  it('the migration fills the folders the links prove', () => {
    const m = readFileSync('packages/db/migrations/0192_client_sharepoint_folder.sql', 'utf8');
    expect(m).toMatch(/ALTER TABLE client ADD COLUMN IF NOT EXISTS sharepoint_folder text/);
    expect(m).toMatch(/\('Flynn Group', 'Flynn'\)/);
    expect(m).toMatch(/\('7-11', '7-Eleven'\)/);
  });
});
