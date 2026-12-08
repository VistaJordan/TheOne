/**
 * The Ecotrak sync never writes OBI's status (Elise, 2026-12-02): a new work
 * order starts Open, a refresh leaves the status as it stands. Everything else
 * the sync does is unchanged.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(resolve(__dirname, '..'), 'apps/api/src/modules/integrations/ecotrak/ingest.ts'), 'utf8');

describe('Ecotrak does not sync the status', () => {
  it('a new work order starts Open', () => {
    expect(src).toContain("export const ECOTRAK_START_STATUS_NAME = 'Open';");
    expect(src).toContain('const status = statusByName.get(ECOTRAK_START_STATUS_NAME.toLowerCase()) ?? mapped;');
  });
  it('a refresh never sets status_id, nor logs a status change', () => {
    const refresh = src.slice(src.indexOf('// 3b. Refresh an existing record.'));
    expect(refresh).not.toMatch(/status_id\s*=/);
    expect(refresh).not.toContain("field: 'status_id'");
    // Ecotrak's own status still settles an open acceptance.
    expect(refresh).toContain("if (answer === 'accepted') settle.accepted.push(taskId);");
  });
});
