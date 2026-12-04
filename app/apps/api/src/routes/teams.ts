// 0210 · Teams messages.
//   GET    /teams/me                                  are my messages posted
//   PUT    /teams/me             { paused }           turn them off / on
//   GET    /admin/integrations/teams                  the panel
//   POST   /admin/integrations/teams/groups           add a group
//   PATCH  /admin/integrations/teams/groups/:id       rename, tick, switch on / off
//   DELETE /admin/integrations/teams/groups/:id
// Signing in with Microsoft is what connects a person (routes/auth.ts).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TEAMS_EVENTS } from '@theone/shared';
import { ApiError, parse } from '../errors.js';
import { pauseTeams, removeTeamsGroup, saveTeamsGroup, teamsMe, teamsOverview } from '../services/teams.js';

const meBody = z.object({ paused: z.boolean() }).strict();
const hour = z.number().int().min(0).max(23).nullable().optional();
const idParams = z.object({ id: z.string().uuid() });
const groupBody = z
  .object({
    name: z.string().max(120).optional(),
    chat: z.string().max(2000).optional(),
    events: z.array(z.enum(TEAMS_EVENTS)).max(TEAMS_EVENTS.length).optional(),
    enabled: z.boolean().optional(),
    entity: z.string().max(60).nullable().optional(),
    from_hour: hour,
    to_hour: hour,
  })
  .strict();

function auth(req: FastifyRequest) {
  if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
  return req.auth;
}

export default async function teamsRoutes(app: FastifyInstance): Promise<void> {
  const overview = (req: FastifyRequest) => teamsOverview(auth(req).actingAs);

  app.get('/teams/me', async (req) => teamsMe(auth(req).user.id));
  app.put('/teams/me', async (req) => {
    const a = auth(req);
    if (a.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to change your Teams messages');
    await pauseTeams(a.user.id, parse(meBody, req.body).paused);
    return teamsMe(a.user.id);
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
