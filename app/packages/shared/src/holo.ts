// Komobi (called Holo at first; the code, the tables and the ?holo= links keep
// that word), the helper on every OBI page, and the Innovation Team's inbox
// (migration 0261, Elise 2026-12-25). Pure vocabulary and rules, read by the
// API (services/holo.ts) and the screens (components/holo, HoloInboxPage).
//
// Only the Innovation Team (a tick in Admin › Users) replies to a ticket or
// changes one. A super admin without the tick reads the inbox. The person who
// sent a ticket reads the replies; they cannot write back, only click Contact
// the Innovation Team or Still happening.
//
// Komobi checks each bug and feature request before the team gets it (0262,
// services/holoCheck.ts) and gives one of the HOLO_SAID answers. What it
// settles alone is kept as Solved by Komobi; the rest goes to the team.

import { OBI_TIME_ZONE, easternDate } from './easternTime';

export type HoloKind = 'bug' | 'feature' | 'talk' | 'unsure' | 'note';
export const HOLO_KINDS: HoloKind[] = ['bug', 'feature', 'talk', 'unsure', 'note'];
export const HOLO_KIND_LABEL: Record<HoloKind, string> = {
  bug: 'Bug',
  feature: 'Feature',
  talk: 'Wants to talk',
  unsure: 'Not sure',
  note: 'Note',
};
const REF_PREFIX: Record<HoloKind, string> = { bug: 'BUG', feature: 'FEATURE', talk: 'TALK', unsure: 'ASK', note: 'NOTE' };

/** BUG-014. Kept for good once the team has it, also when the type changes;
    while Komobi checks, the person is not shown one yet. */
export function holoRef(kind: HoloKind, n: number): string {
  return `${REF_PREFIX[kind]}-${String(n).padStart(3, '0')}`;
}

export type HoloStatus =
  | 'new' | 'in_progress' | 'fixed' | 'not_a_bug' | 'planned' | 'done' | 'declined' | 'closed' | 'read' | 'solved';

export const HOLO_STATUS_LABEL: Record<HoloStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  fixed: 'Fixed',
  not_a_bug: 'Not a bug',
  planned: 'Planned',
  done: 'Done',
  declined: 'Declined',
  closed: 'Closed',
  read: 'Read',
  solved: 'Solved by Komobi',
};

export const HOLO_STATUSES: Record<HoloKind, HoloStatus[]> = {
  bug: ['new', 'in_progress', 'fixed', 'not_a_bug'],
  feature: ['new', 'planned', 'in_progress', 'done', 'declined'],
  talk: ['new', 'in_progress', 'closed'],
  unsure: ['new', 'in_progress', 'closed'],
  note: ['new', 'read'],
};

const FINISHED: HoloStatus[] = ['fixed', 'not_a_bug', 'done', 'declined', 'closed', 'read', 'solved'];
export const holoFinished = (s: HoloStatus): boolean => FINISHED.includes(s);
/** The person is owed a reason with these. */
export const holoStatusNeedsReason = (s: HoloStatus): boolean => s === 'not_a_bug' || s === 'declined';
/** The status a ticket holds after its type changes. */
export const holoStatusAfterKind = (s: HoloStatus, kind: HoloKind): HoloStatus => (HOLO_STATUSES[kind].includes(s) ? s : 'new');

// ── The forms ────────────────────────────────────────────────────────────────

export const HOLO_TOPICS = [
  'Moving a status',
  'Check-in or check-out',
  'Quotes',
  'Payments',
  'Photos or files',
  'Messages',
  'Adding a work order',
  'Lists, search or filters',
  'Clients, vendors or sites',
  'Notifications or approvals',
  'Signing in or access',
  'Something else',
] as const;
export const HOLO_BLOCKING = ['Yes, I can’t continue', 'It slows me down', 'No, just reporting it'] as const;
export const HOLO_OFTEN = ['Every day', 'Every week', 'Now and then'] as const;

/** What each question is stored under, with its wording on the screens. */
export const HOLO_QUESTIONS: Record<HoloKind, { key: string; label: string }[]> = {
  bug: [
    { key: 'topic', label: 'What is it about?' },
    { key: 'what', label: 'What were you doing, and what happened?' },
    { key: 'expected', label: 'What did you expect?' },
    { key: 'blocking', label: 'Is it stopping your work?' },
  ],
  feature: [
    { key: 'need', label: 'What do you need?' },
    { key: 'today', label: 'How do you do it today?' },
    { key: 'often', label: 'How often would you use it?' },
  ],
  talk: [{ key: 'text', label: 'What would you like to talk about?' }],
  unsure: [{ key: 'what', label: 'What happened?' }],
  note: [{ key: 'text', label: 'Your note' }],
};

/** The kinds a person picks in Komobi; "Not sure" is only ever Komobi's answer. */
export type HoloSendKind = Exclude<HoloKind, 'unsure'>;

export const HOLO_TEXT_MAX = 4000;
export const HOLO_TITLE_MAX = 90;
/** Per person per day, so a stuck key cannot fill the inbox. */
export const HOLO_DAILY_MAX = 30;
export const HOLO_PICTURE_MAX_BYTES = 3 * 1024 * 1024;

export type HoloAnswers = Record<string, string>;

/** The question still to answer, or null when the form can go. */
export function holoFormProblem(kind: HoloSendKind, a: HoloAnswers): string | null {
  for (const q of HOLO_QUESTIONS[kind]) {
    const v = (a[q.key] ?? '').trim();
    if (!v) return `Please answer: ${q.label}`;
    if (v.length > HOLO_TEXT_MAX) return `That answer is too long (${HOLO_TEXT_MAX.toLocaleString('en-US')} characters at most): ${q.label}`;
  }
  const oneOf = (key: string, list: readonly string[]) => list.includes((a[key] ?? '').trim());
  if (kind === 'bug' && (!oneOf('topic', HOLO_TOPICS) || !oneOf('blocking', HOLO_BLOCKING))) return 'Please pick one of the answers in the list';
  if (kind === 'feature' && !oneOf('often', HOLO_OFTEN)) return 'Please pick one of the answers in the list';
  return null;
}

/** Only the form's own questions, trimmed. */
export function holoCleanAnswers(kind: HoloSendKind, a: HoloAnswers): HoloAnswers {
  return Object.fromEntries(HOLO_QUESTIONS[kind].map((q) => [q.key, (a[q.key] ?? '').trim()]));
}

/** What the person wrote, each answer under the question it was asked with
    (also after Komobi or the team changed the type). */
export function holoAnswerLines(ref: string, a: HoloAnswers): { label: string; text: string }[] {
  const sent = a.need ? 'feature' : a.what ? 'bug' : HOLO_KINDS.find((k) => ref.startsWith(`${REF_PREFIX[k]}-`)) ?? 'note';
  return HOLO_QUESTIONS[sent].filter((q) => a[q.key]).map((q) => ({ label: q.label, text: a[q.key] }));
}

/** The line a ticket is listed by: the first line the person wrote. */
export function holoTitle(kind: HoloKind, a: HoloAnswers): string {
  const text = (kind === 'feature' ? a.need : a.what ?? a.text) ?? '';
  const line = text.trim().split(/\n/)[0].replace(/\s+/g, ' ').trim();
  if (line.length <= HOLO_TITLE_MAX) return line || HOLO_KIND_LABEL[kind];
  const cut = line.slice(0, HOLO_TITLE_MAX - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > 40 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

export const holoBlocking = (a: HoloAnswers): boolean => a.blocking === HOLO_BLOCKING[0];

// ── What Komobi answers (0262) ─────────────────────────────────────────────────

export type HoloSaid = 'can_do' | 'another_way' | 'not_in_obi' | 'on_purpose' | 'bug' | 'known' | 'unsure' | 'no_access';
export const HOLO_SAID: Record<HoloSaid, {
  /** The heading the person reads. */
  title: string;
  /** The inbox column What Komobi said. */
  label: string;
  mood: 'happy' | 'bug' | 'think' | 'listen';
  tone: 'ok' | 'warn' | 'plain';
  /** The type it is filed under with the team; null = settled, kept as Solved by Komobi. */
  files: 'bug' | 'feature' | 'unsure' | null;
}> = {
  can_do: { title: 'OBI can already do this', label: 'Already in OBI', mood: 'happy', tone: 'ok', files: null },
  another_way: { title: 'There is another way', label: 'Another way offered', mood: 'happy', tone: 'ok', files: 'feature' },
  not_in_obi: { title: 'Not in OBI yet', label: 'Not in OBI', mood: 'listen', tone: 'plain', files: 'feature' },
  on_purpose: { title: 'OBI is holding this on purpose', label: 'Held on purpose', mood: 'happy', tone: 'ok', files: null },
  bug: { title: 'This looks like a bug', label: 'Looks like a bug', mood: 'bug', tone: 'warn', files: 'bug' },
  known: { title: 'We already know about this one', label: 'Already reported', mood: 'bug', tone: 'warn', files: 'bug' },
  unsure: { title: 'I’m not sure about this one', label: 'Could not tell', mood: 'think', tone: 'plain', files: 'unsure' },
  no_access: { title: 'I can’t help with that one', label: 'Outside their access', mood: 'listen', tone: 'plain', files: null },
};
/** Bugs and feature requests; a note or a wish to talk goes straight through. */
export const holoIsChecked = (kind: HoloKind): boolean => kind === 'bug' || kind === 'feature';
/** A check that has not ended by then goes to the team as Not sure. */
export const HOLO_CHECK_MAX_MS = 5 * 60_000;
export const holoCheckSteps = (wo: string | null): string[] => [
  'Reading what you wrote',
  wo ? `Checking your access and ${wo}` : 'Checking your access',
  'Checking how OBI works today',
  'Looking for the same report',
];
export type HoloSure = 'high' | 'medium' | 'low';
export const HOLO_SURE_LABEL: Record<HoloSure, string> = { high: 'Sure', medium: 'Fairly sure', low: 'Not sure' };

/** What about an answer must not reach the person who asked, or null. `seen`
    is everything they may know already: what they wrote, and what the look-ups
    made as them returned. `names` are the client and company names on file. A
    name that is also a word of `guide`, which anyone may be told, gives nothing
    away: a client called "test" once blocked "pick a field, a test and a value".
    The guide excuses names only, never code or a field key. */
export function holoLeak(text: string, seen: string, names: readonly string[], guide = ''): string | null {
  const known = seen.toLowerCase();
  const code = /`|\b[\w-]+\.(?:tsx?|mjs|cjs|js|sql|css|json|env)\b|\b(?:apps|packages|src)\/|\bprocess\.env\b|=>|\b\w+\(\)|\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/g;
  for (const m of text.match(code) ?? []) if (m === '`' || !known.includes(m.toLowerCase())) return m;
  for (const n of names) {
    const name = n.trim();
    if (name.length < 2) continue;
    // A one-word name only as it is spelled: "Target" the client, not a target.
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, /\s/.test(name) ? 'iu' : 'u');
    if (re.test(text) && !re.test(seen) && !re.test(guide)) return name;
  }
  return null;
}

/** The topic a refusal belongs to, for Need help with this? */
export function holoTopicFor(message: string, page: string | null, tab: string | null): (typeof HOLO_TOPICS)[number] {
  const by: [RegExp, (typeof HOLO_TOPICS)[number]][] = [
    [/check[- ]?(in|out)\b|cico|visit/i, 'Check-in or check-out'],
    [/status|missing steps?/i, 'Moving a status'],
    [/quote/i, 'Quotes'],
    [/payment|payee|vendor bill/i, 'Payments'],
    [/photo|picture|file|upload|attachment/i, 'Photos or files'],
    [/approv|notification/i, 'Notifications or approvals'],
    [/filter|search|view\b/i, 'Lists, search or filters'],
    [/client|vendor|technician|\bsite\b/i, 'Clients, vendors or sites'],
    [/message/i, 'Messages'],
  ];
  const places: Record<string, (typeof HOLO_TOPICS)[number]> = {
    cico: 'Check-in or check-out', quotes: 'Quotes', payables: 'Payments', finances: 'Payments', drive: 'Photos or files', messages: 'Messages',
  };
  return by.find(([re]) => re.test(message))?.[1]
    ?? places[tab ?? '']
    ?? (/^\/incoming/.test(page ?? '') ? 'Adding a work order' : 'Something else');
}

// ── The clock ────────────────────────────────────────────────────────────────

export const HOLO_FIX_HOURS = 48;
export const HOLO_SOON_HOURS = 12;
/** Still happening reopens a fix this many days long. */
export const HOLO_REOPEN_DAYS = 7;

export function holoMayReopen(t: { kind: HoloKind; status: HoloStatus; finished_at: string | null }, now = Date.now()): boolean {
  return t.kind === 'bug' && t.status === 'fixed' && t.finished_at !== null
    && now - Date.parse(t.finished_at) <= HOLO_REOPEN_DAYS * 86_400_000;
}

export type HoloClock = 'none' | 'ok' | 'soon' | 'late';
export function holoClock(t: { status: HoloStatus; due_at: string | null }, now = Date.now()): HoloClock {
  if (!t.due_at || holoFinished(t.status)) return 'none';
  const left = Date.parse(t.due_at) - now;
  return left <= 0 ? 'late' : left <= HOLO_SOON_HOURS * 3_600_000 ? 'soon' : 'ok';
}

/** "Wed, Jan 13, 2:40 PM" in OBI's time zone. */
export function holoDueText(iso: string): string {
  // A bug sent on a day off is due at a midnight: said as the end of the day
  // before, so nobody reads "12:00 AM" as the wrong day.
  const at = easternDate(iso);
  const midnight = /^(24|00):00$/.test(at.toLocaleTimeString('en-US', { timeZone: OBI_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }));
  return (midnight ? new Date(at.getTime() - 60_000) : at).toLocaleString('en-US', {
    timeZone: OBI_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** What waits on the team: nobody has picked it up, the person asked to talk,
    or a promise is about to pass. */
export function holoNeedsUs(t: { status: HoloStatus; due_at: string | null; talk_at: string | null }, now = Date.now()): boolean {
  if (t.talk_at) return true;
  if (holoFinished(t.status)) return false;
  const clock = holoClock(t, now);
  return t.status === 'new' || clock === 'soon' || clock === 'late';
}

// ── What the team is told about ──────────────────────────────────────────────

export type HoloNotifyEvent = 'bug_blocking' | 'bug' | 'talk' | 'unsure' | 'feature' | 'due_soon' | 'overdue' | 'note' | 'solved';
export const HOLO_NOTIFY_EVENTS: { key: HoloNotifyEvent; label: string; teams: boolean; obi: boolean }[] = [
  { key: 'bug_blocking', label: 'Bug that stops someone’s work', teams: true, obi: true },
  { key: 'bug', label: 'Any other bug', teams: true, obi: true },
  { key: 'talk', label: 'Someone wants to talk to us', teams: true, obi: true },
  { key: 'unsure', label: 'Komobi was not sure', teams: true, obi: true },
  { key: 'feature', label: 'Feature request', teams: false, obi: true },
  { key: 'due_soon', label: '12 hours left on a bug', teams: true, obi: true },
  { key: 'overdue', label: 'Bug past its 48 hours', teams: true, obi: true },
  { key: 'note', label: 'Note', teams: false, obi: false },
  { key: 'solved', label: 'Solved by Komobi', teams: false, obi: false },
];
export type HoloChoices = Partial<Record<HoloNotifyEvent, boolean>>;

export function holoWants(event: HoloNotifyEvent, where: 'teams' | 'obi', choices: HoloChoices | null | undefined): boolean {
  const own = choices?.[event];
  return typeof own === 'boolean' ? own : HOLO_NOTIFY_EVENTS.find((e) => e.key === event)![where];
}
/** Every choice spelled out, for the settings screen. */
export function holoAllChoices(where: 'teams' | 'obi', choices: HoloChoices | null | undefined): Record<HoloNotifyEvent, boolean> {
  return Object.fromEntries(HOLO_NOTIFY_EVENTS.map((e) => [e.key, holoWants(e.key, where, choices)])) as Record<HoloNotifyEvent, boolean>;
}
export const holoEventFor = (kind: HoloKind, blocking: boolean): HoloNotifyEvent =>
  kind === 'bug' ? (blocking ? 'bug_blocking' : 'bug') : kind;

/** The heading of the Teams message and of the OBI notice. */
export function holoNoticeTitle(event: HoloNotifyEvent, t: { title: string; reporter_name: string }): string {
  switch (event) {
    case 'bug_blocking': return `Bug stopping work: ${t.title}`;
    case 'bug': return `Bug: ${t.title}`;
    case 'talk': return `${t.reporter_name} wants to talk to us`;
    case 'unsure': return `Komobi was not sure: ${t.title}`;
    case 'feature': return `Feature request: ${t.title}`;
    case 'due_soon': return `12 hours left: ${t.title}`;
    case 'overdue': return `Past the promised time: ${t.title}`;
    case 'note': return `Note: ${t.title}`;
    case 'solved': return `Solved by Komobi: ${t.title}`;
  }
}

/** Notice kinds (NOTICE_TYPES in notices.ts): to the team, to the person. */
export const HOLO_TEAM_NOTICE_KIND = 'holo_ticket';
export const HOLO_UPDATE_NOTICE_KIND = 'holo_update';

export const holoInboxLink = (id: string): string => `/admin/innovation?t=${encodeURIComponent(id)}`;
/** Opens the request in Komobi, over the Notifications page everyone has. */
export const holoMineLink = (id: string): string => `/notifications?holo=${encodeURIComponent(id)}`;

/** The page a ticket was sent from, as a path inside OBI and nothing else:
    the query may hold a search somebody typed. */
export function holoPage(path: string | null | undefined): string | null {
  const p = (path ?? '').split(/[?#]/)[0].trim();
  return /^\/(?!\/)[\w\-./%~ ]{0,199}$/.test(p) ? p : null;
}
/** The work order open on that page, when it is one. */
export function holoPageWo(path: string | null | undefined): string | null {
  const m = /^\/work-orders\/([^/?#]+)/.exec(path ?? '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).slice(0, 120);
  } catch {
    return null;
  }
}

// ── What the API answers ─────────────────────────────────────────────────────

/** none = no inbox; read = a super admin without the tick; work = the team. */
export type HoloInboxAccess = 'none' | 'read' | 'work';

export interface HoloState {
  /** Draw Komobi: on for everyone, or the person is on the Innovation Team or in the trial. */
  visible: boolean;
  inbox: HoloInboxAccess;
  /** Needs us, on the team's tab in the top bar; 0 for everyone else. */
  needs: number;
  /** The person's own requests still open. */
  open: number;
  /** Answers and replies they have not read. */
  unread: number;
  /** Screen pictures can be stored here. */
  pictures: boolean;
}

export interface HoloSendInput {
  kind: HoloSendKind;
  answers: HoloAnswers;
  page?: string | null;
  last_message?: string | null;
  browser?: string | null;
  /** A JPEG or PNG as base64, already shown to the person. */
  picture?: string | null;
}

export type HoloEventKind = 'sent' | 'reply' | 'status' | 'owner' | 'type' | 'merged' | 'contact' | 'followed_up' | 'reopened' | 'answered' | 'solved';
export interface HoloEvent {
  id: string;
  kind: HoloEventKind;
  body: string | null;
  detail: { status?: HoloStatus; from?: HoloStatus; to?: HoloKind; owner?: string | null; due_at?: string; ref?: string; said?: HoloSaid };
  author: string;
  visible: boolean;
  created_at: string;
}

/** A person's own request. */
export interface HoloMine {
  id: string;
  ref: string;
  kind: HoloKind;
  status: HoloStatus;
  title: string;
  due_at: string | null;
  finished_at: string | null;
  talk_at: string | null;
  can_reopen: boolean;
  /** Komobi is still checking it. */
  checking: boolean;
  /** What Komobi answered; null = it went to the team unchecked. */
  said: HoloSaid | null;
  created_at: string;
}
/** The part of Komobi's answer the person reads. */
export interface HoloAnswer {
  message: string;
  steps: string[];
  /** A page inside OBI to open. */
  page: string | null;
}
export interface HoloMineDetail extends HoloMine {
  /** While checking: how far it is, 0 to 3 (holoCheckSteps). */
  check_step: number;
  wo_number: string | null;
  answer: HoloAnswer | null;
  /** They clicked This solved it. */
  confirmed: boolean;
  answers: HoloAnswers;
  has_picture: boolean;
  events: HoloEvent[];
}
export interface HoloSendResult {
  request: HoloMineDetail;
  /** The picture could not be stored; the ticket went without it. */
  picture_problem: string | null;
}

export interface HoloTicket {
  id: string;
  ref: string;
  kind: HoloKind;
  status: HoloStatus;
  title: string;
  blocking: boolean;
  reporter: { id: string; name: string };
  viewing_as: string | null;
  wo_number: string | null;
  page: string | null;
  owner: { id: string; name: string } | null;
  due_at: string | null;
  talk_at: string | null;
  finished_at: string | null;
  said: HoloSaid | null;
  /** How many people asked for the same thing (merged tickets included). */
  asked: number;
  created_at: string;
}
export interface HoloTicketDetail extends HoloTicket {
  answers: HoloAnswers;
  last_message: string | null;
  browser: string | null;
  has_picture: boolean;
  events: HoloEvent[];
  holo: HoloFound | null;
  /** The tickets merged into this one. */
  merged: { id: string; ref: string; title: string; reporter: string; answers: HoloAnswers; has_picture: boolean }[];
}
/** What Komobi found, for the team only. */
export interface HoloFound extends HoloAnswer {
  found: string;
  /** Files to look in. */
  where: string[];
  sure: HoloSure | null;
  /** Why it was not checked, or could not finish. */
  problem: string | null;
  /** The person clicked This solved it. */
  confirmed: boolean;
}
export interface HoloInbox {
  access: Exclude<HoloInboxAccess, 'none'>;
  tickets: HoloTicket[];
  team: { id: string; name: string }[];
  /** On for everyone, or only for the Innovation Team and the trial. */
  everyone: boolean;
  /** How many people are in the trial. */
  trial: number;
  /** The last Teams message that did not go through, until one does. */
  teams_error: string | null;
}
/** Who sees Komobi (0264): the Innovation Team always does. */
export interface HoloShownTo {
  everyone: boolean;
  /** The people in the trial. */
  trial: string[];
  /** Who can be picked: active people who are not on the team. */
  people: { id: string; name: string; role: string | null }[];
  team: string[];
}
/** "The team and 3 people", on the button. */
export const holoShownToText = (t: { everyone: boolean; trial: number }): string =>
  t.everyone ? 'Everyone' : t.trial === 0 ? 'Only the team' : `The team and ${t.trial} ${t.trial === 1 ? 'person' : 'people'}`;

export interface HoloSettings {
  teams_link: string | null;
  teams: Record<HoloNotifyEvent, boolean>;
  mine: Record<HoloNotifyEvent, boolean>;
  teams_error: string | null;
}
export interface HoloTicketPatch {
  status?: HoloStatus;
  /** What the person is told with the status. */
  note?: string | null;
  kind?: HoloKind;
  owner_id?: string | null;
  followed_up?: true;
}

/** Which tab of the inbox a ticket shows under. */
export type HoloTab = 'all' | 'needs' | 'bugs' | 'features' | 'talk' | 'notes' | 'solved';
export const HOLO_TABS: { id: HoloTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Needs us' },
  { id: 'bugs', label: 'Bugs' },
  { id: 'features', label: 'Features' },
  { id: 'talk', label: 'Wants to talk' },
  { id: 'notes', label: 'Notes' },
  { id: 'solved', label: 'Solved by Komobi' },
];
export function holoInTab(tab: HoloTab, t: Pick<HoloTicket, 'kind' | 'status' | 'due_at' | 'talk_at'>, now = Date.now()): boolean {
  if (t.status === 'solved') return tab === 'all' || tab === 'solved';
  switch (tab) {
    case 'all': return true;
    case 'needs': return holoNeedsUs(t, now);
    case 'bugs': return t.kind === 'bug' || t.kind === 'unsure';
    case 'features': return t.kind === 'feature';
    case 'talk': return t.kind === 'talk' || t.talk_at !== null;
    case 'notes': return t.kind === 'note';
    case 'solved': return false;
  }
}
