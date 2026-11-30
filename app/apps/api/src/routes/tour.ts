// Routes: the guided tour (migration 0172, services/tour.ts).
//
//   GET  /tour              → TourState     is it due for the person signed in
//   POST /tour/done         { outcome, step } → TourState   finished or skipped
//   GET  /admin/tour        → TourOverview  the switch + who has seen it (admin/settings view)
//   PUT  /admin/tour        { enabled } → TourOverview     (admin/settings edit)
//
// /tour reads and writes the REAL person (`req.auth.user`): while a super
// admin views as someone, it is never due and nothing is recorded.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminPermKey } from '@theone/shared';
import { parse } from '../errors.js';
import { unauthorized } from '../services/auth.js';
import { actingPrincipalFromRequest } from '../services/activity.js';
import { requirePerm } from '../services/permissions.js';
import { recordTour, setTourEnabled, tourOverview, tourStateFor } from '../services/tour.js';

export default async function tourRoutes(app: FastifyInstance): Promise<void> {
  app.get('/tour', async (req) => {
    if (!req.auth) throw unauthorized();
    if (req.auth.isImpersonating) return { show: false, eligible: false };
    return tourStateFor(req.auth.user);
  });

  app.post('/tour/done', async (req) => {
    if (!req.auth) throw unauthorized();
    const body = parse(
      z.object({ outcome: z.enum(['finished', 'skipped']), step: z.number().int().min(0).max(500).nullable().optional() }),
      req.body,
    );
    if (req.auth.isImpersonating) return { show: false, eligible: false };
    await recordTour(req.auth.user.id, body.outcome, body.step ?? null);
    return tourStateFor(req.auth.user);
  });

  app.get('/admin/tour', async (req) => {
    requirePerm(actingPrincipalFromRequest(req), adminPermKey('settings'), 'view', 'Admin › settings is not available to you');
    return tourOverview();
  });

  app.put('/admin/tour', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    requirePerm(actor, adminPermKey('settings'), 'edit', 'You cannot make changes in Admin › settings');
    const body = parse(z.object({ enabled: z.boolean() }), req.body);
    await setTourEnabled(actor.id, body.enabled);
    return tourOverview();
  });
}
