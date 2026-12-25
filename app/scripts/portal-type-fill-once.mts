#!/usr/bin/env -S npx tsx
// Fill the empty Client Portal Type of OPEN work orders from their client,
// once (Elise, 2026-12-25): the CSV import had not.
//
//   npx tsx scripts/portal-type-fill-once.mts                dry run, local database
//   npx tsx scripts/portal-type-fill-once.mts --prod         dry run, PRODUCTION
//   npx tsx scripts/portal-type-fill-once.mts --prod --yes   fill PRODUCTION
//
// Only status groups open / active / pending, never a value on file. Each fill
// is one audit row, `via: 'migration'` (the ClickUp sync sends nothing for
// it); no automations. Safe to run again.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const prod = process.argv.includes('--prod');
const write = process.argv.includes('--yes');

if (prod) {
  if (!existsSync(join(appDir, '.vercel', 'project.json'))) throw new Error('app/ is not linked to a Vercel project');
  const dir = mkdtempSync(join(tmpdir(), 'obi-prod-env-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.production');
  const pull = spawnSync('vercel', ['env', 'pull', file, '--environment=production', '--yes'], {
    cwd: appDir, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32',
  });
  if (pull.status !== 0 || !existsSync(file)) throw new Error('vercel env pull failed (vercel login?)');
  const url = /^DATABASE_URL="?([^"\r\n]+)"?/m.exec(readFileSync(file, 'utf8'))?.[1];
  if (!url) throw new Error('no DATABASE_URL in the Production env');
  process.env.DATABASE_URL = url;
}
const want = process.env.DATABASE_URL;
const API = pathToFileURL(join(appDir, 'apps/api/src/')).href;
await import(API + 'config.ts');
if (prod && process.env.DATABASE_URL !== want) throw new Error('app/.env overrode the Production DATABASE_URL — stopping');
const { query, withTransaction } = await import(API + 'db.ts');
const { portalTypesForForm } = await import(API + 'services/clientCico.ts');
const { fillImportedPortalType } = await import(API + 'services/woBulk.ts');
const { serviceActorId } = await import(API + 'services/serviceActors.ts');

const KEY = 'Client Portal Type';
const target = new URL(want ?? 'postgres://theone:theone@localhost:5432/theone');
console.log(`Database: ${target.hostname}${target.pathname} · ${write ? 'WRITING' : 'dry run (nothing written)'}`);

type Row = { id: string; wo_number: string; client: string | null; billing_entity: string | null; fields: Record<string, unknown> | null };
const rows: Row[] = (await query(
  `SELECT id, wo_number, client, billing_entity, fields FROM task
    WHERE deleted_at IS NULL AND status_group IN ('open', 'active', 'pending')
      AND COALESCE(btrim(fields->>'${KEY}'), '') = ''
    ORDER BY id`,
)).rows;
const entries = await portalTypesForForm();
const actor = write ? await serviceActorId('Portal type fill', 'PT') : null;
const tally = new Map<string, number>();
let filled = 0;
for (const r of rows) {
  const portalOf = (x: Row): string | null => {
    const bag = { ...(x.fields ?? {}) };
    fillImportedPortalType(bag, { client: x.client, billing_entity: x.billing_entity }, entries);
    return typeof bag[KEY] === 'string' && (bag[KEY] as string).trim() !== '' ? (bag[KEY] as string) : null;
  };
  const portal = portalOf(r);
  const line = `${r.client ?? '(no client)'} · ${r.billing_entity ?? '-'} → ${portal ?? 'nothing (client has no portal on the list)'}`;
  tally.set(line, (tally.get(line) ?? 0) + 1);
  if (!portal) continue;
  if (!write) { filled++; continue; }
  await withTransaction(async (tx: any) => {
    const live: Row | undefined = (await tx.query(
      `SELECT id, wo_number, client, billing_entity, fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`, [r.id],
    )).rows[0];
    if (!live || String(live.fields?.[KEY] ?? '').trim() !== '') return;
    const v = portalOf(live);
    if (!v) return;
    await tx.query(`UPDATE task SET fields = COALESCE(fields, '{}'::jsonb) || $2::jsonb WHERE id = $1`, [r.id, JSON.stringify({ [KEY]: v })]);
    await tx.query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'field_updated', $3, $4::jsonb, $5::jsonb)`,
      [actor, r.id, `fields.${KEY}`, JSON.stringify({ value: null }), JSON.stringify({ value: v, via: 'migration' })],
    );
    filled++;
  });
}
for (const [k, n] of [...tally].sort()) console.log(String(n).padStart(4), k);
console.log(`${rows.length} open work orders without a portal type · ${filled} ${write ? 'filled' : 'would be filled'}`);
const sw = (await query(`SELECT key, enabled FROM integration_setting WHERE key IN ('ecotrak_outbound', 'corrigo', 'servicechannel')`)).rows;
console.log('client message switches:', JSON.stringify(sw));
process.exit(0);
