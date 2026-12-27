// Elise, 2026-12-27: the number on the Work Orders tab shows on every page, like
// Approvals', and is every work order the person may see, never the filtered list.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const web = join(__dirname, '..', 'apps', 'web', 'src');

it('the top bar counts the work orders itself, unfiltered', () => {
  const shell = readFileSync(join(web, 'components', 'AppShell.tsx'), 'utf8');
  expect(shell).toContain('queryFn: () => countWorkOrders(),');
  expect(shell).toContain('? woCountQuery.data?.total');
  for (const f of readdirSync(join(web, 'pages')).filter((n) => n.endsWith('.tsx'))) {
    expect(readFileSync(join(web, 'pages', f), 'utf8'), f).not.toMatch(/<AppShell[^>]*\btotal=/);
  }
});
