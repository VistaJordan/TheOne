/* Draft Submit fills AM, TL, ATL and the portal type (Elise, 2026-12-14).
 * WO 154138 was submitted from a draft and came in with the three seats
 * empty although Flynn Group / SFM has an account team: Add work order,
 * the email intake, the Ecotrak sync and the ClickUp import all filled them,
 * the draft's Submit did not. The fill runs on the checked bag (Client in
 * its record's spelling) and before the INSERT, so the work order is born
 * with them. Source pins: submitIntakeDraft opens a database. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '../apps/api/src/services/intake.ts'), 'latin1');
const submit = src.slice(src.indexOf('export async function submitIntakeDraft'));

describe('submitIntakeDraft', () => {
  it('fills the account team and the portal type, as Add work order does', () => {
    expect(submit).toContain('await fillFromClientTeam(bag)');
    expect(submit).toContain('await setPortalTypeFromClient(bag)');
  });

  it('fills after the values are checked and before the work order is inserted', () => {
    const checked = submit.indexOf('await validateBagValues(typed)');
    const team = submit.indexOf('await fillFromClientTeam(bag)');
    const insert = submit.indexOf('INSERT INTO task');
    expect(checked).toBeGreaterThan(-1);
    expect(team).toBeGreaterThan(checked);
    expect(insert).toBeGreaterThan(team);
  });
});
