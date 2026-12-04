// 0171 · Gmail, read and label — the email intake's connector.
//
// Not lib/gmail.ts: that one SENDS mail as contact@ through a service account
// with domain-wide delegation. This one READS a mailbox someone connected by
// signing in to Google as it (Admin › Integrations › Connect mailbox, an
// OAuth web client: GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET). The
// scope is gmail.modify: read messages, read and change labels. Nothing here
// sends, trashes or deletes mail.
//
// The refresh token Google hands back is the credential to the mailbox. It is
// stored encrypted (AES-256-GCM, key = sha256 of a fixed prefix and the OAuth
// client secret), so a copy of the database alone cannot read mail; rotating
// the client secret means connecting the mailboxes again.
//
// Every call is bounded (15 s) and never retried here: the minute cron is the
// retry.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { GMAIL_INTAKE_SCOPE } from '@theone/shared';
import { config } from '../config.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TIMEOUT_MS = 15_000;

export class GmailError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A Google OAuth web client. Connect mailbox's unless a caller names another. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

function oauth(): OAuthClient {
  if (!config.gmailOAuth) throw new GmailError('GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET are not set on the server', 0);
  return config.gmailOAuth;
}

export function gmailOAuthReady(): boolean {
  return config.gmailOAuth !== null;
}

// ── The token at rest ────────────────────────────────────────────────────────

function tokenKey(client: OAuthClient): Buffer {
  return createHash('sha256').update('obi-gmail-intake-token:' + client.clientSecret).digest();
}

export function sealToken(plain: string, client: OAuthClient = oauth()): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', tokenKey(client), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function openToken(sealed: string, client: OAuthClient = oauth()): string {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new GmailError('The stored mailbox token is unreadable; connect the mailbox again', 0);
  try {
    const d = createDecipheriv('aes-256-gcm', tokenKey(client), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    throw new GmailError('The stored mailbox token cannot be opened (the OAuth client secret changed?); connect the mailbox again', 0);
  }
}

// ── Sign-in ──────────────────────────────────────────────────────────────────

export function gmailConsentUrl(redirectUri: string, state: string, loginHint: string | null): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set('client_id', oauth().clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', `${GMAIL_INTAKE_SCOPE} openid email`);
  u.searchParams.set('access_type', 'offline');
  // Always ask, so Google always hands back a refresh token.
  u.searchParams.set('prompt', 'consent select_account');
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  if (loginHint) u.searchParams.set('login_hint', loginHint);
  return u.toString();
}

/** Reading spreadsheets, nothing else (Admin › Settings › On call, 2026-12-04). */
export const SHEETS_READ_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

/** Google's sign-in for the on-call sheet. No include_granted_scopes: this
    token must not also carry a mailbox the same account connected. */
export function sheetsConsentUrl(client: OAuthClient, redirectUri: string, state: string): string {
  const u = new URL(AUTH_URL);
  u.searchParams.set('client_id', client.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', `${SHEETS_READ_SCOPE} openid email`);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent select_account');
  u.searchParams.set('state', state);
  return u.toString();
}

async function timed(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new GmailError(`Google did not answer (${(e as Error).message})`, 0);
  }
}

async function tokenCall(params: Record<string, string>, client: OAuthClient = oauth()): Promise<{ access_token: string; refresh_token?: string; id_token?: string; scope?: string; expires_in?: number }> {
  const { clientId, clientSecret } = client;
  const res = await timed(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof body.access_token !== 'string') {
    const why = String(body.error_description ?? body.error ?? `HTTP ${res.status}`);
    throw new GmailError(`Google refused the sign-in: ${why}`, res.status);
  }
  return body as { access_token: string; refresh_token?: string; id_token?: string; scope?: string; expires_in?: number };
}

/** The code Google sent back → the mailbox's address and its refresh token. */
export async function exchangeGmailCode(code: string, redirectUri: string): Promise<{ email: string; refreshToken: string; scope: string }> {
  const t = await tokenCall({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  if (!t.refresh_token) throw new GmailError('Google sent no refresh token; remove OBI from the account\'s third-party access and connect again', 0);
  const scope = t.scope ?? '';
  if (!scope.split(/\s+/).includes(GMAIL_INTAKE_SCOPE)) {
    throw new GmailError('Gmail access was not granted: tick the Gmail box on Google\'s screen and connect again', 0);
  }
  const profile = await gmailJson<{ emailAddress?: string }>(t.access_token, '/profile');
  const email = String(profile.emailAddress ?? '').trim().toLowerCase();
  if (!email) throw new GmailError('Google did not say which mailbox this is', 0);
  return { email, refreshToken: t.refresh_token, scope };
}

/** The code Google sent back → whose account it is and its refresh token. */
export async function exchangeSheetsCode(client: OAuthClient, code: string, redirectUri: string): Promise<{ email: string; refreshToken: string }> {
  const t = await tokenCall({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' }, client);
  if (!t.refresh_token) throw new GmailError('Google sent no refresh token; remove OBI from the account\'s third-party access and connect again', 0);
  if (!(t.scope ?? '').split(/\s+/).includes(SHEETS_READ_SCOPE)) {
    throw new GmailError('Access to Google Sheets was not granted: tick its box on Google\'s screen and connect again', 0);
  }
  // Straight from Google's token endpoint over TLS, so the claims need no signature check.
  let email = '';
  try {
    const claims = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString('utf8')) as { email?: string };
    email = String(claims.email ?? '').trim().toLowerCase();
  } catch {
    /* said below */
  }
  if (!email) throw new GmailError('Google did not say which account this is', 0);
  return { email, refreshToken: t.refresh_token };
}

const accessCache = new Map<string, { token: string; until: number }>();

/** A short-lived access token for a mailbox, from its sealed refresh token. */
export async function gmailAccessToken(mailbox: string, sealedRefresh: string, client: OAuthClient = oauth()): Promise<string> {
  const hit = accessCache.get(mailbox);
  if (hit && hit.until > Date.now()) return hit.token;
  const t = await tokenCall({ refresh_token: openToken(sealedRefresh, client), grant_type: 'refresh_token' }, client);
  accessCache.set(mailbox, { token: t.access_token, until: Date.now() + Math.max(60, (t.expires_in ?? 3600) - 120) * 1000 });
  return t.access_token;
}

export function forgetGmailAccess(mailbox: string): void {
  accessCache.delete(mailbox);
}

// ── The API ──────────────────────────────────────────────────────────────────

async function gmailJson<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await timed(API + path, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok) throw new GmailError(`Gmail answered ${res.status}: ${body.error?.message ?? 'no detail'}`, res.status);
  return body as T;
}

export interface GmailLabel {
  id: string;
  name: string;
}

export async function listGmailLabels(token: string): Promise<GmailLabel[]> {
  const r = await gmailJson<{ labels?: GmailLabel[] }>(token, '/labels');
  return r.labels ?? [];
}

export async function listGmailMessageIds(token: string, q: string, labelIds: string[], max: number): Promise<string[]> {
  const u = new URLSearchParams({ q, maxResults: String(max), includeSpamTrash: 'false' });
  for (const l of labelIds) u.append('labelIds', l);
  const r = await gmailJson<{ messages?: Array<{ id: string }> }>(token, `/messages?${u.toString()}`);
  return (r.messages ?? []).map((m) => m.id);
}

interface Part {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: Part[];
}

export interface GmailAttachmentRef {
  fileName: string;
  mimeType: string;
  attachmentId: string | null;
  /** Inline data (small parts carry it directly). */
  data: Buffer | null;
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: number;
  subject: string;
  from: string;
  html: string;
  text: string;
  attachments: GmailAttachmentRef[];
}

const b64 = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/** Decode a part's text in its declared charset (utf-8 unless it says so). */
function partText(p: Part): string {
  const data = p.body?.data;
  if (!data) return '';
  const charset = /charset="?([\w-]+)/i.exec(p.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '')?.[1]?.toLowerCase();
  const buf = b64(data);
  if (charset && /^(iso-8859-1|latin1|windows-1252|us-ascii)$/.test(charset)) return buf.toString('latin1');
  return buf.toString('utf8');
}

export async function getGmailMessage(token: string, id: string): Promise<GmailMessage> {
  const m = await gmailJson<{ id: string; threadId: string; labelIds?: string[]; internalDate?: string; payload?: Part }>(
    token,
    `/messages/${encodeURIComponent(id)}?format=full`,
  );
  const headers = m.payload?.headers ?? [];
  const header = (n: string) => headers.find((h) => h.name.toLowerCase() === n)?.value ?? '';
  let html = '';
  let text = '';
  const attachments: GmailAttachmentRef[] = [];
  (function walk(p: Part | undefined) {
    if (!p) return;
    if (Array.isArray(p.parts)) p.parts.forEach(walk);
    const mt = String(p.mimeType ?? '').toLowerCase();
    if (p.filename) {
      attachments.push({
        fileName: p.filename,
        mimeType: mt,
        attachmentId: p.body?.attachmentId ?? null,
        data: p.body?.data ? b64(p.body.data) : null,
      });
      return;
    }
    if (mt === 'text/html') html += partText(p);
    else if (mt === 'text/plain') text += partText(p);
  })(m.payload);
  return {
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds ?? [],
    internalDate: Number(m.internalDate) || Date.now(),
    subject: header('subject'),
    from: header('from'),
    html,
    text,
    attachments,
  };
}

export async function getGmailAttachment(token: string, messageId: string, ref: GmailAttachmentRef): Promise<Buffer> {
  if (ref.data) return ref.data;
  if (!ref.attachmentId) return Buffer.alloc(0);
  const r = await gmailJson<{ data?: string }>(token, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(ref.attachmentId)}`);
  return r.data ? b64(r.data) : Buffer.alloc(0);
}

export async function modifyGmailLabels(token: string, id: string, add: string[], remove: string[]): Promise<void> {
  if (add.length === 0 && remove.length === 0) return;
  await gmailJson(token, `/messages/${encodeURIComponent(id)}/modify`, {
    method: 'POST',
    body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }),
  });
}
