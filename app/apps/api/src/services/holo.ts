// Komobi's tickets and the Innovation inbox (migration 0261, shared holo.ts).
//
// Who may do what, checked here and nowhere else:
//   · sending, My requests: the person signed in, on their own tickets only.
//   · reading the inbox: the Innovation Team, and super admins.
//   · replying, changing, merging, the notification settings: the Innovation
//     Team only.
//   · the Innovation Team tick, and who sees Komobi (the trial, or everyone):
//     super admins.
//
// A person never sees somebody else's words: when tickets are merged, each
// person keeps their own text and reads the status and the replies written
// after the merge.
//
// 0262 · A bug or a feature request is checked by Komobi first (holoCheck.ts),
// after the reply has left. Until that ends it is nobody's: the inbox does not
// list it. finishCheck files the outcome, once, whoever gets there first: the
// check, or the sweep that takes over one that ran past five minutes.

import { put } from '@vercel/blob';
import type { FastifyInstance } from 'fastify';
import {
  HOLO_CHECK_MAX_MS,
  HOLO_DAILY_MAX,
  HOLO_FIX_HOURS,
  HOLO_KIND_LABEL,
  HOLO_NOTIFY_EVENTS,
  HOLO_PICTURE_MAX_BYTES,
  HOLO_REOPEN_DAYS,
  HOLO_SAID,
  HOLO_SOON_HOURS,
  HOLO_STATUSES,
  HOLO_STATUS_LABEL,
  HOLO_TEAM_NOTICE_KIND,
  HOLO_UPDATE_NOTICE_KIND,
  holoAllChoices,
  holoAnswerLines,
  holoBlocking,
  holoCleanAnswers,
  holoDueText,
  holoEventFor,
  holoFinished,
  holoFormProblem,
  holoInTab,
  holoInboxLink,
  holoIsChecked,
  holoMayReopen,
  holoMineLink,
  holoNoticeTitle,
  holoPage,
  holoPageWo,
  holoRef,
  holoStatusAfterKind,
  holoStatusNeedsReason,
  holoTitle,
  holoWants,
  isTestAccountEmail,
  AI_BUDGET_CODE,
  AI_DAILY_LIMIT_CODE,
} from '@theone/shared';
import type {
  AssistantConversation,
  HoloAnswer,
  HoloAnswers,
  HoloChoices,
  HoloEvent,
  HoloEventKind,
  HoloFound,
  HoloInbox,
  HoloInboxAccess,
  HoloKind,
  HoloMine,
  HoloMineDetail,
  HoloNotifyEvent,
  HoloSaid,
  HoloSendInput,
  HoloSendResult,
  HoloSettings,
  HoloShownTo,
  HoloState,
  HoloStatus,
  HoloTicket,
  HoloTicketDetail,
  HoloTicketPatch,
} from '@theone/shared';
import { config } from '../config.js';
import { query, withTransaction, type Queryable } from '../db.js';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { addWorkingHours, wallToInstant } from '../lib/businessDays.js';
import { holoTeamsCard } from '../lib/holoTeams.js';
import { maskWebhook, teamsWebhookProblem } from '../lib/clickupCheck.js';
import { logAdminEvent, type Snapshot } from './adminAudit.js';
import { storageReady, streamStoredFile } from './attachments.js';
import type { SessionPrincipal } from './auth.js';
import { aiGate, recordAiUse } from './aiUsage.js';
import { getConversation, requireAsk } from './assistant.js';
import type { Asker } from './assistant.js';
import { runHoloCheck, type HoloVerdict } from './holoCheck.js';
import { holidayDays } from './holidays.js';
import { notify } from './notices.js';
import { serviceActorId } from './serviceActors.js';
import { toCsv } from './woBulk.js';

// ── Rows ─────────────────────────────────────────────────────────────────────

interface Row {
  id: string;
  ref: string;
  kind: HoloKind;
  status: HoloStatus;
  title: string;
  answers: HoloAnswers;
  blocking: boolean;
  page: string | null;
  wo_number: string | null;
  last_message: string | null;
  browser: string | null;
  picture_key: string | null;
  picture_type: string | null;
  reporter_id: string;
  reporter_name: string;
  viewing_as_name: string | null;
  owner_id: string | null;
  owner_name: string | null;
  due_at: Date | null;
  finished_at: Date | null;
  talk_at: Date | null;
  merged_into: string | null;
  merged_at: Date | null;
  check_state: 'checking' | 'done' | null;
  checking_since: Date | null;
  check_step: number;
  said: HoloSaid | null;
  answer: HoloAnswer | null;
  found: Pick<HoloFound, 'found' | 'where' | 'sure' | 'problem'> | null;
  confirmed_at: Date | null;
  created_at: Date;
  asked: number;
}

const TICKET_SQL = `
  SELECT h.*, o.display_name AS owner_name,
         (SELECT count(DISTINCT m.reporter_id)::int FROM holo_ticket m WHERE m.id = h.id OR m.merged_into = h.id) AS asked
    FROM holo_ticket h LEFT JOIN principal o ON o.id = h.owner_id`;

const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);

function toTicket(r: Row): HoloTicket {
  return {
    id: r.id,
    ref: r.ref,
    kind: r.kind,
    status: r.status,
    title: r.title,
    blocking: r.blocking,
    reporter: { id: r.reporter_id, name: r.reporter_name },
    viewing_as: r.viewing_as_name,
    wo_number: r.wo_number,
    page: r.page,
    owner: r.owner_id ? { id: r.owner_id, name: r.owner_name ?? 'A former user' } : null,
    due_at: iso(r.due_at),
    talk_at: iso(r.talk_at),
    finished_at: iso(r.finished_at),
    said: r.said,
    asked: r.asked,
    created_at: iso(r.created_at)!,
  };
}

const snapshot = (r: { ref: string; title: string; kind: HoloKind; status: HoloStatus }): Snapshot => ({
  name: `${r.ref} ${r.title}`,
  type: HOLO_KIND_LABEL[r.kind],
  status: HOLO_STATUS_LABEL[r.status],
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rowById(id: string, q: Queryable = { query }): Promise<Row> {
  const r = UUID_RE.test(id) ? await q.query<Row>(`${TICKET_SQL} WHERE h.id = $1`, [id]) : null;
  if (!r?.rows[0]) throw notFound('That request is not on file');
  return r.rows[0];
}

/** The ticket locked for a change; refused once it was merged into another. */
async function lockTicket(tx: Queryable, id: string): Promise<Row> {
  if (!UUID_RE.test(id)) throw notFound('That request is not on file');
  await tx.query(`SELECT 1 FROM holo_ticket WHERE id = $1 FOR UPDATE`, [id]);
  const row = await rowById(id, tx);
  if (row.merged_into) throw conflict(`${row.ref} was merged into another request. Open that one instead.`, { code: 'HOLO_MERGED' });
  return row;
}

interface EventInput {
  ticketId: string;
  kind: HoloEventKind;
  body?: string | null;
  detail?: HoloEvent['detail'];
  visible?: boolean;
  onlyFor?: string | null;
  author: { id: string | null; name: string };
}
async function addEvent(tx: Queryable, e: EventInput): Promise<void> {
  await tx.query(
    `INSERT INTO holo_event (ticket_id, kind, body, detail, visible, only_for, author_id, author_name)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
    [e.ticketId, e.kind, e.body ?? null, JSON.stringify(e.detail ?? {}), e.visible ?? false, e.onlyFor ?? null, e.author.id, e.author.name],
  );
}

type EventRow = { id: string; kind: HoloEventKind; body: string | null; detail: HoloEvent['detail']; author_name: string; visible: boolean; created_at: Date };
const toEvent = (e: EventRow): HoloEvent => ({
  id: String(e.id),
  kind: e.kind,
  body: e.body,
  detail: e.detail ?? {},
  author: e.author_name,
  visible: e.visible,
  created_at: iso(e.created_at)!,
});

const fixDue = async (from: Date, q: Queryable): Promise<Date> => addWorkingHours(from, HOLO_FIX_HOURS, await holidayDays(q));

// ── The team, the settings ───────────────────────────────────────────────────

interface Setting {
  everyone: boolean;
  teams_webhook_url: string | null;
  teams_choices: HoloChoices;
  teams_error: string | null;
}
async function setting(): Promise<Setting> {
  const r = await query<Setting>(`SELECT everyone, teams_webhook_url, teams_choices, teams_error FROM holo_setting WHERE key = 'config'`);
  return r.rows[0] ?? { everyone: false, teams_webhook_url: null, teams_choices: {}, teams_error: null };
}

interface Member {
  id: string;
  name: string;
  obi_choices: HoloChoices;
}
async function team(q: Queryable = { query }): Promise<Member[]> {
  const r = await q.query<Member>(
    `SELECT p.id, p.display_name AS name, t.obi_choices
       FROM innovation_team t JOIN principal p ON p.id = t.principal_id
      WHERE p.kind = 'human' AND p.status <> 'disabled' ORDER BY lower(p.display_name)`,
  );
  return r.rows;
}

export async function isInnovationTeam(principalId: string): Promise<boolean> {
  const r = await query(
    `SELECT 1 FROM innovation_team t JOIN principal p ON p.id = t.principal_id WHERE t.principal_id = $1 AND p.status <> 'disabled'`,
    [principalId],
  );
  return r.rows.length > 0;
}

async function inboxAccess(p: SessionPrincipal): Promise<HoloInboxAccess> {
  if (await isInnovationTeam(p.id)) return 'work';
  return p.isSuperAdmin ? 'read' : 'none';
}
async function assertReadInbox(p: SessionPrincipal): Promise<Exclude<HoloInboxAccess, 'none'>> {
  const a = await inboxAccess(p);
  if (a === 'none') throw forbidden('The Innovation inbox is for the Innovation Team');
  return a;
}
async function assertTeam(p: SessionPrincipal): Promise<void> {
  if (!(await isInnovationTeam(p.id))) throw forbidden('Only the Innovation Team can reply to requests or change them');
}

/** How many the inbox lists under Needs us. */
async function needsUs(): Promise<number> {
  const r = await query<{ kind: HoloKind; status: HoloStatus; due_at: Date | null; talk_at: Date | null }>(
    `SELECT kind, status, due_at, talk_at FROM holo_ticket
      WHERE merged_into IS NULL AND check_state IS DISTINCT FROM 'checking'`,
  );
  return r.rows.filter((t) => holoInTab('needs', { ...t, due_at: iso(t.due_at), talk_at: iso(t.talk_at) })).length;
}

/** `user` is the person signed in (whose requests these are); `actingAs` is
    who a super admin is viewing as (whose inbox it would be). */
export async function holoState(user: SessionPrincipal, actingAs: SessionPrincipal): Promise<HoloState> {
  const [s, member, trial, inbox, open, unread] = await Promise.all([
    setting(),
    isInnovationTeam(user.id),
    query(`SELECT 1 FROM holo_trial WHERE principal_id = $1`, [user.id]),
    inboxAccess(actingAs),
    query<{ n: number }>(
      `SELECT count(*)::int AS n FROM holo_ticket h LEFT JOIN holo_ticket m ON m.id = h.merged_into
        WHERE h.reporter_id = $1 AND COALESCE(m.finished_at, h.finished_at) IS NULL`,
      [user.id],
    ),
    query<{ n: number }>(`SELECT count(DISTINCT link)::int AS n FROM app_notice WHERE principal_id = $1 AND kind = $2 AND read_at IS NULL`, [user.id, HOLO_UPDATE_NOTICE_KIND]),
  ]);
  return { visible: s.everyone || member || trial.rows.length > 0, inbox, needs: inbox === 'work' ? await needsUs() : 0, open: open.rows[0]?.n ?? 0, unread: unread.rows[0]?.n ?? 0, pictures: storageReady() };
}

export async function innovationTeamIds(): Promise<string[]> {
  return (await query<{ id: string }>(`SELECT principal_id AS id FROM innovation_team`)).rows.map((r) => r.id);
}

/** The tick in Admin › Users. The route asks for a super admin. */
export async function setInnovationTeam(targetId: string, on: boolean, actorId: string): Promise<string[]> {
  const changed = await withTransaction(async (tx) => {
    const t = await tx.query<{ display_name: string; email: string | null; kind: string; status: string }>(
      `SELECT display_name, email, kind, status FROM principal WHERE id = $1 FOR NO KEY UPDATE`,
      [targetId],
    );
    const p = t.rows[0];
    if (!p) throw notFound('No such user');
    if (on && (p.kind !== 'human' || isTestAccountEmail(p.email) || p.status === 'disabled')) {
      throw conflict('Only a person’s own active account can be on the Innovation Team');
    }
    const r = on
      ? await tx.query(`INSERT INTO innovation_team (principal_id, added_by) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1`, [targetId, actorId])
      : await tx.query(`DELETE FROM innovation_team WHERE principal_id = $1 RETURNING 1`, [targetId]);
    return r.rows.length > 0 ? p.display_name : null;
  });
  if (changed !== null) {
    await logAdminEvent({
      actorId,
      entity: 'principal',
      entityId: targetId,
      action: on ? 'innovation_team_added' : 'innovation_team_removed',
      before: { name: changed, innovation_team: !on },
      after: { name: changed, innovation_team: on },
    });
  }
  return innovationTeamIds();
}

function assertShows(p: SessionPrincipal): void {
  if (!p.isSuperAdmin) throw forbidden('Only a super admin can change who sees Komobi');
}

/** The people in the trial (0264) and everyone who could be. */
export async function holoShownTo(p: SessionPrincipal): Promise<HoloShownTo> {
  assertShows(p);
  const [s, members, r] = await Promise.all([
    setting(),
    team(),
    query<{ id: string; name: string; email: string | null; role: string | null; on: boolean }>(
      `SELECT p.id, p.display_name AS name, p.email, r.label AS role, t.principal_id IS NOT NULL AS "on"
         FROM principal p LEFT JOIN role r ON r.code = p.role LEFT JOIN holo_trial t ON t.principal_id = p.id
        WHERE p.kind = 'human' AND p.status <> 'disabled' ORDER BY lower(p.display_name)`,
    ),
  ]);
  const people = r.rows.filter((x) => !isTestAccountEmail(x.email) && !members.some((m) => m.id === x.id));
  return {
    everyone: s.everyone,
    trial: people.filter((x) => x.on).map((x) => x.id),
    people: people.map(({ id, name, role }) => ({ id, name, role })),
    team: members.map((m) => m.name),
  };
}

export async function setHoloShownTo(p: SessionPrincipal, input: { everyone: boolean; trial: string[] }): Promise<HoloShownTo> {
  assertShows(p);
  const wanted = [...new Set(input.trial)];
  const change = await withTransaction(async (tx) => {
    // The one settings row serialises two super admins saving at once.
    const cur = await tx.query<{ everyone: boolean }>(`SELECT everyone FROM holo_setting WHERE key = 'config' FOR UPDATE`);
    if (!cur.rows[0]) throw notFound('Komobi is not set up on this database');
    const ok = await tx.query<{ id: string; email: string | null }>(
      `SELECT id, email FROM principal WHERE id = ANY($1::uuid[]) AND kind = 'human' AND status <> 'disabled'`,
      [wanted],
    );
    if (ok.rows.filter((x) => !isTestAccountEmail(x.email)).length !== wanted.length) {
      throw conflict('One of these accounts is no longer active. Close this and open it again.');
    }
    const names = async (): Promise<string> =>
      (await tx.query<{ n: string | null }>(`SELECT string_agg(p.display_name, ', ' ORDER BY lower(p.display_name)) AS n FROM holo_trial t JOIN principal p ON p.id = t.principal_id`)).rows[0].n ?? 'Nobody';
    const before = { everyone: cur.rows[0].everyone, names: await names() };
    await tx.query(`DELETE FROM holo_trial WHERE NOT (principal_id = ANY($1::uuid[]))`, [wanted]);
    await tx.query(`INSERT INTO holo_trial (principal_id, added_by) SELECT unnest($1::uuid[]), $2 ON CONFLICT DO NOTHING`, [wanted, p.id]);
    await tx.query(`UPDATE holo_setting SET everyone = $1, updated_by = $2, updated_at = now() WHERE key = 'config'`, [input.everyone, p.id]);
    return { before, after: { everyone: input.everyone, names: await names() } };
  });
  const shot = (x: { everyone: boolean; names: string }): Snapshot => ({ name: 'Komobi', shown_to: x.everyone ? 'Everyone' : 'The Innovation Team and the trial', trial: x.names });
  if (JSON.stringify(change.before) !== JSON.stringify(change.after)) {
    await logAdminEvent({
      actorId: p.id,
      entity: 'holo_setting',
      entityId: 'config',
      action: 'holo_settings_updated',
      before: shot(change.before),
      after: shot(change.after),
    });
  }
  return holoShownTo(p);
}

export async function holoSettings(p: SessionPrincipal): Promise<HoloSettings> {
  await assertTeam(p);
  const [s, members] = await Promise.all([setting(), team()]);
  return {
    teams_link: maskWebhook(s.teams_webhook_url),
    teams: holoAllChoices('teams', s.teams_choices),
    mine: holoAllChoices('obi', members.find((m) => m.id === p.id)?.obi_choices),
    teams_error: s.teams_error,
  };
}

const onList = (c: HoloChoices, where: 'teams' | 'obi') =>
  HOLO_NOTIFY_EVENTS.filter((e) => holoWants(e.key, where, c)).map((e) => e.label).join(', ') || 'Nothing';

/** teams_link: absent = unchanged, null = removed. */
export async function saveHoloSettings(
  p: SessionPrincipal,
  input: { teams_link?: string | null; teams?: HoloChoices; mine?: HoloChoices },
): Promise<HoloSettings> {
  await assertTeam(p);
  const link = input.teams_link === undefined ? undefined : input.teams_link?.trim() || null;
  if (link) {
    const problem = teamsWebhookProblem(link);
    if (problem) throw badRequest(problem);
  }
  const change = await withTransaction(async (tx) => {
    const cur = await tx.query<Setting>(
      `SELECT everyone, teams_webhook_url, teams_choices, teams_error FROM holo_setting WHERE key = 'config' FOR UPDATE`,
    );
    const was = cur.rows[0];
    if (!was) throw notFound('Komobi is not set up on this database');
    const url = link === undefined ? was.teams_webhook_url : link;
    const choices = { ...was.teams_choices, ...(input.teams ?? {}) };
    await tx.query(
      `UPDATE holo_setting SET teams_webhook_url = $1, teams_choices = $2::jsonb, updated_by = $3, updated_at = now(),
              teams_error = CASE WHEN teams_webhook_url IS DISTINCT FROM $1 THEN NULL ELSE teams_error END
        WHERE key = 'config'`,
      [url, JSON.stringify(choices), p.id],
    );
    if (input.mine) {
      await tx.query(`UPDATE innovation_team SET obi_choices = obi_choices || $2::jsonb WHERE principal_id = $1`, [p.id, JSON.stringify(input.mine)]);
    }
    return { was, url, choices };
  });
  const before = { name: 'Komobi', teams_group: maskWebhook(change.was.teams_webhook_url) ?? 'None', teams_is_told: onList(change.was.teams_choices, 'teams') };
  const after = { name: 'Komobi', teams_group: maskWebhook(change.url) ?? 'None', teams_is_told: onList(change.choices, 'teams') };
  // The link itself is a secret: only its masked form is ever logged, so a
  // change that masks the same is still recorded as a change.
  if (JSON.stringify(before) !== JSON.stringify(after) || change.was.teams_webhook_url !== change.url) {
    await logAdminEvent({ actorId: p.id, entity: 'holo_setting', entityId: 'config', action: 'holo_settings_updated', before, after });
  }
  return holoSettings(p);
}

// ── Telling the team ─────────────────────────────────────────────────────────

async function postTeams(url: string, card: unknown): Promise<void> {
  if (config.demoMode) throw new Error('Messages are not sent from the public demo');
  const problem = teamsWebhookProblem(url);
  if (problem) throw new Error(problem);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(card),
    signal: AbortSignal.timeout(10_000),
    // A webhook never sends us elsewhere.
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`Teams answered ${res.status}`);
}

const teamsProblem = (e: unknown): string => {
  const m = e instanceof Error ? e.message : 'Teams could not be reached';
  return /^(Teams answered|Messages are not|Paste|The Teams link|That is not)/.test(m) ? m : 'Teams could not be reached';
};

export async function testHoloTeams(p: SessionPrincipal): Promise<{ ok: true }> {
  await assertTeam(p);
  const s = await setting();
  if (!s.teams_webhook_url) throw badRequest('Save the Teams group link first');
  try {
    await postTeams(s.teams_webhook_url, holoTeamsCard({ title: 'Komobi is connected to this group', lines: ['The requests people send with Komobi will show here.'], url: `${origin()}/admin/innovation` }));
  } catch (e) {
    throw conflict(`The test did not go through. ${teamsProblem(e)}.`, { code: 'HOLO_TEAMS_FAILED' });
  }
  await query(`UPDATE holo_setting SET teams_error = NULL, teams_error_at = NULL WHERE key = 'config'`);
  return { ok: true };
}

const origin = (): string => config.webOrigin.replace(/\/+$/, '');

/** Tells the team, each member as they chose and the Teams group as set.
    After the commit; never throws. A failed Teams post is shown in the inbox. */
async function tellTeam(event: HoloNotifyEvent, r: Row, actorId: string | null, extra?: string | null, once = ''): Promise<void> {
  try {
    const [s, members] = await Promise.all([setting(), team()]);
    const title = holoNoticeTitle(event, r);
    const about = event === 'talk' && r.kind !== 'talk' ? `About ${r.ref}: ${r.title}` : null;
    const where = [r.reporter_name && `From ${r.reporter_name}`, r.wo_number && `on ${r.wo_number}`].filter(Boolean).join(' ');
    const due = r.due_at && r.kind === 'bug' ? `Fix or update by ${holoDueText(r.due_at.toISOString())}` : null;
    await notify(members.filter((m) => holoWants(event, 'obi', m.obi_choices)).map((m) => m.id), {
      kind: HOLO_TEAM_NOTICE_KIND,
      title,
      body: [r.ref, about, where, due, extra].filter(Boolean).join(' · '),
      link: holoInboxLink(r.id),
      actorId,
      dedupeKey: `holo:${r.id}:${event}:${once}`,
    });
    if (!s.teams_webhook_url || !holoWants(event, 'teams', s.teams_choices)) return;
    const lines = [about ?? r.ref, where, r.page && !r.wo_number ? `Page: ${r.page}` : null, due, extra].filter((x): x is string => Boolean(x));
    const error = await postTeams(s.teams_webhook_url, holoTeamsCard({ title, lines, url: `${origin()}${holoInboxLink(r.id)}` })).then(() => null, teamsProblem);
    await query(`UPDATE holo_setting SET teams_error = $1, teams_error_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END WHERE key = 'config'`, [
      error ? `${r.ref}: ${error}` : null,
    ]);
  } catch (e) {
    console.warn('[holo] telling the team failed:', e instanceof Error ? e.message : e);
  }
}

/** Run after the reply has left (Vercel keeps it alive): the person sending a
    report never waits for Teams. */
function afterReply(p: Promise<unknown>): void {
  const ctx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();
  ctx?.waitUntil?.(p);
}

/** Everyone who sent this or a ticket merged into it, each on their own one. */
async function tellPeople(ticketId: string, title: (ref: string) => string, body: string | null, actorId: string): Promise<void> {
  const r = await query<{ id: string; ref: string; reporter_id: string }>(
    `SELECT id, ref, reporter_id FROM holo_ticket WHERE id = $1 OR merged_into = $1 ORDER BY (id = $1) DESC, created_at`,
    [ticketId],
  );
  const told = new Set<string>();
  for (const t of r.rows) {
    if (told.has(t.reporter_id)) continue;
    told.add(t.reporter_id);
    await notify([t.reporter_id], { kind: HOLO_UPDATE_NOTICE_KIND, title: title(t.ref), body, link: holoMineLink(t.id), actorId });
  }
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** JPEG or PNG by its first bytes, whatever the browser called it. */
function pictureType(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

const clip = (s: string | null | undefined, n: number): string | null => s?.trim().slice(0, n) || null;

/** The next BUG-…, FEATURE-… */
async function nextRef(tx: Queryable, kind: HoloKind): Promise<string> {
  const seq = await tx.query<{ last: number }>(
    `INSERT INTO holo_sequence (kind, last) VALUES ($1, 1) ON CONFLICT (kind) DO UPDATE SET last = holo_sequence.last + 1 RETURNING last`,
    [kind],
  );
  return holoRef(kind, seq.rows[0].last);
}

/** The model to check with, or why there is no check: the request then goes
    straight to the team. */
async function mayCheck(userId: string): Promise<{ model: string } | { problem: string }> {
  try {
    return { model: (await aiGate('holo', userId)).model };
  } catch (e) {
    const code = e instanceof ApiError ? (e.details as { code?: string } | undefined)?.code : undefined;
    if (code === AI_DAILY_LIMIT_CODE) return { problem: 'They had used all their checks for today' };
    if (code === AI_BUDGET_CODE) return { problem: 'Komobi’s budget for this month was used up' };
    return { problem: 'The AI was switched off' };
  }
}

export async function sendHolo(app: FastifyInstance, asker: Asker, input: HoloSendInput): Promise<HoloSendResult> {
  const user = asker.user;
  const viewingAs = asker.actingAs.id === user.id ? null : asker.actingAs;
  if (!(await holoState(user, user)).visible) throw forbidden('Komobi is not switched on for you yet');
  const problem = holoFormProblem(input.kind, input.answers);
  if (problem) throw badRequest(problem);
  const answers = holoCleanAnswers(input.kind, input.answers);
  const picture = input.picture ? Buffer.from(input.picture, 'base64') : null;
  const type = picture ? pictureType(picture) : null;
  if (picture && !type) throw badRequest('The picture must be a JPEG or a PNG');
  if (picture && picture.length > HOLO_PICTURE_MAX_BYTES) throw badRequest('The picture is too large. Remove it, or choose a smaller one.');

  const gate = holoIsChecked(input.kind) ? await mayCheck(user.id) : null;
  const model = gate && 'model' in gate ? gate.model : null;

  const id = await withTransaction(async (tx) => {
    // The person's own lock: a double click cannot pass the limit twice.
    await tx.query(`SELECT 1 FROM principal WHERE id = $1 FOR NO KEY UPDATE`, [user.id]);
    const today = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM holo_ticket WHERE reporter_id = $1 AND created_at > now() - interval '24 hours'`, [user.id]);
    if (today.rows[0].n >= HOLO_DAILY_MAX) {
      throw new ApiError('TOO_MANY_REQUESTS', 'You have sent a lot of requests today. Please write to the Innovation Team directly, or try again tomorrow.');
    }
    // The promise is made when Komobi says it looks like a bug.
    const due = input.kind === 'bug' && !model ? await fixDue(new Date(), tx) : null;
    const r = await tx.query<{ id: string }>(
      `INSERT INTO holo_ticket (ref, kind, status, title, answers, blocking, page, wo_number, last_message, browser, reporter_id, reporter_name, viewing_as_name, due_at, check_state, checking_since, found)
       VALUES ($1, $2, 'new', $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $14::text IS NOT NULL THEN now() END, $15::jsonb) RETURNING id`,
      [
        await nextRef(tx, input.kind),
        input.kind,
        holoTitle(input.kind, answers),
        JSON.stringify(answers),
        input.kind === 'bug' && holoBlocking(answers),
        holoPage(input.page),
        holoPageWo(input.page),
        clip(input.last_message, 1000),
        clip(input.browser, 200),
        user.id,
        user.name,
        viewingAs?.name ?? null,
        due,
        model ? 'checking' : null,
        gate && 'problem' in gate ? JSON.stringify({ found: '', where: [], sure: null, problem: gate.problem }) : null,
      ],
    );
    await addEvent(tx, { ticketId: r.rows[0].id, kind: 'sent', author: user });
    return r.rows[0].id;
  });

  let picture_problem: string | null = null;
  if (picture && type) {
    picture_problem = await storePicture(id, picture, type).then(() => null, () => 'The picture could not be stored, so your request went without it.');
  }
  const row = await rowById(id);
  await logAdminEvent({ actorId: user.id, entity: 'holo_ticket', entityId: id, action: 'holo_ticket_sent', after: snapshot(row) });
  afterReply(model ? checkTicket(app, asker, model, row, picture && type ? { data: picture.toString('base64'), type: type as 'image/jpeg' | 'image/png' } : null) : tellTeam(holoEventFor(row.kind, row.blocking), row, user.id));
  return { request: await myRequest(user.id, id), picture_problem };
}

// ── The check (0262) ─────────────────────────────────────────────────────────

const HOLO = { id: null, name: 'Komobi' };

/** Runs after the reply has left. Never throws. */
async function checkTicket(app: FastifyInstance, asker: Asker, model: string, t: Row, picture: { data: string; type: 'image/jpeg' | 'image/png' } | null): Promise<void> {
  try {
    const r = await runHoloCheck(
      app,
      asker,
      model,
      {
        kind: t.kind === 'feature' ? 'feature' : 'bug',
        lines: holoAnswerLines(t.ref, t.answers),
        page: t.page,
        wo: t.wo_number,
        last_message: t.last_message,
        browser: t.browser,
        picture,
      },
      {
        onStep: async (n) => void (await query(`UPDATE holo_ticket SET check_step = $2 WHERE id = $1 AND check_state = 'checking'`, [t.id, n])),
        names: namesOnFile,
        open: async (kind) =>
          (
            await query<Row>(
              `${TICKET_SQL} WHERE h.kind = $1 AND h.id <> $2 AND h.merged_into IS NULL AND h.finished_at IS NULL AND h.check_state IS DISTINCT FROM 'checking'
                ORDER BY h.created_at DESC LIMIT 100`,
              [kind, t.id],
            )
          ).rows.map((o) => ({ id: o.id, title: o.title, lines: holoAnswerLines(o.ref, o.answers) })),
      },
    );
    await recordAiUse({ feature: 'holo', principalId: asker.user.id, responses: r.responses, status: r.failed ? 'error' : 'ok', model: r.model });
    await finishCheck(t.id, r.verdict, r.same_as, r.looked, r.model);
  } catch (e) {
    // The sweep hands it to the team if this fails too.
    console.warn('[holo] a check could not be filed:', e instanceof Error ? e.message : e);
    await finishCheck(t.id, { ...LATE, problem: 'The check stopped on an error' }).catch(() => undefined);
  }
}

const LATE: HoloVerdict = { said: 'unsure', message: '', steps: [], page: null, found: '', where: [], sure: null, problem: 'The check ran out of time' };

/** Every client and company name OBI knows (holoLeak). */
async function namesOnFile(): Promise<string[]> {
  const r = await query<{ name: string }>(
    `SELECT DISTINCT btrim(x.name) AS name FROM (
       SELECT name FROM client UNION SELECT DISTINCT client FROM task UNION SELECT DISTINCT billing_entity FROM task
       UNION SELECT DISTINCT billing_entity FROM client) x WHERE btrim(x.name) <> ''`,
  );
  return r.rows.map((x) => x.name);
}

/** Files what Komobi said: settled, with the team, or added to the open request
    about the same thing. Once: a ticket no longer being checked is left alone. */
async function finishCheck(id: string, v: HoloVerdict, sameAs: string | null = null, looked: string[] = [], model: string | null = null): Promise<void> {
  const files = HOLO_SAID[v.said].files;
  const done = await withTransaction(async (tx) => {
    for (const x of [id, sameAs].filter((y): y is string => y !== null).sort()) await tx.query(`SELECT 1 FROM holo_ticket WHERE id = $1 FOR UPDATE`, [x]);
    const was = await rowById(id, tx);
    if (was.check_state !== 'checking') return null;
    const same = sameAs ? await rowById(sameAs, tx) : null;
    // It may have been fixed or merged while Komobi was checking.
    const into = same && same.kind === files && !same.merged_into && !holoFinished(same.status) ? same : null;
    const said: HoloSaid = into && v.said === 'bug' ? 'known' : v.said;
    const kind = files ?? was.kind;
    await tx.query(
      `UPDATE holo_ticket SET check_state = 'done', check_step = 3, kind = $2, ref = $3, status = $4, said = $5, answer = $6::jsonb, found = $7::jsonb,
              due_at = $8, finished_at = CASE WHEN $4 = 'solved' THEN now() END, updated_at = now() WHERE id = $1`,
      [
        id,
        kind,
        kind === was.kind ? was.ref : await nextRef(tx, kind),
        files ? 'new' : 'solved',
        said,
        JSON.stringify({ message: v.message, steps: v.steps, page: v.page }),
        JSON.stringify({ found: v.found, where: v.where, sure: v.sure, problem: v.problem, looked, model }),
        kind === 'bug' && files ? await fixDue(new Date(), tx) : null,
      ],
    );
    await addEvent(tx, { ticketId: id, kind: 'answered', detail: { said }, author: HOLO });
    const now = await rowById(id, tx);
    if (into) await mergeInto(tx, now, into, HOLO);
    return { was, now, into };
  });
  if (!done) return;
  const { was, now, into } = done;
  await logAdminEvent({
    actorId: await serviceActorId('Komobi', 'KO'),
    entity: 'holo_ticket',
    entityId: id,
    action: 'holo_ticket_checked',
    before: snapshot(was),
    after: { ...snapshot(now), holo_said: HOLO_SAID[now.said!].label, ...(into ? { merged_into: into.ref } : {}) },
  });
  await notify([now.reporter_id], {
    kind: HOLO_UPDATE_NOTICE_KIND,
    title: `Komobi checked: ${now.title}`,
    body: HOLO_SAID[now.said!].title,
    link: holoMineLink(id),
    actorId: null,
  });
  if (!files) await tellTeam('solved', now, now.reporter_id);
  else if (!into) await tellTeam(holoEventFor(now.kind, now.blocking), now, now.reporter_id);
  // One more person on a known bug is news only when it now stops work.
  else if (now.kind === 'bug' && now.blocking && !into.blocking) await tellTeam('bug_blocking', { ...into, blocking: true }, now.reporter_id, `Also from ${now.reporter_name}`);
}

/** Checks that never ended (the server stopped under them) go to the team. */
async function endLateChecks(): Promise<void> {
  const r = await query<{ id: string }>(
    `SELECT id FROM holo_ticket WHERE check_state = 'checking' AND checking_since < now() - interval '${HOLO_CHECK_MAX_MS} milliseconds'`,
  );
  for (const { id } of r.rows) await finishCheck(id, LATE);
}

/** This solved it, That works. */
export async function confirmHolo(user: SessionPrincipal, id: string): Promise<HoloMineDetail> {
  const row = await withTransaction(async (tx) => {
    const { own } = await ownTicket(user.id, id, tx);
    if (own.said !== 'can_do' && own.said !== 'on_purpose' && own.said !== 'another_way') throw conflict('There is no answer to confirm on this request');
    const r = await tx.query(`UPDATE holo_ticket SET confirmed_at = now(), updated_at = now() WHERE id = $1 AND confirmed_at IS NULL RETURNING 1`, [id]);
    if (r.rows.length === 0) return null;
    await addEvent(tx, { ticketId: id, kind: 'solved', author: user });
    return own;
  });
  if (row) await logAdminEvent({ actorId: user.id, entity: 'holo_ticket', entityId: id, action: 'holo_answer_confirmed', after: { ...snapshot(row), holo_said: HOLO_SAID[row.said!].label } });
  return myRequest(user.id, id);
}

/** Ask a follow-up: what they asked and what Komobi answered become the first
    two messages of a chat of theirs, which carries on from there. The chat has
    the request's own id, so a second click opens the same one. */
export async function followUpHolo(asker: Asker, id: string): Promise<AssistantConversation> {
  requireAsk(asker);
  const { own } = await ownTicket(asker.user.id, id);
  const a = own.answer;
  const reply = a ? [a.message, a.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')].filter(Boolean).join('\n\n') : '';
  if (!reply || !own.said || !['can_do', 'on_purpose', 'another_way'].includes(own.said)) throw conflict('There is no answer to ask about on this request');
  await withTransaction(async (tx) => {
    const made = await tx.query(
      `INSERT INTO assistant_conversation (id, principal_id, title) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING RETURNING 1`,
      [own.id, asker.user.id, own.title],
    );
    if (made.rows.length === 0) return;
    const asked = holoAnswerLines(own.ref, own.answers).map((l) => `${l.label} ${l.text}`).join('\n');
    await tx.query(
      `INSERT INTO assistant_message (conversation_id, role, body, created_at)
       VALUES ($1, 'user', $2, now()), ($1, 'assistant', $3, now() + interval '1 millisecond')`,
      [own.id, asked, reply],
    );
  });
  return getConversation(asker, own.id);
}

async function storePicture(id: string, bytes: Buffer, type: string): Promise<void> {
  if (!storageReady()) throw new Error('storage is off');
  const key = `holo/${id}/screen.${type === 'image/png' ? 'png' : 'jpg'}`;
  const done = await put(key, bytes, { access: 'private', contentType: type, addRandomSuffix: true, token: process.env.BLOB_READ_WRITE_TOKEN });
  await query(`UPDATE holo_ticket SET picture_key = $2, picture_type = $3 WHERE id = $1`, [id, done.pathname, type]);
}

/** The screen picture: to the person who sent it and to the inbox. */
export async function holoPicture(user: SessionPrincipal, actingAs: SessionPrincipal, id: string): Promise<{ stream: ReadableStream; type: string }> {
  const r = await rowById(id);
  if (r.reporter_id !== user.id && (await inboxAccess(actingAs)) === 'none') throw notFound('That request is not on file');
  if (!r.picture_key || !storageReady()) throw notFound('There is no picture on this request');
  return { stream: await streamStoredFile(r.picture_key), type: r.picture_type ?? 'image/jpeg' };
}

// ── My requests ──────────────────────────────────────────────────────────────

/** Their words, and the status of the ticket theirs was merged into. */
function toMine(own: Row, now: Row): HoloMine {
  const m = { kind: now.kind, status: now.status, finished_at: iso(now.finished_at) };
  return {
    id: own.id,
    ref: own.ref,
    title: own.title,
    ...m,
    due_at: iso(now.due_at),
    talk_at: iso(own.talk_at),
    can_reopen: holoMayReopen(m),
    checking: own.check_state === 'checking',
    said: own.said,
    created_at: iso(own.created_at)!,
  };
}

export async function myRequests(userId: string): Promise<HoloMine[]> {
  const own = await query<Row>(`${TICKET_SQL} WHERE h.reporter_id = $1 ORDER BY h.created_at DESC LIMIT 100`, [userId]);
  const into = [...new Set(own.rows.map((r) => r.merged_into).filter((x): x is string => x !== null))];
  const targets = into.length ? (await query<Row>(`${TICKET_SQL} WHERE h.id = ANY($1::uuid[])`, [into])).rows : [];
  const by = new Map(targets.map((t) => [t.id, t]));
  return own.rows.map((r) => toMine(r, (r.merged_into && by.get(r.merged_into)) || r));
}

async function ownTicket(userId: string, id: string, q: Queryable = { query }): Promise<{ own: Row; now: Row }> {
  const own = await rowById(id, q);
  if (own.reporter_id !== userId) throw notFound('That request is not on file');
  return { own, now: own.merged_into ? await rowById(own.merged_into, q) : own };
}

export async function myRequest(userId: string, id: string): Promise<HoloMineDetail> {
  let { own, now } = await ownTicket(userId, id);
  if (own.check_state === 'checking' && Date.now() - own.checking_since!.getTime() > HOLO_CHECK_MAX_MS) {
    await finishCheck(id, LATE);
    ({ own, now } = await ownTicket(userId, id));
  }
  const ev = await query<EventRow>(
    `SELECT id, kind, body, detail, author_name, visible, created_at FROM holo_event
      WHERE visible AND (only_for IS NULL OR only_for = $3)
        AND (ticket_id = $1 OR (ticket_id = $2 AND created_at >= $4))
      ORDER BY id`,
    [own.id, now.id, userId, own.merged_at ?? own.created_at],
  );
  // Reading it here is reading the notice about it.
  await query(`UPDATE app_notice SET read_at = now() WHERE principal_id = $1 AND kind = $2 AND link = $3 AND read_at IS NULL`, [
    userId,
    HOLO_UPDATE_NOTICE_KIND,
    holoMineLink(own.id),
  ]);
  return {
    ...toMine(own, now),
    check_step: own.check_step,
    wo_number: own.wo_number,
    answer: own.answer,
    confirmed: own.confirmed_at !== null,
    answers: own.answers,
    has_picture: own.picture_key !== null,
    events: ev.rows.map(toEvent),
  };
}

/** Contact the Innovation Team, about one of their own requests. */
export async function contactTeam(user: SessionPrincipal, id: string, note: string | null): Promise<HoloMineDetail> {
  const text = clip(note, 2000);
  const asked = await withTransaction(async (tx) => {
    const { own, now } = await ownTicket(user.id, id, tx);
    if (own.check_state === 'checking') throw conflict('Komobi is still checking this one. Wait for the answer, it takes a few minutes at most.');
    const r = await tx.query(`UPDATE holo_ticket SET talk_at = now(), updated_at = now() WHERE id = $1 AND talk_at IS NULL RETURNING 1`, [own.id]);
    if (r.rows.length === 0) throw conflict('The team already knows you want to talk. They will follow up with you.', { code: 'HOLO_ALREADY_ASKED' });
    // What Komobi settled alone reaches the team with this.
    if (now.status === 'solved') {
      await tx.query(`UPDATE holo_ticket SET kind = 'talk', status = 'new', finished_at = NULL, due_at = NULL, confirmed_at = NULL WHERE id = $1`, [now.id]);
      now.status = 'new';
    }
    if (now.id !== own.id) await tx.query(`UPDATE holo_ticket SET talk_at = COALESCE(talk_at, now()), updated_at = now() WHERE id = $1`, [now.id]);
    await addEvent(tx, { ticketId: now.id, kind: 'contact', body: text, visible: true, onlyFor: user.id, author: user });
    return { ...now, reporter_name: user.name };
  });
  await logAdminEvent({ actorId: user.id, entity: 'holo_ticket', entityId: asked.id, action: 'holo_contact_asked', after: snapshot(asked) });
  afterReply(tellTeam('talk', asked, user.id, text, String(Date.now())));
  return myRequest(user.id, id);
}

/** Still happening: a fix that did not hold, within a week of it. */
export async function stillHappening(user: SessionPrincipal, id: string, note: string | null): Promise<HoloMineDetail> {
  const text = clip(note, 2000);
  const row = await withTransaction(async (tx) => {
    const first = await ownTicket(user.id, id, tx);
    const now = await lockTicket(tx, first.now.id);
    if (!holoMayReopen({ kind: now.kind, status: now.status, finished_at: iso(now.finished_at) })) {
      throw conflict(`This one can no longer be reopened. If it is still happening, send a new report: a fix can be reopened for ${HOLO_REOPEN_DAYS} days.`, { code: 'HOLO_REOPEN_CLOSED' });
    }
    const due = await fixDue(new Date(), tx);
    await tx.query(
      `UPDATE holo_ticket SET status = 'new', finished_at = NULL, due_at = $2, warned_soon_at = NULL, warned_late_at = NULL, updated_at = now() WHERE id = $1`,
      [now.id, due],
    );
    await addEvent(tx, { ticketId: now.id, kind: 'reopened', body: text, visible: true, onlyFor: user.id, detail: { due_at: due.toISOString() }, author: user });
    return { ...now, status: 'new' as const, due_at: due, reporter_name: user.name };
  });
  await logAdminEvent({ actorId: user.id, entity: 'holo_ticket', entityId: row.id, action: 'holo_ticket_reopened', after: snapshot(row) });
  afterReply(tellTeam(holoEventFor(row.kind, row.blocking), row, user.id, 'Still happening after the fix', String(Date.now())));
  return myRequest(user.id, id);
}

// ── The inbox ────────────────────────────────────────────────────────────────

const INBOX_MAX = 1000;

export async function listHoloInbox(p: SessionPrincipal): Promise<HoloInbox> {
  const access = await assertReadInbox(p);
  // Under `npm run dev` no cron runs; reading the inbox does its work too.
  await sweepHolo();
  const [t, members, s, trial] = await Promise.all([
    query<Row>(`${TICKET_SQL} WHERE h.merged_into IS NULL AND h.check_state IS DISTINCT FROM 'checking' ORDER BY (h.finished_at IS NOT NULL), h.created_at DESC LIMIT ${INBOX_MAX}`),
    team(),
    setting(),
    query<{ n: number }>(
      `SELECT count(*)::int AS n FROM holo_trial t JOIN principal p ON p.id = t.principal_id
        WHERE p.status <> 'disabled' AND NOT EXISTS (SELECT 1 FROM innovation_team i WHERE i.principal_id = t.principal_id)`,
    ),
  ]);
  return {
    access,
    tickets: t.rows.map(toTicket),
    team: members.map(({ id, name }) => ({ id, name })),
    everyone: s.everyone,
    trial: trial.rows[0]?.n ?? 0,
    teams_error: s.teams_error,
  };
}

export async function holoTicket(p: SessionPrincipal, id: string): Promise<HoloTicketDetail> {
  await assertReadInbox(p);
  const r = await rowById(id);
  const [ev, merged] = await Promise.all([
    query<EventRow>(`SELECT id, kind, body, detail, author_name, visible, created_at FROM holo_event WHERE ticket_id = $1 ORDER BY id`, [r.id]),
    query<Row>(`${TICKET_SQL} WHERE h.merged_into = $1 ORDER BY h.created_at`, [r.id]),
  ]);
  return {
    ...toTicket(r),
    answers: r.answers,
    last_message: r.last_message,
    browser: r.browser,
    has_picture: r.picture_key !== null,
    events: ev.rows.map(toEvent),
    holo: r.found ? { message: '', steps: [], page: null, ...r.answer, found: r.found.found, where: r.found.where, sure: r.found.sure, problem: r.found.problem, confirmed: r.confirmed_at !== null } : null,
    merged: merged.rows.map((m) => ({ id: m.id, ref: m.ref, title: m.title, reporter: m.reporter_name, answers: m.answers, has_picture: m.picture_key !== null })),
  };
}

/** Whoever asked to talk has been answered, on this ticket and those in it. */
const clearTalk = (tx: Queryable, id: string) =>
  tx.query(`UPDATE holo_ticket SET talk_at = NULL WHERE (id = $1 OR merged_into = $1) AND talk_at IS NOT NULL RETURNING 1`, [id]);

/** A reply, with a new date for a bug when the fix needs longer. `new_date` is
    a day (YYYY-MM-DD): the promise then runs to 5 PM Eastern that day. */
export async function replyHolo(p: SessionPrincipal, id: string, body: string, newDate: string | null): Promise<HoloTicketDetail> {
  await assertTeam(p);
  const text = clip(body, 4000);
  if (!text) throw badRequest('Write the reply first');
  const due = newDate ? wallToInstant(`${newDate}T17:00`) : null;
  if (newDate && (!due || due.getTime() <= Date.now())) throw badRequest('Pick a date that is still ahead');
  const row = await withTransaction(async (tx) => {
    const t = await lockTicket(tx, id);
    if (due && (t.kind !== 'bug' || holoFinished(t.status))) throw badRequest('Only an open bug has a promised date');
    await clearTalk(tx, id);
    await tx.query(
      `UPDATE holo_ticket SET updated_at = now(), due_at = COALESCE($2, due_at),
              warned_soon_at = CASE WHEN $2::timestamptz IS NULL THEN warned_soon_at END,
              warned_late_at = CASE WHEN $2::timestamptz IS NULL THEN warned_late_at END
        WHERE id = $1`,
      [id, due],
    );
    await addEvent(tx, { ticketId: id, kind: 'reply', body: text, visible: true, detail: due ? { due_at: due.toISOString() } : {}, author: p });
    return t;
  });
  await logAdminEvent({
    actorId: p.id,
    entity: 'holo_ticket',
    entityId: id,
    action: 'holo_ticket_replied',
    after: { ...snapshot(row), reply: text, ...(due ? { new_date: holoDueText(due.toISOString()) } : {}) },
  });
  await tellPeople(id, (ref) => `The Innovation Team replied to ${ref}`, due ? `${text}\nUpdate by ${holoDueText(due.toISOString())}` : text, p.id);
  return holoTicket(p, id);
}

export async function patchHolo(p: SessionPrincipal, id: string, patch: HoloTicketPatch): Promise<HoloTicketDetail> {
  await assertTeam(p);
  const note = clip(patch.note, 2000);
  const { before, after, moved } = await withTransaction(async (tx) => {
    const was = await lockTicket(tx, id);
    const kind = patch.kind ?? was.kind;
    const status = patch.status ?? holoStatusAfterKind(was.status, kind);
    if (!HOLO_STATUSES[kind].includes(status)) throw badRequest(`${HOLO_KIND_LABEL[kind]} requests have no status ${HOLO_STATUS_LABEL[status]}`);
    const changed = status !== was.status;
    if (changed && holoStatusNeedsReason(status) && !note) {
      throw badRequest(`Write a short explanation: ${was.reporter_name} receives it with "${HOLO_STATUS_LABEL[status]}"`);
    }
    let owner: { id: string; name: string } | null | undefined;
    if (patch.owner_id !== undefined) {
      owner = patch.owner_id === null ? null : (await team(tx)).find((m) => m.id === patch.owner_id);
      if (owner === undefined) throw badRequest('The owner must be on the Innovation Team');
    }
    // The clock belongs to a bug: it starts when something becomes one, and
    // again when a finished one is opened.
    const restarts = kind === 'bug' && !holoFinished(status) && (was.kind !== 'bug' || holoFinished(was.status));
    const due = kind !== 'bug' ? null : restarts ? await fixDue(new Date(), tx) : was.due_at;
    await tx.query(
      `UPDATE holo_ticket SET kind = $2, status = $3, owner_id = $4, due_at = $5, updated_at = now(),
              finished_at = CASE WHEN $6 THEN COALESCE(CASE WHEN status = $3 THEN finished_at END, now()) END,
              warned_soon_at = CASE WHEN $7 THEN NULL ELSE warned_soon_at END,
              warned_late_at = CASE WHEN $7 THEN NULL ELSE warned_late_at END
        WHERE id = $1`,
      [id, kind, status, owner === undefined ? was.owner_id : (owner?.id ?? null), due, holoFinished(status), restarts],
    );
    if (kind !== was.kind) await addEvent(tx, { ticketId: id, kind: 'type', detail: { to: kind }, author: p });
    if (changed) {
      // Reading a note, and a type change resetting the status, are ours alone.
      const visible = status !== 'read' && patch.status !== undefined;
      await addEvent(tx, { ticketId: id, kind: 'status', body: note, visible, detail: { from: was.status, status }, author: p });
    }
    if (owner !== undefined && (owner?.id ?? null) !== was.owner_id) {
      await addEvent(tx, { ticketId: id, kind: 'owner', detail: { owner: owner?.name ?? null }, author: p });
    }
    if (patch.followed_up || (changed && holoFinished(status))) {
      const cleared = await clearTalk(tx, id);
      if (patch.followed_up && cleared.rows.length > 0) await addEvent(tx, { ticketId: id, kind: 'followed_up', author: p });
    }
    return { before: was, after: await rowById(id, tx), moved: changed && patch.status !== undefined };
  });
  const audit = (r: Row): Snapshot => ({ ...snapshot(r), owner: r.owner_name ?? 'No owner', wants_to_talk: r.talk_at !== null });
  const [b, a] = [audit(before), audit(after)];
  if (JSON.stringify(b) !== JSON.stringify(a)) {
    await logAdminEvent({ actorId: p.id, entity: 'holo_ticket', entityId: id, action: 'holo_ticket_changed', before: b, after: note ? { ...a, note } : a });
  }
  if (moved && after.status !== 'read' && after.status !== 'new') {
    await tellPeople(id, (ref) => `${ref} is ${HOLO_STATUS_LABEL[after.status].toLowerCase()}`, note ?? STATUS_BODY[after.status] ?? null, p.id);
  }
  return holoTicket(p, id);
}

const STATUS_BODY: Partial<Record<HoloStatus, string>> = {
  fixed: `If it is still happening, open the request in Komobi and click Still happening. You can do that for ${HOLO_REOPEN_DAYS} days.`,
  in_progress: 'The Innovation Team is working on it.',
  planned: 'The Innovation Team plans to add it to OBI.',
  done: 'It is in OBI now.',
};

/** `id` becomes part of `intoId`; both people read the one status from then on. */
export async function mergeHolo(p: SessionPrincipal, id: string, intoId: string): Promise<HoloTicketDetail> {
  await assertTeam(p);
  if (id === intoId) throw badRequest('Pick another request to merge into');
  const { from, into } = await withTransaction(async (tx) => {
    // Always in the same order, so two merges cannot wait on each other.
    const rows = new Map<string, Row>();
    for (const x of [id, intoId].sort()) rows.set(x, await lockTicket(tx, x));
    const a = rows.get(id)!;
    const b = rows.get(intoId)!;
    if (holoFinished(b.status)) throw conflict(`${b.ref} is already finished. Merge into an open request.`, { code: 'HOLO_MERGE_FINISHED' });
    await mergeInto(tx, a, b, p);
    return { from: a, into: b };
  });
  await logAdminEvent({ actorId: p.id, entity: 'holo_ticket', entityId: id, action: 'holo_ticket_merged', before: snapshot(from), after: { ...snapshot(from), merged_into: into.ref } });
  return holoTicket(p, intoId);
}

/** Both rows are locked by the caller. */
async function mergeInto(tx: Queryable, a: Row, b: Row, author: { id: string | null; name: string }): Promise<void> {
  await tx.query(`UPDATE holo_ticket SET merged_into = $2, merged_at = now(), updated_at = now() WHERE id = $1 OR merged_into = $1`, [a.id, b.id]);
  await tx.query(
    `UPDATE holo_ticket SET updated_at = now(), blocking = blocking OR $2, talk_at = COALESCE(talk_at, $3),
            due_at = CASE WHEN kind = 'bug' THEN LEAST(due_at, $4) ELSE due_at END WHERE id = $1`,
    [b.id, a.blocking && b.kind === 'bug', a.talk_at, a.kind === 'bug' && !holoFinished(a.status) ? a.due_at : null],
  );
  await addEvent(tx, { ticketId: b.id, kind: 'merged', detail: { ref: a.ref }, author });
  await addEvent(tx, { ticketId: a.id, kind: 'merged', detail: { ref: b.ref }, author });
}

export async function exportHolo(p: SessionPrincipal): Promise<string> {
  await assertReadInbox(p);
  const r = await query<Row & { into_ref: string | null; last_reply: string | null }>(
    `SELECT x.*, (SELECT ref FROM holo_ticket i WHERE i.id = x.merged_into) AS into_ref,
            (SELECT body FROM holo_event e WHERE e.ticket_id = x.id AND e.kind = 'reply' ORDER BY e.id DESC LIMIT 1) AS last_reply
       FROM (${TICKET_SQL}) x WHERE x.check_state IS DISTINCT FROM 'checking' ORDER BY x.created_at DESC`,
  );
  await logAdminEvent({ actorId: p.id, entity: 'export', entityId: p.id, action: 'holo_exported', after: { name: 'Innovation inbox', rows: r.rows.length } });
  const day = (d: Date | null) => (d ? holoDueText(d.toISOString()) : '');
  return toCsv(
    ['Request', 'Type', 'Status', 'Title', 'What they wrote', 'From', 'Work order', 'Page', 'Stops their work', 'Owner', 'Asked by', 'What Komobi said', 'What Komobi found', 'Merged into', 'Wants to talk', 'Sent (ET)', 'Due (ET)', 'Finished (ET)', 'Last reply'],
    r.rows.map((t) => [
      t.ref,
      HOLO_KIND_LABEL[t.kind],
      HOLO_STATUS_LABEL[t.status],
      t.title,
      holoAnswerLines(t.ref, t.answers).map((l) => `${l.label} ${l.text}`).join('\n'),
      t.reporter_name,
      t.wo_number,
      t.page,
      t.kind === 'bug' ? (t.blocking ? 'Yes' : 'No') : '',
      t.owner_name ?? '',
      t.asked,
      t.said ? HOLO_SAID[t.said].label : '',
      [t.found?.found, t.found?.problem].filter(Boolean).join('\n'),
      t.into_ref ?? '',
      t.talk_at ? 'Yes' : '',
      day(t.created_at),
      day(t.due_at),
      day(t.finished_at),
      t.last_reply ?? '',
    ]),
  );
}

// ── The clock ────────────────────────────────────────────────────────────────

/** Warns the team once with 12 hours left on a bug and once when its time has
    passed. Every 10 minutes from the cron and on each read of the inbox; the
    conditional UPDATE is what makes each warning go out once. Never throws. */
export async function sweepHolo(): Promise<{ soon: number; late: number }> {
  const out = { soon: 0, late: 0 };
  try {
    await endLateChecks();
    const open = `merged_into IS NULL AND kind = 'bug' AND finished_at IS NULL`;
    const late = await query<{ id: string }>(
      `UPDATE holo_ticket SET warned_late_at = now(), warned_soon_at = COALESCE(warned_soon_at, now())
        WHERE ${open} AND warned_late_at IS NULL AND due_at <= now() RETURNING id`,
    );
    const soon = await query<{ id: string }>(
      `UPDATE holo_ticket SET warned_soon_at = now()
        WHERE ${open} AND warned_soon_at IS NULL AND due_at > now() AND due_at <= now() + interval '${HOLO_SOON_HOURS} hours' RETURNING id`,
    );
    for (const [event, rows] of [['overdue', late.rows], ['due_soon', soon.rows]] as const) {
      for (const { id } of rows) {
        const r = await rowById(id);
        await tellTeam(event, r, null, null, iso(r.due_at) ?? '');
        out[event === 'overdue' ? 'late' : 'soon'] += 1;
      }
    }
  } catch (e) {
    console.warn('[holo] the clock could not be checked:', e instanceof Error ? e.message : e);
  }
  return out;
}
