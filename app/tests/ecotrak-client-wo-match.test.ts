// 2026-12-14 (Elise) · Ecotrak matches a work order by its Client WO #: no
// duplicate when the import filed it first, and a link stuck on a trashed
// duplicate moves to the live work order (8094703's NTE landed in the Trash).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ingest = readFileSync(resolve(__dirname, '../apps/api/src/modules/integrations/ecotrak/ingest.ts'), 'utf8');
const upsert = ingest.slice(ingest.indexOf('async function upsertOne'));

describe('Ecotrak matches by Client WO #', () => {
  it('looks for a live, unlinked work order by Client WO #, WO # or Ecotrak ID', () => {
    const fn = ingest.slice(ingest.indexOf('async function liveMatchesFor'), ingest.indexOf('async function linkToLiveWorkOrder'));
    expect(fn).toMatch(/t\.deleted_at IS NULL/);
    expect(fn).toMatch(/NOT EXISTS \(SELECT 1 FROM cmms_wo_link/);
    expect(fn).toMatch(/lower\(btrim\(t\.ext_name\)\)/);
    expect(fn).toMatch(/Ecotrak ID/);
  });

  it('links before the create, and creates nothing when several match', () => {
    const link = upsert.indexOf('linkToLiveWorkOrder(');
    const create = upsert.indexOf('INSERT INTO task');
    expect(link).toBeGreaterThan(0);
    expect(link).toBeLessThan(create);
    expect(upsert.slice(link, link + 600)).toMatch(/'several'[\s\S]*return;/);
  });

  it('moves a link off a trashed duplicate and re-reads it each run', () => {
    expect(ingest).toMatch(/UPDATE cmms_wo_link SET task_id = \$3, last_payload_hash = NULL/);
    expect(ingest).toMatch(/await relinkTrashedDuplicates\(client, conn, res\)/);
    expect(ingest).toMatch(/'ecotrak_linked'/);
  });
});
