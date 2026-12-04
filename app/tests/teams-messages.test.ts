// 0210 (Elise, 2026-12-04): a check-in needs a note, and check-ins and
// check-outs are posted to Teams from the account of whoever did them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEAMS_CHANNEL_PROBLEM, TEAMS_CHAT_PROBLEM, cicoTeamsText, parseTeamsChat, teamsHtml } from '../packages/shared/src/teams';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

describe('the message', () => {
  const wo = { workOrder: 'SUN-113-766', entity: 'SFM', fm: 'Sun Holdings' };
  it('reads name - CI - entity - FM, an empty line, the note', () => {
    expect(cicoTeamsText({ ...wo, action: 'check_in', outcome: null, note: ' Tech is on site ' })).toBe(
      'SUN-113-766 - CI - SFM - Sun Holdings\n\nTech is on site',
    );
  });
  it('a check-out names its type', () => {
    expect(cicoTeamsText({ ...wo, action: 'check_out', outcome: 'quote', note: 'Needs a part' })).toBe(
      'SUN-113-766 - CO - Quote - SFM - Sun Holdings\n\nNeeds a part',
    );
  });
  it('leaves out what the work order does not have', () => {
    expect(cicoTeamsText({ workOrder: 'WO-1', entity: null, fm: ' ', action: 'check_in', outcome: null, note: 'x' })).toBe('WO-1 - CI\n\nx');
  });
  it('goes to Teams escaped, its lines kept', () => {
    expect(teamsHtml('A & B\n\n<b>hi</b>')).toBe('A &amp; B<br><br>&lt;b&gt;hi&lt;/b&gt;');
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
    expect(src('apps/api/src/routes/teams.ts')).toContain('if (a.isImpersonating) throw');
  });
  it('is only ever their own Microsoft account', () => {
    expect(teams).toContain('(entra_oid = $2 OR lower(email) = $3)');
  });
  it('asks Microsoft for nothing but sending', () => {
    const api = src('apps/api/src/lib/teamsApi.ts');
    expect(api).toContain("'openid profile email offline_access https://graph.microsoft.com/ChatMessage.Send'");
    expect(api.match(/graph\.microsoft\.com\/v1\.0/g)).toHaveLength(1);
  });
  it('leaves the ordinary sign-in as it was', () => {
    expect(src('apps/api/src/auth/entra.ts')).not.toContain('ChatMessage');
  });
});

describe('the check-in note', () => {
  const visits = src('apps/api/src/services/visits.ts');
  it('is required with every new check-in and posted after the visit is saved', () => {
    expect(visits.match(/requireNote\(c\.checkin_note, VISIT_CHECKIN_NOTE_REQUIRED_TEXT\)/g)).toHaveLength(3);
    expect(visits.match(/teams_note: await tellTeams\(\)/g)).toHaveLength(4);
    expect(visits).toContain('next.checkin_note = d.note?.trim() || cur.checkin_note;');
  });
  it('is asked by the CICO card', () => {
    const card = src('apps/web/src/components/wo/CicoCard.tsx');
    expect(card).toContain("patch.status === 'checked_in' && v.status === 'planned'");
    expect(card).toContain('checkin_note: note.trim()');
  });
});
