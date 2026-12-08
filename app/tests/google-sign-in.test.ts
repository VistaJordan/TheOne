// Sign in with Google (Elise, 2026-11-30). The claim checks are pure; the
// rest is pinned as source text. No database, no network.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { googleClaimsProblem, type GoogleClaims } from '../apps/api/src/auth/google';

const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const OK: GoogleClaims = {
  sub: '1234567890',
  nonce: 'n-1',
  email: 'Peter@SeamlessFM.com',
  email_verified: true,
  hd: 'seamlessfm.com',
};
const DOMAINS = ['seamlessfm.com'];

describe('Google — which tokens are accepted', () => {
  it('a verified seamlessfm.com Workspace account passes', () => {
    expect(googleClaimsProblem(OK, 'n-1', DOMAINS)).toBeNull();
  });

  it('the nonce must be this request’s', () => {
    expect(googleClaimsProblem(OK, 'other', DOMAINS)?.message).toMatch(/did not match/);
  });

  it('an unverified address is refused', () => {
    expect(googleClaimsProblem({ ...OK, email_verified: false }, 'n-1', DOMAINS)?.message).toMatch(/not verified/);
  });

  it('a personal Gmail (no hd) is refused, even with a seamlessfm-looking address', () => {
    expect(googleClaimsProblem({ ...OK, hd: undefined }, 'n-1', DOMAINS)).not.toBeNull();
    expect(googleClaimsProblem({ ...OK, email: 'peter@gmail.com', hd: undefined }, 'n-1', DOMAINS)).not.toBeNull();
  });

  it('another Workspace domain is refused, and hd and the address must both be allowed', () => {
    expect(googleClaimsProblem({ ...OK, hd: 'byblosvista.com' }, 'n-1', DOMAINS)).not.toBeNull();
    expect(googleClaimsProblem({ ...OK, email: 'peter@other.com' }, 'n-1', DOMAINS)).not.toBeNull();
  });
});

describe('Google — wiring', () => {
  it('the round trip is public; both callbacks keep to their own states', () => {
    const guard = src('apps/api/src/plugins/authGuard.ts');
    expect(guard).toContain("'/api/auth/google/login'");
    expect(guard).toContain("'/api/auth/google/callback'");
    const routes = src('apps/api/src/routes/auth.ts');
    expect(routes).toMatch(/const state = GOOGLE_STATE_PREFIX \+ randomToken\(\);/);
    expect(routes).toMatch(/!q\.state\.startsWith\(GOOGLE_STATE_PREFIX\)\) return fail/);
    expect(routes).toMatch(/q\.state\.startsWith\(GOOGLE_STATE_PREFIX\)\) return fail\('That sign-in link was incomplete'\)/);
  });

  it('the token is signature-checked with issuer and audience pinned', () => {
    const g = src('apps/api/src/auth/google.ts');
    expect(g).toMatch(/jwtVerify\(idToken, keyStore\(\), \{ issuer: ISSUERS, audience: cfg\.clientId \}\)/);
    expect(g).toContain('https://www.googleapis.com/oauth2/v3/certs');
  });

  it('invite-only: nobody is created by a Google sign-in', () => {
    const svc = src('apps/api/src/services/googleSignIn.ts');
    expect(svc).not.toMatch(/INSERT INTO principal/);
    expect(svc).toMatch(/has no OBI account/);
    expect(svc).toMatch(/status === 'disabled'/);
  });

  it('the button shows only when the server says Google is set up', () => {
    const page = src('apps/web/src/pages/SignInPage.tsx');
    expect(page).toMatch(/googleSignIn && \(/);
    expect(page).toContain('Sign in with Google');
  });
});
