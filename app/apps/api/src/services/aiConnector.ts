// 0258 · The AI connector: who may connect Claude, ChatGPT and the like, what
// they may read, and the codes and tokens behind it.
//
// SECURITY
// · Nobody may connect until a super admin, signed in as themselves, turns it
//   on in Admin › Users. Turning it off ends every connection at once.
// · Every request asks again: the switch in Admin › Integrations, the person's
//   access, the connection, and that the account is not disabled. Nothing about
//   the person is in the token, so a changed role or area applies to the very
//   next look-up.
// · Codes and tokens are random and stored as SHA-256 only. A code lives five
//   minutes and works once; an access token an hour; a refresh token thirty
//   days, and is replaced each time it is used. One used again long after it
//   was replaced ends the connection (it was copied).
// · Allowing an app is the person's own act: refused while viewing as someone,
//   for a test account and for a service account.

import {
  AI_CONNECTOR_PATH,
  OBI_TIME_ZONE,
  aiPlatformName,
  narrowPermsForAi,
  normalizeAiAreas,
  type AiAccessDetail,
  type AiAccessMine,
  type AiAccessSummary,
  type AiArea,
  type AiConnectRequest,
} from '@theone/shared';
import { config } from '../config.js';
import { query, withTransaction, type Queryable } from '../db.js';
import { ApiError, conflict, forbidden, notFound } from '../errors.js';
import { OauthError, assertResource, newSecret, resolveClient, returnUrl, sha256, verifierMatches } from '../lib/aiOauth.js';
import { logAdminEvent } from './adminAudit.js';
import { revokeAll } from './aiConnections.js';
import { notify } from './notices.js';
import { loadPrincipalById, type AuthContext, type SessionPrincipal } from './auth.js';
import { integrationOnNow } from './integrations.js';

export const AI_DAILY_LIMIT = Number(process.env.AI_CONNECTOR_DAILY_LIMIT ?? 500);
const AI_MINUTE_LIMIT = 60;
const AI_AT_ONCE = 4;
const CODE_MINUTES = 5;
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;
/** An app may send the same refresh twice at once, or miss our answer. */
const ROTATION_GRACE_MS = 60_000;
/** However much it is used, a connection is asked for again after this. */
const CONNECTION_DAYS = 90;

/** The address people know OBI by. Not WEB_ORIGIN: that one is kept for the
    Microsoft sign-in, may redirect, and an app does not follow a redirect. */
export const connectorOrigin = (): string => config.linkOrigin;

// ── Access, per person ───────────────────────────────────────────────────────

export async function aiAccessOf(principalId: string): Promise<{ enabled: boolean; areas: AiArea[] }> {
  const r = await query<{ enabled: boolean; areas: string[] }>(`SELECT enabled, areas FROM ai_access WHERE principal_id = $1`, [principalId]);
  const row = r.rows[0];
  return { enabled: row?.enabled === true, areas: normalizeAiAreas(row?.areas) };
}

export async function listAiAccess(): Promise<AiAccessSummary[]> {
  const r = await query<{ principal_id: string; enabled: boolean; areas: string[]; connections: number }>(
    `SELECT a.principal_id::text AS principal_id, a.enabled, a.areas,
            (SELECT count(*)::int FROM ai_connection c WHERE c.principal_id = a.principal_id AND c.revoked_at IS NULL) AS connections
       FROM ai_access a`,
  );
  return r.rows.map((x) => ({ ...x, areas: normalizeAiAreas(x.areas) }));
}

export async function aiAccessDetail(principalId: string): Promise<AiAccessDetail> {
  const [access, conns, uses, today] = await Promise.all([
    aiAccessOf(principalId),
    query<{ id: string; platform: string; created_at: Date; last_used_at: Date | null }>(
      `SELECT id::text AS id, platform, created_at, last_used_at FROM ai_connection
        WHERE principal_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
      [principalId],
    ),
    query<{ created_at: Date; summary: string; ok: boolean }>(
      `SELECT created_at, summary, ok FROM ai_use WHERE principal_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20`,
      [principalId],
    ),
    usedToday(principalId),
  ]);
  return {
    principal_id: principalId,
    ...access,
    connections: conns.rows.map((c) => ({
      id: c.id,
      platform: c.platform,
      platform_name: aiPlatformName(c.platform),
      connected_at: c.created_at.toISOString(),
      last_used_at: c.last_used_at?.toISOString() ?? null,
    })),
    used_today: today,
    daily_limit: AI_DAILY_LIMIT,
    recent: uses.rows.map((u) => ({ at: u.created_at.toISOString(), summary: u.summary, ok: u.ok })),
  };
}

export async function myAiAccess(principalId: string): Promise<AiAccessMine> {
  const [detail, on] = await Promise.all([aiAccessDetail(principalId), integrationOnNow('mcp')]);
  return { ...detail, switched_on: on, address: `${connectorOrigin()}${AI_CONNECTOR_PATH}` };
}

/** Opening OBI to an outside app: a super admin, not viewing as anyone. */
export function assertMayGrantAi(auth: AuthContext): string {
  if (!auth.user.isSuperAdmin || auth.isImpersonating) {
    throw forbidden('Only a super admin, signed in as themselves, can change AI access');
  }
  return auth.user.id;
}

export async function setAiAccess(
  targetId: string,
  input: { enabled: boolean; areas: AiArea[] },
  actorId: string,
): Promise<AiAccessDetail> {
  const target = await loadPrincipalById(targetId);
  if (!target) throw notFound('No such user, or the account is disabled');
  if (input.enabled && (target.kind !== 'human' || target.isTestAccount)) {
    throw conflict('Only a person’s own account can connect an AI app');
  }
  const areas = normalizeAiAreas(input.areas);
  if (input.enabled && areas.length === 0) throw new ApiError('BAD_REQUEST', 'Tick at least one thing they can read');

  const before = await withTransaction(async (tx) => {
    const was = await tx.query<{ enabled: boolean; areas: string[] }>(`SELECT enabled, areas FROM ai_access WHERE principal_id = $1 FOR UPDATE`, [targetId]);
    await tx.query(
      `INSERT INTO ai_access (principal_id, enabled, areas, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (principal_id) DO UPDATE SET enabled = $2, areas = $3, updated_by = $4, updated_at = now()`,
      [targetId, input.enabled, areas, actorId],
    );
    if (!input.enabled) await revokeAll(tx, targetId);
    return was.rows[0] ?? null;
  });
  await logAdminEvent({
    actorId,
    entity: 'principal',
    entityId: targetId,
    action: 'ai_access_changed',
    before: { name: target.name, enabled: before?.enabled ?? false, areas: normalizeAiAreas(before?.areas) },
    after: { name: target.name, enabled: input.enabled, areas },
  });
  return aiAccessDetail(targetId);
}

/** Still switched on, read under a lock so turning it off waits for us (or we
    for it): no connection is made or renewed behind an "off". */
async function assertStillOn(tx: Queryable, principalId: string): Promise<void> {
  const r = await tx.query(`SELECT 1 FROM ai_access WHERE principal_id = $1 AND enabled FOR UPDATE`, [principalId]);
  if (r.rows.length === 0) throw stale();
}

/** Their own from Settings, or anybody's by a super admin. */
export async function disconnectAi(principalId: string, connectionId: string, actorId: string): Promise<void> {
  const r = await query<{ platform: string; name: string }>(
    `UPDATE ai_connection c SET revoked_at = now() FROM principal p
      WHERE c.id = $1 AND c.principal_id = $2 AND c.revoked_at IS NULL AND p.id = c.principal_id
      RETURNING c.platform, p.display_name AS name`,
    [connectionId, principalId],
  );
  if (!r.rows[0]) throw notFound('That app is not connected any more');
  await query(`DELETE FROM ai_token WHERE connection_id = $1`, [connectionId]);
  await logAdminEvent({
    actorId,
    entity: 'principal',
    entityId: principalId,
    action: 'ai_app_disconnected',
    before: { name: r.rows[0].name, app: aiPlatformName(r.rows[0].platform) },
  });
}

// ── "Allow" ──────────────────────────────────────────────────────────────────

export interface AuthorizeInput {
  response_type?: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method?: string;
  state?: string;
  resource?: string;
}

/** Why this person cannot connect an app right now, or null. */
async function refusal(auth: AuthContext): Promise<{ text: string | null; areas: AiArea[] }> {
  const access = await aiAccessOf(auth.user.id);
  const say = (text: string | null) => ({ text, areas: access.areas });
  if (!(await integrationOnNow('mcp'))) return say('Connecting AI apps to OBI is switched off.');
  if (auth.isImpersonating) return say('You are viewing as someone else. Switch back to yourself first.');
  if (auth.user.kind !== 'human' || auth.user.isTestAccount) return say('This account cannot connect an AI app.');
  if (!access.enabled || access.areas.length === 0) return say('You are not allowed to connect an AI app to OBI. Ask a super admin to turn it on for you in Admin › Users.');
  return say(null);
}

export async function describeConnect(input: AuthorizeInput, auth: AuthContext): Promise<AiConnectRequest> {
  const platform = resolveClient(input.client_id, input.redirect_uri);
  const r = await refusal(auth);
  return {
    platform_name: platform.name,
    return_host: new URL(input.redirect_uri).host,
    person: auth.user.name,
    areas: r.areas,
    refused: r.text,
  };
}

/** Where to send the browser after Allow or Cancel. */
export async function answerConnect(input: AuthorizeInput, allow: boolean, auth: AuthContext): Promise<string> {
  // An app that is not known, or whose address does not match, is never
  // redirected to: this throws first.
  const platform = resolveClient(input.client_id, input.redirect_uri);
  const back = (p: Record<string, string | undefined>) => returnUrl(input.redirect_uri, { ...p, state: input.state, iss: connectorOrigin() });
  if (!allow) return back({ error: 'access_denied' });
  if (input.response_type !== undefined && input.response_type !== 'code') throw new OauthError('unsupported_response_type', 'Only the code flow is supported.');
  if (input.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(input.code_challenge)) {
    throw new OauthError('invalid_request', 'The app did not send a valid S256 code challenge.');
  }
  assertResource(input.resource, connectorOrigin());
  const r = await refusal(auth);
  if (r.text) throw forbidden(r.text);

  const code = newSecret();
  await query(`DELETE FROM ai_auth_code WHERE expires_at < now()`);
  await query(
    `INSERT INTO ai_auth_code (code_hash, principal_id, platform, client_id, redirect_uri, code_challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + interval '${CODE_MINUTES} minutes')`,
    [sha256(code), auth.user.id, platform.key, input.client_id, input.redirect_uri, input.code_challenge],
  );
  return back({ code });
}

// ── Tokens ───────────────────────────────────────────────────────────────────

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issue(tx: Queryable, connectionId: string): Promise<TokenResponse> {
  const access = newSecret();
  const refresh = newSecret();
  await tx.query(`DELETE FROM ai_token WHERE connection_id = $1 AND expires_at < now()`, [connectionId]);
  await tx.query(
    `INSERT INTO ai_token (token_hash, connection_id, kind, expires_at) VALUES
       ($1, $3, 'access', now() + interval '${ACCESS_SECONDS} seconds'),
       ($2, $3, 'refresh', now() + interval '${REFRESH_DAYS} days')`,
    [sha256(access), sha256(refresh), connectionId],
  );
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: 'obi.read' };
}

const stale = () => new OauthError('invalid_grant', 'This connection has ended. Connect OBI again.');

export async function exchangeCode(p: { code: string; client_id: string; redirect_uri: string; code_verifier: string; resource?: string }): Promise<TokenResponse> {
  assertResource(p.resource, connectorOrigin());
  // Taken by the DELETE, so a second try with the same code finds nothing,
  // whatever was wrong with the first.
  const r = await query<{ principal_id: string; platform: string; client_id: string; redirect_uri: string; code_challenge: string }>(
    `DELETE FROM ai_auth_code WHERE code_hash = $1 AND expires_at > now()
     RETURNING principal_id::text AS principal_id, platform, client_id, redirect_uri, code_challenge`,
    [sha256(p.code)],
  );
  const c = r.rows[0];
  if (!c || c.client_id !== p.client_id || c.redirect_uri !== p.redirect_uri || !verifierMatches(p.code_verifier, c.code_challenge)) throw stale();
  const person = await allowedPerson(c.principal_id);
  if (!person) throw stale();
  const out = await withTransaction(async (tx) => {
    await assertStillOn(tx, c.principal_id);
    const conn = await tx.query<{ id: string }>(
      `INSERT INTO ai_connection (principal_id, platform, client_id) VALUES ($1, $2, $3) RETURNING id::text AS id`,
      [c.principal_id, c.platform, c.client_id],
    );
    return issue(tx, conn.rows[0].id);
  });
  await logAdminEvent({
    actorId: c.principal_id,
    entity: 'principal',
    entityId: c.principal_id,
    action: 'ai_app_connected',
    after: { name: person.person.name, app: aiPlatformName(c.platform), areas: person.areas },
  });
  // Told, in case it was not them: a link somebody sent, a computer left open.
  await notify([c.principal_id], {
    kind: 'ai_connected',
    title: `${aiPlatformName(c.platform)} was connected to your OBI`,
    body: 'It can read what you see, and change nothing. Not you? Disconnect it in Settings.',
    link: '/settings?section=ai',
  });
  return out;
}

export async function refreshTokens(p: { refresh_token: string; client_id: string; resource?: string }): Promise<TokenResponse> {
  assertResource(p.resource, connectorOrigin());
  // Asked before the transaction: these reads take connections of their own.
  const owner = await query<{ principal_id: string }>(
    `SELECT c.principal_id::text AS principal_id FROM ai_token t JOIN ai_connection c ON c.id = t.connection_id
      WHERE t.token_hash = $1 AND t.kind = 'refresh'`,
    [sha256(p.refresh_token)],
  );
  if (!owner.rows[0] || !(await allowedPerson(owner.rows[0].principal_id))) throw stale();
  const out = await withTransaction(async (tx) => {
    await assertStillOn(tx, owner.rows[0]!.principal_id);
    const r = await tx.query<{ connection_id: string; principal_id: string; client_id: string; rotated_at: Date | null }>(
      `SELECT t.connection_id::text AS connection_id, c.principal_id::text AS principal_id, c.client_id, t.rotated_at
         FROM ai_token t JOIN ai_connection c ON c.id = t.connection_id
        WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.expires_at > now() AND c.revoked_at IS NULL
          AND c.created_at > now() - interval '${CONNECTION_DAYS} days'
        FOR UPDATE OF t, c`,
      [sha256(p.refresh_token)],
    );
    const t = r.rows[0];
    if (!t || t.client_id !== p.client_id) return null;
    if (t.rotated_at && Date.now() - t.rotated_at.getTime() > ROTATION_GRACE_MS) {
      await tx.query(`UPDATE ai_connection SET revoked_at = now() WHERE id = $1`, [t.connection_id]);
      await tx.query(`DELETE FROM ai_token WHERE connection_id = $1`, [t.connection_id]);
      return null;
    }
    await tx.query(`UPDATE ai_token SET rotated_at = COALESCE(rotated_at, now()) WHERE token_hash = $1`, [sha256(p.refresh_token)]);
    return issue(tx, t.connection_id);
  });
  if (!out) throw stale();
  return out;
}

// ── Each request ─────────────────────────────────────────────────────────────

export interface AiCaller {
  connectionId: string;
  person: SessionPrincipal;
  areas: AiArea[];
  /** The narrowed identity the look-ups run as. */
  auth: AuthContext;
}

async function allowedPerson(principalId: string): Promise<{ person: SessionPrincipal; areas: AiArea[] } | null> {
  const [person, access] = await Promise.all([loadPrincipalById(principalId), aiAccessOf(principalId)]);
  if (!person || person.kind !== 'human' || person.isTestAccount || !access.enabled || access.areas.length === 0) return null;
  return { person, areas: access.areas };
}

/** The person as their connected app: their own rights less the areas left
    off, and never a super admin (which would open everything again). */
export function narrowPerson(person: SessionPrincipal, areas: AiArea[]): SessionPrincipal {
  return {
    ...person,
    isSuperAdmin: false,
    perms: narrowPermsForAi(person.perms, person.isSuperAdmin, areas),
    can: { quoteEdit: false, quoteApprove: false, manageUsers: false, editWoFields: false, viewFieldHistory: person.can.viewFieldHistory },
    afterHoursWide: false,
  };
}

/** The person behind a bearer token, or null (every reason reads the same). */
export async function aiCallerFromToken(token: string | null): Promise<AiCaller | null> {
  if (!token || token.length > 200) return null;
  if (!(await integrationOnNow('mcp'))) return null;
  const r = await query<{ connection_id: string; principal_id: string }>(
    `UPDATE ai_connection c SET last_used_at = now() FROM ai_token t
      WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now()
        AND c.id = t.connection_id AND c.revoked_at IS NULL
      RETURNING c.id::text AS connection_id, c.principal_id::text AS principal_id`,
    [sha256(token)],
  );
  const row = r.rows[0];
  const allowed = row ? await allowedPerson(row.principal_id) : null;
  if (!row || !allowed) return null;
  const narrowed = narrowPerson(allowed.person, allowed.areas);
  return {
    connectionId: row.connection_id,
    person: allowed.person,
    areas: allowed.areas,
    auth: { sessionId: `ai:${row.connection_id}`, user: narrowed, actingAs: narrowed, isImpersonating: false, readOnly: true },
  };
}

// ── The count and the log of look-ups ────────────────────────────────────────

export async function usedToday(principalId: string): Promise<number> {
  const r = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ai_use
      WHERE principal_id = $1 AND created_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2`,
    [principalId, OBI_TIME_ZONE],
  );
  return r.rows[0]?.n ?? 0;
}

/** Take a place for one look-up, or say why not. The place is written before
    the look-up runs and under the person's lock, so a burst of calls at once
    counts one by one. */
export async function takePlace(c: AiCaller, tool: string): Promise<{ id: string } | { refused: string }> {
  return withTransaction(async (tx) => {
    await tx.query(`SELECT 1 FROM ai_access WHERE principal_id = $1 FOR UPDATE`, [c.person.id]);
    const r = await tx.query<{ running: number; minute: number; today: number }>(
      `SELECT count(*) FILTER (WHERE ms IS NULL AND created_at > now() - interval '2 minutes')::int AS running,
              count(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS minute,
              count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)::int AS today
         FROM ai_use WHERE principal_id = $1 AND created_at > now() - interval '25 hours'`,
      [c.person.id, OBI_TIME_ZONE],
    );
    const n = r.rows[0]!;
    if (n.today >= AI_DAILY_LIMIT) return { refused: `The daily limit of ${AI_DAILY_LIMIT} look-ups is reached. It starts again tomorrow.` };
    if (n.minute >= AI_MINUTE_LIMIT) return { refused: 'Too many look-ups in one minute. Wait a little and ask again.' };
    if (n.running >= AI_AT_ONCE) return { refused: 'Too many look-ups at once. Ask again when the others have answered.' };
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO ai_use (principal_id, connection_id, tool, summary, ok) VALUES ($1, $2, $3, 'Not finished', false) RETURNING id::text AS id`,
      [c.person.id, c.connectionId, tool.slice(0, 60)],
    );
    return ins.rows[0]!;
  });
}

export async function recordUse(id: string, summary: string, ok: boolean, ms: number): Promise<void> {
  await query(
    `UPDATE ai_use SET summary = $2, ok = $3, ms = $4 WHERE id = $1`,
    [id, summary.slice(0, 300), ok, Math.round(ms)],
  );
}
