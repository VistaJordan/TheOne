// 0167 · password sign-in for a person without a Byblos Vista account (Elise,
// 2026-11-30). Pure vocabulary shared by the API and the web.

/** Shortest password accepted when one is set or changed. */
export const PASSWORD_MIN_LENGTH = 10;
/** Longest — scrypt reads it all, so keep a ceiling. */
export const PASSWORD_MAX_LENGTH = 200;

/** Failed password sign-ins allowed per IP, and per username, per window. */
export const PASSWORD_LOGIN_MAX_FAILURES = 5;
export const PASSWORD_LOGIN_WINDOW_MS = 60_000;

/** The one refusal sentence for every wrong part of a password sign-in. */
export const PASSWORD_LOGIN_REFUSED_MESSAGE = 'Wrong username or password';

/** Audit actions. The password itself is never written anywhere. */
export const PASSWORD_SIGN_IN_ACTION = 'password_sign_in';
export const PASSWORD_SIGN_IN_FAILED_ACTION = 'password_sign_in_failed';
export const PASSWORD_SET_ACTION = 'user_password_set';
export const PASSWORD_REMOVED_ACTION = 'user_password_removed';
export const PASSWORD_CHANGED_ACTION = 'password_changed';

/** Why a new password is refused, or null when it is fine. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < PASSWORD_MIN_LENGTH) return `The password needs at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (pw.length > PASSWORD_MAX_LENGTH) return `The password can have at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (pw.trim() !== pw) return 'The password cannot start or end with a space.';
  if (!/[A-Za-z]/.test(pw) || !/[^A-Za-z]/.test(pw)) return 'The password needs letters and at least one number or symbol.';
  return null;
}
