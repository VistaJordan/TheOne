/* 2026-12-27 (Elise): a work order is found by any of its technicians: the
 * Work Orders filters on Tech Name / Tech Phone Number, and the top-bar search. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { phoneSearchDigits } from '@theone/shared';
import { techKindOf, techRuleSql, techSearchSql } from '../apps/api/src/services/techMatch';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
function holes() {
  const values: unknown[] = [];
  return { values, add: (v: unknown) => `$${values.push(v)}` };
}

describe('phoneSearchDigits', () => {
  it('reads a number however it is typed', () => {
    for (const t of ['3125550100', '(312) 555-0100', '312-555-0100', '312.555.0100', '+1 312 555 0100', '1 (312) 555-0100']) {
      expect(phoneSearchDigits(t), t).toBe('3125550100');
    }
    expect(phoneSearchDigits('(312) 555')).toBe('312555');
    expect(phoneSearchDigits('+1 312')).toBe('312');
  });
  it('is not a phone when it holds letters or no digit', () => {
    for (const t of ['WO-41017', 'mike', '', '()', null]) expect(phoneSearchDigits(t)).toBeNull();
  });
});

describe('the filter rules', () => {
  it('cover the two technician fields only', () => {
    expect(techKindOf('Tech Name')).toBe('name');
    expect(techKindOf('Tech Phone Number')).toBe('phone');
    expect(techKindOf('Trade')).toBeNull();
    expect(techKindOf(undefined)).toBeNull();
  });
  it('ask the visits, the others on a visit and the hired technicians', () => {
    const p = holes();
    const sql = techRuleSql('name', 'contains', 'Mi_ke', p) as string;
    for (const part of ['v.tech_name', 'v.extra_techs', 'wt.released_at IS NULL', 't.fields->>']) expect(sql).toContain(part);
    expect(p.values).toContain('%Mi\\_ke%');
  });
  it('compare a phone by its digits, and a "not" is the opposite of the whole', () => {
    const p = holes();
    const yes = techRuleSql('phone', 'eq', '(312) 555-0100', p) as string;
    expect(p.values).toContainEqual(['3125550100']);
    expect(yes.startsWith('NOT')).toBe(false);
    expect((techRuleSql('phone', 'neq', '3125550100', holes()) as string).startsWith('NOT ')).toBe(true);
    expect((techRuleSql('name', 'is_not_set', null, holes()) as string).startsWith('NOT ')).toBe(true);
  });
  it('the work-order lists ask for it; rules and dashboards keep the latest visit', () => {
    expect(read('apps/api/src/services/workOrders.ts')).toContain('{ everyTech: true }');
    for (const f of ['automations', 'woMetrics', 'clientUpdates']) expect(read(`apps/api/src/services/${f}.ts`)).not.toContain('everyTech');
  });
});

describe('the top-bar search', () => {
  it('reads seven digits or more as a phone, anything else as a name', () => {
    const phone = holes();
    techSearchSql('(312) 555-0100', phone);
    expect(phone.values).toContain('%3125550100%');
    for (const t of ['41017', 'mike', 'WO-3125550100']) {
      const p = holes();
      expect(techSearchSql(t, p), t).toContain('tr.name');
      expect(p.values).toContain(`%${t}%`);
    }
  });
  it('only for someone who sees the Tech Name field', () => {
    expect(read('apps/api/src/services/workOrders.ts')).toContain('seesTechs(actor) ? techSearchSql(f.search, p) : null');
  });
});
