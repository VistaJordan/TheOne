// Routes: the dashboard records (0042).
//
//   GET    /dashboards                  every dashboard this viewer may open
//   GET    /dashboards/:id/data         each card's answer, for THIS viewer
//   POST   /dashboards/preview          an unsaved card, answered (the editor)
//   POST   /dashboards                  build one
//   PATCH  /dashboards/:id              rename, refolder, reshare
//   DELETE /dashboards/:id              (a shipped one returns on next read)
//   POST   /dashboards/:id/widgets      add a card
//   PATCH  /dashboards/widgets/:id      edit a card
//   DELETE /dashboards/widgets/:id      remove a card
//   PUT    /dashboards/:id/order        put its cards in another order
//
// Sharing decides who may open a dashboard; the rows its cards count are
// always scoped to the viewer (0026), so none of this can widen what anyone
// sees. (Registered under the /api prefix in app.ts.)

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SCHEDULE_FREQUENCIES, WIDGET_KINDS, WIDGET_WIDTHS } from '@theone/shared';
import { parse } from '../errors.js';
import { actingPrincipalFromRequest } from '../services/activity.js';
import {
  addWidget,
  createDashboard,
  deleteDashboard,
  deleteWidget,
  listDashboards,
  logCardExport,
  previewWidget,
  reorderWidgets,
  readDashboardData,
  shareOptions,
  updateDashboard,
  updateWidget,
} from '../services/dashboards.js';
import { configSchema } from '../services/dashboardConfig.js';
import {
  createDashboardEmail,
  deleteDashboardEmail,
  listDashboardEmails,
  sendDashboardEmailNow,
  updateDashboardEmail,
} from '../services/dashboardEmails.js';
import { filterSetSchema } from './views.js';

const idParams = z.object({ id: z.string().uuid() });

// 0044 · the board's period arrives as two days; the browser works them out
// from the preset so both sides agree on which month "September" is.
const periodQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // 0049 · the board's filter bar, as the JSON of a filter set. Several values
  // per field (2026-12-10) make it longer than one pick did.
  filters: z.string().max(12000).optional(),
  // 2026-12-10 · a chart click on one card: {widget_id, filters}, ANDed into
  // every other work-order card.
  cross: z.string().max(12000).optional(),
  // 2026-12-10 · the period before, for the figures that compare with it.
  prev_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  prev_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // The shared cards as they are, without the reader's own view of them.
  shared: z.literal('1').optional(),
});

/** The filter bar arrives as JSON in a query string; anything malformed is
    ignored rather than failing the whole board. */
function pageFiltersOf(raw: string | undefined) {
  if (!raw) return null;
  try {
    return filterSetSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

const crossSchema = z.object({ widget_id: z.string().min(1).max(80), filters: filterSetSchema }).strict();

/** A chart click, read the same forgiving way as the filter bar. */
function crossOf(raw: string | undefined) {
  if (!raw) return null;
  try {
    return crossSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

const previewSchema = z
  .object({
    config: configSchema,
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    filters: filterSetSchema.nullable().optional(),
    // 0050 · the dashboard being edited, so the preview counts with its scope.
    dashboard_id: z.string().uuid().nullable().optional(),
  })
  .strict();

const dashboardSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).nullable().optional(),
    folder_id: z.string().uuid().nullable().optional(),
    shared_roles: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    shared_all: z.boolean().optional(),
    // 0073 · people it is shared with one by one.
    shared_people: z.array(z.string().uuid()).max(500).optional(),
    position: z.number().int().min(0).max(999).optional(),
  })
  .strict();

const widgetSchema = z
  .object({
    kind: z.enum(WIDGET_KINDS),
    label: z.string().trim().min(1).max(120),
    config: configSchema,
    width: z.enum(WIDGET_WIDTHS).optional(),
    position: z.number().int().min(0).max(999).optional(),
  })
  .strict();

export default async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get('/dashboards', async (req) => listDashboards(actingPrincipalFromRequest(req)));

  // 0073 · what the Share dialog may pick from: roles and people.
  app.get('/dashboards/share-options', async (req) => shareOptions(actingPrincipalFromRequest(req)));

  app.get('/dashboards/:id/data', async (req) => {
    const { id } = parse(idParams, req.params);
    const { from, to, filters, shared, cross, prev_from, prev_to } = parse(periodQuery, req.query);
    return readDashboardData(id, actingPrincipalFromRequest(req), { from, to }, pageFiltersOf(filters),
      // A view is a preference, so it is the signed-in person's (services/prefs.ts).
      shared ? null : (req.auth?.user.id ?? null),
      { cross: crossOf(cross), previous: prev_from && prev_to ? { from: prev_from, to: prev_to } : null });
  });

  // 2026-12-10 · a card downloaded (super admins only), for the audit log.
  app.post('/dashboards/:id/exported', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const body = parse(
      z.object({ widget_id: z.string().min(1).max(80), label: z.string().trim().min(1).max(120), format: z.enum(['csv', 'png']) }).strict(),
      req.body,
    );
    await logCardExport(id, body, actingPrincipalFromRequest(req));
    return reply.status(204).send();
  });

  app.put('/dashboards/:id/order', async (req) => {
    const { id } = parse(idParams, req.params);
    const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }).strict(), req.body);
    return { dashboard: await reorderWidgets(id, ids, actingPrincipalFromRequest(req)) };
  });

  app.post('/dashboards/preview', async (req) => {
    // The editor sends {config, from, to, filters}; a bare config (the 0042
    // shape) still works.
    const body = req.body as Record<string, unknown> | null;
    if (body && typeof body === 'object' && 'config' in body) {
      const { config, from, to, filters, dashboard_id } = parse(previewSchema, body);
      return previewWidget(
        config,
        actingPrincipalFromRequest(req),
        { from, to },
        filters ?? null,
        dashboard_id ?? null,
      );
    }
    const config = parse(configSchema, req.body);
    return previewWidget(config, actingPrincipalFromRequest(req));
  });

  app.post('/dashboards', async (req, reply) => {
    const body = parse(dashboardSchema, req.body);
    const dashboard = await createDashboard(body, actingPrincipalFromRequest(req));
    return reply.status(201).send({ dashboard });
  });

  app.patch('/dashboards/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(dashboardSchema.partial(), req.body);
    return { dashboard: await updateDashboard(id, body, actingPrincipalFromRequest(req)) };
  });

  app.delete('/dashboards/:id', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    await deleteDashboard(id, actingPrincipalFromRequest(req));
    return reply.status(204).send();
  });

  app.post('/dashboards/:id/widgets', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const body = parse(widgetSchema, req.body);
    const dashboard = await addWidget(id, body, actingPrincipalFromRequest(req));
    return reply.status(201).send({ dashboard });
  });

  app.patch('/dashboards/widgets/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const body = parse(widgetSchema.partial(), req.body);
    return { dashboard: await updateWidget(id, body, actingPrincipalFromRequest(req)) };
  });

  app.delete('/dashboards/widgets/:id', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    await deleteWidget(id, actingPrincipalFromRequest(req));
    return reply.status(204).send();
  });

  // 0230 � a dashboard emailed on a schedule (services/dashboardEmails.ts).
  const scheduleSchema = z.object({
    enabled: z.boolean(),
    frequency: z.enum(SCHEDULE_FREQUENCIES),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7),
    day_of_month: z.number().int().min(1).max(28),
    time: z.string().regex(/^\d{2}:\d{2}$/),
  });
  const emailBody = z
    .object({
      recipients: z.array(z.string().trim().max(254)).max(50).optional(),
      subject: z.string().trim().max(200).nullable().optional(),
      schedule: scheduleSchema.optional(),
    })
    .strict();
  app.get('/dashboards/:id/emails', async (req) => {
    const { id } = parse(idParams, req.params);
    return { emails: await listDashboardEmails(id, actingPrincipalFromRequest(req)) };
  });
  app.post('/dashboards/:id/emails', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const body = parse(emailBody, req.body);
    return reply.status(201).send({ email: await createDashboardEmail(id, body, actingPrincipalFromRequest(req)) });
  });
  app.patch('/dashboard-emails/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    return { email: await updateDashboardEmail(id, parse(emailBody, req.body), actingPrincipalFromRequest(req)) };
  });
  app.delete('/dashboard-emails/:id', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    await deleteDashboardEmail(id, actingPrincipalFromRequest(req));
    return reply.status(204).send();
  });
  app.post('/dashboard-emails/:id/send', async (req) => {
    const { id } = parse(idParams, req.params);
    return { email: await sendDashboardEmailNow(id, actingPrincipalFromRequest(req)) };
  });
}
