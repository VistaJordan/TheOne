// 0210 · Teams messages (Elise, 2026-12-04). A check-in or check-out is posted
// to every group chat that is on and ticks it, from the Teams account of the
// person who did it. Each person connects once (account menu › Connect Teams):
// the same Microsoft round trip as signing in, with ChatMessage.Send added.
//
// Posting runs after the visit is saved and never undoes it. While viewing as
// someone, the message leaves from the REAL person's account, never the viewed
// one's. Somebody who has not connected checks in as usual; the log says so.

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
  type VisitRequestAction,
} from '@theone/shared';
import { createPkce, randomToken, verifyIdToken } from '../auth/entra.js';
import { config } from '../config.js';
import { currentAuditContext, query } from '../db.js';
import { ApiError } from '../errors.js';
import { TEAMS_SCOPE, TeamsError, openTeamsToken, postTeamsChat, sealTeamsToken, teamsTokens } from '../lib/teamsApi.js';
import { logAdminEvent } from './adminAudit.js';
import { storeAuthTransaction, type AuthTransaction } from './auth.js';
import { integrationOnNow } from './integrations.js';
import { requirePerm, type PermissionBearer } from './permissions.js';

type Person = PermissionBearer & { id: string };

// ── Connecting one's own account ─────────────────────────────────────────────

/** A state minted here comes back on the sign-in callback, which hands it to
    finishTeamsConnect. It names whose connection it is; the stored row it must
    match is ours, so it cannot be rewritten on the way. */
export const TEAMS_STATE_PREFIX = 't.';

export async function startTeamsConnect(user: { id: string; email: string | null }, returnTo: string): Promise<{ url: string }> {
  const cfg = config.entra;
  if (!cfg) throw new ApiError('CONFLICT', 'Microsoft sign-in is not set up on this server');
  const { verifier, challenge } = createPkce();
  const state = `${TEAMS_STATE_PREFIX}${user.id}.${randomToken()}`;
  const nonce = randomToken();
  await storeAuthTransaction({ state, codeVerifier: verifier, nonce, redirectTo: returnTo });
  const url = new URL(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    response_mode: 'query',
    scope: TEAMS_SCOPE,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(user.email ? { login_hint: user.email } : {}),
  }).toString();
  return { url: url.toString() };
}

/** The Microsoft account must be the person's own: the one they sign in to OBI
    with. Otherwise a link somebody else opened would post as them. */
export async function finishTeamsConnect(state: string, code: string, tx: AuthTransaction): Promise<void> {
  const principalId = state.split('.')[1];
  const t = await teamsTokens({ code, verifier: tx.codeVerifier });
  if (!t.idToken || !t.refreshToken) throw new TeamsError('Microsoft did not complete the connection');
  const who = await verifyIdToken(t.idToken, tx.nonce);
  const own = await query(
    `SELECT 1 FROM principal
      WHERE id = $1 AND kind = 'human' AND status <> 'disabled' AND (entra_oid = $2 OR lower(email) = $3)`,
    [principalId, who.oid, who.email],
  );
  if (own.rows.length === 0) throw new TeamsError(`${who.email} is not the account you use in OBI. Connect with your own Microsoft account`);
  await query(
    `INSERT INTO teams_connection (principal_id, account, refresh_token) VALUES ($1, $2, $3)
     ON CONFLICT (principal_id) DO UPDATE SET account = EXCLUDED.account, refresh_token = EXCLUDED.refresh_token, connected_at = now()`,
    [principalId, who.email, sealTeamsToken(t.refreshToken)],
  );
  access.delete(principalId);
  await logConnection(principalId, 'teams_connected', who.email);
}

export async function disconnectTeams(userId: string): Promise<void> {
  access.delete(userId);
  const r = await query<{ account: string }>(`DELETE FROM teams_connection WHERE principal_id = $1 RETURNING account`, [userId]);
  if (r.rows[0]) await logConnection(userId, 'teams_disconnected', r.rows[0].account);
}

async function logConnection(id: string, action: string, account: string): Promise<void> {
  await logAdminEvent({ actorId: id, entity: 'principal', entityId: id, action, after: { name: account } });
}

async function accountOf(id: string): Promise<string | null> {
  const r = await query<{ account: string }>(`SELECT account FROM teams_connection WHERE principal_id = $1`, [id]);
  return r.rows[0]?.account ?? null;
}

export async function teamsMe(userId: string): Promise<TeamsMe> {
  if (!config.entra || !(await integrationOnNow('teams'))) return { available: false, account: null };
  const on = await query(`SELECT 1 FROM teams_group WHERE enabled LIMIT 1`);
  return { available: on.rows.length > 0, account: await accountOf(userId) };
}

// ── Posting ──────────────────────────────────────────────────────────────────

/** Short-lived access tokens, per person, on this instance. */
const access = new Map<string, { token: string; until: number }>();

async function accessTokenFor(principalId: string): Promise<string> {
  // The row is read even with a token in hand: another instance may have
  // disconnected them.
  const row = await query<{ refresh_token: string }>(`SELECT refresh_token FROM teams_connection WHERE principal_id = $1`, [principalId]);
  const sealed = row.rows[0]?.refresh_token;
  if (!sealed) throw new TeamsError('Has not connected Teams');
  const hit = access.get(principalId);
  if (hit && hit.until > Date.now()) return hit.token;
  const t = await teamsTokens({ refreshToken: openTeamsToken(sealed) });
  if (t.refreshToken) {
    // Only over the one just used: a person who connected again meanwhile keeps theirs.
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
    const groups = await query<{ name: string; chat_id: string }>(
      `SELECT name, chat_id FROM teams_group WHERE enabled AND $1 = ANY(events) ORDER BY created_at`,
      [v.action],
    );
    if (groups.rows.length === 0) return null;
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

    let token: string | null = null;
    let noToken: TeamsError | null = null;
    try {
      token = await accessTokenFor(sender);
    } catch (e) {
      noToken = asTeamsError(e);
    }
    const refused: string[] = noToken?.reconnect ? [noToken.message] : [];
    for (const g of groups.rows) {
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
}

const GROUP_COLS = `id::text AS id, name, chat_id, events, enabled`;

export async function teamsOverview(viewer: Person, userId: string): Promise<TeamsOverview> {
  requirePerm(viewer, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const [me, connected, groups, recent] = await Promise.all([
    accountOf(userId),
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
    ready: config.entra !== null,
    me,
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
  };
  if (!next.name) throw new ApiError('BAD_REQUEST', 'Give the group a name');
  const taken = await query(`SELECT 1 FROM teams_group WHERE chat_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)`, [chatId, id]);
  if (taken.rows.length > 0) throw new ApiError('CONFLICT', 'That Teams group is already on the list');
  const values = [next.name, next.chat_id, next.events, next.enabled];
  if (id) {
    await query(`UPDATE teams_group SET name = $1, chat_id = $2, events = $3, enabled = $4, updated_at = now() WHERE id = $5`, [...values, id]);
  } else {
    await query(`INSERT INTO teams_group (name, chat_id, events, enabled, created_by) VALUES ($1, $2, $3, $4, $5)`, [...values, actor.id]);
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
