// 0210 · Microsoft Teams, as the signed-in person. Two things only: a token
// for someone who connected their account (delegated ChatMessage.Send on the
// app registration people already sign in with) and one POST to a group chat.
// OBI cannot read a chat, and cannot post as anyone who did not connect.
//
// The refresh token is stored sealed (AES-256-GCM, key from the client
// secret): a copy of the database alone cannot post, and rotating the secret
// means connecting again.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';

export const TEAMS_SCOPE = 'openid profile email offline_access https://graph.microsoft.com/ChatMessage.Send';
const TIMEOUT_MS = 8_000;

export class TeamsError extends Error {
  constructor(
    message: string,
    /** Microsoft no longer accepts the stored sign-in: connect again. */
    readonly reconnect = false,
  ) {
    super(message);
    this.name = 'TeamsError';
  }
}

function app() {
  if (!config.entra) throw new TeamsError('Microsoft sign-in is not set up on this server');
  return config.entra;
}

const key = () => createHash('sha256').update('obi-teams-token:' + app().clientSecret).digest();

export function sealTeamsToken(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

export function openTeamsToken(sealed: string): string {
  const k = key();
  try {
    const [iv, tag, body] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', k, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch {
    throw new TeamsError('The Teams connection can no longer be read. Connect Teams again', true);
  }
}

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new TeamsError('Microsoft did not answer in time');
  }
}

export interface TeamsTokens {
  accessToken: string;
  refreshToken: string | null;
  idToken: string | null;
  expiresIn: number;
}

/** A token from the sign-in's code, or from a stored refresh token. */
export async function teamsTokens(grant: { code: string; verifier: string } | { refreshToken: string }): Promise<TeamsTokens> {
  const cfg = app();
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: TEAMS_SCOPE });
  if ('code' in grant) {
    body.set('grant_type', 'authorization_code');
    body.set('code', grant.code);
    body.set('code_verifier', grant.verifier);
    body.set('redirect_uri', cfg.redirectUri);
  } else {
    body.set('grant_type', 'refresh_token');
    body.set('refresh_token', grant.refreshToken);
  }
  const res = await call(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const j = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !j.access_token) {
    console.warn('[teams] token refused:', (j.error_description ?? j.error ?? `HTTP ${res.status}`).slice(0, 300));
    const again = ['invalid_grant', 'interaction_required', 'consent_required'].includes(j.error ?? '');
    throw new TeamsError(again ? 'The Teams connection has ended. Connect Teams again' : 'Microsoft refused the Teams sign-in', again);
  }
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token ?? null,
    idToken: j.id_token ?? null,
    expiresIn: j.expires_in ?? 3600,
  };
}

/** Post to a group chat as the token's owner. Never retried: a message that
    timed out may have landed, and twice is worse than a line in the log. */
export async function postTeamsChat(accessToken: string, chatId: string, html: string): Promise<void> {
  const res = await call(`https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ body: { contentType: 'html', content: html } }),
  });
  if (res.ok) return;
  const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  const why = j.error?.message?.slice(0, 200) ?? 'no reason given';
  if (res.status === 403 || res.status === 404) {
    throw new TeamsError(`Teams did not allow it, usually because the sender is not in the group (${why})`);
  }
  throw new TeamsError(`Teams refused the message (${res.status}: ${why})`);
}
