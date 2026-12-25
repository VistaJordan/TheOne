// Bundle the whole API (Fastify app + workspace packages + deps) into ONE
// self-contained CommonJS file the Vercel function can require.
//
// Why: Vercel's per-file TS compilation turns api/*.ts into CJS while the
// workspace packages stay ESM ("type": "module"), and require(ESM) crashes
// the lambda at cold start (ERR_REQUIRE_ESM). One flat CJS bundle has no
// module-format seams and no runtime resolution of workspace TS.
//
// Runs from app/ as part of the Vercel buildCommand (see vercel.json), before
// the function builder picks api/ up. `pg-native` stays external: it is pg's
// optional native binding, guarded by try/catch at runtime.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

await build({
  entryPoints: ['apps/api/src/app.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: 'api/_bundle.cjs',
  external: ['pg-native'],
  sourcemap: false,
  logLevel: 'info',
});

// The code itself, packed for Komobi to read (apps/api/src/lib/obiCode.ts): the
// version of OBI people are using is the one it checks a request against. The
// folders and what is skipped are the same as there: KEEP IN STEP.
const files = {};
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(path);
    else if (/\.tsx?$/.test(e.name) && !/signoff(Assets|Fonts)\.ts$/.test(e.name)) files[path] = readFileSync(path, 'utf8');
  }
};
['apps/api/src', 'apps/web/src', 'packages/shared/src'].forEach(walk);
const packed = gzipSync(JSON.stringify(files), { level: 9 }).toString('base64');
writeFileSync('api/_code.cjs', `module.exports = ${JSON.stringify(packed)};\n`);
console.log(`  api/_code.cjs  ${(packed.length / 1024 / 1024).toFixed(1)}mb (${Object.keys(files).length} files)`);
