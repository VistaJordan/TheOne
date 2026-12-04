// Routes: sign-in, sign-out, session identity, impersonation.
//
//   GET  /auth/login          → 302 to Microsoft (or the dev picker)
//   GET  /auth/callback       ← Microsoft returns here with ?code & ?state
//   GET  /auth/google/login   → 302 to Google (when GOOGLE_AUTH_CLIENT_ID/_SECRET are set)
//   GET  /auth/google/callback ← Google returns here
//   POST /auth/dev-login      dev bypass only; refuses in every other mode
//   POST /auth/test-login     UAT T1 test accounts; 404 unless switched on
//   POST /auth/password-login 0167 the password form: test accounts or a person's own password
//   POST /auth/password       0167 change one's own password
//   GET  /auth/me             who am I, who am I acting as, what can I do
//   POST /auth/logout
//   POST /auth/impersonate    super admin only — the "Viewing as" switcher
//   DELETE /auth/impersonate  drop back to yourself
//
// The auth guard (plugins/authGuard.ts) is registered before these routes and
// names the ones reachable without a session in its PUBLIC_PATHS; the rest
// need a session like every other /api route.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { ApiError, parse } from '../errors.js';
import {
  buildAuthorizeUrl,
  buildLogoutUrl,
  createPkce,
  EntraError,
  exchangeCode,
  randomToken,
  verifyIdToken,
} from '../auth/entra.js';
import {
  SESSION_COOKIE,
  consumeAuthTransaction,
  assertDemoSeeded,
  createSession,
  destroySession,
  devBypassSignIn,
  resolvePrincipalForSignIn,
  setImpersonation,
  setSessionCookie,
  storeAuthTransaction,
  unauthorized,
  type SessionPrincipal,
} from '../services/auth.js';
import { listSignInCandidates } from '../services/users.js';
import { testAccountSignIn, testAccountsEnabled, testSessionFingerprint } from '../services/testAccounts.js';
import { recordAuthEvent } from '../services/activity.js';
import {
  GOOGLE_STATE_PREFIX,
  GoogleSignInError,
  buildGoogleAuthorizeUrl,
  exchangeGoogleCode,
  verifyGoogleIdToken,
} from '../auth/google.js';
import { resolvePrincipalForGoogle } from '../services/googleSignIn.js';
import { isOnCallState } from '../services/onCallGoogle.js';
import { TEAMS_STATE_PREFIX, finishTeamsConnect } from '../services/teams.js';
import { TeamsError } from '../lib/teamsApi.js';
import { changeOwnPassword, hasPassword, passwordSignIn, passwordSignInAvailable } from '../services/passwordAccounts.js';
import { testAccountRoleAllowed } from '@theone/shared';

/** Only ever redirect somewhere inside our own app — never to a supplied URL. */
function safeRedirect(raw: string | undefined): string {
  // Same default as the web sign-in page: the home route, which opens Work
  // Orders for anyone who can see them (HomeRoute in App.tsx) and the
  // Dashboard only for a role without them (Elise, 2026-11-10).
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}

/** "Keep me signed in" travels as `remember=1` on the login link and as
    `remember: true` in the two JSON sign-ins. */
function rememberFlag(raw: unknown): boolean {
  return raw === true || raw === '1' || raw === 'true';
}

/** The caller's address for the test sign-in's attempt limit. On Vercel the
    socket is the platform's, and the first x-forwarded-for entry is the one
    its edge wrote (a client-sent value does not survive it); anywhere else
    the socket address, so a local caller cannot dodge the limit with a header. */
function clientIp(req: FastifyRequest): string {
  if (config.onVercel) {
    const xff = req.headers['x-forwarded-for'];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.ip;
}

function publicPrincipal(p: SessionPrincipal) {
  return {
    id: p.id,
    name: p.name,
    email: p.email,
    role: p.role,
    is_super_admin: p.isSuperAdmin,
    // UAT T1 · the header's amber "Test account" chip.
    is_test_account: p.isTestAccount,
    status: p.status,
    // The resolved capability set (0005/0007), so the web can gate UI on the
    // same booleans the server enforces instead of guessing from the role code.
    can: {
      edit_quote: p.can.quoteEdit,
      approve_quote: p.can.quoteApprove,
      manage_users: p.can.manageUsers,
      edit_wo_fields: p.can.editWoFields,
      view_field_history: p.can.viewFieldHistory,
    },
    // The full tree (0015). The web runs the same resolver (@theone/shared
    // permAllows) over it, so what it hides is exactly what the API refuses.
    perms: p.perms,
    // 0072 · the clients assigned to them, so the list's scope chip can say
    // "Yours + Walmart" the way it says "Yours + SFM" for an entity.
    clients: p.clients,
  };
}

export default async function authRoutes(app: FastifyInstance): Promise<void> {
  // ── Where the sign-in button goes ─────────────────────────────────────────
  app.get('/auth/login', async (req, reply) => {
    const q = req.query as { redirect_to?: string; remember?: string };
    const redirectTo = safeRedirect(q.redirect_to);
    const remember = rememberFlag(q.remember);

    if (config.authMode === 'bypass') {
      // No Microsoft to bounce off — the web app renders a user picker instead.
      return reply.redirect(`${config.webOrigin}/sign-in?dev=1`);
    }

    const { verifier, challenge } = createPkce();
    const state = randomToken();
    const nonce = randomToken();
    await storeAuthTransaction({ state, codeVerifier: verifier, nonce, redirectTo, remember });

    return reply.redirect(buildAuthorizeUrl({ state, challenge, nonce }));
  });

  // ── Sign in with Google (2026-11-30) ──────────────────────────────────────
  // Same round trip as Microsoft's; works beside either auth mode. Off (404)
  // until both GOOGLE_AUTH_ variables are set.
  app.get('/auth/google/login', async (req, reply) => {
    if (!config.google) throw new ApiError('NOT_FOUND', 'Route not found');
    const q = req.query as { redirect_to?: string; remember?: string };
    const { verifier, challenge } = createPkce();
    const state = GOOGLE_STATE_PREFIX + randomToken();
    const nonce = randomToken();
    await storeAuthTransaction({
      state,
      codeVerifier: verifier,
      nonce,
      redirectTo: safeRedirect(q.redirect_to),
      remember: rememberFlag(q.remember),
    });
    return reply.redirect(buildGoogleAuthorizeUrl({ state, challenge, nonce }));
  });

  app.get('/auth/google/callback', async (req, reply) => {
    // Admin › Settings › On call › Connect Google account returns here too: it
    // signs nobody in, so a route that needs the session takes it from here.
    const raw = (req.query ?? {}) as Record<string, unknown>;
    if (typeof raw.state === 'string' && isOnCallState(raw.state)) {
      const pass = new URLSearchParams();
      for (const k of ['code', 'state', 'error']) if (typeof raw[k] === 'string') pass.set(k, raw[k] as string);
      return reply.redirect(`/api/admin/on-call/google/callback?${pass.toString()}`);
    }
    const q = req.query as { code?: string; state?: string; error?: string };
    const fail = (message: string, detail?: string) => {
      req.log.warn({ message, detail }, 'google sign-in failed');
      const url = new URL('/sign-in', config.webOrigin);
      url.searchParams.set('error', message);
      if (detail) url.searchParams.set('detail', detail);
      return reply.redirect(url.toString());
    };
    if (!config.google) return fail('Sign in with Google is not set up');
    if (q.error) return fail('Google sign-in was cancelled or refused', q.error);
    if (!q.code || !q.state || !q.state.startsWith(GOOGLE_STATE_PREFIX)) return fail('That sign-in link was incomplete');

    const tx = await consumeAuthTransaction(q.state);
    if (!tx) return fail('That sign-in link has expired', 'Start again from the sign-in page.');

    try {
      const idToken = await exchangeGoogleCode(q.code, tx.codeVerifier);
      const identity = await verifyGoogleIdToken(idToken, tx.nonce);
      const principal = await resolvePrincipalForGoogle(identity);
      const { id, expiresAt, remember } = await createSession(principal.id, {
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        remember: tx.remember,
      });
      setSessionCookie(reply, id, expiresAt, remember);
      await recordAuthEvent(principal.id, 'signed_in', { method: 'google', remember });
      return reply.redirect(`${config.webOrigin}${safeRedirect(tx.redirectTo ?? undefined)}`);
    } catch (err) {
      if (err instanceof GoogleSignInError) return fail(err.message, err.detail);
      if (err instanceof ApiError) {
        const hint = (err.details as { hint?: string } | null)?.hint;
        return fail(err.message, hint);
      }
      req.log.error(err);
      return fail('Could not complete the sign-in');
    }
  });

  // ── Microsoft comes back here ─────────────────────────────────────────────
  // Failures redirect to /sign-in?error=… rather than rendering JSON: this URL
  // is loaded in a top-level browser tab, and a raw error object is a dead end
  // for whoever just tried to sign in.
  app.get('/auth/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error_description?: string };

    const fail = (message: string, detail?: string) => {
      req.log.warn({ message, detail }, 'sign-in failed');
      const url = new URL('/sign-in', config.webOrigin);
      url.searchParams.set('error', message);
      if (detail) url.searchParams.set('detail', detail);
      return reply.redirect(url.toString());
    };

    // 0210 · back from Connect Teams, not from signing in: the person returns
    // to the page they were on, which says how it went.
    if (q.state?.startsWith(TEAMS_STATE_PREFIX)) {
      const tx = await consumeAuthTransaction(q.state);
      const back = new URL(`${config.webOrigin}${safeRedirect(tx?.redirectTo ?? undefined)}`);
      try {
        if (!tx) throw new TeamsError('That link has expired. Try again');
        if (!q.code) throw new TeamsError('Microsoft did not allow it, or it was cancelled');
        await finishTeamsConnect(q.state, q.code, tx);
        back.searchParams.set('teams', 'connected');
      } catch (err) {
        req.log.warn({ err, detail: q.error_description }, 'teams connect failed');
        const known = err instanceof TeamsError || err instanceof EntraError;
        back.searchParams.set('teams', known ? err.message : 'Something went wrong. Try again');
      }
      return reply.redirect(back.toString());
    }

    if (q.error_description) return fail('Microsoft rejected the sign-in', q.error_description);
    if (!q.code || !q.state) return fail('That sign-in link was incomplete');
    // A state minted for Google is never spent on Microsoft's callback.
    if (q.state.startsWith(GOOGLE_STATE_PREFIX)) return fail('That sign-in link was incomplete');

    const tx = await consumeAuthTransaction(q.state);
    if (!tx) return fail('That sign-in link has expired', 'Start again from the sign-in page.');

    try {
      const idToken = await exchangeCode(q.code, tx.codeVerifier);
      const identity = await verifyIdToken(idToken, tx.nonce);
      const principal = await resolvePrincipalForSignIn(identity);

      const { id, expiresAt, remember } = await createSession(principal.id, {
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        remember: tx.remember,
      });
      setSessionCookie(reply, id, expiresAt, remember);
      await recordAuthEvent(principal.id, 'signed_in', { method: 'entra', remember });

      return reply.redirect(`${config.webOrigin}${safeRedirect(tx.redirectTo ?? undefined)}`);
    } catch (err) {
      if (err instanceof EntraError) return fail(err.message, err.detail);
      if (err instanceof ApiError) {
        // The "not invited / wrong domain" refusal lands here. Say plainly
        // what happened — the service attaches a `hint` that names the
        // allowed domain; "authentication failed" would not be actionable.
        const hint = (err.details as { hint?: string } | null)?.hint;
        return fail(err.message, hint ?? 'Ask a super admin to invite this address.');
      }
      req.log.error(err);
      return fail('Could not complete the sign-in');
    }
  });

  // ── Dev bypass ────────────────────────────────────────────────────────────
  app.get('/auth/dev-candidates', async () => {
    if (config.authMode !== 'bypass') throw new ApiError('NOT_FOUND', 'Route not found');
    // DEMO_MODE: the public account picker lists nobody until the seed marker
    // is on file (W4-11, skeptic S2-2) — the same refusal as the sign-in itself.
    await assertDemoSeeded();
    return { items: await listSignInCandidates() };
  });

  app.post('/auth/dev-login', async (req, reply) => {
    if (config.authMode !== 'bypass') throw new ApiError('NOT_FOUND', 'Route not found');
    const body = parse(
      z.object({ principal_id: z.string().uuid(), remember: z.boolean().optional() }),
      req.body,
    );

    const principal = await devBypassSignIn(body.principal_id);
    const { id, expiresAt, remember } = await createSession(principal.id, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
      remember: rememberFlag(body.remember),
    });
    setSessionCookie(reply, id, expiresAt, remember);
    await recordAuthEvent(principal.id, 'signed_in', { method: 'dev_bypass', remember });

    return { user: publicPrincipal(principal) };
  });

  // ── UAT T1 · test accounts ────────────────────────────────────────────────
  // Works in either auth mode (that is the point: UAT on the Entra deployment
  // needs one real session per role). services/testAccounts.ts holds the
  // guards; the session and cookie are the ones every sign-in gets.
  app.post('/auth/test-login', async (req, reply) => {
    // Off = the route does not exist, whatever the body says.
    if (!testAccountsEnabled()) throw new ApiError('NOT_FOUND', 'Route not found');
    const { username, password, remember: rememberRaw } = parse(
      z.object({ username: z.string().max(64), password: z.string().max(256), remember: z.boolean().optional() }),
      req.body,
    );
    const principal = await testAccountSignIn({ username, password, ip: clientIp(req) });
    // Bound to this password: rotating it, or switching the feature off,
    // signs the session out (services/auth.ts loadSession, migration 0087).
    const { id, expiresAt, remember } = await createSession(principal.id, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
      testPasswordFp: testSessionFingerprint(),
      remember: rememberFlag(rememberRaw),
    });
    setSessionCookie(reply, id, expiresAt, remember);
    return { user: publicPrincipal(principal) };
  });

  // ── 0167 · password sign-in ───────────────────────────────────────────────
  // The sign-in page's username + password form posts here. A role code while
  // test accounts are on is a test sign-in (unchanged rules); anything else is
  // a person with their own password (services/passwordAccounts.ts).
  app.post('/auth/password-login', async (req, reply) => {
    const { username, password, remember: rememberRaw } = parse(
      z.object({ username: z.string().max(200), password: z.string().max(256), remember: z.boolean().optional() }),
      req.body,
    );
    const code = username.trim().toLowerCase();
    const isTest = testAccountsEnabled() && /^[a-z_]+$/.test(code) && testAccountRoleAllowed(code, config.testAccounts?.includeAdmin ?? false);
    const principal = isTest
      ? await testAccountSignIn({ username, password, ip: clientIp(req) })
      : await passwordSignIn({ username, password, ip: clientIp(req) });
    const remember = rememberFlag(rememberRaw);
    const { id, expiresAt } = await createSession(principal.id, {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
      testPasswordFp: isTest ? testSessionFingerprint() : null,
      remember,
    });
    setSessionCookie(reply, id, expiresAt, remember);
    return { user: publicPrincipal(principal) };
  });

  // The person's own change, from the account menu. Always the REAL user,
  // never the person being viewed as.
  app.post('/auth/password', async (req) => {
    if (!req.auth) throw unauthorized();
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone before changing a password');
    const { current, next } = parse(
      z.object({ current: z.string().max(256), next: z.string().max(256) }).strict(),
      req.body,
    );
    await changeOwnPassword(req.auth.user.id, current, next, req.auth.sessionId);
    return { ok: true };
  });

  // ── Identity ──────────────────────────────────────────────────────────────
  // The one authenticated-ish route the guard lets through unguarded: the web
  // app calls it on boot to decide between the app and the sign-in screen, so
  // "not signed in" has to be an answer rather than an error.
  app.get('/auth/me', async (req: FastifyRequest) => {
    if (!req.auth) {
      return {
        authenticated: false,
        auth_mode: config.authMode,
        test_accounts: testAccountsEnabled(),
        password_sign_in: await passwordSignInAvailable(),
        google_sign_in: config.google !== null,
        user: null,
        acting_as: null,
      };
    }
    return {
      authenticated: true,
      auth_mode: config.authMode,
      test_accounts: testAccountsEnabled(),
      // 0167 · the real user signs in with a password → Change password.
      has_password: await hasPassword(req.auth.user.id),
      user: publicPrincipal(req.auth.user),
      acting_as: publicPrincipal(req.auth.actingAs),
      is_impersonating: req.auth.isImpersonating,
    };
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.auth) {
      await recordAuthEvent(req.auth.user.id, 'signed_out', null);
      await destroySession(req.auth.sessionId);
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });

    // Also end the Microsoft session, otherwise "sign out" then "sign in"
    // silently returns the same account and looks broken.
    const post = `${config.webOrigin}/sign-in`;
    return {
      ok: true,
      microsoft_logout_url: config.authMode === 'entra' ? buildLogoutUrl(post) : null,
    };
  });

  // ── Impersonation — the "Viewing as" switcher, now gated ──────────────────
  app.post('/auth/impersonate', async (req) => {
    if (!req.auth) throw unauthorized();
    if (!req.auth.user.isSuperAdmin) {
      throw new ApiError('FORBIDDEN', 'Only super admins can view as another user');
    }
    const { principal_id } = parse(z.object({ principal_id: z.string().uuid() }), req.body);
    if (principal_id === req.auth.user.id) {
      await setImpersonation(req.auth.sessionId, null);
      return { ok: true, impersonating: null };
    }

    await setImpersonation(req.auth.sessionId, principal_id);
    // Logged as its own event: an audit trail that cannot show when somebody
    // started acting as somebody else is not an audit trail.
    await recordAuthEvent(req.auth.user.id, 'impersonation_started', {
      target_principal_id: principal_id,
    });
    return { ok: true, impersonating: principal_id };
  });

  app.delete('/auth/impersonate', async (req) => {
    if (!req.auth) throw unauthorized();
    if (req.auth.isImpersonating) {
      await setImpersonation(req.auth.sessionId, null);
      await recordAuthEvent(req.auth.user.id, 'impersonation_ended', null);
    }
    return { ok: true, impersonating: null };
  });
}
