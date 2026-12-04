#!/usr/bin/env -S npx tsx
// Post an OBI update (the popup everyone closes with OK, then Notifications ›
// OBI updates). Run after a release is live, with wording a person approved.
//
//   npx tsx scripts/post-update.mts --by <email> --file update.json          local database, nothing written
//   npx tsx scripts/post-update.mts --by <email> --file update.json --yes    local database
//   … --prod                                                                 PRODUCTION (same two steps)
//
// update.json: {"title": "…", "body": "- one line per change\n- …", "roles": []}
// roles empty = everyone. --by is the super admin it is signed by. Screens
// already open show it within seconds. --prod pulls the Production env from
// Vercel (app/.vercel) to a temp file, deleted when the script ends.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const prod = argv.includes('--prod');
const write = argv.includes('--yes');
const by = arg('--by');
const file = arg('--file');
if (!by || !file) throw new Error('--by <email> and --file <update.json> are needed');
const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const input = { title: String(raw.title ?? ''), body: String(raw.body ?? ''), roles: (raw.roles ?? []) as string[] };

if (prod) {
  if (!existsSync(join(appDir, '.vercel', 'project.json'))) throw new Error('app/ is not linked to a Vercel project');
  const dir = mkdtempSync(join(tmpdir(), 'obi-prod-env-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, '.env.production');
  const pull = spawnSync('vercel', ['env', 'pull', envFile, '--environment=production', '--yes'], {
    cwd: appDir,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  });
  if (pull.status !== 0 || !existsSync(envFile)) throw new Error('vercel env pull failed (vercel login?)');
  const url = /^DATABASE_URL="?([^"\r\n]+)"?\s*$/m.exec(readFileSync(envFile, 'utf8'))?.[1];
  if (!url) throw new Error('no DATABASE_URL in the Production env');
  process.env.DATABASE_URL = url;
}
const wantDb = process.env.DATABASE_URL;

const API = pathToFileURL(join(appDir, 'apps/api/src/')).href;
// config.ts refuses to load with no sign-in mode; nothing here signs anyone in.
process.env.AUTH_DEV_BYPASS ??= 'true';
await import(API + 'config.ts'); // loads app/.env for what --prod did not set
if (prod && process.env.DATABASE_URL !== wantDb) throw new Error('app/.env overrode the Production DATABASE_URL — stopping');
const { query } = await import(API + 'db.ts');
const { postAppUpdate } = await import(API + 'services/appUpdates.ts');

const target = new URL(process.env.DATABASE_URL ?? 'postgres://theone:theone@localhost:5432/theone');
const person = (
  await query(
    `SELECT id::text AS id, display_name FROM principal
      WHERE lower(email) = lower($1) AND is_super_admin AND status <> 'disabled'`,
    [by],
  )
).rows[0];
if (!person) throw new Error(`no active super admin with the email ${by}`);

console.log(`Database: ${target.hostname}${target.pathname}\nSigned by: ${person.display_name}\nFor: ${input.roles.length ? input.roles.join(', ') : 'everyone'}\n\n${input.title}\n${input.body}\n`);
if (write) {
  const id = await postAppUpdate(person.id, input);
  // The doorbell of the live sync: open screens re-read and show the popup.
  await query(`INSERT INTO live_change (tab_id) VALUES (NULL)`);
  console.log(`Posted (${id}).`);
} else {
  console.log('Nothing posted. Add --yes to post it.');
}
process.exit(0);
