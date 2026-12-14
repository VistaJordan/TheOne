/**
 * The Ecotrak sync does not write OBI's status (Elise, 2026-12-02) while the
 * Status switch on the Ecotrak panel is off â€” its default (0223, 2026-12-09):
 * a new work order starts Open, a refresh leaves the status as it stands.
 * Switched on, the mapped status is used and a change of Ecotrak's moves ours.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(resolve(__dirname, '..'), 'apps/api/src/modules/integrations/ecotrak/ingest.ts'), 'utf8');

describe('Ecotrak does not sync the status', () => {
  it('a new work order starts Open', () => {
    expect(src).toContain("export const ECOTRAK_START_STATUS_NAME = 'Open';");
    expect(src).toContain('const startStatus = statusByName.get(ECOTRAK_START_STATUS_NAME.toLowerCase());');
    expect(src).toContain('const status = on.status && statusKnown ? mapped : (startStatus ?? mapped);');
  });
  it("a refresh sets status_id only when the Status switch is on and Ecotrak's status moved", () => {
    const refresh = src.slice(src.indexOf('// 3b. Refresh an existing record.'));
    expect(refresh).toContain('const moveStatus = on.status && statusKnown && link.last_seen_external_status !== wo.status');
    expect(refresh).toMatch(/if \(moveStatus\) \{\s*await tx\.query\(\s*`UPDATE task SET status_id/);
    // Ecotrak's own status still settles an open acceptance.
    expect(refresh).toContain("if (answer === 'accepted') settle.accepted.push(taskId);");
  });
});
