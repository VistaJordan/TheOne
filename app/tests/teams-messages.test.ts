// 0210 (Elise, 2026-12-04; the check-in note optional since 2026-12-22): check-ins and
// check-outs are posted to Teams from the account of whoever did them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTEGRATION_BY_KEY } from '../packages/shared/src/integrations';
import { NTE_ANSWER_EMOJI, TEAMS_CHANNEL_PROBLEM, TEAMS_CHAT_PROBLEM, cicoTeamsHtml, cicoTeamsText, nteTeamsHtml, nteTeamsText, parseTeamsChat, seatHolds, teamsGroupsFor, teamsHtml } from '../packages/shared/src/teams';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('the message', () => {
  // Elise, 2026-12-20: Task Name - Entity - Client - CI (bold), the technician
  // and their number, an empty line, the note.
  const wo = { workOrder: 'SUN-113-766', entity: 'SFM', fm: 'Sun Holdings', tech: 'Joe Tech', techPhone: '(555) 010-2000' };
  it('reads name - entity - client - CI, the technician, an empty line, the note', () => {
    expect(cicoTeamsText({ ...wo, action: 'check_in', outcome: null, note: ' Tech is on site ' })).toBe(
      'SUN-113-766 - SFM - Sun Holdings - CI\nJoe Tech - (555) 010-2000\n\nTech is on site',
    );
  });
  it('a check-in with no note is its two lines', () => {
    const m = { ...wo, action: 'check_in' as const, outcome: null, note: null };
    expect(cicoTeamsText(m)).toBe('SUN-113-766 - SFM - Sun Holdings - CI\nJoe Tech - (555) 010-2000');
    expect(cicoTeamsHtml(m)).toBe('<b>SUN-113-766 - SFM - Sun Holdings - CI</b><br>Joe Tech - (555) 010-2000');
  });
  it('a check-out names its type', () => {
    expect(cicoTeamsText({ ...wo, action: 'check_out', outcome: 'quote', note: 'Needs a part' })).toBe(
      'SUN-113-766 - SFM - Sun Holdings - CO - Quote\nJoe Tech - (555) 010-2000\n\nNeeds a part',
    );
  });
  it('leaves out what the work order does not have', () => {
    expect(cicoTeamsText({ workOrder: 'WO-1', entity: null, fm: ' ', action: 'check_in', outcome: null, note: 'x' })).toBe('WO-1 - CI\n\nx');
  });
  it('goes to Teams with its first line bold, escaped, its lines kept', () => {
    expect(cicoTeamsHtml({ ...wo, fm: 'A & B', action: 'check_out', outcome: 'completed', note: 'Done\n<ok>' })).toBe(
      '<b>SUN-113-766 - SFM - A &amp; B - CO - Completed</b><br>Joe Tech - (555) 010-2000<br><br>Done<br>&lt;ok&gt;',
    );
    expect(teamsHtml('A & B\n\n<b>hi</b>')).toBe('A &amp; B<br><br>&lt;b&gt;hi&lt;/b&gt;');
  });
  it('names the technician of the visit that was checked in or out', () => {
    const teams = src('apps/api/src/services/teams.ts');
    expect(teams).toContain('LEFT JOIN wo_visit v ON v.id = $2 AND v.task_id = t.id');
    const visits = src('apps/api/src/services/visits.ts');
    expect(visits).toContain('note: said, visitId: made.id }');
    expect(visits).toContain('note: said, visitId }');
  });
});

describe('the group', () => {
  const id = '19:0a1b2c3d4e5f@thread.v2';
  it('is read off its id or a message link', () => {
    expect(parseTeamsChat(id)).toEqual({ id });
    expect(parseTeamsChat(`https://teams.microsoft.com/l/message/${id}/1764800000000?context=%7B%22contextType%22%3A%22chat%22%7D`)).toEqual({ id });
    expect(parseTeamsChat(`https://teams.microsoft.com/l/chat/${encodeURIComponent(id)}/conversations`)).toEqual({ id });
  });
  it('refuses a channel and anything else', () => {
    expect(parseTeamsChat('https://teams.microsoft.com/l/message/19:abc@thread.tacv2/1')).toEqual({ problem: TEAMS_CHANNEL_PROBLEM });
    expect(parseTeamsChat('POP group')).toEqual({ problem: TEAMS_CHAT_PROBLEM });
  });
});

describe('who it is sent as', () => {
  const teams = src('apps/api/src/services/teams.ts');
  it('is the real person, never the one viewed as', () => {
    expect(teams).toContain('currentAuditContext()?.realActorId ?? actorId');
  });
  it('is connected by their own sign-in', () => {
    expect(src('apps/api/src/routes/auth.ts')).toContain('connectTeamsAtSignIn(principal.id, identity.email, refreshToken)');
  });
  it('asks Microsoft for nothing but sending, and the sign-in for nothing new', () => {
    const api = src('apps/api/src/lib/teamsApi.ts');
    expect(api).toContain("'offline_access https://graph.microsoft.com/ChatMessage.Send'");
    expect(api.match(/graph\.microsoft\.com\/v1\.0/g)).toHaveLength(1);
    expect(src('apps/api/src/auth/entra.ts')).not.toContain('ChatMessage');
  });
});

describe('which group', () => {
  const g = (name: string, entity: string | null, from_hour: number | null, to_hour: number | null, people: string[] = []) => ({ name, entity, from_hour, to_hour, people });
  const groups = [g('day', 'SFM', 16, 1), g('night', 'SFM', 1, 16), g('bkr', 'BKR', null, null), g('test', null, null, null, ['elise'])];
  const to = (sender: string, entity: string | null, at: string) => teamsGroupsFor(groups, { sender, entity, at: new Date(at) }).map((x) => x.name);
  it('goes by the hour in Lebanon, past midnight too', () => {
    expect(to('sam', 'SFM', '2026-12-04T14:00:00Z')).toEqual(['day']); // 4 PM
    expect(to('sam', 'SFM', '2026-12-04T22:59:00Z')).toEqual(['day']); // 12:59 AM
    expect(to('sam', 'SFM', '2026-12-04T23:00:00Z')).toEqual(['night']); // 1 AM
    expect(to('sam', 'sfm', '2026-12-04T13:59:00Z')).toEqual(['night']); // 3:59 PM
  });
  it('goes by the company', () => {
    expect(to('sam', 'BKR', '2026-12-04T14:00:00Z')).toEqual(['bkr']);
    expect(to('sam', null, '2026-12-04T14:00:00Z')).toEqual([]);
  });
  it("sends a tester's messages to the test group alone, whatever the company", () => {
    expect(to('elise', 'SFM', '2026-12-04T14:00:00Z')).toEqual(['test']);
    expect(teamsGroupsFor(groups.slice(0, 3), { sender: 'elise', entity: 'SFM', at: new Date('2026-12-04T14:00:00Z') }).map((x) => x.name)).toEqual(['day']);
  });
});

describe('the TL / ATL groups (2026-12-20)', () => {
  const g = (name: string, from_hour: number | null, to_hour: number | null, tl: string | null = null, atl: string | null = null) => ({
    name, entity: null, from_hour, to_hour, people: [] as string[], tl, atl,
  });
  const groups = [g('working', 16, 1), g('gloria', 16, 1, 'Gloria Smith', 'Sammy'), g('after', 1, 16)];
  const to = (tl: string | null, atl: string | null, at: string) =>
    teamsGroupsFor(groups, { sender: 'sam', entity: 'SFM', at: new Date(at), tl, atl }).map((x) => x.name);
  it("sends Gloria and Sammy's work orders to their group alone in working hours", () => {
    expect(to('Gloria Smith', 'Sammy Doe', '2026-12-04T14:00:00Z')).toEqual(['gloria']);
    expect(to('Gloria', 'Sammy', '2026-12-04T22:30:00Z')).toEqual(['gloria']);
  });
  it('needs both: another TL or ATL goes to the working-hours group', () => {
    expect(to('Gloria Smith', 'Fady Curtis', '2026-12-04T14:00:00Z')).toEqual(['working']);
    expect(to('Josh Stone', 'Sammy', '2026-12-04T14:00:00Z')).toEqual(['working']);
    expect(to(null, null, '2026-12-04T14:00:00Z')).toEqual(['working']);
  });
  it('after hours, whoever the TL and ATL are', () => {
    expect(to('Gloria Smith', 'Sammy', '2026-12-04T23:00:00Z')).toEqual(['after']);
    expect(to('Josh Stone', null, '2026-12-04T08:00:00Z')).toEqual(['after']);
  });
  it('reads a seat of several names, and a first name alone', () => {
    expect(seatHolds('Josh Stone, Gloria Smith', 'Gloria Smith')).toBe(true);
    expect(seatHolds('Gloria', 'Gloria Smith')).toBe(true);
    expect(seatHolds('Gloria Jones', 'Gloria Smith')).toBe(false);
    expect(seatHolds(null, 'Gloria')).toBe(false);
  });
  it('ships the three groups switched off', () => {
    const sql = src('packages/db/migrations/0251_teams_cico_groups.sql');
    for (const id of ['19:b11e0a9344d74649ba324369c5b87304@thread.v2', '19:edaa1d0ddcd44f4494f3410b6a23c23f@thread.v2', '19:49d1f37c1973454bbafbb7a5568deaa0@thread.v2']) {
      expect(sql).toContain(`'${id}'`);
    }
    expect(sql.match(/ARRAY\['check_in', 'check_out'\], false/g)).toHaveLength(3);
  });
});

describe('NTE increase requests (2026-12-20)', () => {
  const quoteText = 'SUN HOLDINGS #113 — DALLAS, TX\nRef SUN-113-766 · HVAC\nFry Standup\n\nINCURRED\nTrip          $95.00\n\nGrand total  $850.00';
  const m = { workOrder: 'SUN-113-766', client: 'Sun Holdings', store: '113', city: 'Dallas', state: 'TX', trade: 'HVAC', quoteText, totalCost: 612.5, costTbd: false };
  it('reads the place, the task and trade, the quote without its own header, then the task and the Total Cost', () => {
    expect(nteTeamsText(m)).toBe(
      'Sun Holdings - 113 - Dallas - TX\nSUN-113-766 - HVAC\n\nINCURRED\nTrip          $95.00\n\nGrand total  $850.00\n\nSUN-113-766 - $612.50',
    );
  });
  it('says TBD, or that the Total Cost is not filled, and works with no quote', () => {
    expect(nteTeamsText({ ...m, costTbd: true, totalCost: null }).endsWith('SUN-113-766 - TBD')).toBe(true);
    expect(nteTeamsText({ ...m, quoteText: null, totalCost: null })).toBe('Sun Holdings - 113 - Dallas - TX\nSUN-113-766 - HVAC\n\nSUN-113-766 - Total Cost not filled');
  });
  it("keeps the quote's column spacing in Teams", () => {
    expect(nteTeamsHtml(m)).toContain('Trip&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;$95.00');
  });
  it('is posted when the request is sent, from that person, to the NTE group (off)', () => {
    expect(src('apps/api/src/services/woRecord.ts')).toContain("postNteIncreaseToTeams(taskId, actor)");
    const sql = src('packages/db/migrations/0252_teams_nte_group.sql');
    expect(sql).toContain("'19:348798b22d9e43daa5090bbb79a0d4f3@thread.v2', ARRAY['nte_increase'], false");
  });
});

describe('Request increase on site (2026-12-23)', () => {
  it('posts to the NTE groups, only above the NTE with the technician on site', () => {
    const quotes = src('apps/api/src/services/quotes.ts');
    const submit = quotes.slice(quotes.indexOf('export async function submitQuote('), quotes.indexOf('export async function approveQuote('));
    expect(submit).toMatch(/if \(path === 'ios'\) \{[\s\S]*\} else quote\.teams_note = await postNteIncreaseToTeams\(taskId, actor\);/);
    expect(submit.indexOf('postNteIncreaseToTeams')).toBeGreaterThan(submit.indexOf('await transition('));
    // The other one is Mark as correct, for whoever's goes out once approved (2026-12-30).
    expect(quotes.match(/await postNteIncreaseToTeams\(/g)).toHaveLength(2);
  });
  it('the builder says why when Teams did not take it', () => {
    expect(src('apps/web/src/pages/QuoteBuilderPage.tsx')).toContain('res.quote.teams_note');
  });
});

describe("the manager's answer on Teams (2026-12-27)", () => {
  const quotes = src('apps/api/src/services/quotes.ts');
  const teams = src('apps/api/src/services/teams.ts');
  const cut = (from: string, to: string) => quotes.slice(quotes.indexOf(from), quotes.indexOf(to));
  const approve = cut('export async function approveQuote(', '/** The quote was the last thing missing');
  const reject = cut('export async function rejectQuote(', '* any locked status → draft');
  it('is a thumbs up for an approval and an X for a decline', () => {
    expect(NTE_ANSWER_EMOJI).toEqual({ approved: '👍', rejected: '❌' });
  });
  it('finds the message before the decision and answers it after', () => {
    for (const [fn, answer] of [[approve, "'approved', note, actor.id"], [reject, "'rejected', note, actor.id"]]) {
      expect(fn.indexOf('nteMessagesToAnswer(taskId')).toBeGreaterThan(0);
      expect(fn.indexOf('nteMessagesToAnswer(taskId')).toBeLessThan(fn.indexOf('await transition('));
      expect(fn.indexOf(`answerNteInTeams(asked, ${answer})`)).toBeGreaterThan(fn.indexOf('await transition('));
    }
  });
  it('the reaction and the reply each wait for their own switch, off at first', () => {
    for (const k of ['teams_nte_reaction', 'teams_nte_reply'] as const) {
      expect(INTEGRATION_BY_KEY[k]).toMatchObject({ default_on: false, part_of: 'teams' });
      expect(teams).toContain(`integrationOnNow('${k}')`);
    }
    expect(teams).toContain('if (!react && !text) return null;');
  });
  it('answers only a message OBI posted, on its own id', () => {
    expect(teams).toContain("event = 'nte_increase' AND message_id IS NOT NULL");
    expect(teams).toContain('messageId = await postTeamsChat(');
    expect(src('apps/api/src/lib/teamsApi.ts')).toContain('messageIds: [messageId]');
  });
  it('the note is offered on an NTE increase, on every screen that marks as correct', () => {
    for (const p of ['pages/QuoteBuilderPage.tsx', 'pages/ApprovalsPage.tsx', 'components/quote/QuoteDecision.tsx']) {
      expect(src(`apps/web/src/${p}`)).toContain('{QUOTE_INCREASE_NOTE_LABEL}');
    }
  });
});

describe('the check-in note', () => {
  const visits = src('apps/api/src/services/visits.ts');
  it('is optional (2026-12-22), and the check-in is posted with or without it', () => {
    expect(visits).not.toMatch(/requireNote\(c\.checkin_note/);
    expect(visits).toContain("stamps.status !== 'planned' && !holdTeams ? postVisitToTeams(");
    expect(visits).toContain('(arriving || checkOutNow) && !holdTeams ? postVisitToTeams(');
    expect(visits.match(/teams_note: await tellTeams\(\)/g)).toHaveLength(4);
    expect(visits).toContain('next.checkin_note = d.note?.trim() || cur.checkin_note;');
  });
  it('is offered by the CICO card, never required', () => {
    const card = src('apps/web/src/components/wo/CicoCard.tsx');
    expect(card).toContain("patch.status === 'checked_in' && v.status === 'planned'");
    expect(card).toContain('checkin_note: note.trim() || null');
    expect(card).not.toContain('Check-in note (required)');
  });
});
