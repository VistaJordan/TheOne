// Routes: Admin › Integrations (migration 0074) — every connector with its
// on / off switch.
//
//   GET  /admin/integrations            the list, each with enabled + configured
//   PUT  /admin/integrations/:key       { enabled: boolean }
//
// Gated on admin/integrations view / edit of the person whose rights count
// (D6, Wave B): the person being viewed while viewing as them, else the user.
// Viewing as someone never flips a switch — the session is read-only
// (plugins/authGuard.ts) — it only shows the page as they would see it.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiError, parse } from '../errors.js';
import { listIntegrations, setIntegration } from '../services/integrations.js';
import {
  clickUpInboundState,
  makeClickUpAutomationLink,
  registerClickUpWebhook,
  removeClickUpWebhook,
  setClickUpReopenChoices,
} from '../services/clickupInbound.js';
import { requirePerm } from '../services/permissions.js';
import { INTEGRATIONS_PERM_KEY, easternDay, isRealCalendarDate } from '@theone/shared';
import { exportClickUpChangesCsv, listClickUpChanges } from '../services/clickupChanges.js';
import { logExport } from '../services/adminAudit.js';
import { ecotrakOverview, registerEcotrakWebhooksNow, syncEcotrakNow } from '../services/ecotrakAdmin.js';
import { setEcotrakFieldSwitch } from '../services/ecotrakFieldSwitches.js';
import {
  clickUpOverview,
  refreshClickUp,
  retryClickUpTask,
  saveClickUpMap,
  setClickUpDedupe,
  setClickUpList,
  syncClickUpNow,
} from '../services/clickup.js';
import {
  checkClickUpMonitorNow,
  clickUpMonitorOverview,
  resendClickUpTask,
  saveClickUpMonitorSettings,
  sendClickUpMonitorTest,
} from '../services/clickupMonitor.js';
import {
  checkSourceNow,
  disconnectMailbox,
  emailIntakeOverview,
  finishGmailConnect,
  parseSource,
  retryIntakeMessage,
  setSourceMailbox,
  startGmailConnect,
} from '../services/emailIntake.js';
// 0171 · Email intake.
const sourceParams = z.object({ source: z.string().min(1).max(40) });
const intakeMessageParams = z.object({ source: z.string().min(1).max(40), id: z.string().uuid() });
const connectBody = z.object({ origin: z.string().min(1).max(300), mailbox: z.string().max(320).nullable().optional() }).strict();
const mailboxBody = z.object({ mailbox: z.string().max(320).nullable() }).strict();
const mailboxParams = z.object({ email: z.string().min(3).max(320) });
const callbackQuery = z.object({ code: z.string().max(2000).optional(), state: z.string().max(2000).optional(), error: z.string().max(200).optional() }).passthrough();
// 0164 · the ClickUp sync monitor.
const changesDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealCalendarDate, 'That is not a real date');
const changesQuery = z.object({
  from: changesDay,
  to: changesDay,
  user: z.string().max(20).optional(),
  kind: z.string().max(20).optional(),
  q: z.string().max(100).optional(),
});
const monitorQuery = z.object({ state: z.string().max(20).optional(), q: z.string().max(100).optional() });
const monitorSettingsBody = z
  .object({
    teams_webhook_url: z.string().max(2000).nullable().optional(),
    alert_after_minutes: z.number().int().min(5).max(1440).optional(),
    alert_differs: z.boolean().optional(),
  })
  .strict();
const reopenBody = z.object({ filter: z.enum(['fm', 'comp']), off: z.array(z.string().min(1).max(80)).max(500) }).strict();
const clickUpDedupeBody = z.object({ days: z.number().int().min(0).max(90) }).strict();
// 0223 · Ecotrak → OBI, one field's switch.
const ecotrakFieldBody = z.object({ enabled: z.boolean() }).strict();

// 0078 · ClickUp's own panel under its row.
const clickUpListBody = z.object({ list: z.string().min(1).max(500) }).strict();
const clickUpMapBody = z
  .object({
    rows: z
      .array(z.object({ source: z.string().min(1).max(200), target: z.string().min(1).max(40), cu_field_id: z.string().max(100).nullable() }).strict())
      .max(500),
  })
  .strict();
const taskParams = z.object({ taskId: z.string().uuid() });

const keyParams = z.object({ key: z.string().min(1).max(40) });
const body = z.object({ enabled: z.boolean() }).strict();

function realUser(req: FastifyRequest) {
  if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
  // D6 (Wave B): the person being viewed while viewing as them; else the user.
  return req.auth.actingAs;
}

export default async function adminIntegrationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/integrations', async (req) => listIntegrations(realUser(req)));

  app.put('/admin/integrations/:key', async (req) => {
    const { key } = parse(keyParams, req.params);
    const { enabled } = parse(body, req.body);
    return setIntegration(key, enabled, realUser(req));
  });

  // 0079 · Ecotrak → OBI's panel: last run, Sync now (read only).
  //   GET  /admin/integrations/ecotrak              the panel
  //   POST /admin/integrations/ecotrak/sync         read Ecotrak now
  app.get('/admin/integrations/ecotrak', async (req) => ecotrakOverview(realUser(req)));
  app.post('/admin/integrations/ecotrak/sync', async (req) => syncEcotrakNow(realUser(req)));
  // 0223 · a switch per field the sync writes.
  //   PUT  /admin/integrations/ecotrak/fields/:key  { enabled: boolean }
  app.put<{ Params: { key: string } }>('/admin/integrations/ecotrak/fields/:key', async (req) => ({
    fields: await setEcotrakFieldSwitch(realUser(req), req.params.key, parse(ecotrakFieldBody, req.body).enabled),
  }));
  // 0114 · Register webhooks — the one write to Ecotrak (our own integration
  // settings there). The person signed in, a super admin, never while
  // viewing as someone else.
  app.post('/admin/integrations/ecotrak/webhooks', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to register the Ecotrak webhooks');
    return registerEcotrakWebhooksNow(req.auth.user);
  });

  //   GET  /admin/integrations/clickup              the panel
  //   PUT  /admin/integrations/clickup/list         { list: URL or id }
  //   POST /admin/integrations/clickup/refresh      re-read fields / statuses / members
  //   PUT  /admin/integrations/clickup/map          { rows: [{ source, target, cu_field_id }] }
  //   POST /admin/integrations/clickup/sync         push what is owed now
  //   POST /admin/integrations/clickup/retry/:taskId
  app.get('/admin/integrations/clickup', async (req) => clickUpOverview(realUser(req)));
  app.put('/admin/integrations/clickup/list', async (req) => setClickUpList(realUser(req), parse(clickUpListBody, req.body).list));
  app.post('/admin/integrations/clickup/refresh', async (req) => refreshClickUp(realUser(req)));
  app.put('/admin/integrations/clickup/map', async (req) => saveClickUpMap(realUser(req), parse(clickUpMapBody, req.body).rows));
  app.post('/admin/integrations/clickup/sync', async (req) => syncClickUpNow(realUser(req)));
  app.put('/admin/integrations/clickup/dedupe', async (req) => setClickUpDedupe(realUser(req), parse(clickUpDedupeBody, req.body).days));
  // 0169 · ClickUp → OBI: the webhook's state and Register webhook (the
  // person signed in, a super admin, never while viewing as someone else).
  app.get('/admin/integrations/clickup/inbound', async (req) => {
    requirePerm(realUser(req), INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
    return clickUpInboundState();
  });
  // 0203 · which FMs' and Comps' reopened tasks come back to OBI.
  app.put('/admin/integrations/clickup/reopen-filter', async (req) => {
    const actor = realUser(req);
    requirePerm(actor, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
    const { filter, off } = parse(reopenBody, req.body);
    return setClickUpReopenChoices(actor.id, filter, off);
  });
  app.post('/admin/integrations/clickup/webhook', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to register the ClickUp webhook');
    return registerClickUpWebhook(req.auth.user);
  });
  // 0174 · the ClickUp automation's link (made / replaced, shown once) and
  // removing the workspace webhook. Same people as above.
  app.post('/admin/integrations/clickup/automation-link', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to make the ClickUp automation link');
    return makeClickUpAutomationLink(req.auth.user);
  });
  app.delete('/admin/integrations/clickup/webhook', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to remove the ClickUp webhook');
    return removeClickUpWebhook(req.auth.user);
  });
  // 0164 · the ClickUp sync monitor: is every mapped value in ClickUp?
  //   GET  /admin/integrations/clickup/monitor?state=&q=   the page
  //   POST /admin/integrations/clickup/monitor/check        check now
  //   PUT  /admin/integrations/clickup/monitor/settings     Teams link, delay
  //   POST /admin/integrations/clickup/monitor/test         a test message to Teams
  //   POST /admin/integrations/clickup/monitor/resend/:taskId
  app.get('/admin/integrations/clickup/monitor', async (req) => clickUpMonitorOverview(realUser(req), parse(monitorQuery, req.query)));
  app.post('/admin/integrations/clickup/monitor/check', async (req) => checkClickUpMonitorNow(realUser(req), parse(monitorQuery, req.query)));
  app.put('/admin/integrations/clickup/monitor/settings', async (req) => saveClickUpMonitorSettings(realUser(req), parse(monitorSettingsBody, req.body)));
  app.post('/admin/integrations/clickup/monitor/test', async (req) => sendClickUpMonitorTest(realUser(req)));
  app.post('/admin/integrations/clickup/monitor/resend/:taskId', async (req) =>
    resendClickUpTask(realUser(req), parse(taskParams, req.params).taskId, parse(monitorQuery, req.query)),
  );
  // 0211 · the changes people made in ClickUp, and the same rows as CSV.
  app.get('/admin/integrations/clickup/changes', async (req) => {
    requirePerm(realUser(req), INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
    return listClickUpChanges(parse(changesQuery, req.query));
  });
  app.get('/admin/integrations/clickup/changes/export', async (req, reply) => {
    const actor = realUser(req);
    requirePerm(actor, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
    const filters = parse(changesQuery, req.query);
    const { csv, rows } = await exportClickUpChangesCsv(filters);
    const name = `clickup-changes-${easternDay()}.csv`;
    await logExport(actor.id, 'clickup_changes_exported', { name, rows, filters });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .send(csv);
  });
  // 0171 · Email intake: one panel per source, the mailboxes it reads.
  //   GET  /admin/integrations/email-intake/:source            the panel
  //   PUT  /admin/integrations/email-intake/:source/mailbox    { mailbox }
  //   POST /admin/integrations/email-intake/:source/check      read it now
  //   POST /admin/integrations/email-intake/:source/retry/:id  read that email again
  //   POST /admin/integrations/gmail/connect                    { origin, mailbox } → Google's sign-in link
  //   DELETE /admin/integrations/gmail/mailboxes/:email
  //   GET  /integrations/gmail/callback                         Google sends the person back here
  // Connecting and disconnecting are the person signed in, never while viewing as.
  app.get('/admin/integrations/email-intake/:source', async (req) => emailIntakeOverview(realUser(req), parseSource(parse(sourceParams, req.params).source)));
  app.put('/admin/integrations/email-intake/:source/mailbox', async (req) =>
    setSourceMailbox(realUser(req), parseSource(parse(sourceParams, req.params).source), parse(mailboxBody, req.body).mailbox),
  );
  app.post('/admin/integrations/email-intake/:source/check', async (req) => checkSourceNow(realUser(req), parseSource(parse(sourceParams, req.params).source)));
  app.post('/admin/integrations/email-intake/:source/retry/:id', async (req) => {
    const p = parse(intakeMessageParams, req.params);
    return retryIntakeMessage(realUser(req), parseSource(p.source), p.id);
  });
  app.post('/admin/integrations/gmail/connect', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to connect a mailbox');
    const b = parse(connectBody, req.body);
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim() || null;
    return startGmailConnect(req.auth.user, { origin: b.origin, mailbox: b.mailbox ?? null, host });
  });
  app.delete('/admin/integrations/gmail/mailboxes/:email', async (req) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    if (req.auth.isImpersonating) throw new ApiError('FORBIDDEN', 'Stop viewing as someone else to disconnect a mailbox');
    return { mailboxes: await disconnectMailbox(req.auth.user, parse(mailboxParams, req.params).email) };
  });
  app.get('/integrations/gmail/callback', async (req, reply) => {
    if (!req.auth) throw new ApiError('UNAUTHORIZED', 'Sign in to continue');
    const to = await finishGmailConnect(req.auth.user, parse(callbackQuery, req.query));
    return reply.redirect(to);
  });

  app.post('/admin/integrations/clickup/retry/:taskId', async (req) =>
    retryClickUpTask(realUser(req), parse(taskParams, req.params).taskId),
  );
}
