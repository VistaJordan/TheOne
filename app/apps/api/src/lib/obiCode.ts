// The code of the version of OBI people are using, for Komobi to read (0262).
//
// On Vercel, scripts/bundle-api.mjs packs it at build time into api/_code.cjs
// and api/index.js says where it is; run from the repository, the files on
// disk are read. Reading only: nothing here writes, and what comes back goes
// to the model and to the Innovation Team, never to the person who asked
// (holoLeak in shared holo.ts refuses an answer that shows code).

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

/** What is packed: the screens, the API and the shared rules. Migrations and
    the seed stay out: they hold records (prices, people, phone numbers). The
    same list is in scripts/bundle-api.mjs: KEEP IN STEP. */
export const CODE_DIRS = ['apps/api/src', 'apps/web/src', 'packages/shared/src'];
/** Files of pictures and fonts written as text. */
export const CODE_SKIP = /signoff(Assets|Fonts)\.ts$/;

type Files = Map<string, string[]>;
let files: Files | null = null;

function fromDisk(): Files {
  let root = process.cwd();
  while (!existsSync(join(root, CODE_DIRS[0]))) {
    const up = dirname(root);
    if (up === root) return new Map();
    root = up;
  }
  const out: Files = new Map();
  const walk = (dir: string): void => {
    for (const e of readdirSync(resolve(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(e.name) && !CODE_SKIP.test(e.name)) out.set(path, readFileSync(resolve(root, path), 'utf8').split(/\r?\n/));
    }
  };
  CODE_DIRS.forEach(walk);
  return out;
}

function code(): Files {
  if (files) return files;
  const packed = (globalThis as { __obiCode?: () => string }).__obiCode;
  if (packed) {
    const all = JSON.parse(gunzipSync(Buffer.from(packed(), 'base64')).toString('utf8')) as Record<string, string>;
    files = new Map(Object.entries(all).map(([p, t]) => [p, t.split(/\r?\n/)]));
  } else {
    files = fromDisk();
  }
  return files;
}

const HITS_MAX = 40;
const LINE_MAX = 220;
export const READ_LINES_MAX = 260;

/** Lines holding any of the texts, as "path:line: text". */
export function searchCode(texts: string[], under?: string): string {
  const wanted = texts.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3).slice(0, 5);
  if (wanted.length === 0) return 'Give at least one text of three characters or more.';
  const hits: string[] = [];
  let total = 0;
  for (const [path, lines] of code()) {
    if (under && !path.startsWith(under)) continue;
    let here = 0;
    lines.forEach((line, i) => {
      const low = line.toLowerCase();
      if (!wanted.some((t) => low.includes(t))) return;
      total += 1;
      // A few per file, so one long file does not hide the others.
      if (++here <= 6 && hits.length < HITS_MAX) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, LINE_MAX)}`);
    });
  }
  if (total === 0) return 'Nothing in the code holds that text.';
  return `${total} line(s)${total > hits.length ? `, ${hits.length} shown; search for something narrower, or under one folder` : ''}\n${hits.join('\n')}`;
}

export function readCode(path: string, from = 1, count = 160): string {
  const lines = code().get(path.trim().replace(/^\.?\//, ''));
  if (!lines) return 'There is no such file. Use search_code to find it.';
  const start = Math.max(1, Math.floor(from));
  const end = Math.min(lines.length, start + Math.min(READ_LINES_MAX, Math.max(1, Math.floor(count))) - 1);
  if (start > lines.length) return `The file has ${lines.length} lines.`;
  return `${path}, lines ${start} to ${end} of ${lines.length}\n${lines.slice(start - 1, end).map((l, i) => `${start + i}\t${l.slice(0, 600)}`).join('\n')}`;
}

/** Whether a path the model named is a real file, for Where to look. */
export const isCodeFile = (path: string): boolean => code().has(path.replace(/:\d+(-\d+)?$/, ''));
export const codeReady = (): boolean => code().size > 0;

/** Whether the first part of a path is a page of OBI. */
export function isObiPage(path: string): boolean {
  const first = path.split(/[/?#]/)[1] ?? '';
  if (first === '') return path === '/' || path.startsWith('/?');
  return /^[a-z-]+$/.test(first) && (code().get('apps/web/src/App.tsx') ?? []).some((l) => l.includes(`path="/${first}"`) || l.includes(`path="/${first}/`));
}
