// Fastify assembly — The One API. All routes under /api.
//
// No CORS: in dev the browser reaches this through the Vite proxy, and on
// Vercel the SPA and the function share one origin — every request is
// same-origin either way. That is also what makes a SameSite=Lax session
// cookie work without any cross-site relaxation.
//
// ORDER MATTERS BELOW. Cookies must be parsed before the auth guard can read
// one; the guard must be registered before any business route so that no route
// can ever be added and accidentally left unauthenticated.
//
// Split out of index.ts so two entrypoints can share it verbatim:
//   index.ts        local dev — listens on a port, starts the scheduler
//   app/api/*       Vercel    — hands requests to the instance, never listens

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { config } from './config.js';
import { registerErrorHandler, badRequest } from './errors.js';
import authGuard from './plugins/authGuard.js';
import { installLiveChange } from './plugins/liveChange.js';
import { kickClickUp } from './services/clickup.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import workOrdersRoutes from './routes/workOrders.js';
import statusesRoutes from './routes/statuses.js';
import kpisRoutes from './routes/kpis.js';
import metricsRoutes from './routes/metrics.js';
import activityRoutes from './routes/activity.js';
import principalsRoutes from './routes/principals.js';
import quoteRoutes from './routes/quotes.js';
import callRoutes from './routes/calls.js';
import vendorRoutes from './routes/vendors.js';
import vendorWorkRoutes from './routes/vendorWork.js';
import noticeRoutes from './routes/notices.js';
import popupRoutes from './routes/popups.js';
import tourRoutes from './routes/tour.js';
import appUpdateRoutes from './routes/appUpdates.js';
import portfolioRoutes from './routes/portfolio.js';
import clientAlertRoutes from './routes/clientAlerts.js';
import clientTeamRoutes from './routes/clientTeams.js';
import woRecordRoutes from './routes/woRecord.js';
import maintenanceRoutes from './routes/maintenance.js';
import vendorExtraRoutes from './routes/vendorExtras.js';
import purchasingRoutes from './routes/purchasing.js';
import paymentRoutes from './routes/payments.js';
import obligationRoutes from './routes/obligations.js';
import integrationRoutes from './routes/integrations.js';
import viewRoutes from './routes/views.js';
import prefsRoutes from './routes/prefs.js';
import automationsRoutes from './routes/automations.js';
import approvalRoutes from './routes/approvals.js';
import visitRoutes from './routes/visits.js';
import signoffRoutes from './routes/signoff.js';
import adminIntegrationRoutes from './routes/adminIntegrations.js';
import teamsRoutes from './routes/teams.js';
import adminDocsRoutes from './routes/adminDocs.js';
import webhookRoutes from './routes/webhooks.js';
import intakeRoutes from './routes/intake.js';
import dashboardRoutes from './routes/dashboards.js';
import invoiceRoutes from './routes/invoices.js';
import contractRoutes from './routes/contracts.js';
import priceRoutes from './routes/prices.js';
import vendorBillRoutes from './routes/vendorBills.js';
import plannedMaintenanceRoutes from './routes/plannedMaintenance.js';
import billingProposalRoutes from './routes/billingProposals.js';
import clientUpdateRoutes from './routes/clientUpdates.js';
import assistantRoutes from './routes/assistant.js';
import aiRoutes from './routes/ai.js';
import aiConnectorRoutes from './routes/aiConnector.js';
import addressRoutes from './routes/address.js';
import clientReportRoutes from './routes/clientReport.js';
import holoRoutes from './routes/holo.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: true });

  registerErrorHandler(app);

  // Replaces Fastify's built-in JSON parser with the same behaviour plus the
  // raw text on the request. A malformed body still yields the §5 400 shape.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (req, body: string | Buffer, done) => {
      const text = typeof body === 'string' ? body : body.toString('utf8');
      req.rawBody = text;
      if (text.trim() === '') return done(null, undefined);
      try {
        done(null, JSON.parse(text));
      } catch {
        done(badRequest('Body is not valid JSON'), undefined);
      }
    },
  );

  await app.register(cookie);

  // 0078 · after any write, push what ClickUp is owed (a no-op while the
  // switch is off or no token is set). Runs after the response is sent; on
  // Vercel kickClickUp keeps the work alive with waitUntil, and the minute
  // cron catches whatever a frozen lambda drops.
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (reply.statusCode >= 400 || !req.url.startsWith('/api/') || req.url.startsWith('/api/auth/')) return;
    if (req.url.startsWith('/api/admin/integrations/clickup') || req.url.startsWith('/api/webhooks/clickup-sync')) return;
    if (req.url.startsWith('/api/mcp') || req.url.startsWith('/api/oauth/')) return; // 0258 · reads only
    kickClickUp();
  });

  // 0126 · every write rings the live-sync doorbell for the other screens.
  installLiveChange(app);

  // Liveness only — deliberately says nothing about who is asking.
  app.get('/api/health', async () => ({ ok: true, auth_mode: config.authMode }));

  // 1 · the guard, before anything it protects
  await app.register(authGuard);

  // 2 · sign-in surface (allowlisted inside the guard)
  await app.register(authRoutes, { prefix: '/api' });

  // 3 · everything else — now unreachable without a session
  await app.register(adminRoutes, { prefix: '/api' });
  await app.register(workOrdersRoutes, { prefix: '/api' });
  await app.register(statusesRoutes, { prefix: '/api' });
  await app.register(kpisRoutes, { prefix: '/api' });
  await app.register(metricsRoutes, { prefix: '/api' });
  await app.register(activityRoutes, { prefix: '/api' });
  await app.register(principalsRoutes, { prefix: '/api' });
  await app.register(quoteRoutes, { prefix: '/api' });
  await app.register(callRoutes, { prefix: '/api' });
  await app.register(vendorRoutes, { prefix: '/api' });
  await app.register(vendorWorkRoutes, { prefix: '/api' });
  await app.register(noticeRoutes, { prefix: '/api' });
  // 2026-12-20 · pop-up notifications (Web Push); importing it also hooks notify().
  await app.register(popupRoutes, { prefix: '/api' });
  // 0172 · the guided tour and its switch in Admin › Settings.
  await app.register(tourRoutes, { prefix: '/api' });
  await app.register(appUpdateRoutes, { prefix: '/api' });
  await app.register(portfolioRoutes, { prefix: '/api' });
  // 0096 · Clients › Account team.
  await app.register(clientAlertRoutes, { prefix: '/api' });
  await app.register(clientTeamRoutes, { prefix: '/api' });
  await app.register(woRecordRoutes, { prefix: '/api' });
  await app.register(maintenanceRoutes, { prefix: '/api' });
  await app.register(vendorExtraRoutes, { prefix: '/api' });
  await app.register(purchasingRoutes, { prefix: '/api' });
  await app.register(paymentRoutes, { prefix: '/api' });
  // S5 · /pulse, /obligations, /notifications. Every handler degrades to an
  // empty payload until migration 0004 has been applied, so registering it
  // cannot break a running API that is still on 0003.
  await app.register(obligationRoutes, { prefix: '/api' });
  // Ecotrak ingestion — manual trigger; the worker polls on the same service.
  // Refuses to run in DEMO_MODE (see routes/integrations.ts).
  await app.register(integrationRoutes, { prefix: '/api' });
  await app.register(viewRoutes, { prefix: '/api' });
  await app.register(prefsRoutes, { prefix: '/api' });
  await app.register(automationsRoutes, { prefix: '/api' });
  await app.register(approvalRoutes, { prefix: '/api' });
  await app.register(visitRoutes, { prefix: '/api' });
  // 0070: sign-off sheets — blank per entity, shared through Quo, signed copy filed.
  await app.register(signoffRoutes, { prefix: '/api' });
  // 0073: a work order saved as a PDF, and the two layouts in Admin › Settings.
  // 0074: Admin › Integrations — every connector's on / off switch.
  await app.register(adminIntegrationRoutes, { prefix: '/api' });
  await app.register(teamsRoutes, { prefix: '/api' });
  // 0140 · address suggestions from Google Maps, and the count of what we ask it.
  await app.register(addressRoutes, { prefix: '/api' });
  // 0075 — Admin › Documentation: the live snapshot the BRD / SOP / lifecycle read.
  await app.register(adminDocsRoutes, { prefix: '/api' });
  // Rule 7.3.2 · machine-to-machine receivers, secret-gated (not sessions).
  await app.register(webhookRoutes, { prefix: '/api' });
  // Section 14 (0040) · the OP Admin's work-order intake staging area.
  await app.register(intakeRoutes, { prefix: '/api' });
  // 0042 · dashboards as records: folders, widgets, shared to roles.
  await app.register(dashboardRoutes, { prefix: '/api' });
  // 0045 · invoices — the bill to the client, as a record at last.
  await app.register(invoiceRoutes, { prefix: '/api' });
  // 0046 · contracts and labor rates; 0047 · vendor bills (AP) and tiers.
  await app.register(contractRoutes, { prefix: '/api' });
  // 0101 · the price list per entity, client and trade.
  await app.register(priceRoutes, { prefix: '/api' });
  await app.register(vendorBillRoutes, { prefix: '/api' });
  // 0051 — schedules that raise work orders by the calendar.
  await app.register(plannedMaintenanceRoutes, { prefix: '/api' });
  // 0053 — what a contract proposes to bill on completion (BRD §6.4).
  await app.register(billingProposalRoutes, { prefix: '/api' });
  // 0055 — per-client trackers, shared by link or email.
  await app.register(clientUpdateRoutes, { prefix: '/api' });
  // 0256 — /green-thumb: a client's own dashboard, for the people named on it.
  await app.register(clientReportRoutes, { prefix: '/api' });
  // 0261 — Komobi: a person's requests to the Innovation Team, and its inbox.
  await app.register(holoRoutes, { prefix: '/api' });
  // 0068 — the assistant: questions answered from live look-ups, as the asker.
  await app.register(assistantRoutes, { prefix: '/api' });
  // 0138 — AI usage: the model, daily limit and monthly budget per AI feature.
  await app.register(aiRoutes, { prefix: '/api' });
  // 0258 — the AI connector (MCP): Claude and ChatGPT read OBI as the person who
  // connected them. No prefix: two of its documents live under /.well-known.
  await app.register(aiConnectorRoutes);

  return app;
}
