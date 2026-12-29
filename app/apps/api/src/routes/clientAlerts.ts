// 0276 · Client Alerts (services/clientAlerts.ts). Every write answers with
// the whole page, counted again.
//
//   GET    /client-alerts                    the list, stopped clients, days off
//   GET    /client-alerts/count              the tab's badge
//   GET    /client-alerts/:id                AFMs, locations, reasons, history
//   GET    /client-alerts/:id/summary        the AI summary
//   POST   /client-alerts/:id/handle         {outcome, spoke_to?, note, check_again_on}
//   POST   /client-alerts/:id/reopen
//   POST   /client-alerts/:id/still-client   {still_client}
//   PUT    /client-alerts/days               {items: [{client_id, days|null}]}
//   POST   /client-alerts/days-off           {day, name?}
//   DELETE /client-alerts/days-off/:day

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isRealCalendarDate } from '@theone/shared';
import { parse } from '../errors.js';
import { actingPrincipalFromRequest } from '../services/activity.js';
import {
  addClientAlertDayOff,
  clientAlertDetail,
  clientAlertSummary,
  countClientAlerts,
  decideStoppedClient,
  handleClientAlert,
  listClientAlerts,
  removeClientAlertDayOff,
  reopenClientAlert,
  setClientAlertDays,
} from '../services/clientAlerts.js';

const idParams = z.object({ id: z.string().uuid() });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealCalendarDate, 'Pick a real day');
const handleBody = z
  .object({ outcome: z.enum(['positive', 'negative']), spoke_to: z.string().max(200).nullable().optional(), note: z.string().max(4000), check_again_on: day })
  .strict();
const daysBody = z.object({ items: z.array(z.object({ client_id: z.string().uuid(), days: z.number().int().nullable() }).strict()).min(1).max(500) }).strict();
const dayOffBody = z.object({ day, name: z.string().max(80).optional() }).strict();

export default async function clientAlertRoutes(app: FastifyInstance): Promise<void> {
  const id = (params: unknown) => parse(idParams, params).id;
  app.get('/client-alerts', async (req) => listClientAlerts(actingPrincipalFromRequest(req)));
  app.get('/client-alerts/count', async (req) => countClientAlerts(actingPrincipalFromRequest(req)));
  app.get('/client-alerts/:id', async (req) => clientAlertDetail(id(req.params), actingPrincipalFromRequest(req)));
  app.get('/client-alerts/:id/summary', async (req) => clientAlertSummary(id(req.params), actingPrincipalFromRequest(req), req.auth!.user.id));
  app.post('/client-alerts/:id/handle', async (req) => handleClientAlert(id(req.params), parse(handleBody, req.body), actingPrincipalFromRequest(req)));
  app.post('/client-alerts/:id/reopen', async (req) => reopenClientAlert(id(req.params), actingPrincipalFromRequest(req)));
  app.post('/client-alerts/:id/still-client', async (req) =>
    decideStoppedClient(id(req.params), parse(z.object({ still_client: z.boolean() }).strict(), req.body).still_client, actingPrincipalFromRequest(req)));
  app.put('/client-alerts/days', async (req) => setClientAlertDays(parse(daysBody, req.body).items, actingPrincipalFromRequest(req)));
  app.post('/client-alerts/days-off', async (req) => {
    const b = parse(dayOffBody, req.body);
    return addClientAlertDayOff(b.day, b.name ?? '', actingPrincipalFromRequest(req));
  });
  app.delete('/client-alerts/days-off/:day', async (req) => removeClientAlertDayOff(parse(z.object({ day }), req.params).day, actingPrincipalFromRequest(req)));
}
