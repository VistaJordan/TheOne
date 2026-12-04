// 0210 · Teams messages (Elise, 2026-12-04). A check-in or check-out is posted
// to the group chats that take it (teamsGroupsFor), from the Teams account of
// the person who did it, whom their own Microsoft sign-in to OBI connected.
//
// Posting runs after the visit is saved and never undoes it. While viewing as
// someone, the message leaves from the REAL person's account, never the viewed
// one's. Somebody not connected checks in as usual; the log says so.

import {
  INTEGRATIONS_PERM_KEY,
  TEAMS_EVENTS,
  cicoTeamsText,
  parseTeamsChat,
  teamsHtml,
  type CheckOutOutcome,
  type TeamsEvent,
  type TeamsGroup,
  type TeamsMe,
  type TeamsOverview,
  type TeamsRoute,
  teamsGroupsFor,
  type VisitRequestAction,
} from '@theone/shared';
import { config } from '../config.js';
import { currentAuditContext, query } from '../db.js';
import { ApiError } from '../errors.js';
import { TeamsError, openTeamsToken, postTeamsChat, sealTeamsToken, teamsTokens } from '../lib/teamsApi.js';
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

export async function teamsMe(userId: string): Promise<TeamsMe> {
  const r = await query<{ paused: boolean }>(
    `SELECT paused FROM teams_connection
      WHERE principal_id = $1 AND EXISTS (SELECT 1 FROM teams_group WHERE enabled AND (people = '{}' OR $1 = ANY(people)))`,
    [userId],
  );
  const row = r.rows[0];
  return { available: Boolean(row) && config.entra !== null && (await integrationOnNow('teams')), paused: row?.paused ?? false };
}

/** Turn one's own messages off or on again. */
export async function pauseTeams(userId: string, paused: boolean): Promise<void> {
  const r = await query<{ account: string }>(
    `UPDATE teams_connection SET paused = $2 WHERE principal_id = $1 AND paused <> $2 RETURNING account`,
    [userId, paused],
  );
  if (!r.rows[0]) return;
  await logAdminEvent({
    actorId: userId,
    entity: 'principal',
    entityId: userId,
    action: paused ? 'teams_turned_off' : 'teams_turned_on',
    after: { name: r.rows[0].account },
  });
}

// ── Posting ──────────────────────────────────────────────────────────────────

/** Short-lived access tokens, per person, on this instance. */
const access = new Map<string, { token: string; until: number }>();

async function accessTokenFor(principalId: string): Promise<string> {
  // The row is read even with a token in hand: they may have turned it off.
  const row = await query<{ refresh_token: string; paused: boolean }>(
    `SELECT refresh_token, paused FROM teams_connection WHERE principal_id = $1`,
    [principalId],
  );
  const sealed = row.rows[0]?.refresh_token;
  if (!sealed) throw new TeamsError('Has to sign out of OBI and sign in again with Microsoft');
  if (row.rows[0].paused) throw new TeamsError('Turned their Teams messages off');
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
  v: { action: VisitRequestAction; outcome: CheckOutOutcome | null; note: string },
  actorId: string,
): Promise<string | null> {
  try {
    if (!config.entra || !(await integrationOnNow('teams'))) return null;
    const on = await query<TeamsRoute & { name: string; chat_id: string }>(
      `SELECT name, chat_id, entity, from_hour, to_hour, people::text[] AS people FROM teams_group WHERE enabled AND $1 = ANY(events) ORDER BY created_at`,
      [v.action],
    );
    if (on.rows.length === 0) return null;
    // Client and FM are the same company here; ClickUp's FM is filled from Client.
    const wo = await query<{ name: string; entity: string | null; fm: string | null }>(
      `SELECT COALESCE(NULLIF(btrim(ext_name), ''), wo_number) AS name,
              COALESCE(NULLIF(btrim(fields->>'21. Comp'), ''), billing_entity) AS entity,
              COALESCE(NULLIF(btrim(fields->>'Client'), ''), client, fields->>'22. FM') AS fm
         FROM task WHERE id = $1`,
      [taskId],
    );
    if (!wo.rows[0]) return null;
    const { name: workOrder, entity, fm } = wo.rows[0];
    const html = teamsHtml(cicoTeamsText({ ...v, workOrder, entity, fm }));
    const sender = currentAuditContext()?.realActorId ?? actorId;
    const groups = teamsGroupsFor(on.rows, { sender, entity, at: new Date() });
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
      if (token) {
        try {
          await postTeamsChat(token, g.chat_id, html);
        } catch (e) {
          error = asTeamsError(e).message;
          refused.push(`${g.name}: ${error}`);
        }
      }
      await query(`INSERT INTO teams_message (task_id, principal_id, group_name, event, error) VALUES ($1, $2, $3, $4, $5)`, [
        taskId,
        sender,
        g.name,
        v.action,
        error,
      ]);
    }
    return refused.length > 0 ? `Saved, but not posted to Teams. ${refused.join('. ')}.` : null;
  } catch (e) {
    console.warn('[teams] could not post:', (e as Error).message);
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
}

const GROUP_COLS = `id::text AS id, name, chat_id, events, enabled, entity, from_hour, to_hour,
  ARRAY(SELECT display_name FROM principal WHERE principal.id = ANY(teams_group.people) ORDER BY 1) AS people`;

export async function teamsOverview(viewer: Person): Promise<TeamsOverview> {
  requirePerm(viewer, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [entities, connected, groups, recent] = await Promise.all([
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
  ]);
  return {
    entities,
    connected: connected.rows[0].n,
    groups: groups.rows,
    recent: recent.rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() })),
  };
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
  };
  if (!next.name) throw new ApiError('BAD_REQUEST', 'Give the group a name');
  const taken = await query(`SELECT 1 FROM teams_group WHERE chat_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)`, [chatId, id]);
  if (taken.rows.length > 0) throw new ApiError('CONFLICT', 'That Teams group is already on the list');
  const values = [next.name, next.chat_id, next.events, next.enabled, next.entity, next.from_hour, next.to_hour];
  if (id) {
    await query(`UPDATE teams_group SET name = $1, chat_id = $2, events = $3, enabled = $4, entity = $5, from_hour = $6, to_hour = $7, updated_at = now() WHERE id = $8`, [...values, id]);
  } else {
    await query(`INSERT INTO teams_group (name, chat_id, events, enabled, entity, from_hour, to_hour, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [...values, actor.id]);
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
