#!/usr/bin/env -S npx tsx
// Fill OBI's EMPTY work-order fields from ClickUp, once (Elise, 2026-11-30).
//
//   npx tsx scripts/clickup-fill-once.mts                 dry run, local database
//   npx tsx scripts/clickup-fill-once.mts --prod          dry run, PRODUCTION
//   npx tsx scripts/clickup-fill-once.mts --prod --yes    fill PRODUCTION
//   … --limit 20                                          the first 20 work orders only
//   … --only City,State                                   those fields only: nothing else
//                                                         (no custom id; the SharePoint / PPR link
//                                                         only when named: 28. Sharepoint Link,
//                                                         26. PPR Link; WO Description = 35. WO Description)
//
// 1. Every task of the ClickUp space is read, 100 a call (READ ONLY against
//    ClickUp: GET /team/{id}/task, the copy-of-the-space call).
// 2. Each work order finds its task: the sync's link, else the task whose
//    custom id is our WO #, else the ONE task whose name is our Client WO #
//    that no other work order is linked to.
// 3. services/clickupFill.ts `fillEmptyFromClickUp`: every mapped field EMPTY
//    in OBI takes ClickUp's value (checked like the field editor, audited
//    "ClickUp sync" via 'clickup', no automations) — plus the SharePoint Link
//    and, when OBI cannot build it from a ClickUp link, the PPR link.
//    A link with no custom id on file gets the task's (the PPR link).
// A report (CSV) of every work order touched is written to the temp folder.
// --prod pulls the Production env from Vercel (app/.vercel) to a temp file,
// deleted when the script ends; no URL or secret is printed.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const prod = argv.includes('--prod');
const write = argv.includes('--yes');
const limitAt = argv.indexOf('--limit');
const limit = limitAt >= 0 ? Number(argv[limitAt + 1]) : Infinity;
const onlyAt = argv.indexOf('--only');
const only = onlyAt >= 0 ? new Set(String(argv[onlyAt + 1] ?? '').split(',').map((k) => k.trim()).filter(Boolean)) : null;
if (only && only.size === 0) throw new Error('--only needs field keys, e.g. --only City,State');

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).replace(/\\n/g, '\n');
    out[m[1]] = v;
  }
  return out;
}

if (prod) {
  if (!existsSync(join(appDir, '.vercel', 'project.json'))) throw new Error('app/ is not linked to a Vercel project');
  const dir = mkdtempSync(join(tmpdir(), 'obi-prod-env-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.production');
  const pull = spawnSync('vercel', ['env', 'pull', file, '--environment=production', '--yes'], {
    cwd: appDir,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  });
  if (pull.status !== 0 || !existsSync(file)) throw new Error('vercel env pull failed (vercel login?)');
  const env = parseEnvFile(readFileSync(file, 'utf8'));
  if (!env.DATABASE_URL) throw new Error('no DATABASE_URL in the Production env');
  process.env.DATABASE_URL = env.DATABASE_URL;
  // A Sensitive variable comes back as "[SENSITIVE]": the token in app/.env is
  // used instead, and must belong to the workspace production syncs (checked below).
  if (env.CLICKUP_API_TOKEN && !/SENSITIVE/.test(env.CLICKUP_API_TOKEN)) process.env.CLICKUP_API_TOKEN = env.CLICKUP_API_TOKEN;
  if (env.CLICKUP_API_BASE) process.env.CLICKUP_API_BASE = env.CLICKUP_API_BASE;
}
const wantDb = process.env.DATABASE_URL;
let wantToken = process.env.CLICKUP_API_TOKEN;

const API = pathToFileURL(join(appDir, 'apps/api/src/')).href;
await import(API + 'config.ts'); // loads app/.env for what --prod did not set
wantToken ??= process.env.CLICKUP_API_TOKEN;
// app/.env must not swap the target behind our back.
if (prod && (process.env.DATABASE_URL !== wantDb || process.env.CLICKUP_API_TOKEN !== wantToken)) {
  throw new Error('app/.env overrode the Production DATABASE_URL / CLICKUP_API_TOKEN — stopping');
}

const { query } = await import(API + 'db.ts');
const { getMembers, getTasksCreatedPage } = await import(API + 'lib/clickupApi.ts');
const { idKey } = await import(API + 'lib/clickupValues.ts');
const { getConfig } = await import(API + 'services/clickup.ts');
const { fillEmptyFromClickUp, fillMap } = await import(API + 'services/clickupFill.ts');
const { pprLinkFor } = await import(API + 'services/clickupInbound.ts');
const { serviceActorId } = await import(API + 'services/serviceActors.ts');
const shared = await import(pathToFileURL(join(appDir, 'packages/shared/src/index.ts')).href);
const { SHAREPOINT_LINK_FIELD_KEY, clickUpLinkValue, isClickUpSharePointField, pprLink } = shared;

const target = new URL(process.env.DATABASE_URL ?? 'postgres://theone:theone@localhost:5432/theone');
console.log(`Database: ${target.hostname}/${target.pathname.slice(1)} · ${write ? 'WRITING' : 'dry run (nothing written)'}`);

// ── 1. Every task of the space ──────────────────────────────────────────────
const cfg = await getConfig();
const tokenTeam = (await getMembers()).teamId;
if (!tokenTeam) throw new Error('no ClickUp workspace for this token');
if (cfg.team_id && cfg.team_id !== tokenTeam) throw new Error(`the ClickUp token is for workspace ${tokenTeam}, the database syncs ${cfg.team_id} — stopping`);
const teamId = tokenTeam;
console.log(`ClickUp workspace ${teamId}${cfg.space_id ? `, space ${cfg.space_id}` : ''}`);
type CuTask = { id: string; custom_id?: string | null; name?: string; text_content?: string | null; custom_fields?: any[] } & Record<string, any>;
const tasks: CuTask[] = [];
for (let page = 0; ; page++) {
  let r: { tasks: CuTask[]; last: boolean } | null = null;
  for (let attempt = 0; attempt < 5 && !r; attempt++) {
    try {
      r = (await getTasksCreatedPage(teamId, cfg.space_id, 0, page)) as { tasks: CuTask[]; last: boolean };
    } catch (e) {
      console.warn(`  page ${page}: ${(e as Error).message} — waiting`);
      await new Promise((ok) => setTimeout(ok, 15_000 * (attempt + 1)));
    }
  }
  if (!r) throw new Error(`could not read page ${page} of ClickUp's tasks`);
  tasks.push(...r.tasks);
  if (page % 10 === 0) console.log(`  ClickUp: ${tasks.length} tasks read…`);
  if (r.last) break;
  await new Promise((ok) => setTimeout(ok, 700)); // well under 100 calls a minute
}
console.log(`ClickUp: ${tasks.length} tasks in the space.`);
const byId = new Map(tasks.map((t) => [t.id, t]));
const byCustom = new Map<string, CuTask>();
const byName = new Map<string, CuTask[]>();
for (const t of tasks) {
  const ck = idKey(t.custom_id);
  if (ck && !byCustom.has(ck)) byCustom.set(ck, t);
  const nk = idKey(t.name);
  if (nk) byName.set(nk, [...(byName.get(nk) ?? []), t]);
}

// ── 2. Each work order's task ───────────────────────────────────────────────
const wos = (
  await query(
    `SELECT t.id, t.wo_number, t.ext_name, l.clickup_task_id, l.clickup_custom_id
       FROM task t LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE t.deleted_at IS NULL ORDER BY t.created_at DESC`,
  )
).rows as { id: string; wo_number: string; ext_name: string | null; clickup_task_id: string | null; clickup_custom_id: string | null }[];
const linked = new Set(wos.map((w) => w.clickup_task_id).filter(Boolean));
const pairs: { wo: (typeof wos)[number]; task: CuTask; how: string }[] = [];
let unmatched = 0;
for (const w of wos) {
  let task = w.clickup_task_id ? byId.get(w.clickup_task_id) : undefined;
  let how = 'link';
  if (!task) {
    task = byCustom.get(idKey(w.wo_number) ?? '');
    how = 'task id = WO #';
  }
  if (!task) {
    const hits = (byName.get(idKey(w.ext_name) ?? '') ?? []).filter((t) => !linked.has(t.id));
    if (hits.length === 1) {
      task = hits[0];
      how = 'task name = Client WO #';
    }
  }
  if (task) pairs.push({ wo: w, task, how });
  else unmatched++;
}
console.log(`OBI: ${wos.length} work orders · ${pairs.length} matched to a ClickUp task · ${unmatched} with none.`);

// ── 3. Fill ─────────────────────────────────────────────────────────────────
const fullMap = await fillMap(pairs[0]?.task ?? { id: '' }, cfg);
// --only: the map keeps just those fields, so nothing else can be written.
const EXTRA_KEYS = new Set(['28. Sharepoint Link', '26. PPR Link']);
const map = only
  ? fullMap.filter((m) => only.has(m.source.replace(/^fields\./, '')) || (m.source === 'description' && only.has('35. WO Description')))
  : fullMap;
const wantsExtra = (k: string) => !only || only.has(k);
if (only) {
  console.log(`Only: ${[...only].join(', ')} — mapped to ClickUp: ${map.map((m) => `${m.source} → ${m.label}`).join('; ') || 'none'}`);
  if (map.length === 0 && ![...only].some((k) => EXTRA_KEYS.has(k))) throw new Error('none of the --only fields is mapped to ClickUp — stopping');
}
const actor = write ? await serviceActorId('ClickUp sync', 'CU') : '00000000-0000-0000-0000-000000000000';
const perField = new Map<string, number>();
const report: string[] = ['wo_number,matched_by,filled,not_taken'];
let touched = 0;
let n = 0;
const started = Date.now();
for (const { wo, task, how } of pairs.slice(0, limit)) {
  n++;
  const extras: { jsonKey: string; label: string; raw: unknown }[] = [];
  const sp = wantsExtra(SHAREPOINT_LINK_FIELD_KEY) ? (task.custom_fields ?? []).find((f: any) => isClickUpSharePointField(f.name)) : undefined;
  if (sp) extras.push({ jsonKey: SHAREPOINT_LINK_FIELD_KEY, label: 'SharePoint Link', raw: clickUpLinkValue(sp.value) });
  const custom = task.custom_id?.trim() || null;
  if (!only && custom && wo.clickup_task_id === task.id && !wo.clickup_custom_id && write) {
    await query(`UPDATE clickup_link SET clickup_custom_id = $2 WHERE task_id = $1 AND clickup_custom_id IS NULL`, [wo.id, custom]);
  }
  if (wantsExtra('26. PPR Link') && custom && !(wo.clickup_task_id === task.id) && !(await pprLinkFor(wo.id))) {
    extras.push({ jsonKey: '26. PPR Link', label: 'PPR Link', raw: pprLink(custom) });
  }
  const out = await fillEmptyFromClickUp(wo.id, task, actor, map, { dryRun: !write, extras, fieldOnly: Boolean(only) });
  if (out.filled.length) touched++;
  for (const k of out.filled) perField.set(k, (perField.get(k) ?? 0) + 1);
  if (out.filled.length || out.skipped.length) {
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    report.push([q(wo.wo_number), q(how), q(out.filled.join('; ')), q(out.skipped.join(' · '))].join(','));
  }
  if (n % 100 === 0) console.log(`  ${n}/${Math.min(pairs.length, limit)} work orders · ${touched} ${write ? 'filled' : 'would be filled'} · ${Math.round((Date.now() - started) / 1000)} s`);
}

const reportFile = join(tmpdir(), `clickup-fill-${prod ? 'prod' : 'local'}-${write ? 'done' : 'dryrun'}-${Date.now()}.csv`);
writeFileSync(reportFile, report.join('\n'), 'utf8');
console.log(`\n${write ? 'Filled' : 'Would fill'}: ${touched} work orders.`);
for (const [k, v] of [...perField].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(6)}  ${k}`);
console.log(`Report: ${reportFile}`);
process.exit(0);
