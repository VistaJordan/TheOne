import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-12-03 (Elise) · every row of Approvals is known by the client's own
// number, which is the ClickUp task's name; ours only when there is none.
const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('Approvals shows the client WO number', () => {
  const page = read('apps/web/src/pages/ApprovalsPage.tsx');

  it('on every kind of row, falling back to our WO #', () => {
    expect(page).toContain("row.data.kind === 'purchase' ? row.data.item.task?.ext_name : row.data.item.wo_ext_name");
    expect(page).toContain('return ext?.trim() || row.wo_number;');
    expect(page).not.toMatch(/\son \{pending\.row\.wo_number\}|on \$\{pending\.row\.wo_number\}/);
  });

  it('and on NTE increase requests', () => {
    expect(read('apps/web/src/components/approvals/NteRequestsPanel.tsx')).toContain('{r.ext_name?.trim() || r.wo_number}');
  });

  it('the API sends it for payments, purchases and NTE increase requests', () => {
    expect(read('apps/api/src/services/payments.ts')).toContain('t.ext_name AS wo_ext_name');
    expect(read('apps/api/src/services/purchasing.ts')).toContain('ext_name: r.wo_ext_name');
    expect(read('apps/api/src/services/woRecord.ts')).toContain('ext_name: r.ext_name');
  });
});
