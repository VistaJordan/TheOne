// 0210 · Teams messages: what OBI posts to a Teams group chat, from the
// account of the person who did it. Pure: the groups, the sending and the
// sign-in are in services/teams.ts and lib/teamsApi.ts.

import type { TeamsTiming } from './permissions';
import { lebanonWall } from './onCall';
import type { CheckOutOutcome, VisitRequestAction } from './visitStatus';

/** What can be posted. A group ticks the ones it receives. */
export const TEAMS_EVENTS = ['check_in', 'check_out', 'nte_increase'] as const;
export type TeamsEvent = (typeof TEAMS_EVENTS)[number];
export const TEAMS_EVENT_LABEL: Record<TeamsEvent, string> = {
  check_in: 'Check-ins',
  check_out: 'Check-outs',
  nte_increase: 'NTE increase requests',
};

export const TEAMS_CHAT_PROBLEM =
  'That is not a Teams group chat. In the group, click … on any message, then Copy link, and paste the link here';
export const TEAMS_CHANNEL_PROBLEM = 'That is a channel inside a team. Only group chats can be used';

/** The chat's id out of what was pasted: the id itself, or a message's link. */
export function parseTeamsChat(input: string): { id: string } | { problem: string } {
  let text = input.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    /* not encoded */
  }
  if (/@thread\.(tacv2|skype)/i.test(text)) return { problem: TEAMS_CHANNEL_PROBLEM };
  const id = /19:[A-Za-z0-9_.-]+@(?:thread\.v2|unq\.gbl\.spaces)/.exec(text)?.[0];
  return id ? { id } : { problem: TEAMS_CHAT_PROBLEM };
}

const CHECK_OUT_TYPE: Record<CheckOutOutcome, string> = {
  completed: 'Completed',
  quote: 'Quote',
  return: 'Return',
  parts: 'Parts',
};

export interface CicoTeamsInput {
  action: VisitRequestAction;
  outcome: CheckOutOutcome | null;
  /** Null or blank = none (a check-in's note is optional, 2026-12-22). */
  note: string | null;
  /** The ClickUp task's name: the client's WO number, else ours. */
  workOrder: string;
  entity: string | null;
  fm: string | null;
  /** The visit's technician. */
  tech?: string | null;
  techPhone?: string | null;
}

/** Elise, 2026-12-20: "SUN-113-766 - SFM - Sun Holdings - CO - Quote" (bold in
    Teams), the technician and their number, an empty line, the note. */
export function cicoTeamsParts(m: CicoTeamsInput): { head: string; tech: string; note: string } {
  const head = [m.workOrder, m.entity, m.fm, ...(m.action === 'check_in' ? ['CI'] : ['CO', m.outcome ? CHECK_OUT_TYPE[m.outcome] : null])]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(' - ');
  const tech = [m.tech, m.techPhone]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(' - ');
  return { head, tech, note: (m.note ?? '').trim() };
}

/** The message as plain text (the log, tests). */
export function cicoTeamsText(m: CicoTeamsInput): string {
  const { head, tech, note } = cicoTeamsParts(m);
  return [head, ...(tech ? [tech] : [])].join('\n') + (note ? `\n\n${note}` : '');
}

/** The message as the HTML Teams takes: the first line bold. */
export function cicoTeamsHtml(m: CicoTeamsInput): string {
  const { head, tech, note } = cicoTeamsParts(m);
  return `<b>${teamsHtml(head)}</b>` + (tech ? `<br>${teamsHtml(tech)}` : '') + (note ? `<br><br>${teamsHtml(note)}` : '');
}

export interface NteTeamsInput {
  /** The ClickUp task's name: the client's WO number, else ours. */
  workOrder: string;
  client: string | null;
  store: string | null;
  city: string | null;
  state: string | null;
  trade: string | null;
  /** The quote's text as on the quote page; null = no quote. */
  quoteText: string | null;
  /** The quote's Total Cost; null = not filled. */
  totalCost: number | null;
  costTbd: boolean;
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** The quote's own header (client, store, place, ref, trade, title) is the
    block before its first empty line: the message's two lines replace it. */
export function quoteTextBody(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blank = lines.findIndex((l) => l.trim() === '');
  return (blank < 0 ? lines : lines.slice(blank + 1)).join('\n').trim();
}

/** Elise, 2026-12-20: "Client - Store - City - State", "Task name - Trade",
    the quote, an empty line, "Task name - Total Cost". */
export function nteTeamsText(m: NteTeamsInput): string {
  const join = (parts: (string | null)[]) => parts.map((p) => p?.trim()).filter(Boolean).join(' - ');
  const cost = m.costTbd ? 'TBD' : m.totalCost === null ? 'Total Cost not filled' : usd(m.totalCost);
  const quote = m.quoteText ? quoteTextBody(m.quoteText) : '';
  return [join([m.client, m.store, m.city, m.state]), join([m.workOrder, m.trade])].filter(Boolean).join('\n')
    + (quote ? `\n\n${quote}` : '')
    + `\n\n${join([m.workOrder, cost])}`;
}

/** The same as Teams takes it: the quote's column spacing kept. */
export function nteTeamsHtml(m: NteTeamsInput): string {
  return teamsHtml(nteTeamsText(m)).replace(/ {2,}/g, (run) => '&nbsp;'.repeat(run.length));
}

/** Elise, 2026-12-27: the manager's reaction on the NTE increase message. */
export type NteAnswer = 'approved' | 'rejected';
export const NTE_ANSWER_EMOJI: Record<NteAnswer, string> = { approved: '\u{1F44D}', rejected: '\u274C' };

/** Text as the HTML Teams takes, its line breaks kept. */
export function teamsHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r?\n/g, '<br>');
}

export interface TeamsGroup {
  id: string;
  name: string;
  chat_id: string;
  events: TeamsEvent[];
  enabled: boolean;
  /** The company (Comp) whose work orders it takes; null = all. */
  entity: string | null;
  /** Lebanon time; null = all day. 16 to 1 runs past midnight. */
  from_hour: number | null;
  to_hour: number | null;
  /** A test group's people, by name; empty = everyone's messages. */
  people: string[];
  /** Only work orders whose TL / ATL seat names this person; null = anyone. */
  tl: string | null;
  atl: string | null;
}

export interface TeamsRoute {
  entity: string | null;
  from_hour: number | null;
  to_hour: number | null;
  people: string[];
  tl?: string | null;
  atl?: string | null;
}

/** Does a seat (a comma-joined list of display names) hold this person? A
    first name alone, on either side, matches the full name it starts ("Gloria"
    typed on a work order is "Gloria Smith"). */
export function seatHolds(seat: string | null | undefined, name: string): boolean {
  const words = (n: string) => n.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const want = words(name);
  if (want.length === 0) return false;
  return (seat ?? '').split(',').some((n) => {
    const have = words(n);
    if (have.length === 0) return false;
    if (have.join(' ') === want.join(' ')) return true;
    return (have.length === 1 || want.length === 1) && have[0] === want[0];
  });
}

const asksTeam = (g: TeamsRoute) => Boolean(g.tl?.trim() || g.atl?.trim());

/** Which of the groups that are on take a message. A test group naming the
    sender takes it alone; the others go by company, the hour in Lebanon and
    the work order's TL / ATL. A group that names a TL or ATL is the more
    specific one: when it takes the message, the groups that name nobody do
    not (Elise, 2026-12-20: Gloria and Sammy's go to their group only). */
export function teamsGroupsFor<T extends TeamsRoute>(
  groups: readonly T[],
  m: { sender: string; entity: string | null; at: Date; tl?: string | null; atl?: string | null },
): T[] {
  const test = groups.filter((g) => g.people.includes(m.sender));
  if (test.length > 0) return test;
  const hour = Math.floor(lebanonWall(m.at).minutes / 60);
  const entity = (m.entity ?? '').trim().toLowerCase();
  const taking = groups.filter((g) => {
    if (g.people.length > 0) return false;
    if (g.entity && g.entity.trim().toLowerCase() !== entity) return false;
    if (g.tl?.trim() && !seatHolds(m.tl, g.tl)) return false;
    if (g.atl?.trim() && !seatHolds(m.atl, g.atl)) return false;
    const { from_hour: from, to_hour: to } = g;
    if (from === null || to === null || from === to) return true;
    return from < to ? hour >= from && hour < to : hour >= from || hour < to;
  });
  return taking.some(asksTeam) ? taking.filter(asksTeam) : taking;
}

/** Admin › Integrations › Microsoft Teams. */
export interface TeamsOverview {
  connected: number;
  /** The Comp dropdown's options. */
  entities: string[];
  /** The TL and ATL pickers' options: active people in those roles. */
  tls: string[];
  atls: string[];
  groups: TeamsGroup[];
  /** When messages go out, per role; a person's own answer, null = the role's. */
  timing: {
    roles: { code: string; label: string; cico: TeamsTiming; increase: TeamsTiming }[];
    people: { id: string; name: string; role: string | null; cico: TeamsTiming | null; increase: TeamsTiming | null }[];
  };
  recent: {
    id: string;
    at: string;
    who: string | null;
    group_name: string;
    event: TeamsEvent;
    wo_number: string | null;
    error: string | null;
  }[];
}
