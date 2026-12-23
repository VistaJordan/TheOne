// 0258 · How a connected AI app's look-up reaches OBI's own routes.
//
// The connector fetches the ordinary GET routes with `app.inject`, as the
// person, so each route's own checks decide what comes back. There is no
// session behind it: the narrowed identity is parked here under a random key
// for the length of one tool call, and the auth guard picks it up by that key.
// The key never leaves the process. The guard lets such a request GET and
// nothing else, and runs its handler READ ONLY at the database.

import { randomBytes } from 'node:crypto';
import type { AuthContext } from '../services/auth.js';

export const AI_INTERNAL_HEADER = 'x-obi-ai';

const parked = new Map<string, AuthContext>();

export async function withParkedIdentity<T>(auth: AuthContext, fn: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const key = randomBytes(32).toString('base64url');
  parked.set(key, { ...auth, readOnly: true });
  try {
    return await fn({ [AI_INTERNAL_HEADER]: key });
  } finally {
    parked.delete(key);
  }
}

export function parkedIdentity(header: unknown): AuthContext | null {
  return typeof header === 'string' ? (parked.get(header) ?? null) : null;
}
