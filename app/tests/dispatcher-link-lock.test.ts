/* 0273 (Elise, 2026-12-27): the dispatchers only view the link fields. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLICKUP_OWNED_FIELD_KEYS,
  CLIENT_FM_LOCKED_ROLES,
  DISPATCHER_LINK_LOCKED_FIELD_KEYS,
  fieldPermKey,
  permAllows,
  SHAREPOINT_LINK_FIELD_KEY,
} from '@theone/shared';
import { migrationFileProblems } from '../packages/db/src/migrateLedger';

const sql = readFileSync(join(__dirname, '..', 'packages/db/migrations/0273_dispatcher_link_field_lock.sql'), 'utf8');

describe('0273 · the dispatchers’ link fields lock', () => {
  it('the migration names every path and only the three dispatcher tiers', () => {
    for (const k of DISPATCHER_LINK_LOCKED_FIELD_KEYS) expect(sql, k).toContain(`'${fieldPermKey(k)}'`);
    for (const r of CLIENT_FM_LOCKED_ROLES) expect(sql).toContain(`'${r}'`);
    for (const other of ['oa', 'tl', 'atl', 'am', 'admin']) expect(sql).not.toContain(`'${other}'`);
    expect(migrationFileProblems(sql)).toEqual([]);
  });
  it('refuses the edit and keeps the view', () => {
    for (const k of DISPATCHER_LINK_LOCKED_FIELD_KEYS) {
      const path = fieldPermKey(k);
      const set = { role: { work_orders: { view: true, edit: true }, [path]: { edit: false } }, overrides: {} };
      expect(permAllows(set, path, 'edit')).toBe(false);
      expect(permAllows(set, path, 'view')).toBe(true);
    }
  });
  it('the SharePoint Link is typed by nobody', () => {
    expect([...CLICKUP_OWNED_FIELD_KEYS]).toContain(SHAREPOINT_LINK_FIELD_KEY);
  });
});
