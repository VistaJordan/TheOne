#!/usr/bin/env -S npx tsx
// Copy ClickUp's parts tags into OBI's Tags field, once (Elise, 2026-12-14).
//
//   npx tsx scripts/clickup-tags-once.mts               dry run, local database
//   npx tsx scripts/clickup-tags-once.mts --prod        dry run, PRODUCTION
//   npx tsx scripts/clickup-tags-once.mts --prod --yes  write PRODUCTION
//
// 1. For each of the twelve parts tags (PARTS_TAG_OPTIONS), ClickUp is asked
//    for the tasks of the space carrying it (READ ONLY: GET /team/{id}/task
//    with tags[], closed tasks and subtasks included).
// 2. Each task finds its work order: the sync's link, else our WO # = the
//    task's custom id, else the ONE unlinked work order whose Client WO # is
//    the task's name. Work orders in the Trash are left alone.
// 3. An EMPTY Tags field takes the task's parts tags (an OBI value is never
//    overwritten), under the row lock, logged field_updated via 'clickup'
//    signed "ClickUp sync"; no automations. clickup_link.pushed.tags is set
//    to the same tags, so the outbound sync sends nothing back and a tag
//    later removed in OBI is removed in ClickUp.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const prod = argv.includes('--prod');
const write = argv.includes('--yes');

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

const { query, withTransaction } = await import(API + 'db.ts');
const { getMembers } = await import(API + 'lib/clickupApi.ts');
const { idKey } = await import(API + 'lib/clickupValues.ts');
const { getConfig } = await import(API + 'services/clickup.ts');
const { serviceActorId } = await import(API + 'services/serviceActors.ts');
const { logTaskChanges } = await import(API + 'services/woAudit.ts');
const shared = await import(pathToFileURL(join(appDir, 'packages/shared/src/index.ts')).href);
const { PARTS_TAG_OPTIONS, PARTS_TAGS_KEY, clickUpTagNames, partsTagsValue } = shared;

const target = new URL(process.env.DATABASE_URL ?? 'postgres://theone:theone@localhost:5432/theone');
console.log(`Database: ${target.hostname}/${target.pathname.slice(1)} · ${write ? 'WRITING' : 'dry run (nothing written)'}`);

const cfg = await getConfig();
const teamId = (await getMembers()).teamId;
if (!teamId) throw new Error('no ClickUp workspace for this token');
if (cfg.team_id && cfg.team_id !== teamId) throw new Error(`the ClickUp token is for workspace ${teamId}, the database syncs ${cfg.team_id} — stopping`);
const BASE = (process.env.CLICKUP_API_BASE ?? 'https://api.clickup.com/api/v2').replace(/\/$/, '');
const token = process.env.CLICKUP_API_TOKEN!.trim();

type CuTask = { id: string; custom_id?: string | null; name?: string; tags?: { name?: string }[] };
async function get(path: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${BASE}${path}`, { headers: { Authorization: token }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`ClickUp ${res.status}`);
      if (!res.ok) throw Object.assign(new Error(`ClickUp ${res.status}: ${(await res.text()).slice(0, 200)}`), { fatal: true });
      return await res.json();
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal || attempt >= 5) throw e;
      console.warn(`  ${(e as Error).message} — waiting`);
      await new Promise((ok) => setTimeout(ok, 10_000 * (attempt + 1)));
    }
  }
}

// ── 1. The tagged tasks ─────────────────────────────────────────────────────
const tasks = new Map<string, CuTask>();
for (const tag of PARTS_TAG_OPTIONS as string[]) {
  let n = 0;
  for (let page = 0; ; page++) {
    const qs = new URLSearchParams({ page: String(page), include_closed: 'true', subtasks: 'true', 'tags[]': tag });
    if (cfg.space_id) qs.append('space_ids[]', cfg.space_id);
    const r = (await get(`/team/${encodeURIComponent(teamId)}/task?${qs}`)) as { tasks?: CuTask[]; last_page?: boolean };
    const list = r.tasks ?? [];
    for (const t of list) tasks.set(t.id, t);
    n += list.length;
    if (r.last_page || list.length === 0) break;
    await new Promise((ok) => setTimeout(ok, 700));
  }
  console.log(`  "${tag}": ${n} tasks`);
}
console.log(`ClickUp: ${tasks.size} tasks carry a parts tag.`);

// ── 2. Their work orders ────────────────────────────────────────────────────
const wos = (
  await query(
    `SELECT t.id, t.wo_number, t.ext_name, t.fields ->> $1 AS tags, l.clickup_task_id
       FROM task t LEFT JOIN clickup_link l ON l.task_id = t.id
      WHERE t.deleted_at IS NULL`,
    [PARTS_TAGS_KEY],
  )
).rows as { id: string; wo_number: string; ext_name: string | null; tags: string | null; clickup_task_id: string | null }[];
const byLink = new Map(wos.filter((w) => w.clickup_task_id).map((w) => [w.clickup_task_id!, w]));
const byWo = new Map(wos.map((w) => [idKey(w.wo_number), w]));
const byExt = new Map<string, (typeof wos)[number][]>();
for (const w of wos) {
  const k = idKey(w.ext_name);
  if (k && !w.clickup_task_id) byExt.set(k, [...(byExt.get(k) ?? []), w]);
}
const plan: { wo: (typeof wos)[number]; value: string; names: string[] }[] = [];
let noWo = 0;
let hasTags = 0;
const seen = new Set<string>();
for (const t of tasks.values()) {
  let wo = byLink.get(t.id);
  if (!wo && t.custom_id) wo = byWo.get(idKey(t.custom_id));
  if (!wo) {
    const hits = byExt.get(idKey(t.name) ?? '') ?? [];
    if (hits.length === 1) wo = hits[0];
  }
  if (!wo) { noWo++; continue; }
  if (seen.has(wo.id)) continue;
  seen.add(wo.id);
  if (wo.tags && wo.tags.trim()) { hasTags++; continue; }
  const names = clickUpTagNames((t.tags ?? []).map((x) => String(x.name ?? '')));
  const value = partsTagsValue(names);
  if (value) plan.push({ wo, value, names });
}
console.log(`OBI: ${plan.length} work orders to fill · ${hasTags} already have Tags (left as they are) · ${noWo} tagged tasks with no work order in OBI.`);
for (const p of plan.slice(0, 15)) console.log(`  ${p.wo.wo_number}: ${p.value}`);
if (plan.length > 15) console.log(`  …and ${plan.length - 15} more`);

// ── 3. Write ────────────────────────────────────────────────────────────────
if (write) {
  const actor = await serviceActorId('ClickUp sync', 'CU');
  let done = 0;
  for (const p of plan) {
    const wrote = await withTransaction(async (tx: any) => {
      const r = await tx.query(`SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`, [p.wo.id]);
      const fields = r.rows[0]?.fields;
      if (!fields) return false;
      const now = fields[PARTS_TAGS_KEY];
      if (now !== null && now !== undefined && String(now).trim() !== '') return false; // typed since
      await tx.query(
        `UPDATE task SET fields = fields || jsonb_build_object($2::text, $3::text), updated_at = now() WHERE id = $1`,
        [p.wo.id, PARTS_TAGS_KEY, p.value],
      );
      await logTaskChanges(tx, actor, p.wo.id, [{ field: `fields.${PARTS_TAGS_KEY}`, before: null, after: p.value }], 'clickup');
      await tx.query(`UPDATE clickup_link SET pushed = pushed || jsonb_build_object('tags', $2::text) WHERE task_id = $1`, [
        p.wo.id,
        JSON.stringify(p.names),
      ]);
      return true;
    });
    if (wrote) done++;
  }
  console.log(`Written: ${done} work orders.`);
}
process.exit(0);
