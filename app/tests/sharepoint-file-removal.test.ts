// 0244 (Elise, 2026-12-16) · a file removed from the Drive tab sends the copy
// OBI made to SharePoint's recycle bin.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const at = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const sp = at('apps/api/src/services/sharepoint.ts');
const graph = at('apps/api/src/lib/graphDrive.ts');
const att = at('apps/api/src/services/attachments.ts');

describe('a removed file leaves SharePoint', () => {
  const remove = att.slice(att.indexOf('export async function removeAttachment'));
  it('asks for the copy in the same commit as the removal, then recycles it', () => {
    const tx = remove.slice(remove.indexOf('withTransaction'), remove.indexOf('\n  });'));
    expect(tx).toMatch(/UPDATE sharepoint_file SET removal_requested_at = now\(\)/);
    expect(tx).toMatch(/DELETE FROM attachment WHERE id = \$1/);
    expect(tx).toMatch(/'attachment_removed'/);
    expect(remove.indexOf('await recycleFiledCopy(attachmentId)')).toBeGreaterThan(remove.indexOf('\n  });'));
  });

  it('deletes one item by its id, in one place, and never permanently', () => {
    expect(graph.match(/call<object>\('DELETE'/g)).toHaveLength(1);
    expect(graph).toMatch(/'DELETE', `\$\{GRAPH\}\/drives\/\$\{driveId\}\/items\/\$\{encodeURIComponent\(itemId\)\}`/);
    expect(graph).not.toMatch(/permanentDelete/);
    expect(sp.match(/recycleItem\(/g)).toHaveLength(1);
  });

  const body = sp.slice(sp.indexOf('export async function recycleFiledCopy'), sp.indexOf('// ── The sweep'));
  it('acts only on a copy OBI made whose removal was asked for', () => {
    expect(body).toMatch(/removal_requested_at IS NOT NULL AND removed_at IS NULL\s+AND item_id IS NOT NULL/);
    expect(body).toMatch(/if \(!integrationOn\('sharepoint'\)\) return false/);
    expect(body).toMatch(/'sharepoint_file_removed'/);
  });

  it('is retried by the 10-minute run, and a removed file is never copied again', () => {
    const sweep = sp.slice(sp.indexOf('export async function sweepSharePoint'), sp.indexOf('export async function retrySharePoint'));
    expect(sweep.indexOf('recycleFiledCopy')).toBeLessThan(sweep.indexOf("out.skipped = 'off'"));
    expect(sweep).toMatch(/status IN \('pending', 'failed'\) AND attempts < \$1 AND removal_requested_at IS NULL/);
  });

  it('leaves files removed before it where they are', () => {
    expect(at('packages/db/migrations/0244_sharepoint_file_removal.sql')).not.toMatch(/^\s*(UPDATE|INSERT|DELETE)/m);
  });
});
