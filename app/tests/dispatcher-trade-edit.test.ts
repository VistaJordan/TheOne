/* 0286 (Elise, 2026-12-30): OM and Senior OM change the Trade and the Sub
 * Category again; OM Under Probation does not, and Admin › Roles decides. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fieldPermKey, fillableOnCreate, mayEditTrade } from '@theone/shared';
import { assertFieldWrites } from '../apps/api/src/services/permissions';
import { migrationFileProblems } from '../packages/db/src/migrateLedger';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
const sql = read('packages/db/migrations/0286_dispatcher_trade_edit.sql');

describe('0286 · the dispatchers and the Trade', () => {
  it('the code lets all three tiers, the role rows decide', () => {
    for (const r of ['om', 'senior_om', 'om_probation']) expect(mayEditTrade(r, false), r).toBe(true);
  });
  it('the migration opens both fields to OM and Senior OM, not to probation', () => {
    for (const k of ['fields.Trade', 'fields.Sub Category']) expect(sql).toContain(`'${fieldPermKey(k)}'`);
    expect(sql).toContain("jsonb_build_object('edit', r.code <> 'om_probation')");
    expect(sql).toContain("WHERE r.code IN ('om_probation', 'om', 'senior_om')");
    expect(migrationFileProblems(sql)).toEqual([]);
  });
  it('Add work order still takes both from everyone', () => {
    for (const k of ['fields.Trade', 'fields.Sub Category']) expect(fillableOnCreate(k), k).toBe(true);
  });
  it('the Trade column of bulk edit and the import follows the Trade field', () => {
    const allow = (key: string, action: string) => !(key === fieldPermKey('fields.Trade') && action === 'edit');
    expect(() => assertFieldWrites(allow as never, ['trade'])).toThrow('You cannot edit "Trade"');
    expect(() => assertFieldWrites(allow as never, ['fields.Trade'])).toThrow('You cannot edit "Trade"');
    expect(() => assertFieldWrites((() => true) as never, ['trade'])).not.toThrow();
    expect(read('apps/web/src/components/wo/list/BulkBar.tsx')).toContain("can(fieldPermKey(TRADE_FIELD_KEY), 'edit')");
  });
});
