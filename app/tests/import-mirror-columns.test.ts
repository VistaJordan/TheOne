// The CSV import fills the promoted columns from the fields they mirror
// (Elise, 2026-12-01, PPH-825-064): an export's "21. Comp" = SFM left
// task.billing_entity empty, and the quote (which reads the column) carried no
// tax. Migration 0183 fills the columns already left empty.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIRROR_BY_JSON_KEY } from '../apps/api/src/services/woMirrors';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('import mirrors bag keys into their columns', () => {
  const src = read('apps/api/src/services/woBulk.ts');

  it('reads the mirror map and fills a column the file did not name', () => {
    expect(src).toMatch(/import \{ MIRROR_BY_JSON_KEY \} from '\.\/woMirrors\.js'/);
    expect(src).toMatch(/const mirror = MIRROR_BY_JSON_KEY\[jsonKey\];\s*if \(!mirror \|\| mirror\.column in cols\) continue;/);
    expect(src).toMatch(/if \(out !== null\) cols\[mirror\.column\] = out;/);
  });

  it('every mirrored column is one the import may write', () => {
    const importable = src.match(/const IMPORTABLE = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? '';
    for (const m of Object.values(MIRROR_BY_JSON_KEY)) expect(importable).toContain(`'${m.column}'`);
  });

  it('0183 fills only empty columns, Comp first', () => {
    const sql = read('packages/db/migrations/0183_task_mirror_columns_backfill.sql');
    expect(sql).toMatch(/SET billing_entity = btrim\(fields->>'21\. Comp'\)\s+WHERE coalesce\(btrim\(billing_entity\), ''\) = ''/);
    expect(sql).not.toMatch(/SET\s+updated_at/i);
  });
});
