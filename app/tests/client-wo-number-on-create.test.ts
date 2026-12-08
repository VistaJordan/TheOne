// The WO # typed on Add work order / a draft is the client's number, so it is
// the Client WO # too, and ClickUp names the task by it — never the title
// (Elise, 2026-12-01: SUN-113-766 went up as "Fry Standup Not keeping temp").
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLICKUP_BACKGROUND_VIAS } from '../apps/api/src/lib/clickupValues';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'latin1');

describe('Client WO # = WO # on the manual create paths', () => {
  it('Add work order and a draft Submit write ext_name = woNumber', () => {
    for (const f of ['apps/api/src/services/woCreate.ts', 'apps/api/src/services/intake.ts']) {
      const src = read(f);
      expect(src, f).toMatch(/\(wo_number, ext_name, title,[\s\S]{0,400}?\[\s*woNumber,\s*(?:\/\/[^\n]*\n\s*)*woNumber,\s*titleOf\(description, woNumber\),/);
    }
  });

  it('the ClickUp task name falls back to the WO #, never the title', () => {
    const src = read('apps/api/src/services/clickup.ts');
    expect(src).toContain("put({ key: 'name', target: 'name', value: String(!isBlank(raw) ? raw : t.wo_number).slice(0, 1000) });");
    expect(src).not.toContain('!isBlank(t.title) ? t.title : t.wo_number');
  });

  it('0186 fills the old ones with a via the sync forwards, so ClickUp renames the task', () => {
    const sql = read('packages/db/migrations/0186_client_wo_number_from_wo_number.sql');
    expect(sql).toContain("a.after->>'source' IN ('manual', 'intake')");
    expect(sql).toContain("'via', 'client_wo_number'");
    expect(CLICKUP_BACKGROUND_VIAS.has('client_wo_number')).toBe(false);
  });
});
