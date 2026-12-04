// Emptying the Trash (Elise, 2026-11-30): tick rows or Select all, then
// Restore, or Delete permanently (super admins only). Source pins plus a guard
// on the database shape the permanent delete relies on.

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(resolve(root, ...p), 'utf8');

/** Tables whose foreign key to task(id) has no ON DELETE (= NO ACTION), read
    off the migrations. Each blocks `DELETE FROM task` unless purgeTasks
    clears it first. */
function noActionReferencesToTask(): Set<string> {
  const dir = resolve(root, 'packages', 'db', 'migrations');
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    const sql = read('packages', 'db', 'migrations', f).replace(/--[^\n]*/g, '');
    // CREATE TABLE x ( … ) blocks.
    for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_]+)\s*\(([\s\S]*?)\n\);/gi)) {
      for (const line of m[2].split('\n')) {
        if (/REFERENCES\s+task\s*\(\s*id\s*\)/i.test(line) && !/ON DELETE/i.test(line)) out.add(m[1].toLowerCase());
      }
    }
    // ALTER TABLE x ADD COLUMN … REFERENCES task(id) …;
    for (const m of sql.matchAll(/ALTER TABLE(?: IF EXISTS)?\s+([a-z_]+)([^;]*?)REFERENCES\s+task\s*\(\s*id\s*\)([^;]*);/gi)) {
      if (!/ON DELETE/i.test(m[3])) out.add(m[1].toLowerCase());
    }
  }
  return out;
}

describe('permanent delete', () => {
  const svc = read('apps', 'api', 'src', 'services', 'adminMeta.ts');

  it('every NO ACTION reference to a work order is cleared before the delete', () => {
    const handled: Record<string, RegExp> = {
      payable: /DELETE FROM payable WHERE task_id = \$1/,
      task: /UPDATE task SET parent_task_id = NULL WHERE parent_task_id = \$1/,
    };
    const found = noActionReferencesToTask();
    // The two the database has today (checked against pg_constraint, 2026-11-30).
    expect([...found].sort()).toEqual(['payable', 'task']);
    for (const table of found) {
      expect(handled[table], `${table} references task(id) with no ON DELETE — clear it in purgeTasks`).toBeDefined();
      expect(svc).toMatch(handled[table]);
    }
  });

  it('only a work order still in the trash, one transaction each, logged', () => {
    expect(svc).toMatch(/WHERE t\.id = \$1 AND t\.deleted_at IS NOT NULL\s+FOR UPDATE OF t/);
    expect(svc).toMatch(/withTransaction\(async \(tx\)/);
    expect(svc).toMatch(/'deleted_permanently'/);
    expect(svc).toMatch(/deleteStoredFiles\(keys\)/);
  });

  it('is super admins only; restoring many asks what one Restore asks', () => {
    const routes = read('apps', 'api', 'src', 'routes', 'admin.ts');
    const purge = routes.slice(routes.indexOf("app.post('/admin/trash/delete'"));
    expect(purge.slice(0, 600)).toMatch(/if \(!subject\.isSuperAdmin\)/);
    expect(purge.slice(0, 600)).toMatch(/TRASH_PURGE_FORBIDDEN/);
    const many = routes.slice(routes.indexOf("app.post('/admin/trash/restore'"));
    expect(many.slice(0, 600)).toMatch(/mayRestoreFromTrash\(subject\.perms, subject\.isSuperAdmin\)/);
  });

  it('the page offers Select all, Restore and (for super admins) Delete permanently behind a confirm', () => {
    const page = read('apps', 'web', 'src', 'pages', 'admin', 'AdminSections.tsx');
    const trash = page.slice(page.indexOf('export function AdminTrashPage'));
    expect(trash).toMatch(/Select all \$\{items\.length\}/);
    expect(trash).toMatch(/restoreManyFromTrash/);
    // 2026-12-03: the search narrows items, and ticks outside items are dropped.
    expect(trash).toMatch(/aria-label="Search the trash"/);
    expect(trash).toMatch(/filter\(\(id\) => ids\.has\(id\)\)/);
    expect(trash).toMatch(/\{canPurge && \(/);
    expect(trash).toMatch(/<ConfirmDialog/);
  });
});
