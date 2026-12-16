// 0243 (Elise, 2026-12-16) Â· a client's Operations Admins, one or more per
// Comp, and the work order's OP Admin field filled from them.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CREATE_FILLABLE_FIELD_KEYS,
  OA_SEAT_KEY,
  WO_CREATE_DEFAULT_KEYS,
  WO_CREATE_REQUIRED_KEYS,
  clientTeamValues,
  opsAdminSeat,
  refillFromClientTeam,
} from '../packages/shared/src/index';
import { cleanOpsAdmins } from '../apps/api/src/services/clientTeams';

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const names = { am: ['Peter Hope'], tl: ['Josh', 'Charles Saul'], atl: ['Fady Curtis', 'Lucas Samuels'], oa: ['Dean Benson', 'Tom Riley'] };
const teams = [
  { client: '7-11', billing_entity: 'SFM', am: null, tl: 'Josh', atl: 'Fady Curtis', ops_admins: ['Dean Benson'] },
  { client: 'RMH', billing_entity: 'SFM', am: null, tl: 'Charles', atl: 'Lucas', ops_admins: ['Tom Riley', 'Dean Benson'] },
  { client: 'AMC', billing_entity: 'SFM', am: null, tl: null, atl: null, ops_admins: [] },
];

describe('what the team writes in OP Admin', () => {
  it('writes every Operations Admin, joined like the other people fields', () => {
    expect(clientTeamValues(teams[1], names).values[OA_SEAT_KEY]).toBe('Tom Riley, Dean Benson');
  });
  it('leaves out a name that is no active OP Admin, so a create is never refused for it', () => {
    expect(opsAdminSeat(['Gone Person', 'Dean Benson'], names.oa)).toBe('Dean Benson');
    expect(opsAdminSeat(['Gone Person'], names.oa)).toBeNull();
    expect(clientTeamValues(teams[0], { am: [], tl: [], atl: [] }).values).not.toHaveProperty(OA_SEAT_KEY);
  });
  it('writes nothing for a team with none', () => {
    expect(clientTeamValues(teams[2], names).values).toEqual({});
  });
});

describe('a Client change on a work order', () => {
  const move = (oa: string | undefined, to: string, explicit: string[] = ['Client']) => {
    const bag: Record<string, unknown> = { Client: to, '21. Comp': 'SFM', ...(oa ? { [OA_SEAT_KEY]: oa } : {}) };
    refillFromClientTeam({ client: '7-11', comp: 'SFM' }, bag, new Set(explicit), teams, names);
    return bag[OA_SEAT_KEY];
  };
  it('takes the new clientâ€™s while empty or still the old clientâ€™s', () => {
    expect(move('Dean Benson', 'RMH')).toBe('Tom Riley, Dean Benson');
    expect(move(undefined, 'RMH')).toBe('Tom Riley, Dean Benson');
    expect(move('Dean Benson', 'AMC')).toBeUndefined();
  });
  it('keeps one picked by hand, or set in the same save', () => {
    expect(move('Andre Cooper', 'RMH')).toBe('Andre Cooper');
    expect(move('Dean Benson', 'RMH', ['Client', OA_SEAT_KEY])).toBe('Dean Benson');
  });
});

describe('saving a clientâ€™s Operations Admins', () => {
  it('takes several, once each, in the accountâ€™s spelling', () => {
    expect(cleanOpsAdmins(['dean benson', 'Tom  Riley', 'Dean Benson', ''], [], names.oa)).toEqual(['Dean Benson', 'Tom Riley']);
  });
  it('refuses a name that is no active OP Admin, and keeps one already there', () => {
    expect(() => cleanOpsAdmins(['Josh'], [], names.oa)).toThrow(/not an active Operations Admin/);
    expect(cleanOpsAdmins(['Gone Person', 'Tom Riley'], ['Gone Person'], names.oa)).toEqual(['Gone Person', 'Tom Riley']);
  });
  it('an older tab that does not send them changes nothing', () => {
    expect(read('apps/api/src/services/clientTeams.ts')).toContain('input.ops_admins === undefined ? had');
  });
});

describe('the migration, the seed and the form stay in step', () => {
  const mig = read('packages/db/migrations/0243_client_ops_admins.sql');
  it('offers OP Admin on Add work order, filled by anyone, not required', () => {
    expect(WO_CREATE_DEFAULT_KEYS).toContain(OA_SEAT_KEY);
    expect(WO_CREATE_REQUIRED_KEYS).not.toContain(OA_SEAT_KEY);
    expect(CREATE_FILLABLE_FIELD_KEYS as readonly string[]).toContain(`fields.${OA_SEAT_KEY}`);
    expect(mig).toContain(`SET create_mode = 'optional' WHERE key = '${OA_SEAT_KEY}'`);
    expect(read('packages/db/src/seed.ts')).toMatch(/key: 'OP Admin',\s+label: 'OP Admin',\s+type: 'users'/);
  });
  it('gives Josh + Fady to Dean Benson and Charles + Lucas to Tom Riley, only where empty, quietly for ClickUp', () => {
    expect(mig).toMatch(/'josh'[\s\S]{0,120}'fady' THEN 'Dean Benson'/);
    expect(mig).toMatch(/'charles'[\s\S]{0,120}'lucas' THEN 'Tom Riley'/);
    expect(mig).toContain("btrim(COALESCE(t.fields->>'OP Admin', '')) = ''");
    expect(mig.match(/'via', 'migration'/g)).toHaveLength(2);
  });
});
