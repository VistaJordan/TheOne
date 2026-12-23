#!/usr/bin/env -S npx tsx
// Load a client dashboard's past (migration 0256) from a copy taken off
// Ecotrak. After this the sync keeps it up to date by itself. Contacts only
// the database; safe to run again (one row per Ecotrak work order).
//
//   npx tsx scripts/load-client-report.mts --orders eco.json --histories hist.json          local database, nothing written
//   npx tsx scripts/load-client-report.mts --orders eco.json --histories hist.json --yes    local database
//   … --prod                                                                                PRODUCTION (same two steps)
//
// orders = the work orders as GET /v1/workorders answers them; histories =
// {"<id>": {"history": […]}}; --clickup cu.json (optional) = the client's tasks
// as ClickUp's API answers them, for cost and invoiced; --invoices inv.json
// (optional) = {"<id>": {invoice, history} | null}, for time to invoice, also
// filed on the work orders already there that have none read yet. --prod pulls the Production env from Vercel to a
// temp file, deleted when the script ends.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reportForCustomer } from '../packages/shared/src/clientReport';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const read = (name: string) => {
  const p = argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
  if (!p) throw new Error(`${name} <file.json> is needed`);
  return JSON.parse(readFileSync(p, 'utf8'));
};
const prod = argv.includes('--prod');
const clickup = argv.includes('--clickup') ? (read('--clickup') as { id: string }[]) : [];
const invoices = argv.includes('--invoices') ? (read('--invoices') as Record<string, never>) : {};
const orders = read('--orders') as { id: number; customer?: { customer_id?: number } }[];
const histories = read('--histories') as Record<string, { history: unknown[] }>;

if (prod) {
  const dir = mkdtempSync(join(tmpdir(), 'obi-prod-env-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, '.env.production');
  const pull = spawnSync('vercel', ['env', 'pull', envFile, '--environment=production', '--yes'], {
    cwd: appDir, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32',
  });
  if (pull.status !== 0) throw new Error('vercel env pull failed (vercel login?)');
  const url = /^DATABASE_URL="?([^"\r\n]+)"?\s*$/m.exec(readFileSync(envFile, 'utf8'))?.[1];
  if (!url) throw new Error('no DATABASE_URL in the Production env');
  process.env.DATABASE_URL = url;
}
const wantDb = process.env.DATABASE_URL;
const API = pathToFileURL(join(appDir, 'apps/api/src/')).href;
process.env.AUTH_DEV_BYPASS ??= 'true';
await import(API + 'config.ts');
if (prod && process.env.DATABASE_URL !== wantDb) throw new Error('app/.env overrode the Production DATABASE_URL — stopping');
const { query } = await import(API + 'db.ts');
const { saveReportWorkOrder, saveReportInvoice, captureReportTasks } = await import(API + 'services/clientReport.ts');

const target = new URL(process.env.DATABASE_URL ?? 'postgres://theone:theone@localhost:5432/theone');
const mine = orders.filter((o) => reportForCustomer(o.customer?.customer_id));
const held = new Map(
  (await query(`SELECT external_id, checked_at FROM client_report_wo`)).rows.map((r: { external_id: string; checked_at: Date }) => [r.external_id, r.checked_at]),
);
const missing = mine.filter((o) => !held.has(String(o.id)));
console.log(`Database: ${target.hostname}${target.pathname}\nIn the files: ${mine.length} work orders, ${mine.filter((o) => histories[o.id]).length} with a history\nAlready there (left alone): ${mine.length - missing.length}\nTo add: ${missing.length}`);
if (argv.includes('--yes')) {
  // What the sync already keeps is newer than the files, so it is not touched.
  for (let i = 0; i < missing.length; i += 8) {
    await Promise.all(missing.slice(i, i + 8).map((o) => saveReportWorkOrder(reportForCustomer(o.customer?.customer_id)!.code, o, histories[o.id]?.history)));
  }
  // The copy has its own age: put the rows in line for the sync's re-check.
  await query(`UPDATE client_report_wo SET checked_at = now() - interval '30 days' WHERE external_id = ANY($1::text[])`, [missing.map((o) => String(o.id))]);
  const known = new Set((await query(`SELECT cu_task_id FROM client_report_clickup`)).rows.map((r: { cu_task_id: string }) => r.cu_task_id));
  const kept = await captureReportTasks(clickup.filter((t) => !known.has(t.id)));
  const unread = (await query(`SELECT report, external_id FROM client_report_wo WHERE invoice_checked_at IS NULL AND external_id = ANY($1::text[])`, [Object.keys(invoices)])).rows as { report: string; external_id: string }[];
  for (let i = 0; i < unread.length; i += 8) {
    await Promise.all(unread.slice(i, i + 8).map((r) => saveReportInvoice(r.report, r.external_id, invoices[r.external_id])));
  }
  console.log(`Invoices filed on ${unread.length} work orders.`);
  console.log(`Added ${missing.length} work orders and the cost of ${kept} ClickUp tasks.`);
} else {
  console.log('Nothing written. Add --yes to load them.');
}
process.exit(0);
