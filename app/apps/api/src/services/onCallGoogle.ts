// Admin › Settings › On call › Connect Google account (Elise, 2026-12-04).
//
// OBI reads the on-call sheet as the person who connected their Google account
// here, so the sheet needs no sharing and the server needs no service-account
// key. Same OAuth client and same callback address as Connect mailbox (0171):
// the signed state says which of the two it was started for, and neither
// accepts the other's. The only access asked for is reading spreadsheets.
//
// The refresh token is sealed (lib/gmailApi.ts) in the on_call_setting row
// 'google'; services/afterHours.ts reads the sheet with it. Disconnecting
// forgets the token and does not revoke it at Google: that would also end a
// mailbox the same account has connected.

import { GMAIL_OAUTH_CALLBACK_PATH, adminPermKey } from '@theone/shared';
import { randomBytes } from 'node:crypto';
import { query } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { exchangeSheetsCode, forgetGmailAccess, gmailOAuthReady, sealToken, sheetsConsentUrl } from '../lib/gmailApi.js';
import { logAdminEvent } from './adminAudit.js';
import type { ActingPrincipal } from './activity.js';
import { onCallTokenKey, syncOnCall } from './afterHours.js';
import { allowedOrigin, readState, signState } from './emailIntake.js';
import { requirePerm, type PermissionBearer } from './permissions.js';

type Person = PermissionBearer & { id: string };

/** What the signed state carries when the sign-in was started here. */
export const ON_CALL_STATE = 'on_call';

function requireEdit(user: Person): void {
  requirePerm(user, adminPermKey('settings'), 'edit', 'You cannot make changes in Admin › settings');
}

export function startOnCallConnect(user: Person, input: { origin: string; host: string | null }): { url: string } {
  requireEdit(user);
  if (!gmailOAuthReady()) throw conflict('Google sign-in is not set up on the server (GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET).');
  if (!allowedOrigin(input.origin, input.host)) throw badRequest('Connect Google account can only be started from OBI itself');
  const state = signState({ for: ON_CALL_STATE, uid: user.id, origin: input.origin, exp: Date.now() + 10 * 60_000, n: randomBytes(8).toString('hex') });
  return { url: sheetsConsentUrl(input.origin + GMAIL_OAUTH_CALLBACK_PATH, state) };
}

/** Was this Google redirect started by Connect Google account? */
export function isOnCallState(state: string | undefined): boolean {
  return Boolean(state && readState(state)?.for === ON_CALL_STATE);
}

/** Google's redirect back. Answers the page to send the person to. */
export async function finishOnCallConnect(user: ActingPrincipal & Person, input: { code?: string; state?: string; error?: string }): Promise<string> {
  const back = (error: string | null) => `/admin/settings?${new URLSearchParams(error ? { on_call_error: error } : { on_call: 'connected' }).toString()}#on-call`;
  const st = input.state ? readState(input.state) : null;
  if (!st || st.for !== ON_CALL_STATE || st.uid !== user.id) return back('That sign-in was started by someone else. Press Connect Google account again.');
  if (input.error) return back(input.error === 'access_denied' ? 'Google sign-in was cancelled.' : `Google said: ${input.error}`);
  try {
    requireEdit(user);
    if (!input.code) return back('Google sent no code back.');
    const got = await exchangeSheetsCode(input.code, st.origin + GMAIL_OAUTH_CALLBACK_PATH);
    await query(
      `INSERT INTO on_call_setting (key, value, updated_by, updated_at) VALUES ('google', $1::jsonb, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [JSON.stringify({ email: got.email, refresh_token_enc: sealToken(got.refreshToken) }), user.id],
    );
    forgetGmailAccess(onCallTokenKey(got.email));
    await logAdminEvent({
      actorId: user.id,
      entity: 'on_call',
      entityId: 'google',
      action: 'on_call_google_connected',
      after: { name: 'On call', google_account: got.email },
    });
  } catch (e) {
    return back((e as Error).message);
  }
  // Reads the sheet straight away when one is set; its result shows on the card.
  await syncOnCall(user);
  return back(null);
}

export async function disconnectOnCallGoogle(user: Person): Promise<void> {
  requireEdit(user);
  const r = await query<{ email: string | null }>(`DELETE FROM on_call_setting WHERE key = 'google' RETURNING value ->> 'email' AS email`);
  const email = r.rows[0]?.email;
  if (!email) return;
  forgetGmailAccess(onCallTokenKey(email));
  await logAdminEvent({
    actorId: user.id,
    entity: 'on_call',
    entityId: 'google',
    action: 'on_call_google_disconnected',
    before: { name: 'On call', google_account: email },
    after: { name: 'On call', google_account: null },
  });
}
