/* 0271 (Elise, 2026-12-27): the dispatchers only view the Sub Category, the
 * Problem Type, its "What is the problem?", the recall tick and Original WO. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_FM_LOCKED_ROLES,
  DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS,
  fieldPermKey,
  fillableOnCreate,
  ORIGINAL_WO_KEY,
  permAllows,
  PROBLEM_TYPE_KEY,
  PROBLEM_TYPE_OTHER_KEY,
  RECALL_KEY,
  WO_SUBCATEGORY_KEY,
} from '@theone/shared';
import { migrationFileProblems } from '../packages/db/src/migrateLedger';

const sql = readFileSync(join(__dirname, '..', 'packages/db/migrations/0271_dispatcher_problem_field_lock.sql'), 'utf8');

describe('0271 · the dispatchers’ problem fields lock', () => {
  it('is those five fields', () => {
    expect([...DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS]).toEqual(
      [WO_SUBCATEGORY_KEY, PROBLEM_TYPE_KEY, PROBLEM_TYPE_OTHER_KEY, RECALL_KEY, ORIGINAL_WO_KEY].map((k) => `fields.${k}`),
    );
  });
  it('the migration names every path and only the three dispatcher tiers', () => {
    for (const k of DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS) expect(sql, k).toContain(`'${fieldPermKey(k)}'`);
    for (const r of CLIENT_FM_LOCKED_ROLES) expect(sql).toContain(`'${r}'`);
    for (const other of ['oa', 'tl', 'atl', 'am', 'admin']) expect(sql).not.toContain(`'${other}'`);
    expect(migrationFileProblems(sql)).toEqual([]);
  });
  it('refuses the edit, keeps the view, and Add work order still takes them', () => {
    for (const k of DISPATCHER_PROBLEM_LOCKED_FIELD_KEYS) {
      const path = fieldPermKey(k);
      const set = { role: { work_orders: { view: true, edit: true }, [path]: { edit: false } }, overrides: {} };
      expect(permAllows(set, path, 'edit')).toBe(false);
      expect(permAllows(set, path, 'view')).toBe(true);
      expect(fillableOnCreate(k)).toBe(true);
    }
  });
});
