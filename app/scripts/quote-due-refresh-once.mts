#!/usr/bin/env -S npx tsx
// Recompute the Quote Due Date of work orders holding one, once (Elise,
// 2026-12-27): only a latest check-out marked Quote, with the quote still not
// submitted, keeps a date (apps/api/src/services/quoteClock.ts).
//
//   npx tsx scripts/quote-due-refresh-once.mts                dry run, local database
//   npx tsx scripts/quote-due-refresh-once.mts --prod         dry run, PRODUCTION
//   npx tsx scripts/quote-due-refresh-once.mts --prod --yes   write PRODUCTION
//
// Each change is one audit row, `via: 'migration'`; no automations. The dry
// run also counts the reminders and Late Quote ticks the rule implies now.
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
const { query } = await import(API + 'db.ts');
const { quoteDueFor, quoteClockStartSql, refreshQuoteDue, QUOTE_OWED_STATUS_SQL } = await import(API + 'services/quoteClock.ts');
const { serviceActorId } = await import(API + 'services/serviceActors.ts');

const target = new URL(process.env.DATABASE_URL ?? 'postgres://theone:theone@localhost:5432/theone');
console.log(`Database: ${target.hostname}${target.pathname} · ${write ? 'WRITING' : 'dry run (nothing written)'}`);

const rows = (await query(
  `SELECT t.id, COALESCE(NULLIF(btrim(t.ext_name), ''), t.wo_number) AS wo, s.name AS status, t.fields->>'Quote Due Date' AS due,
          s.name IN (${QUOTE_OWED_STATUS_SQL}) AS owed, COALESCE(t.fields->>'Late Quote', '') = 'true' AS late,
          (SELECT v.checkout_outcome FROM wo_visit v WHERE v.task_id = t.id AND v.status = 'checked_out' AND v.checked_out_at IS NOT NULL
            ORDER BY v.checked_out_at DESC, v.seq DESC LIMIT 1) AS last_out
     FROM task t JOIN status s ON s.id = t.status_id
    WHERE t.deleted_at IS NULL AND (btrim(COALESCE(t.fields->>'Quote Due Date', '')) <> '' OR ${quoteClockStartSql('t.id')} IS NOT NULL)
    ORDER BY s.position, t.wo_number`,
)).rows;
const actor = write ? await serviceActorId('Quote clock', 'QC') : null;
const now = Date.now();
let kept = 0, cleared = 0, moved = 0, overdue = 0, late = 0;
for (const r of rows) {
  const next: string | null = await quoteDueFor({ query }, r.id);
  const running = next !== null && Date.parse(next) < now && r.owed;
  if (running) { overdue++; if (!r.late) late++; }
  if ((r.due || null) === next) { kept++; continue; }
  if (next === null) cleared++; else moved++;
  console.log([r.wo, r.status, `last check-out: ${r.last_out ?? 'no type'}`, `${r.due ?? 'none'} -> ${next ?? 'cleared'}`, r.owed ? 'STATUS OWES A QUOTE' : ''].join(' · '));
  if (write) await refreshQuoteDue(r.id, actor, 'migration');
}
console.log(`${rows.length} work orders · ${kept} keep their date · ${cleared} cleared · ${moved} changed · running and overdue now: ${overdue} (${late} not ticked Late Quote yet)`);
process.exit(0);
