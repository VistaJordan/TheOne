// 0223 · Ecotrak → OBI, a switch per field (Elise, 2026-12-09). The list and
// the defaults are shared (`ECOTRAK_FIELDS`); a row in ecotrak_field_setting is
// a switch someone flipped. The ingest asks `ecotrakFieldSwitchesNow()` before
// it writes; the NTE lock (nteSync.ts) asks whether the NTE switch is on.

import {
  ECOTRAK_FIELDS,
  INTEGRATIONS_PERM_KEY,
  isEcotrakFieldSwitchKey,
  resolveEcotrakFieldSwitches,
  type EcotrakFieldSwitchRow,
  type EcotrakFieldSwitches,
} from '@theone/shared';
import { ApiError } from '../errors.js';
import { query } from '../db.js';
import { logAdminEvent } from './adminAudit.js';
import { requirePerm, type PermissionBearer } from './permissions.js';

const TTL_MS = 10_000;
let cache: { at: number; value: EcotrakFieldSwitches } | null = null;

/** The switches in force, read from the table (10 s memo, cleared by a flip). */
export async function ecotrakFieldSwitchesNow(): Promise<EcotrakFieldSwitches> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const stored: Record<string, boolean> = {};
  try {
    const r = await query<{ key: string; enabled: boolean }>(`SELECT key, enabled FROM ecotrak_field_setting`);
    for (const row of r.rows) stored[row.key] = row.enabled;
  } catch {
    // before 0223: the defaults
  }
  const value = resolveEcotrakFieldSwitches(stored);
  cache = { at: Date.now(), value };
  return value;
}

export async function ecotrakFieldRows(): Promise<EcotrakFieldSwitchRow[]> {
  const on = await ecotrakFieldSwitchesNow();
  return ECOTRAK_FIELDS.map((f) => ({ ...f, on: on[f.key] }));
}

/** Flip one field's switch. Admin › Integrations edit; logged on the integration. */
export async function setEcotrakFieldSwitch(
  user: PermissionBearer & { id: string },
  key: string,
  enabled: boolean,
): Promise<EcotrakFieldSwitchRow[]> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change the Ecotrak sync');
  if (!isEcotrakFieldSwitchKey(key)) throw new ApiError('NOT_FOUND', 'No such Ecotrak field');
  const def = ECOTRAK_FIELDS.find((f) => f.key === key)!;
  if (def.locked) throw new ApiError('CONFLICT', `${def.label} is always on: the sync needs it.`);
  const before = (await ecotrakFieldSwitchesNow())[key];
  await query(
    `INSERT INTO ecotrak_field_setting (key, enabled, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, enabled, user.id],
  );
  cache = null;
  if (before !== enabled) {
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: 'ecotrak',
      action: enabled ? 'ecotrak_field_turned_on' : 'ecotrak_field_turned_off',
      before: { name: `Ecotrak → OBI · ${def.label}`, field: key, enabled: before },
      after: { name: `Ecotrak → OBI · ${def.label}`, field: key, enabled },
    });
  }
  return ecotrakFieldRows();
}
