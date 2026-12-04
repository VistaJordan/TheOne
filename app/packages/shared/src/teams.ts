// 0210 · Teams messages: what OBI posts to a Teams group chat, from the
// account of the person who did it. Pure: the groups, the sending and the
// sign-in are in services/teams.ts and lib/teamsApi.ts.

import { lebanonWall } from './onCall';
import type { CheckOutOutcome, VisitRequestAction } from './visitStatus';

/** What can be posted. A group ticks the ones it receives. */
export const TEAMS_EVENTS = ['check_in', 'check_out'] as const;
export type TeamsEvent = (typeof TEAMS_EVENTS)[number];
export const TEAMS_EVENT_LABEL: Record<TeamsEvent, string> = {
  check_in: 'Check-ins',
  check_out: 'Check-outs',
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
  note: string;
  /** The ClickUp task's name: the client's WO number, else ours. */
  workOrder: string;
  entity: string | null;
  fm: string | null;
}

/** "SUN-113-766 - CO - Quote - SFM - PH", an empty line, the note. */
export function cicoTeamsText(m: CicoTeamsInput): string {
  const head = [
    m.workOrder,
    ...(m.action === 'check_in' ? ['CI'] : ['CO', m.outcome ? CHECK_OUT_TYPE[m.outcome] : null]),
    m.entity,
    m.fm,
  ]
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(' - ');
  return `${head}\n\n${m.note.trim()}`;
}

/** The same text as the HTML Teams takes, its line breaks kept. */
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
}

export interface TeamsRoute {
  entity: string | null;
  from_hour: number | null;
  to_hour: number | null;
  people: string[];
}

/** Which of the groups that are on take a message. A test group naming the
    sender takes it alone; the others go by company and the hour in Lebanon. */
export function teamsGroupsFor<T extends TeamsRoute>(groups: readonly T[], m: { sender: string; entity: string | null; at: Date }): T[] {
  const test = groups.filter((g) => g.people.includes(m.sender));
  if (test.length > 0) return test;
  const hour = Math.floor(lebanonWall(m.at).minutes / 60);
  const entity = (m.entity ?? '').trim().toLowerCase();
  return groups.filter((g) => {
    if (g.people.length > 0) return false;
    if (g.entity && g.entity.trim().toLowerCase() !== entity) return false;
    const { from_hour: from, to_hour: to } = g;
    if (from === null || to === null || from === to) return true;
    return from < to ? hour >= from && hour < to : hour >= from || hour < to;
  });
}

/** GET /teams/me · the person's own messages. */
export interface TeamsMe {
  /** They are connected and a group that takes their messages is on. */
  available: boolean;
  /** They turned their own messages off. */
  paused: boolean;
}

/** Admin › Integrations › Microsoft Teams. */
export interface TeamsOverview {
  connected: number;
  /** The Comp dropdown's options. */
  entities: string[];
  groups: TeamsGroup[];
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
