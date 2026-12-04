// OBI updates (migration 0209, Elise 2026-12-04): the popup everyone closes
// with OK and the OBI updates section of Notifications. An update for some
// roles only is shown to those roles and to super admins.

import {
  APP_UPDATE_POPUP_DAYS,
  appUpdateProblem,
  type AdminAppUpdate,
  type AppUpdate,
  type AppUpdateInput,
} from '@theone/shared';
import { query } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { logAdminEvent } from './adminAudit.js';

interface Viewer {
  id: string;
  role: string | null;
  isSuperAdmin: boolean;
}

/** $2 the viewer's role, $3 whether they are a super admin. */
const VISIBLE_SQL = `u.removed_at IS NULL AND ($3::boolean OR u.roles = '{}' OR $2::text = ANY(u.roles))`;

/** Newest first. `popup` false (viewing as someone): nothing is pending. An
    update posted before the person's account existed never pops up. */
export async function listAppUpdates(viewer: Viewer, popup: boolean): Promise<AppUpdate[]> {
  const r = await query<{ id: string; title: string; body: string; created_at: Date; pending: boolean }>(
    `SELECT u.id::text AS id, u.title, u.body, u.created_at,
            ($4::boolean AND s.update_id IS NULL AND u.created_at >= p.created_at
              AND u.created_at > now() - make_interval(days => ${APP_UPDATE_POPUP_DAYS})) AS pending
       FROM app_update u
       JOIN principal p ON p.id = $1
       LEFT JOIN app_update_seen s ON s.update_id = u.id AND s.principal_id = p.id
      WHERE ${VISIBLE_SQL}
      ORDER BY u.created_at DESC
      LIMIT 200`,
    [viewer.id, viewer.role, viewer.isSuperAdmin, popup],
  );
  return r.rows.map((u) => ({ ...u, created_at: u.created_at.toISOString() }));
}

export async function markAppUpdatesSeen(viewer: Viewer, ids: string[]): Promise<void> {
  await query(
    `INSERT INTO app_update_seen (update_id, principal_id)
     SELECT u.id, $1 FROM app_update u WHERE ${VISIBLE_SQL} AND u.id = ANY($4::uuid[])
     ON CONFLICT DO NOTHING`,
    [viewer.id, viewer.role, viewer.isSuperAdmin, ids],
  );
}

export async function listAdminAppUpdates(): Promise<AdminAppUpdate[]> {
  const r = await query<Omit<AdminAppUpdate, 'created_at'> & { created_at: Date }>(
    `SELECT u.id::text AS id, u.title, u.body, u.roles, u.created_at, p.display_name AS created_by_name,
            (SELECT count(*)::int FROM app_update_seen s WHERE s.update_id = u.id) AS seen
       FROM app_update u LEFT JOIN principal p ON p.id = u.created_by
      WHERE u.removed_at IS NULL
      ORDER BY u.created_at DESC
      LIMIT 200`,
  );
  return r.rows.map((u) => ({ ...u, created_at: u.created_at.toISOString() }));
}

async function clean(input: AppUpdateInput): Promise<AppUpdateInput> {
  const problem = appUpdateProblem(input);
  if (problem) throw badRequest(problem);
  const roles = [...new Set(input.roles)];
  if (roles.length) {
    const r = await query<{ code: string }>(`SELECT code FROM role WHERE code = ANY($1::text[])`, [roles]);
    const unknown = roles.filter((c) => !r.rows.some((x) => x.code === c));
    if (unknown.length) throw badRequest(`No such role: ${unknown.join(', ')}`);
  }
  return { title: input.title.trim(), body: input.body.trim(), roles };
}

const snapshot = (u: AppUpdateInput) => ({ name: u.title, body: u.body, roles: u.roles });

export async function postAppUpdate(actorId: string, input: AppUpdateInput): Promise<string> {
  const u = await clean(input);
  const r = await query<{ id: string }>(
    `INSERT INTO app_update (title, body, roles, created_by) VALUES ($1, $2, $3, $4) RETURNING id::text AS id`,
    [u.title, u.body, u.roles, actorId],
  );
  const id = r.rows[0].id;
  await logAdminEvent({ actorId, entity: 'app_update', entityId: id, action: 'app_update_posted', after: snapshot(u) });
  return id;
}

async function loadUpdate(id: string): Promise<AppUpdateInput> {
  const r = await query<AppUpdateInput>(`SELECT title, body, roles FROM app_update WHERE id = $1 AND removed_at IS NULL`, [id]);
  if (!r.rows[0]) throw notFound('Update not found');
  return r.rows[0];
}

/** A correction: whoever already clicked OK is not shown it again. */
export async function editAppUpdate(actorId: string, id: string, input: AppUpdateInput): Promise<void> {
  const before = await loadUpdate(id);
  const u = await clean(input);
  await query(`UPDATE app_update SET title = $2, body = $3, roles = $4, updated_at = now() WHERE id = $1`, [id, u.title, u.body, u.roles]);
  await logAdminEvent({ actorId, entity: 'app_update', entityId: id, action: 'app_update_edited', before: snapshot(before), after: snapshot(u) });
}

export async function removeAppUpdate(actorId: string, id: string): Promise<void> {
  const before = await loadUpdate(id);
  await query(`UPDATE app_update SET removed_at = now() WHERE id = $1`, [id]);
  await logAdminEvent({ actorId, entity: 'app_update', entityId: id, action: 'app_update_removed', before: snapshot(before) });
}
