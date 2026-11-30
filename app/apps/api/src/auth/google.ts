// Sign in with Google (Elise, 2026-11-30) — OpenID Connect, Authorization
// Code flow with PKCE, the same shape as auth/entra.ts:
//   PKCE      — code_verifier kept server-side in auth_transaction.
//   state     — CSRF; single-use row. Google's states start "g." so a state
//               minted for one provider is never accepted by the other.
//   nonce     — replay; compared after the signature check.
//   signature — verified against Google's published JWKS, issuer and
//               audience pinned.
// On top of a valid token, googleClaimsProblem refuses anything but a
// VERIFIED address on an allowed Workspace domain (the `hd` claim AND the
// address's own domain). Who may then sign in is decided in
// services/googleSignIn.ts: invite-only, never created on the spot.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { config, type GoogleAuthConfig } from '../config.js';

export const GOOGLE_STATE_PREFIX = 'g.';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

function google(): GoogleAuthConfig {
  if (!config.google) throw new GoogleSignInError('Sign in with Google is not set up');
  return config.google;
}

export class GoogleSignInError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'GoogleSignInError';
  }
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function keyStore() {
  if (!jwks) jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
  return jwks;
}

/** Where to send the browser. `prompt=select_account` for the same reason as
    Microsoft's; `hd` pre-filters Google's account chooser to the first
    allowed domain (a hint only — the token is checked again below). */
export function buildGoogleAuthorizeUrl(opts: { state: string; challenge: string; nonce: string }): string {
  const cfg = google();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', opts.state);
  url.searchParams.set('nonce', opts.nonce);
  url.searchParams.set('code_challenge', opts.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  if (cfg.allowedDomains.length === 1) url.searchParams.set('hd', cfg.allowedDomains[0]);
  return url.toString();
}

/** Exchange the one-time ?code= for tokens. Returns the raw ID token. */
export async function exchangeGoogleCode(code: string, verifier: string): Promise<string> {
  const cfg = google();
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string; error_description?: string };
  if (!res.ok || json.error) {
    throw new GoogleSignInError('Google rejected the sign-in', json.error_description ?? json.error ?? `HTTP ${res.status}`);
  }
  if (!json.id_token) throw new GoogleSignInError('Google returned no ID token');
  return json.id_token;
}

export interface GoogleClaims extends JWTPayload {
  email?: string;
  email_verified?: boolean | string;
  hd?: string;
  name?: string;
}

/** Pure: why a signature-checked token is still refused, or null. */
export function googleClaimsProblem(
  claims: GoogleClaims,
  expectedNonce: string,
  allowedDomains: string[],
): { message: string; detail?: string } | null {
  if (claims.nonce !== expectedNonce) return { message: 'Sign-in token did not match this request' };
  if (!claims.sub) return { message: 'Google token carried no account id' };
  const email = (claims.email ?? '').trim().toLowerCase();
  if (!email.includes('@')) return { message: 'Google did not return an email address for that account' };
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    return { message: 'That Google address is not verified' };
  }
  const allowed = allowedDomains.map((d) => d.toLowerCase());
  const domain = email.split('@').pop() ?? '';
  const hd = (claims.hd ?? '').toLowerCase();
  // `hd` is only present on Workspace accounts: a personal Gmail has none.
  if (!hd || !allowed.includes(hd) || !allowed.includes(domain)) {
    return {
      message: 'That Google account cannot sign in to OBI',
      detail: `Use your ${allowed.join(' or ')} Google account.`,
    };
  }
  return null;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
}

export async function verifyGoogleIdToken(idToken: string, expectedNonce: string): Promise<GoogleIdentity> {
  const cfg = google();
  const { payload } = await jwtVerify(idToken, keyStore(), { issuer: ISSUERS, audience: cfg.clientId }).catch(
    (err: unknown) => {
      throw new GoogleSignInError('Could not verify the Google token', (err as Error).message);
    },
  );
  const claims = payload as GoogleClaims;
  const problem = googleClaimsProblem(claims, expectedNonce, cfg.allowedDomains);
  if (problem) throw new GoogleSignInError(problem.message, problem.detail);
  return { sub: claims.sub as string, email: (claims.email as string).trim().toLowerCase(), name: claims.name ?? null };
}
