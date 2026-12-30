// 0210 · Teams messages (Elise, 2026-12-04). A check-in or check-out is posted
// to the group chats that take it (teamsGroupsFor), from the Teams account of
// the person who did it, whom their own Microsoft sign-in to OBI connected.
//
// Posting runs after the visit is saved and never undoes it. While viewing as
// someone, the message leaves from the REAL person's account, never the viewed
// one's. Somebody not connected checks in as usual; the log says so.

import {
  INTEGRATIONS_PERM_KEY,
  NTE_ANSWER_EMOJI,
  TEAMS_EVENTS,
  TEAMS_TIMING_GRANT,
  cicoTeamsHtml,
  nteTeamsHtml,
  parseTeamsChat,
  teamsHtml,
  teamsTimingIn,
  teamsTimingPermKey,
  type PermMap,
  type TeamsTiming,
  type TeamsTimingKind,
  type NteAnswer,
  type CheckOutOutcome,
  type TeamsEvent,
  type TeamsGroup,
  type TeamsOverview,
  type TeamsRoute,
  teamsGroupsFor,
  type VisitRequestAction,
} from '@theone/shared';
import { config } from '../config.js';
import { currentAuditContext, query } from '../db.js';
import { ApiError } from '../errors.js';
import { TeamsError, openTeamsToken, postTeamsChat, reactInTeams, replyInTeams, sealTeamsToken, teamsTokens } from '../lib/teamsApi.js';
import { logAdminEvent } from './adminAudit.js';
import { billingEntities } from './clientTeams.js';
import { integrationOnNow } from './integrations.js';
import { requirePerm, type PermissionBearer } from './permissions.js';

type Person = PermissionBearer & { id: string };

// ── Connecting ───────────────────────────────────────────────────────────────

/** Signing in to OBI with Microsoft is what connects Teams: there is nothing to
    click. Never stops a sign-in. */
export async function connectTeamsAtSignIn(principalId: string, account: string, refreshToken: string | null): Promise<void> {
  if (!refreshToken) return;
  try {
    access.delete(principalId);
    await query(
      `INSERT INTO teams_connection (principal_id, account, refresh_token) VALUES ($1, $2, $3)
       ON CONFLICT (principal_id) DO UPDATE SET account = EXCLUDED.account, refresh_token = EXCLUDED.refresh_token, connected_at = now()`,
      [principalId, account, sealTeamsToken(refreshToken)],
    );
  } catch (e) {
    console.warn('[teams] not connected at sign-in:', (e as Error).message);
  }
}

// ── Posting ──────────────────────────────────────────────────────────────────

/** Short-lived access tokens, per person, on this instance. */
const access = new Map<string, { token: string; until: number }>();

async function accessTokenFor(principalId: string): Promise<string> {
  const row = await query<{ refresh_token: string }>(`SELECT refresh_token FROM teams_connection WHERE principal_id = $1`, [principalId]);
  const sealed = row.rows[0]?.refresh_token;
  if (!sealed) throw new TeamsError('Has to sign out of OBI and sign in again with Microsoft');
  const hit = access.get(principalId);
  if (hit && hit.until > Date.now()) return hit.token;
  const t = await teamsTokens(openTeamsToken(sealed));
  if (t.refreshToken) {
    // Only over the one just used: a person who signed in again meanwhile keeps theirs.
    await query(`UPDATE teams_connection SET refresh_token = $2 WHERE principal_id = $1 AND refresh_token = $3`, [
      principalId,
      sealTeamsToken(t.refreshToken),
      sealed,
    ]);
  }
  access.set(principalId, { token: t.accessToken, until: Date.now() + (t.expiresIn - 300) * 1000 });
  return t.accessToken;
}

/**
 * Post a check-in / check-out (or the request for one) to the groups that take
 * it. Answers the sentence to show the person when their message was refused,
 * else null. Never throws.
 */
export async function postVisitToTeams(
  taskId: string,
  v: { action: VisitRequestAction; outcome: CheckOutOutcome | null; note: string | null; visitId: string },
  actorId: string,
  /** Posted after an approval: from the person who asked, not who approved. */
  from?: string,
): Promise<string | null> {
  try {
    if (!(await groupsTaking(v.action))) return null;
    // Client and FM are the same company here; ClickUp's FM is filled from Client.
    const wo = await query<{ name: string; entity: string | null; fm: string | null; tl: string | null; atl: string | null; tech: string | null; tech_phone: string | null }>(
      `SELECT COALESCE(NULLIF(btrim(t.ext_name), ''), t.wo_number) AS name,
              COALESCE(NULLIF(btrim(t.fields->>'21. Comp'), ''), t.billing_entity) AS entity,
              COALESCE(NULLIF(btrim(t.fields->>'Client'), ''), t.client, t.fields->>'22. FM') AS fm,
              t.fields->>'TL' AS tl, t.fields->>'ATL' AS atl,
              v.tech_name AS tech, v.tech_phone
         FROM task t LEFT JOIN wo_visit v ON v.id = $2 AND v.task_id = t.id
        WHERE t.id = $1`,
      [taskId, v.visitId],
    );
    if (!wo.rows[0]) return null;
    const { name: workOrder, entity, fm, tl, atl, tech, tech_phone: techPhone } = wo.rows[0];
    const html = cicoTeamsHtml({ ...v, workOrder, entity, fm, tech, techPhone });
    return await postToGroups(taskId, v.action, html, actorId, { entity, tl, atl }, from);
  } catch (e) {
    console.warn('[teams] could not post:', (e as Error).message);
    return null;
  }
}

/** The groups that are on and tick this event, or null when nothing can post. */
async function groupsTaking(event: TeamsEvent): Promise<(TeamsRoute & { name: string; chat_id: string })[] | null> {
  if (!config.entra || !(await integrationOnNow('teams'))) return null;
  const on = await query<TeamsRoute & { name: string; chat_id: string }>(
    `SELECT name, chat_id, entity, from_hour, to_hour, tl, atl, people::text[] AS people FROM teams_group WHERE enabled AND $1 = ANY(events) ORDER BY created_at`,
    [event],
  );
  return on.rows.length > 0 ? on.rows : null;
}

/** Whose Teams account an act posts from: while viewing as someone, the real one. */
export function teamsSender(actorId: string): string {
  return currentAuditContext()?.realActorId ?? actorId;
}

/** Post one message to the groups that take it, from the REAL person's account,
    and log each try. Answers the refusal sentence, else null. */
async function postToGroups(
  taskId: string,
  event: TeamsEvent,
  html: string,
  actorId: string,
  wo: { entity: string | null; tl: string | null; atl: string | null },
  from?: string,
): Promise<string | null> {
  {
    const on = await groupsTaking(event);
    if (!on) return null;
    const sender = from ?? teamsSender(actorId);
    const groups = teamsGroupsFor(on, { sender, entity: wo.entity, at: new Date(), tl: wo.tl, atl: wo.atl });
    if (groups.length === 0) return null;

    let token: string | null = null;
    let noToken: TeamsError | null = null;
    try {
      token = await accessTokenFor(sender);
    } catch (e) {
      noToken = asTeamsError(e);
    }
    const refused: string[] = noToken?.reconnect ? [noToken.message] : [];
    for (const g of groups) {
      let error = noToken?.message ?? null;
      let messageId: string | null = null;
      if (token) {
        try {
          messageId = await postTeamsChat(token, g.chat_id, html);
        } catch (e) {
          error = asTeamsError(e).message;
          refused.push(`${g.name}: ${error}`);
        }
      }
      await query(`INSERT INTO teams_message (task_id, principal_id, group_name, event, error, chat_id, message_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
        taskId,
        sender,
        g.name,
        event,
        error,
        g.chat_id,
        messageId,
      ]);
    }
    return refused.length > 0 ? `Saved, but not posted to Teams. ${refused.join('. ')}.` : null;
  }
}

/**
 * Elise, 2026-12-20 · an NTE increase request, as it is sent, from the account
 * of whoever sent it: the work order, the quote's text and its Total Cost.
 * Since 2026-12-23 that is Request increase on site (submitQuote); the old
 * Request NTE increase left the screen on 2026-12-03. Deciding it
 * answers this message (answerNteInTeams). Never throws.
 */
export async function postNteIncreaseToTeams(taskId: string, actor: Parameters<typeof import('./quotes.js').getQuote>[1], from?: string): Promise<string | null> {
  try {
    if (!(await groupsTaking('nte_increase'))) return null;
    const wo = await query<{
      name: string; entity: string | null; client: string | null; store: string | null; city: string | null; state: string | null;
      trade: string | null; tl: string | null; atl: string | null;
    }>(
      `SELECT COALESCE(NULLIF(btrim(ext_name), ''), wo_number) AS name,
              COALESCE(NULLIF(btrim(fields->>'21. Comp'), ''), billing_entity) AS entity,
              COALESCE(NULLIF(btrim(fields->>'Client'), ''), client) AS client,
              NULLIF(btrim(fields->>'Store'), '') AS store,
              COALESCE(NULLIF(btrim(fields->>'City'), ''), city) AS city,
              COALESCE(NULLIF(btrim(fields->>'State'), ''), state) AS state,
              COALESCE(NULLIF(btrim(fields->>'Trade'), ''), trade) AS trade,
              fields->>'TL' AS tl, fields->>'ATL' AS atl
         FROM task WHERE id = $1`,
      [taskId],
    );
    const t = wo.rows[0];
    if (!t) return null;
    const { getQuote } = await import('./quotes.js');
    const quote = await getQuote(taskId, actor).catch(() => null);
    const html = nteTeamsHtml({
      workOrder: t.name,
      client: t.client,
      store: t.store,
      city: t.city,
      state: t.state,
      trade: t.trade,
      quoteText: quote ? (quote.summary.pinned ?? quote.summary.auto) : null,
      totalCost: quote?.totals.total_cost ?? null,
      costTbd: quote?.is_cost_tbd === true,
    });
    return await postToGroups(taskId, 'nte_increase', html, actor.id, t, from);
  } catch (e) {
    console.warn('[teams] could not post the NTE increase:', (e as Error).message);
    return null;
  }
}

export interface NteMessage {
  id: string;
  group_name: string;
  chat_id: string;
  message_id: string;
  decision: NteAnswer | null;
  decided_by: string | null;
}

/**
 * The NTE increase message a decision on the quote answers, read BEFORE the
 * decision (sending back clears submitted_at): the newest one per group, posted
 * by the submission being decided. A quote decided straight from draft (a
 * manager unlocked it and corrected it) answers its last ask while nobody has
 * and it is still above the NTE. A request typed by hand in Teams is unknown to
 * OBI and gets nothing (Elise, 2026-12-27). Never throws.
 */
export async function nteMessagesToAnswer(taskId: string, aboveNte: boolean): Promise<NteMessage[]> {
  try {
    const r = await query<NteMessage>(
      `SELECT m.id::text AS id, m.group_name, m.chat_id, m.message_id, m.decision, m.decided_by::text AS decided_by
         FROM (SELECT DISTINCT ON (chat_id) *
                 FROM teams_message
                WHERE task_id = $1 AND event = 'nte_increase' AND message_id IS NOT NULL
                ORDER BY chat_id, created_at DESC) m
         JOIN quote q ON q.task_id = m.task_id
        WHERE CASE WHEN q.status = 'draft' THEN $2::boolean AND m.decision IS NULL
                   ELSE m.created_at >= q.submitted_at END`,
      [taskId, aboveNte],
    );
    return r.rows;
  } catch (e) {
    console.warn('[teams] could not read the NTE increase message:', (e as Error).message);
    return [];
  }
}

/**
 * Elise, 2026-12-27 · the manager's answer on the NTE increase message, from
 * their own account: a thumbs up for Mark as correct, an X for Send back to
 * dispatcher, and their note as a reply quoting the message. After the decision
 * committed. The reaction and the reply each have their own switch in Admin ›
 * Integrations (off until turned on). Answers the sentence to show them when Teams did not take it, else
 * null. Never throws.
 */
export async function answerNteInTeams(messages: NteMessage[], decision: NteAnswer, note: string | null, actorId: string): Promise<string | null> {
  if (messages.length === 0) return null;
  try {
    const text = (await integrationOnNow('teams_nte_reply')) ? note?.trim() : '';
    const react = await integrationOnNow('teams_nte_reaction');
    if (!react && !text) return null;
    const on = await groupsTaking('nte_increase');
    const open = messages.filter((m) => on?.some((g) => g.chat_id === m.chat_id));
    if (open.length === 0) return null;
    const sender = currentAuditContext()?.realActorId ?? actorId;
    let token: string | null = null;
    let noToken: string | null = null;
    try {
      token = await accessTokenFor(sender);
    } catch (e) {
      noToken = asTeamsError(e).message;
    }
    const refused: string[] = noToken ? [noToken] : [];
    for (const m of open) {
      const problems: string[] = noToken ? [noToken] : [];
      if (token) {
        const t = token;
        // Approved earlier and sent back now, by the same person: one reaction stands.
        if (react && m.decision && m.decision !== decision && m.decided_by === sender) {
          await reactInTeams(t, m.chat_id, m.message_id, NTE_ANSWER_EMOJI[m.decision], true).catch(() => undefined);
        }
        // The reaction and the reply stand alone: one refused does not stop the other.
        for (const act of [
          ...(react ? [() => reactInTeams(t, m.chat_id, m.message_id, NTE_ANSWER_EMOJI[decision])] : []),
          ...(text ? [() => replyInTeams(t, m.chat_id, m.message_id, teamsHtml(text))] : []),
        ]) {
          try {
            await act();
          } catch (e) {
            const why = asTeamsError(e).message;
            if (!problems.includes(why)) problems.push(why);
          }
        }
        refused.push(...problems.map((p) => `${m.group_name}: ${p}`));
      }
      await query(`UPDATE teams_message SET decision = $2, decided_by = $3, decided_at = now(), decision_error = $4 WHERE id = $1`, [
        m.id,
        decision,
        sender,
        problems.join('. ') || null,
      ]);
    }
    return refused.length > 0 ? `Saved, but your answer did not reach the Teams group. ${refused.join('. ')}.` : null;
  } catch (e) {
    console.warn('[teams] could not answer the NTE increase:', (e as Error).message);
    return null;
  }
}

function asTeamsError(e: unknown): TeamsError {
  if (e instanceof TeamsError) return e;
  console.warn('[teams]', (e as Error).message);
  return new TeamsError('Something went wrong in OBI');
}

// ── Admin › Integrations › Microsoft Teams ───────────────────────────────────

export interface TeamsGroupInput {
  name?: string;
  chat?: string;
  events?: TeamsEvent[];
  enabled?: boolean;
  entity?: string | null;
  from_hour?: number | null;
  to_hour?: number | null;
  tl?: string | null;
  atl?: string | null;
}

const GROUP_COLS = `id::text AS id, name, chat_id, events, enabled, entity, from_hour, to_hour, tl, atl,
  ARRAY(SELECT display_name FROM principal WHERE principal.id = ANY(teams_group.people) ORDER BY 1) AS people`;

export async function teamsOverview(viewer: Person): Promise<TeamsOverview> {
  requirePerm(viewer, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [entities, connected, groups, recent, seats, timing] = await Promise.all([
    billingEntities(),
    query<{ n: number }>(`SELECT count(*)::int AS n FROM teams_connection`),
    query<TeamsGroup>(`SELECT ${GROUP_COLS} FROM teams_group ORDER BY created_at`),
    query<TeamsOverview['recent'][number]>(
      `SELECT m.id::text AS id, m.created_at AS at, p.display_name AS who, m.group_name, m.event, t.wo_number, m.error
         FROM teams_message m
         LEFT JOIN principal p ON p.id = m.principal_id
         LEFT JOIN task t ON t.id = m.task_id
        ORDER BY m.created_at DESC LIMIT 20`,
    ),
    query<{ role: string; name: string }>(
      `SELECT role, display_name AS name FROM principal
        WHERE role IN ('tl', 'atl') AND status <> 'disabled' AND kind <> 'service' ORDER BY display_name`,
    ),
    teamsTimingRows(),
  ]);
  return {
    entities,
    tls: seats.rows.filter((r) => r.role === 'tl').map((r) => r.name),
    atls: seats.rows.filter((r) => r.role === 'atl').map((r) => r.name),
    connected: connected.rows[0].n,
    timing,
    groups: groups.rows,
    recent: recent.rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() })),
  };
}

/** 2026-12-30 · when each role's, and each person's, messages go out. */
async function teamsTimingRows(): Promise<TeamsOverview['timing']> {
  const [roles, people] = await Promise.all([
    query<{ code: string; label: string; permissions: PermMap }>(`SELECT code, label, permissions FROM role WHERE code <> 'service' ORDER BY label`),
    query<{ id: string; name: string; role: string | null; overrides: PermMap | null }>(
      `SELECT id::text AS id, display_name AS name, role, permission_overrides AS overrides FROM principal
        WHERE kind = 'human' AND status <> 'disabled' ORDER BY display_name`,
    ),
  ]);
  return {
    roles: roles.rows.map((r) => ({
      code: r.code,
      label: r.label,
      cico: teamsTimingIn(r.permissions, 'cico') ?? 'clicked',
      increase: teamsTimingIn(r.permissions, 'increase') ?? 'clicked',
    })),
    people: people.rows.map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      cico: teamsTimingIn(p.overrides, 'cico'),
      increase: teamsTimingIn(p.overrides, 'increase'),
    })),
  };
}

/** The same entries Roles and Adjust write, so either place shows the other's. */
export async function saveTeamsTiming(
  actor: Person,
  target: { role?: string; principal_id?: string },
  kind: TeamsTimingKind,
  when: TeamsTiming | null,
): Promise<void> {
  requirePerm(actor, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  const key = teamsTimingPermKey(kind);
  if (target.principal_id) {
    const { setUserOverrideGrant } = await import('./users.js');
    await setUserOverrideGrant(target.principal_id, key, 'create', when === null ? null : when === 'clicked', actor.id, actor.isSuperAdmin === true);
    return;
  }
  const role = await query<{ id: string; permissions: PermMap }>(`SELECT id::text AS id, permissions FROM role WHERE code = $1 AND code <> 'service'`, [target.role ?? '']);
  if (!role.rows[0]) throw new ApiError('NOT_FOUND', 'That role was removed');
  const permissions = { ...role.rows[0].permissions };
  if (when === null) delete permissions[key];
  else permissions[key] = { ...TEAMS_TIMING_GRANT[when] };
  const { updateRole } = await import('./roles.js');
  await updateRole(role.rows[0].id, { permissions }, actor.id);
}

/** Add a group (no id), or change one. A new group starts off. */
export async function saveTeamsGroup(actor: Person, id: string | null, input: TeamsGroupInput): Promise<void> {
  requirePerm(actor, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  const before = id ? (await query<TeamsGroup>(`SELECT ${GROUP_COLS} FROM teams_group WHERE id = $1`, [id])).rows[0] : undefined;
  if (id && !before) throw new ApiError('NOT_FOUND', 'That group was removed');
  let chatId = before?.chat_id ?? '';
  if (!before || input.chat !== undefined) {
    const chat = parseTeamsChat(input.chat ?? '');
    if ('problem' in chat) throw new ApiError('BAD_REQUEST', chat.problem);
    chatId = chat.id;
  }
  const next = {
    name: (input.name ?? before?.name ?? '').trim(),
    chat_id: chatId,
    events: input.events ?? before?.events ?? [...TEAMS_EVENTS],
    enabled: input.enabled ?? before?.enabled ?? false,
    entity: input.entity !== undefined ? input.entity?.trim() || null : (before?.entity ?? null),
    from_hour: input.from_hour !== undefined ? input.from_hour : (before?.from_hour ?? null),
    to_hour: input.to_hour !== undefined ? input.to_hour : (before?.to_hour ?? null),
    tl: input.tl !== undefined ? input.tl?.trim() || null : (before?.tl ?? null),
    atl: input.atl !== undefined ? input.atl?.trim() || null : (before?.atl ?? null),
  };
  if (!next.name) throw new ApiError('BAD_REQUEST', 'Give the group a name');
  const taken = await query(`SELECT 1 FROM teams_group WHERE chat_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)`, [chatId, id]);
  if (taken.rows.length > 0) throw new ApiError('CONFLICT', 'That Teams group is already on the list');
  const values = [next.name, next.chat_id, next.events, next.enabled, next.entity, next.from_hour, next.to_hour, next.tl, next.atl];
  if (id) {
    await query(
      `UPDATE teams_group SET name = $1, chat_id = $2, events = $3, enabled = $4, entity = $5, from_hour = $6, to_hour = $7, tl = $8, atl = $9, updated_at = now() WHERE id = $10`,
      [...values, id],
    );
  } else {
    await query(
      `INSERT INTO teams_group (name, chat_id, events, enabled, entity, from_hour, to_hour, tl, atl, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [...values, actor.id],
    );
  }
  await logAdminEvent({
    actorId: actor.id,
    entity: 'integration',
    entityId: 'teams',
    action: before ? 'teams_group_updated' : 'teams_group_added',
    before: before ? { ...before } : null,
    after: next,
  });
}

export async function removeTeamsGroup(actor: Person, id: string): Promise<void> {
  requirePerm(actor, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  const r = await query<TeamsGroup>(`DELETE FROM teams_group WHERE id = $1 RETURNING ${GROUP_COLS}`, [id]);
  if (!r.rows[0]) return;
  await logAdminEvent({ actorId: actor.id, entity: 'integration', entityId: 'teams', action: 'teams_group_removed', before: { ...r.rows[0] } });
}
