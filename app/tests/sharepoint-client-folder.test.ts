import { join } from 'node:path';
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

describe('only work orders created after the switch went on (2026-12-02)', () => {
  const sp = readFileSync('apps/api/src/services/sharepoint.ts', 'utf8');
  it('an unforced filing of an older work order does nothing', () => {
    expect(sp).toMatch(/if \(!force\) \{\s*const start = await woStart\(s\);\s*if \(!start \|\| !\(await createdSince\(t\.id, start\)\)\) return null;/);
  });
  it('a file on an older work order is copied only when added since 0196, or asked for (2026-12-03)', () => {
    expect(sp).toMatch(/if \(!start \|\| !\(await fileIsCovered\(a\.id, start\)\)\) return;/);
    expect(sp).toMatch(/OR a\.created_at >= \$3::timestamptz\r?\n\s+OR EXISTS \(SELECT 1 FROM sharepoint_file f WHERE f\.attachment_id = a\.id AND f\.requested\)/);
    expect(sp).not.toMatch(/workOrderIsSharePoints/);
    const i = sp.indexOf('// 3. Files:');
    expect(sp.slice(i, sp.indexOf('const failed', i))).not.toMatch(/sharepoint_folder/);
  });
  it('the retry run has its own cron, every 10 minutes, open to it in the auth guard', () => {
    const at = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
    expect(JSON.parse(at('vercel.json')).crons).toContainEqual({ path: '/api/webhooks/sharepoint-run', schedule: '*/10 * * * *' });
    expect(at('apps/api/src/plugins/authGuard.ts')).toContain("'/api/webhooks/sharepoint-run'");
  });

  it('the hourly run signs its log lines, and a file already uploaded is never uploaded again', () => {
    expect(sp).not.toMatch(/\[\s*actorId,/);
    expect(sp).toMatch(/if \(row\.item_id\) \{\s*await query\(`UPDATE sharepoint_file SET status = 'copied'/);
  });
  it('the link back-fill reads only work orders created since', () => {
    const i = sp.indexOf('const unlinked');
    expect(sp.slice(i, i + 700)).toMatch(/t\.created_at >= COALESCE\(\$2::timestamptz, 'infinity'::timestamptz\)/);
  });
});

describe('Ecotrak work orders take the folder ClickUp makes (2026-12-02)', () => {
  const sp = readFileSync('apps/api/src/services/sharepoint.ts', 'utf8');
  const inbound = readFileSync('apps/api/src/services/clickupInbound.ts', 'utf8');
  const hooks = readFileSync('apps/api/src/routes/webhooks.ts', 'utf8');
  it('a work order holding a link is filed in that folder, before anything is made', () => {
    expect(sp).toMatch(/const adopted = await adoptLinkedFolder\(s, t, actorId\);\s*if \(adopted\) return mapFolder\(adopted\);\s*if \(t\.ecotrak\) \{/);
  });
  it('an Ecotrak work order with no link waits: no folder, no plan', () => {
    const i = sp.indexOf('if (t.ecotrak) {');
    const block = sp.slice(i, sp.indexOf('const plan = await planTask(s, t);', i));
    expect(block).toMatch(/status: 'pending', error: WAITING_FOR_CLICKUP_FOLDER/);
    expect(block).not.toMatch(/ensureFolderPath|attemptFolder/);
  });
  it('a file approved meanwhile waits too, then is copied when the link lands', () => {
    expect(sp).toMatch(/made\?\.status === 'pending' && made\.error === WAITING_FOR_CLICKUP_FOLDER[\s\S]*?mark\('pending', WAITING_FOR_CLICKUP_FOLDER\)/);
    expect(inbound).toMatch(/if \(await takeSharePoint\(w\.task_id, w\.cu_task_id, task\)\) \{[\s\S]*?fileFromClickUpLink\(w\.task_id\)/);
  });
  it('ClickUp is read a minute on, for Ecotrak work orders since SharePoint went on, whatever ClickUp → OBI says', () => {
    const i = inbound.indexOf('export async function fillEcotrakSharePointLinks');
    const fn = inbound.slice(i).split(/\r?\n\}\r?\n/)[0];
    expect(fn).toMatch(/integrationOnNow\('sharepoint'\)/);
    expect(fn).not.toMatch(/clickup_inbound/);
    expect(fn).toMatch(/t\.created_at < now\(\) - interval '1 minute'/);
    expect(fn).toMatch(/EXISTS \(SELECT 1 FROM cmms_wo_link e WHERE e\.task_id = t\.id\)/);
    expect(hooks).toMatch(/await fillEcotrakSharePointLinks\(\)/);
  });
});
