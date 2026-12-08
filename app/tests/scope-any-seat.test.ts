// "Only theirs" = every work order the person is on, in any people seat
// (Elise, 2026-12-01: the Team Leads were put on Only theirs and saw nothing,
// because the scope read the Assignee seat alone).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASSIGNED_SEAT_KEYS, isAssignedTo } from '../packages/shared/src/notices';

const src = readFileSync(join(__dirname, '..', 'apps/api/src/services/woScope.ts'), 'utf8');

describe('Only theirs reads every people seat', () => {
  it('the scope predicate is assignedToSql, not an Assignee-only test', () => {
    expect(src).toContain('const parts = scope.own ? [assignedToSql(p.add(actor.name), alias)] : [];');
    expect(src).not.toContain('AS asg(n)');
  });

  it('the seats include the account team and the OP Admin', () => {
    for (const k of ['Assignee', 'TL', 'ATL', 'AM', 'Support Trainee', 'Completion Assignee', 'OP Admin']) {
      expect(ASSIGNED_SEAT_KEYS).toContain(k);
    }
  });

  it('a Team Lead named in TL is on the work order; someone else is not', () => {
    const bag = { Assignee: 'Charly Snyder', TL: 'Charles Saul', ATL: 'Mary Kirby, Josh' };
    expect(isAssignedTo(bag, 'Charles Saul')).toBe(true);
    expect(isAssignedTo(bag, 'josh')).toBe(true);
    expect(isAssignedTo(bag, 'Gloria Smith')).toBe(false);
  });
});
