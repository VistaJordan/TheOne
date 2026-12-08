// Routes: OBI updates (migration 0209, services/appUpdates.ts).
//
//   GET    /updates            → { items }  what the person may read, newest first
//   POST   /updates/seen       { ids }      the popup's OK
//   GET    /admin/updates      → { items }  super admins
//   POST   /admin/updates      AppUpdateInput
//   PUT    /admin/updates/:id  AppUpdateInput
//   DELETE /admin/updates/:id
//
// The popup is for the REAL person signed in: while a super admin views as
// someone nothing is pending and an OK records nothing.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { forbidden, parse } from '../errors.js';
import { unauthorized } from '../services/auth.js';
import { permissionSubject } from '../services/activity.js';
import {
  editAppUpdate,
  listAdminAppUpdates,
  listAppUpdates,
  markAppUpdatesSeen,
  postAppUpdate,
  removeAppUpdate,
} from '../services/appUpdates.js';

const inputSchema = z.object({
  title: z.string().max(500),
  body: z.string().max(20_000),
  roles: z.array(z.string().max(64)).max(100).default([]),
});
const idSchema = z.object({ id: z.string().uuid() });

function requireSuperAdmin(req: FastifyRequest): string {
  const me = permissionSubject(req);
  if (!me.isSuperAdmin) throw forbidden('Only a super admin can post OBI updates');
  return me.id;
}

export default async function appUpdateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/updates', async (req) => {
    if (!req.auth) throw unauthorized();
    return { items: await listAppUpdates(req.auth.actingAs, !req.auth.isImpersonating) };
  });

  app.post('/updates/seen', async (req) => {
    if (!req.auth) throw unauthorized();
    const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).max(200) }), req.body);
    if (!req.auth.isImpersonating) await markAppUpdatesSeen(req.auth.user, ids);
    return { ok: true };
  });

  app.get('/admin/updates', async (req) => {
    requireSuperAdmin(req);
    return { items: await listAdminAppUpdates() };
  });

  app.post('/admin/updates', async (req) => {
    const actorId = requireSuperAdmin(req);
    await postAppUpdate(actorId, parse(inputSchema, req.body));
    return { items: await listAdminAppUpdates() };
  });

  app.put('/admin/updates/:id', async (req) => {
    const actorId = requireSuperAdmin(req);
    const { id } = parse(idSchema, req.params);
    await editAppUpdate(actorId, id, parse(inputSchema, req.body));
    return { items: await listAdminAppUpdates() };
  });

  app.delete('/admin/updates/:id', async (req) => {
    const actorId = requireSuperAdmin(req);
    const { id } = parse(idSchema, req.params);
    await removeAppUpdate(actorId, id);
    return { items: await listAdminAppUpdates() };
  });
}
