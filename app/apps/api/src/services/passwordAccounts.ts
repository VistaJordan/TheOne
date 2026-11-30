// 0167 · password sign-in for a person without a Byblos Vista account (Elise,
// 2026-11-30: Peter Hope, peter@seamlessfm.com). The exception is per person:
//
//   - a SUPER ADMIN signed in as themselves (not viewing as) sets or removes
//     the password from Admin › Users (PUT /admin/users/:id/password); never
//     on a test account or a service principal. A super admin MAY have one
//     (Elise, 2026-11-30: Peter is one), so it is a door into the admin
//     console — the attempt limit and the strength rule are what guard it;
//   - the person signs in on the sign-in page's password form with their
//     display name or email and that password (POST /auth/password-login);
//     an invited row turns active on the first sign-in, a disabled one is
//     refused like a wrong password;
//   - they change it from their account menu (POST /auth/password), giving
//     the current one; every other session of theirs ends.
//
// Only a scrypt hash is stored (lib/passwordHash.ts); the password is never
// logged. Failed tries: PASSWORD_LOGIN_MAX_FAILURES per minute per IP and per
// username (in memory, per instance — the same caveat as the test sign-in),
// then 429; every refusal reads the same sentence and costs one scrypt.
// What the person may DO once in is their role, like anyone signed in with
// Microsoft.

import { query } from '../db.js';
import { ApiError } from '../errors.js';
import { AttemptLimiter } from '../lib/testAccountAuth.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../lib/passwordHash.js';
import { logAdminEvent } from './adminAudit.js';
import { serviceActorId } from './serviceActors.js';
import { PRINCIPAL_COLUMNS, PRINCIPAL_FROM, assertDemoSeeded, toPrincipal, type PrincipalRow, type SessionPrincipal } from './auth.js';
import {
  PASSWORD_CHANGED_ACTION,
  PASSWORD_LOGIN_MAX_FAILURES,
  PASSWORD_LOGIN_REFUSED_MESSAGE,
  PASSWORD_LOGIN_WINDOW_MS,
  PASSWORD_REMOVED_ACTION,
  PASSWORD_SET_ACTION,
  PASSWORD_SIGN_IN_ACTION,
  PASSWORD_SIGN_IN_FAILED_ACTION,
  isTestAccountEmail,
  passwordProblem,
} from '@theone/shared';

const byIp = new AttemptLimiter(PASSWORD_LOGIN_MAX_FAILURES, PASSWORD_LOGIN_WINDOW_MS);
const byName = new AttemptLimiter(PASSWORD_LOGIN_MAX_FAILURES, PASSWORD_LOGIN_WINDOW_MS);

/** Tests only. */
export function resetPasswordLoginLimiter(): void {
  byIp.reset();
  byName.reset();
}

// The sign-in page asks whether to draw the password form; one cheap read,
// remembered for a minute per instance.
let availableCache: { at: number; value: boolean } | null = null;

/** Is there anyone who can sign in with a password? */
export async function passwordSignInAvailable(): Promise<boolean> {
  if (availableCache && Date.now() - availableCache.at < 60_000) return availableCache.value;
  let value = false;
  try {
    const r = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM principal
        WHERE password_hash IS NOT NULL AND kind = 'human' AND status <> 'disabled'`,
    );
    value = (r.rows[0]?.n ?? 0) > 0;
  } catch {
    value = false; // before 0167 is applied: no column, no form
  }
  availableCache = { at: Date.now(), value };
  return value;
}

function forgetAvailability(): void {
  availableCache = null;
}

async function logFailure(username: string, ip: string, reason: string): Promise<void> {
  try {
    const actor = await serviceActorId('Password sign-in', 'PS');
    const who = username.slice(0, 120);
    await query(
      `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, after)
       VALUES ($1, 'password_sign_in', $2, $3, $4)`,
      [actor, who, PASSWORD_SIGN_IN_FAILED_ACTION, JSON.stringify({ username: who, ip, reason })],
    );
  } catch {
    /* a failed log line must not turn a refusal into a 500 */
  }
}

export async function passwordSignIn(input: { username: string; password: string; ip: string }): Promise<SessionPrincipal> {
  const name = input.username.trim().replace(/\s+/g, ' ').toLowerCase();
  const { ip } = input;
  if (byIp.blocked(ip) || (name && byName.blocked(name))) {
    throw new ApiError('TOO_MANY_REQUESTS', 'Too many failed sign-ins — wait a minute and try again', {
      code: 'PASSWORD_LOGIN_RATE_LIMITED',
    });
  }
  const refuse = async (reason: string): Promise<never> => {
    byIp.fail(ip);
    if (name) byName.fail(name);
    await logFailure(name || input.username, ip, reason);
    throw new ApiError('UNAUTHORIZED', PASSWORD_LOGIN_REFUSED_MESSAGE);
  };

  // By email, else by display name; a name more than one passworded person
  // answers to signs nobody in.
  const found = name
    ? await query<{ id: string; status: string; password_hash: string; email: string | null }>(
        `SELECT id::text AS id, status, password_hash, email
           FROM principal
          WHERE kind = 'human' AND password_hash IS NOT NULL
            AND (lower(email) = $1 OR lower(regexp_replace(btrim(display_name), '\\s+', ' ', 'g')) = $1)
          LIMIT 2`,
        [name],
      )
    : { rows: [] };
  const one = found.rows.length === 1 ? found.rows[0] : null;
  // Always one scrypt, so a wrong name and a wrong password take as long.
  const ok = await verifyPassword(input.password, one?.password_hash ?? DUMMY_HASH);
  if (!one) return refuse(found.rows.length > 1 ? 'ambiguous_name' : 'no_such_account');
  if (!ok) return refuse('wrong_password');
  if (one.status === 'disabled') return refuse('disabled');
  // A test account uses the shared test password, never one of its own.
  if (isTestAccountEmail(one.email)) return refuse('not_allowed');

  await assertDemoSeeded();

  await query(
    `UPDATE principal
        SET last_login_at = now(),
            status = CASE WHEN status = 'invited' THEN 'active' ELSE status END
      WHERE id = $1`,
    [one.id],
  );
  const row = await query<PrincipalRow>(`SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`, [one.id]);
  const principal = toPrincipal(row.rows[0]);
  await query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, after)
     VALUES ($1, 'principal', $2, $3, $4)`,
    [one.id, one.id, PASSWORD_SIGN_IN_ACTION, JSON.stringify({ method: 'password', ip })],
  );
  return principal;
}

/** Does this person sign in with a password? (the account menu's Change password) */
export async function hasPassword(principalId: string): Promise<boolean> {
  try {
    const r = await query<{ has: boolean }>(`SELECT password_hash IS NOT NULL AS has FROM principal WHERE id = $1`, [principalId]);
    return r.rows[0]?.has === true;
  } catch {
    return false;
  }
}

/** Setting a password is a door into OBI, so unlike the rest of Admin › Users
    (which acts as the viewed person, D6) it asks the REAL user: a super admin,
    not viewing as anyone. Returns their id. */
export function assertRealSuperAdmin(auth: { user: { id: string; isSuperAdmin: boolean }; isImpersonating: boolean }): string {
  if (!auth.user.isSuperAdmin || auth.isImpersonating) {
    throw new ApiError('FORBIDDEN', 'Only a super admin, signed in as themselves, can set a password');
  }
  return auth.user.id;
}

/** Admin › Users · Set password / Remove password. `password` null removes it.
    Every session of the person ends either way. */
export async function setUserPassword(
  targetId: string,
  password: string | null,
  actorId: string,
  email?: string | null,
): Promise<{ has_password: boolean; email: string | null }> {
  const t = await query<{ id: string; kind: string; email: string | null; display_name: string }>(
    `SELECT id::text AS id, kind, email, display_name FROM principal WHERE id = $1`,
    [targetId],
  );
  const target = t.rows[0];
  if (!target) throw new ApiError('NOT_FOUND', 'No such user');
  if (target.kind !== 'human') throw new ApiError('CONFLICT', 'A service account cannot sign in with a password');
  if (isTestAccountEmail(target.email)) throw new ApiError('CONFLICT', 'A test account uses the shared test password');
  if (password !== null) {
    const problem = passwordProblem(password);
    if (problem) throw new ApiError('BAD_REQUEST', problem, { code: 'VALIDATION', field: 'password' });
  }

  // The sign-in email may change with the password (the person has no Byblos
  // Vista address; Admin › Users has no other email edit). Unique like any.
  let newEmail = target.email;
  if (password !== null && email != null && email.trim() && email.trim().toLowerCase() !== (target.email ?? '').toLowerCase()) {
    newEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || isTestAccountEmail(newEmail)) {
      throw new ApiError('BAD_REQUEST', 'That is not a usable email address', { code: 'VALIDATION', field: 'email' });
    }
    const taken = await query(`SELECT 1 FROM principal WHERE lower(email) = $1 AND id <> $2 LIMIT 1`, [newEmail, targetId]);
    if (taken.rows.length) throw new ApiError('CONFLICT', 'Another account already uses that email');
  }

  const hash = password === null ? null : await hashPassword(password);
  await query(
    `UPDATE principal
        SET password_hash = $2,
            password_set_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
            email = $3
      WHERE id = $1`,
    [targetId, hash, newEmail],
  );
  await query(`DELETE FROM session WHERE principal_id = $1`, [targetId]);
  forgetAvailability();
  await logAdminEvent({
    actorId,
    entity: 'principal',
    entityId: targetId,
    action: password === null ? PASSWORD_REMOVED_ACTION : PASSWORD_SET_ACTION,
    before: newEmail !== target.email ? { name: target.display_name, email: target.email } : null,
    after: { name: target.display_name, email: newEmail, has_password: password !== null },
  });
  return { has_password: password !== null, email: newEmail };
}

/** The person's own change, from the account menu. Keeps the session that
    asked; ends every other one. */
export async function changeOwnPassword(principalId: string, current: string, next: string, keepSessionId: string): Promise<void> {
  const r = await query<{ password_hash: string | null }>(`SELECT password_hash FROM principal WHERE id = $1`, [principalId]);
  const stored = r.rows[0]?.password_hash ?? null;
  if (!stored) throw new ApiError('CONFLICT', 'You sign in with Microsoft — there is no password to change');
  if (!(await verifyPassword(current, stored))) {
    throw new ApiError('BAD_REQUEST', 'The current password is wrong', { code: 'VALIDATION', field: 'current' });
  }
  const problem = passwordProblem(next);
  if (problem) throw new ApiError('BAD_REQUEST', problem, { code: 'VALIDATION', field: 'next' });
  if (next === current) {
    throw new ApiError('BAD_REQUEST', 'The new password must differ from the current one', { code: 'VALIDATION', field: 'next' });
  }
  const upd = await query<{ display_name: string }>(
    `UPDATE principal SET password_hash = $2, password_set_at = now() WHERE id = $1 RETURNING display_name`,
    [principalId, await hashPassword(next)],
  );
  await query(`DELETE FROM session WHERE principal_id = $1 AND id <> $2`, [principalId, keepSessionId]);
  await logAdminEvent({
    actorId: principalId,
    entity: 'principal',
    entityId: principalId,
    action: PASSWORD_CHANGED_ACTION,
    after: { name: upd.rows[0]?.display_name ?? '', has_password: true },
  });
}
