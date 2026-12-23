// 0258 · Ending every AI app a person connected: their access was turned off,
// or their account was. On its own so users.ts needs nothing else of the
// connector.

import { withTransaction, type Queryable } from '../db.js';

export async function revokeAll(tx: Queryable, principalId: string): Promise<void> {
  await tx.query(`UPDATE ai_connection SET revoked_at = now() WHERE principal_id = $1 AND revoked_at IS NULL`, [principalId]);
  await tx.query(`DELETE FROM ai_token t USING ai_connection c WHERE c.id = t.connection_id AND c.principal_id = $1`, [principalId]);
  await tx.query(`DELETE FROM ai_auth_code WHERE principal_id = $1`, [principalId]);
}

export async function endAiConnections(principalId: string): Promise<void> {
  await withTransaction((tx) => revokeAll(tx, principalId));
}
