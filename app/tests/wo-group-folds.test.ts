/**
 * Folded groups stay folded (Elise, 2026-12-02): on Work Orders, the groups a
 * person shut stay shut after a refresh or a trip to a work order and back —
 * per list (saved view or built-in tab) and per grouping, in this browser.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'latin1');

describe('folded groups are remembered', () => {
  const table = read('apps/web/src/components/WorkOrdersTable.tsx');
  it('reads and writes the folds by list + grouping', () => {
    expect(table).toContain("const FOLDED_STORAGE_KEY = 'theone.wo.groups.folded';");
    expect(table).toContain('const foldStoreKey = foldKey && groupBy ? `${foldKey}|${groupBy}` : null;');
    expect(table).toContain('useState<Set<string>>(() => readFolded(foldStoreKey))');
    expect(table).toContain('writeFolded(foldStoreKey, next);');
  });
  it('the page names the list it shows', () => {
    expect(read('apps/web/src/pages/WorkOrdersPage.tsx')).toContain("foldKey={activeViewId ?? 'all'}");
  });
});
