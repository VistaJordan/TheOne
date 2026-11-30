// Sign in with Google — who may come in (Elise, 2026-11-30). Invite-only:
// the verified Google address must already be a person in Admin › Users
// (matched case-insensitively on principal.email). Nobody is created here,
// whatever the domain — unlike the Microsoft sign-in's auto-enrolment. A
// disabled person is refused; an invited one turns active. What they may DO
// is their role, as for any sign-in.

import { query } from '../db.js';
import { ApiError } from '../errors.js';
import { isTestAccountEmail } from '@theone/shared';
import { PRINCIPAL_COLUMNS, PRINCIPAL_FROM, toPrincipal, type PrincipalRow, type SessionPrincipal } from './auth.js';
import type { GoogleIdentity } from '../auth/google.js';

export async function resolvePrincipalForGoogle(identity: GoogleIdentity): Promise<SessionPrincipal> {
  if (isTestAccountEmail(identity.email)) {
    throw new ApiError('FORBIDDEN', 'That Google account cannot sign in to OBI');
  }
  const found = await query<{ id: string; status: string }>(
    `SELECT id::text AS id, status FROM principal
      WHERE kind = 'human' AND lower(email) = $1
      LIMIT 1`,
    [identity.email],
  );
  const row = found.rows[0];
  if (!row) {
    throw new ApiError('FORBIDDEN', `${identity.email} has no OBI account`, {
      hint: 'Ask a super admin to add this address in Admin › Users.',
    });
  }
  if (row.status === 'disabled') {
    throw new ApiError('FORBIDDEN', 'This account is disabled', { hint: 'Ask a super admin to re-enable it.' });
  }
  await query(
    `UPDATE principal
        SET last_login_at = now(),
            status = CASE WHEN status = 'invited' THEN 'active' ELSE status END
      WHERE id = $1`,
    [row.id],
  );
  const p = await query<PrincipalRow>(`SELECT ${PRINCIPAL_COLUMNS} ${PRINCIPAL_FROM} WHERE p.id = $1 LIMIT 1`, [row.id]);
  return toPrincipal(p.rows[0]);
}
