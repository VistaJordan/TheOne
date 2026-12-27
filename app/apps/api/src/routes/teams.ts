// 0210 · Teams messages.
//   GET    /admin/integrations/teams                  the panel
//   POST   /admin/integrations/teams/groups           add a group
//   PATCH  /admin/integrations/teams/groups/:id       rename, tick, switch on / off
//   DELETE /admin/integrations/teams/groups/:id
//   GET    /admin/integrations/teams-payments         0275 · what was read from the payment group
// Signing in with Microsoft is what connects a person (routes/auth.ts).

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TEAMS_EVENTS } from '@theone/shared';
import { ApiError, parse } from '../errors.js';
import { removeTeamsGroup, saveTeamsGroup, teamsOverview } from '../services/teams.js';
import { teamsPaymentsOverview } from '../services/teamsPayments.js';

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
    tl: z.string().max(200).nullable().optional(),
    atl: z.string().max(200).nullable().optional(),
  })
  .strict();

function auth(req: FastifyRequest) {
  if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
  return req.auth;
}

export default async function teamsRoutes(app: FastifyInstance): Promise<void> {
  const overview = (req: FastifyRequest) => teamsOverview(auth(req).actingAs);

  app.get('/admin/integrations/teams', async (req) => overview(req));
  app.get('/admin/integrations/teams-payments', async (req) => teamsPaymentsOverview(auth(req).actingAs));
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
