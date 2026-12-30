// Sessions and sign-in policy.
//
// The rule this file exists to enforce (5.1.1): a verified Microsoft identity
// is necessary but not sufficient. Either the address already matches a
// `principal` row that is not disabled (an invitation, made from Admin › Users),
// or it belongs to one of `config.signIn.allowedDomains` — in which case the
// first sign-in enrols the person as `config.signIn.autoEnrolRole` (OM Under
// Probation by default) and a super admin promotes them from Admin › Users.
// Anyone else is refused. There is no other registration path.

import { randomBytes } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { query } from '../db.js';
import { config } from '../config.js';
import { ApiError } from '../errors.js';
import type { EntraIdentity } from '../auth/entra.js';
import { testSessionAllowed } from '../lib/testAccountAuth.js';
import { personClientIdsSql } from '../lib/personClients.js';
import { logAdminEvent } from './adminAudit.js';
import { afterHoursWideFor } from './afterHours.js';
import {
  isTestAccountEmail,
  normalizePermMap,
  permAllows,
  type PermAction,
  type PermissionSet,
} from '@theone/shared';

export const SESSION_COOKIE = 'theone.sid';

/** 401 — no valid session. Distinct from 403, which means signed in but barred. */
export const unauthorized = (message = 'Sign in to continue', details: unknown = null) =>
  new ApiError('UNAUTHORIZED', message, details);

/** What a role grants, resolved from the `role` table at session load. */
export interface Capabilities {
  quoteEdit: boolean;
  quoteApprove: boolean;
  manageUsers: boolean;
  editWoFields: boolean;
  viewFieldHistory: boolean;
}

export interface SessionPrincipal {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
  roleLabel: string | null;
  kind: 'human' | 'service';
  isSuperAdmin: boolean;
  /** UAT T1 · a test sign-in account (its email is on the test domain). Never
      a super admin, and refused on every user or role write. */
  isTestAccount: boolean;
  status: 'invited' | 'active' | 'disabled';
  /** 0062 · restricted to the sites listed in `principal_site`. Since 0084
      (M29) it is the `principal.site_restricted` flag, not "has rows": on
      with an empty list means no sites at all. */
  siteRestricted: boolean;
  /** 0072 · the clients assigned to them (`principal_client`), by name. Their
      work orders count as theirs when "Which work orders" is Only theirs. */
  clients: string[];
  /** 0284 · somebody shared a work order with them (`wo_share`), and at least
      one of them as an editor: those are part of their scope. */
  hasShared?: boolean;
  sharedEdit?: boolean;
  /** The permission tree (0015): the role's grants + this person's overrides.
      Every gate resolves against this; `can` below is derived from it. */
  perms: PermissionSet;
  /** The five legacy booleans, now DERIVED from `perms` for the older gates. */
  can: Capabilities;
  /** 2026-11-17 · on call with the After hours view on (services/afterHours.ts):
      every work-order scope opens to everything they may open. Set by the
      session loader on the acting identity only. */
  afterHoursWide?: boolean;
}

export interface AuthContext {
  sessionId: string;
  /** The human who actually signed in. Every write is attributed here. */
  user: SessionPrincipal;
  /** Who they are viewing as, when a super admin is impersonating. */
  actingAs: SessionPrincipal;
  isImpersonating: boolean;
  /** 0258 · a connected AI app reading as this person: GET only, and READ
      ONLY at the database (lib/aiInternal.ts). */
  readOnly?: boolean;
  /** "Keep me signed in" (0088): set when this load pushed a remembered
      session's expiry out, so the guard re-sends the cookie with it. */
  renewedExpiresAt?: Date;
}

// LEFT JOIN, not INNER: a principal with a NULL role must still resolve to a
// session — it simply has no capabilities. An inner join would make such a row
// unable to sign in at all, which is a confusing way to express "no role yet".
export const PRINCIPAL_COLUMNS = `
  p.id, p.display_name, p.email, p.role, p.kind, p.is_super_admin, p.status,
  r.label AS role_label,
  COALESCE(r.permissions, '{}'::jsonb)          AS role_permissions,
  COALESCE(p.permission_overrides, '{}'::jsonb) AS permission_overrides,
  p.site_restricted AS site_restricted,
  (SELECT COALESCE(array_agg(DISTINCT ws.access), '{}'::text[]) FROM wo_share ws WHERE ws.principal_id = p.id) AS shared_access,
  (SELECT COALESCE(array_agg(c.name ORDER BY lower(c.name)), '{}'::text[])
     FROM client c
    WHERE c.deleted_at IS NULL AND c.id IN (${personClientIdsSql('p.id')})) AS client_names`;

export const PRINCIPAL_FROM = `FROM principal p LEFT JOIN role r ON r.code = p.role`;

export interface PrincipalRow {
  id: string;
  display_name: string;
  email: string | null;
  role: string | null;
  role_label: string | null;
  kind: 'human' | 'service';
  is_super_admin: boolean;
  status: 'invited' | 'active' | 'disabled';
  role_permissions: unknown;
  permission_overrides: unknown;
  site_restricted: boolean;
  /** 0284 · how the work orders shared with them are shared. */
  shared_access?: string[] | null;
  client_names: string[] | null;
}

export function toPrincipal(r: PrincipalRow): SessionPrincipal {
  // UAT T1: a test account is never a super admin, whatever its row says —
  // the test sign-in writes false on every login, and this holds it in
  // between (an admin flipping the switch on one changes nothing).
  const isTest = isTestAccountEmail(r.email);
  const superAdmin = r.is_super_admin && !isTest;
  // Normalised on the way in so a hand-edited or half-written JSON value can
  // never make a gate throw — a malformed grant is simply not a grant.
  const perms: PermissionSet = {
    role: normalizePermMap(r.role_permissions),
    overrides: normalizePermMap(r.permission_overrides),
  };
  // A super admin holds every permission regardless of role — the two grants
  // are orthogonal (see 0005) — which `permAllows` bakes in via the last arg.
  const allow = (key: string, action: PermAction) =>
    permAllows(perms, key, action, superAdmin);
  return {
    id: r.id,
    name: r.display_name,
    email: r.email,
    role: r.role,
    kind: r.kind,
    roleLabel: r.role_label,
    isSuperAdmin: r.is_super_admin && !isTest,
    isTestAccount: isTest,
    status: r.status,
    // 0062 · a super admin is never restricted, whatever the table says.
    siteRestricted: Boolean(r.site_restricted) && !superAdmin,
    // 0072 · a super admin sees everything already; the list is noise for them.
    clients: superAdmin ? [] : (r.client_names ?? []),
    hasShared: (r.shared_access ?? []).length > 0,
    sharedEdit: (r.shared_access ?? []).includes('editor'),
    perms,
    can: {
      quoteEdit: allow('quotes', 'edit'),
      quoteApprove: allow('quotes', 'approve'),
      manageUsers: allow('admin', 'view'),
      editWoFields: allow('work_orders', 'edit'),
      viewFieldHistory: allow('work_orders/history', 'view'),
    },
  };
}

/** #17 (Wave B) · one principal as a session would load them — role tree,
    overrides, flags — for a check made on someone's behalf outside a request
    (a Client Update sent as its owner). Null when unknown or disabled. */
export async function loadPrincipalById(id: string | null | undefined): Promise<SessionPrincipal | null> {
  if (!id) return null;
  const res = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 AND p.status <> 'disabled' LIMIT 1`,
    [id],
  );
  return res.rows[0] ? toPrincipal(res.rows[0]) : null;
}

// ── 1 · Sign-in policy ───────────────────────────────────────────────────────

/**
 * Turn a verified Entra identity into a principal, or refuse.
 *
 * Matched on lowercased email because that is the only claim an administrator
 * can act on when inviting somebody. On first successful sign-in the immutable
 * `oid` is bound to the row, and from then on it is preferred — so changing
 * somebody's display name or even their primary address in Entra does not
 * detach them from their history.
 *
 * Nobody on file: an address on an allowed domain is enrolled on the spot
 * (`enrolNewPrincipal`); anything else is refused with `reason: 'not_invited'`.
 */
export async function resolvePrincipalForSignIn(identity: EntraIdentity): Promise<SessionPrincipal> {
  const byOid = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.entra_oid = $1 LIMIT 1`,
    [identity.oid],
  );

  const found =
    byOid.rows[0] ??
    (
      await query<PrincipalRow>(
        `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM}
          WHERE lower(p.email) = $1 AND p.kind = 'human' LIMIT 1`,
        [identity.email],
      )
    ).rows[0];

  if (!found) {
    if (isAllowedDomain(identity.email)) return enrolNewPrincipal(identity);
    const { allowedDomains } = config.signIn;
    throw new ApiError(
      'FORBIDDEN',
      allowedDomains.length > 0
        ? `${identity.email} is not a @${allowedDomains.join(' / @')} account and has not been invited`
        : `${identity.email} has not been invited to OBI`,
      {
        email: identity.email,
        reason: 'not_invited',
        hint:
          allowedDomains.length > 0
            ? `Sign in with your @${allowedDomains[0]} account, or ask a super admin to invite this address.`
            : 'Ask a super admin to invite this address.',
      },
    );
  }

  if (found.status === 'disabled') {
    throw new ApiError('FORBIDDEN', 'This account has been disabled', {
      email: identity.email,
      reason: 'disabled',
    });
  }

  // Bind the Entra identity and flip invited → active. Doing both in one
  // statement means a half-completed first sign-in cannot leave a row claiming
  // to be active without an oid behind it.
  await query(
    `UPDATE principal
        SET entra_oid     = $2,
            status        = 'active',
            last_login_at = now(),
            display_name  = COALESCE(NULLIF($3, ''), display_name)
      WHERE id = $1`,
    [found.id, identity.oid, identity.name ?? ''],
  );

  // Re-read through the join: RETURNING cannot reach the role columns.
  const updated = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`,
    [found.id],
  );
  return toPrincipal(updated.rows[0]);
}

function isAllowedDomain(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return config.signIn.allowedDomains.includes(domain);
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (parts[0][0] + last).toUpperCase();
}

/**
 * First sign-in from an allowed domain: create the principal as
 * `config.signIn.autoEnrolRole`, already `active` with the oid bound.
 *
 * The role must exist — a typo in AUTH_AUTO_ENROL_ROLE must fail loudly at the
 * door, not create a row with a dangling role code and no permissions.
 * The insert is ON CONFLICT DO NOTHING on the case-insensitive email index so
 * two first sign-ins racing each other converge on one row. The event is
 * logged as `user_auto_enrolled`, attributed to the person themselves: no
 * admin acted, and the audit page reads it like an invitation.
 */
async function enrolNewPrincipal(identity: EntraIdentity): Promise<SessionPrincipal> {
  const roleCode = config.signIn.autoEnrolRole;
  const role = await query<{ code: string }>(`SELECT code FROM role WHERE code = $1`, [roleCode]);
  if (!role.rows[0]) {
    throw new ApiError('INTERNAL', 'Sign-in is misconfigured on the server', {
      email: identity.email,
      reason: 'auto_enrol_role_missing',
      hint: `AUTH_AUTO_ENROL_ROLE="${roleCode}" is not a role code. Ask an administrator.`,
    });
  }

  const name = identity.name?.trim() || identity.email.slice(0, identity.email.indexOf('@'));
  const inserted = await query<{ id: string }>(
    `INSERT INTO principal
       (kind, display_name, email, role, initials, status, is_super_admin, entra_oid, last_login_at)
     VALUES ('human', $1, $2, $3, $4, 'active', false, $5, now())
     ON CONFLICT (lower(email)) WHERE email IS NOT NULL DO NOTHING
     RETURNING id`,
    [name, identity.email, roleCode, initialsOf(name), identity.oid],
  );

  if (!inserted.rows[0]) {
    // Lost the race — the other request created the row; take the normal path.
    return resolvePrincipalForSignIn(identity);
  }

  const id = inserted.rows[0].id;
  const row = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`,
    [id],
  );
  const principal = toPrincipal(row.rows[0]);
  await logAdminEvent({
    actorId: id,
    entity: 'principal',
    entityId: id,
    action: 'user_auto_enrolled',
    after: { name, email: identity.email, role: roleCode, status: 'active', is_super_admin: false },
  });
  return principal;
}

// ── 2 · Sessions ─────────────────────────────────────────────────────────────

/** How long a session lasts from now: SESSION_TTL_HOURS, or REMEMBER_ME_DAYS
    when the person ticked "Keep me signed in". */
export function sessionLifetimeMs(remember: boolean): number {
  return remember ? config.rememberMeDays * 86_400_000 : config.sessionTtlHours * 3_600_000;
}

/** A remembered session is pushed out to a full REMEMBER_ME_DAYS once it has
    run this long since it was last pushed — once a day, not on every request. */
export const REMEMBER_RENEW_AFTER_MS = 86_400_000;

/** Pure: should a remembered session expiring at `expiresAt` be pushed out now? */
export function rememberDue(remember: boolean, expiresAt: Date, now: number = Date.now()): boolean {
  return remember && expiresAt.getTime() < now + sessionLifetimeMs(true) - REMEMBER_RENEW_AFTER_MS;
}

export async function createSession(
  principalId: string,
  meta: { userAgent?: string; ip?: string; testPasswordFp?: string | null; remember?: boolean },
): Promise<{ id: string; expiresAt: Date; remember: boolean }> {
  const id = randomBytes(32).toString('base64url');
  const remember = meta.remember === true;
  const expiresAt = new Date(Date.now() + sessionLifetimeMs(remember));

  // UAT T1: a test-account session carries the fingerprint of the password it
  // was issued under (migration 0087); every other session leaves it NULL.
  await query(
    `INSERT INTO session (id, principal_id, expires_at, user_agent, ip, test_password_fp, remember)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, principalId, expiresAt.toISOString(), meta.userAgent ?? null, meta.ip ?? null, meta.testPasswordFp ?? null, remember],
  );

  return { id, expiresAt, remember };
}

/** The session cookie. A remembered session's cookie outlives the browser
    window (it carries the expiry); any other is a browser-session cookie,
    dropped when the browser closes, and the row's expires_at still ends it
    after SESSION_TTL_HOURS, whichever comes first. */
export function setSessionCookie(reply: FastifyReply, id: string, expiresAt: Date, remember: boolean): void {
  reply.setCookie(SESSION_COOKIE, id, {
    path: '/',
    httpOnly: true, // unreadable from JS — an XSS bug cannot lift the session
    sameSite: 'lax', // survives the top-level redirect back from Microsoft
    secure: config.cookieSecure,
    ...(remember ? { expires: expiresAt } : {}),
  });
}

interface SessionRow extends PrincipalRow {
  session_id: string;
  remember: boolean;
  expires_at: Date;
  impersonating_id: string | null;
  test_password_fp: string | null;
}

/**
 * Load the session behind a cookie, or null. Returns null for every failure
 * mode — missing, expired, revoked, or belonging to a since-disabled user —
 * because the caller's response is identical in all of them.
 *
 * Note the `status <> 'disabled'` join condition: disabling somebody in the
 * admin console ends their session on their very next request, which is the
 * whole reason sessions live in the database instead of in a JWT.
 */
export async function loadSession(sessionId: string | undefined): Promise<AuthContext | null> {
  if (!sessionId) return null;

  const res = await query<SessionRow>(
    `SELECT s.id AS session_id, s.impersonating_id, s.test_password_fp, s.remember, s.expires_at,
            ${PRINCIPAL_COLUMNS}
       FROM session s
       JOIN principal p ON p.id = s.principal_id
       LEFT JOIN role r ON r.code = p.role
      WHERE s.id = $1
        AND s.expires_at > now()
        AND p.status <> 'disabled'
      LIMIT 1`,
    [sessionId],
  );

  const row = res.rows[0];
  if (!row) return null;

  const user = toPrincipal(row);
  // UAT T1: a test account's session stands only while the feature is on and
  // TEST_ACCOUNTS_PASSWORD is still the one it signed in with — switching the
  // feature off or rotating the password signs every test session out. A
  // test account reached any other way (the dev picker) has no fingerprint
  // and is signed out too.
  if (!testSessionAllowed(user.isTestAccount, row.test_password_fp, config.testAccounts?.password ?? null)) return null;
  let actingAs = user;

  if (row.impersonating_id) {
    const target = await query<PrincipalRow>(
      `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`,
      [row.impersonating_id],
    );
    // Impersonation only holds while the impersonator is still a super admin —
    // revoking that privilege drops them back to themselves immediately.
    if (target.rows[0] && user.isSuperAdmin) actingAs = toPrincipal(target.rows[0]);
  }

  // 2026-11-17 · the person on call sees every work order while their After
  // hours view is on (memoised a few seconds; never throws, false on doubt).
  actingAs = { ...actingAs, afterHoursWide: await afterHoursWideFor(actingAs).catch(() => false) };

  // Cheap liveness for the admin session list; not on the hot path for auth.
  // "Keep me signed in": a remembered session that has run a day since it was
  // last pushed out is pushed out to a full REMEMBER_ME_DAYS again, so it ends
  // only after that long unused (or on sign-out, or when the user is disabled).
  let renewedExpiresAt: Date | undefined;
  if (rememberDue(row.remember === true, new Date(row.expires_at))) {
    renewedExpiresAt = new Date(Date.now() + sessionLifetimeMs(true));
    await query(`UPDATE session SET last_seen_at = now(), expires_at = $2 WHERE id = $1`, [
      row.session_id,
      renewedExpiresAt.toISOString(),
    ]);
  } else {
    await query(`UPDATE session SET last_seen_at = now() WHERE id = $1`, [row.session_id]);
  }

  return {
    sessionId: row.session_id,
    user,
    actingAs,
    isImpersonating: actingAs.id !== user.id,
    ...(renewedExpiresAt ? { renewedExpiresAt } : {}),
  };
}

export async function destroySession(sessionId: string): Promise<void> {
  await query(`DELETE FROM session WHERE id = $1`, [sessionId]);
}

/** Used by the admin console when disabling somebody: kill every live session. */
export async function destroySessionsFor(principalId: string): Promise<void> {
  await query(`DELETE FROM session WHERE principal_id = $1`, [principalId]);
}

export async function setImpersonation(
  sessionId: string,
  targetId: string | null,
): Promise<void> {
  await query(`UPDATE session SET impersonating_id = $2 WHERE id = $1`, [sessionId, targetId]);
}

// ── 3 · OAuth transactions (state + PKCE verifier, between redirect and callback) ──

export async function storeAuthTransaction(tx: {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectTo?: string;
  remember?: boolean;
}): Promise<void> {
  await query(
    `INSERT INTO auth_transaction (state, code_verifier, nonce, redirect_to, remember, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes')`,
    [tx.state, tx.codeVerifier, tx.nonce, tx.redirectTo ?? null, tx.remember === true],
  );
  // Opportunistic sweep — no scheduler in the prototype, and the table is tiny.
  await query(`DELETE FROM auth_transaction WHERE expires_at < now()`);
}

export interface AuthTransaction {
  codeVerifier: string;
  nonce: string;
  redirectTo: string | null;
  remember: boolean;
}

/** Single-use by construction: the DELETE ... RETURNING is the consumption. */
export async function consumeAuthTransaction(state: string): Promise<AuthTransaction | null> {
  const res = await query<{ code_verifier: string; nonce: string; redirect_to: string | null; remember: boolean }>(
    `DELETE FROM auth_transaction
      WHERE state = $1 AND expires_at > now()
      RETURNING code_verifier, nonce, redirect_to, remember`,
    [state],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    codeVerifier: row.code_verifier,
    nonce: row.nonce,
    redirectTo: row.redirect_to,
    remember: row.remember === true,
  };
}

// ── 4 · Dev bypass ───────────────────────────────────────────────────────────

/** Postgres "relation does not exist" — app_meta is migration 0082's table. */
const UNDEFINED_TABLE = '42P01';

/**
 * W4-11: DEMO_MODE promises "seed data only"; the promise is a row the seed
 * writes last (app_meta.seeded, migration 0082). No row — a database that was
 * never seeded, or one the migration has not reached (42P01: no table yet) —
 * is a 403 DEMO_NOT_SEEDED. Any OTHER database failure is rethrown: an outage
 * must read as a 500 in the logs, not as an operator who forgot to seed. A
 * no-op outside DEMO_MODE, so local AUTH_DEV_BYPASS never asks. Call it
 * before anything the demo would hand out from an unseeded database: the
 * sign-in below, and the account picker (GET /auth/dev-candidates in
 * routes/auth.ts lists every active human's name, email and role).
 */
export async function assertDemoSeeded(): Promise<void> {
  if (!config.demoMode) return;
  let seeded = false;
  try {
    const m = await query<{ value: unknown }>(`SELECT value FROM app_meta WHERE key = 'seeded'`);
    seeded = m.rows.length > 0;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== UNDEFINED_TABLE) throw err;
    seeded = false; // the table is not there yet = never seeded
  }
  if (!seeded) {
    throw new ApiError('FORBIDDEN', 'This demo database has not been seeded — sign-in is refused.', {
      code: 'DEMO_NOT_SEEDED',
    });
  }
}

/**
 * Sign in as any non-disabled human without a password. Guarded twice: the
 * config module refuses to boot this mode in production, and this function
 * refuses again at call time. Two locks on a door that must never open — and
 * a third in DEMO_MODE, the seed marker (W4-11), so the public demo can only
 * ever open onto seed data.
 */
export async function devBypassSignIn(principalId: string): Promise<SessionPrincipal> {
  // DEMO_MODE opens the production lock the same way it does in config.ts —
  // a deliberately public demo on seed data only (never real work orders).
  if (config.authMode !== 'bypass' || (config.isProduction && !config.demoMode)) {
    throw new ApiError('FORBIDDEN', 'The development sign-in bypass is not enabled');
  }
  await assertDemoSeeded();
  const touched = await query<{ id: string }>(
    `UPDATE principal SET last_login_at = now(), status = 'active'
      WHERE id = $1 AND kind = 'human' AND status <> 'disabled'
      RETURNING id`,
    [principalId],
  );
  if (!touched.rows[0]) throw new ApiError('NOT_FOUND', 'No such user');

  const res = await query<PrincipalRow>(
    `SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`,
    [principalId],
  );
  return toPrincipal(res.rows[0]);
}
