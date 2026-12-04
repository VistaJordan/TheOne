// Admin › Settings › On call › Connect Google account (Elise, 2026-12-04).
//
// OBI reads the on-call sheet as the person who connected their Google account
// here, so the sheet needs no sharing and the server needs no service-account
// key. The OAuth client and callback address are Sign in with Google's
// (GOOGLE_AUTH_CLIENT_ID, the OBI-Locations project, where the Sheets API is
// on): routes/auth.ts sees the signed state and hands over to here. The only
// access asked for is reading spreadsheets.
//
// The refresh token is sealed (lib/gmailApi.ts) in the on_call_setting row
// 'google'; services/afterHours.ts reads the sheet with it. Disconnecting
// forgets the token and does not revoke it at Google.

import { adminPermKey } from '@theone/shared';
import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { exchangeSheetsCode, forgetGmailAccess, sealToken, sheetsConsentUrl } from '../lib/gmailApi.js';
import { logAdminEvent } from './adminAudit.js';
import type { ActingPrincipal } from './activity.js';
import { onCallTokenKey, syncOnCall } from './afterHours.js';
import { allowedOrigin, readState, signState } from './emailIntake.js';
import { requirePerm, type PermissionBearer } from './permissions.js';

type Person = PermissionBearer & { id: string };

/** Registered in Google for every address OBI answers on. */
const CALLBACK_PATH = '/api/auth/google/callback';

/** What the signed state carries when the sign-in was started here. */
export const ON_CALL_STATE = 'on_call';

function requireEdit(user: Person): void {
  requirePerm(user, adminPermKey('settings'), 'edit', 'You cannot make changes in Admin › settings');
}

export function startOnCallConnect(user: Person, input: { origin: string; host: string | null }): { url: string } {
  requireEdit(user);
  const client = config.google;
  if (!client) throw conflict('Sign in with Google is not set up on the server (GOOGLE_AUTH_CLIENT_ID / GOOGLE_AUTH_CLIENT_SECRET).');
  if (!allowedOrigin(input.origin, input.host)) throw badRequest('Connect Google account can only be started from OBI itself');
  const state = signState(
    { for: ON_CALL_STATE, uid: user.id, origin: input.origin, exp: Date.now() + 10 * 60_000, n: randomBytes(8).toString('hex') },
    client.clientSecret,
  );
  return { url: sheetsConsentUrl(client, input.origin + CALLBACK_PATH, state) };
}

/** Was this Google redirect started by Connect Google account? */
export function isOnCallState(state: string | undefined): boolean {
  return Boolean(state && config.google && readState(state, config.google.clientSecret)?.for === ON_CALL_STATE);
}

/** Google's redirect back. Answers the page to send the person to. */
export async function finishOnCallConnect(user: ActingPrincipal & Person, input: { code?: string; state?: string; error?: string }): Promise<string> {
  const back = (error: string | null) => `/admin/settings?${new URLSearchParams(error ? { on_call_error: error } : { on_call: 'connected' }).toString()}#on-call`;
  const client = config.google;
  if (!client) return back('Sign in with Google is not set up on the server.');
  const st = input.state ? readState(input.state, client.clientSecret) : null;
  if (!st || st.for !== ON_CALL_STATE || st.uid !== user.id) return back('That sign-in was started by someone else. Press Connect Google account again.');
  if (input.error) return back(input.error === 'access_denied' ? 'Google sign-in was cancelled.' : `Google said: ${input.error}`);
  try {
    requireEdit(user);
    if (!input.code) return back('Google sent no code back.');
    const got = await exchangeSheetsCode(client, input.code, st.origin + CALLBACK_PATH);
    await query(
      `INSERT INTO on_call_setting (key, value, updated_by, updated_at) VALUES ('google', $1::jsonb, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [JSON.stringify({ email: got.email, client_id: client.clientId, refresh_token_enc: sealToken(got.refreshToken, client) }), user.id],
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
