// 0210 · Teams messages.
//   GET    /teams/me                                  my connection
//   POST   /teams/connect        { return_to }        Microsoft's sign-in link
//   DELETE /teams/connection                          disconnect
//   GET    /admin/integrations/teams                  the panel
//   POST   /admin/integrations/teams/groups           add a group
//   PATCH  /admin/integrations/teams/groups/:id       rename, tick, switch on / off
//   DELETE /admin/integrations/teams/groups/:id
// Microsoft sends the person back to /auth/callback (routes/auth.ts). A
// connection is always the REAL user's, never the viewed person's.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TEAMS_EVENTS } from '@theone/shared';
import { ApiError, parse } from '../errors.js';
import { disconnectTeams, removeTeamsGroup, saveTeamsGroup, startTeamsConnect, teamsMe, teamsOverview } from '../services/teams.js';

const connectBody = z.object({ return_to: z.string().max(500) }).strict();
const idParams = z.object({ id: z.string().uuid() });
const groupBody = z
  .object({
    name: z.string().max(120).optional(),
    chat: z.string().max(2000).optional(),
    events: z.array(z.enum(TEAMS_EVENTS)).max(TEAMS_EVENTS.length).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

function auth(req: FastifyRequest) {
  if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
  return req.auth;
}

function ownConnection(req: FastifyRequest) {
  const a = auth(req);
  if (a.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to change your Teams connection');
  return a.user;
}

export default async function teamsRoutes(app: FastifyInstance): Promise<void> {
  const overview = (req: FastifyRequest) => teamsOverview(auth(req).actingAs, auth(req).user.id);

  app.get('/teams/me', async (req) => teamsMe(auth(req).user.id));
  // return_to goes through the callback's safeRedirect: only ever our own app.
  app.post('/teams/connect', async (req) => startTeamsConnect(ownConnection(req), parse(connectBody, req.body).return_to));
  app.delete('/teams/connection', async (req) => {
    const user = ownConnection(req);
    await disconnectTeams(user.id);
    return teamsMe(user.id);
  });

  app.get('/admin/integrations/teams', async (req) => overview(req));
  app.post('/admin/integrations/teams/groups', async (req) => {
    await saveTeamsGroup(auth(req).actingAs, null, parse(groupBody, req.body));
    return overview(req);
  });
  app.patch('/admin/integrations/teams/groups/:id', async (req) => {
    await saveTeamsGroup(auth(req).actingAs, parse(idParams, req.params).id, parse(groupBody, req.body));
    return overview(req);
  });
  app.delete('/admin/integrations/teams/groups/:id', async (req) => {
    await removeTeamsGroup(auth(req).actingAs, parse(idParams, req.params).id);
    return overview(req);
  });
}
