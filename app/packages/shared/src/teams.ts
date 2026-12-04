// 0210 · Teams messages: what OBI posts to a Teams group chat, from the
// account of the person who did it. Pure: the groups, the sending and the
// sign-in are in services/teams.ts and lib/teamsApi.ts.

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
}

/** GET /teams/me · the person's own connection. */
export interface TeamsMe {
  /** Teams is set up, switched on, and at least one group is on. */
  available: boolean;
  /** The Microsoft account connected, or null. */
  account: string | null;
}

/** Admin › Integrations › Microsoft Teams. */
export interface TeamsOverview {
  ready: boolean;
  /** The viewer's own connected account. */
  me: string | null;
  connected: number;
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
