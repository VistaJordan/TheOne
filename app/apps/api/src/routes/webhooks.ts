// Machine-to-machine receivers. No session: the auth guard allowlists each
// path here by name and the route checks a shared secret instead
// (lib/webhookAuth.ts). Everything under /api/webhooks that is NOT allowlisted
// still 401s like the rest of the API.
//
// POST /api/webhooks/email-escalation — rule 7.3.2. The external email tool
// posts one call per email it judges an escalation:
//
//   headers  x-webhook-secret: <ESCALATION_WEBHOOK_SECRET>   (or Authorization: Bearer …)
//   body     { "wo_number": "WO-39422",            required
//              "reason": "Client says 3rd no-show", optional
//              "source_email": "fm@client.com",     optional
//              "subject": "RE: WO-39422 …",         optional
//              "message_id": "<…@mail>" }           optional
//   200      { ok: true, wo_number, task_id, changed }   — flag raised (changed=false: it already was)
//   400      body fails validation
//   401      secret missing or wrong
//   403      receiver not configured (no secret in the environment), or DEMO_MODE
//   404      no live work order has that number (the attempt is still logged)
//
// The tool is standalone today; the shape above is the contract to align it
// to. What each call does is in services/escalations.ts.
//
// POST /api/webhooks/quo — 0054. Quo (Settings › Webhooks) posts call events
// for the monitored lines: call.completed, call.transcript.completed,
// call.summary.completed. Signed with the webhook's key (QUO_WEBHOOK_SECRET),
// verified in lib/quoSignature.ts. Every well-signed event gets a 200 — one
// that matches no call placed from a work order is acknowledged and dropped,
// so Quo never retries it. 401 bad signature, 403 unconfigured / DEMO_MODE.
// What each event does is in services/woCalls.ts.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { ApiError, parse } from '../errors.js';
import { checkWebhookSecret, presentedSecret } from '../lib/webhookAuth.js';
import { verifyQuoSignature } from '../lib/quoSignature.js';
import { escalateFromEmail } from '../services/escalations.js';
import { raiseDueWorkOrders } from '../services/plannedMaintenance.js';
import { handleQuoEvent } from '../services/woCalls.js';
import type { QuoEvent } from '../services/woCalls.js';
import { integrationOn } from '../services/integrations.js';
import { runDueClientUpdates } from '../services/clientUpdates.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const emailEscalationSchema = z.object({
  wo_number: z.string().trim().min(1, 'wo_number is required').max(64),
  reason: optionalText(4000),
  source_email: optionalText(320),
  subject: optionalText(1000),
  message_id: optionalText(512),
});

export default async function webhookRoutes(app: FastifyInstance): Promise<void> {
  // 0051 · the clock. Vercel's cron (vercel.json) GETs this once a day with
  // `Authorization: Bearer <CRON_SECRET>`; a POST with the same secret works
  // for a hand run. Raises every planned-maintenance work order that is due.
  const cronRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    const { raised } = await raiseDueWorkOrders();
    return { ok: true, raised };
  };
  app.get('/webhooks/planned-maintenance-run', async (req) => cronRun(req));
  app.post('/webhooks/planned-maintenance-run', async (req) => cronRun(req));

  // 0055 · the client-update schedule. Vercel's cron calls it hourly (same
  // CRON_SECRET); each call sends every tracker whose next_run_at has come.
  const clientUpdatesRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    // 0066 · the same hourly tick moves dispatch offers along (a no-op while
    // the cascade is switched off).
    const { sweepDispatchOffers } = await import('../services/vendorExtras.js');
    const dispatch = await sweepDispatchOffers().catch(() => ({ advanced: 0 }));
    // Elise 2026-11-16 · and reminds the people on each job of the quotes
    // due today (48 working hours in Waiting for Quote), once a day.
    const { raiseQuoteDueNotifications } = await import('../services/notices.js');
    const quotes_due = await raiseQuoteDueNotifications(true);
    // Elise 2026-11-16 · and ticks Late Quote where the Quote Due Date passed
    // with no quote submitted (services/lateQuote.ts; never throws).
    const { sweepLateQuotes } = await import('../services/lateQuote.js');
    const late_quotes = await sweepLateQuotes();
    // 2026-11-17 · and reads the on-call sheet again (services/afterHours.ts;
    // never throws — a failed read is kept for Admin › Settings › On call).
    const { syncOnCall } = await import('../services/afterHours.js');
    const on_call = await syncOnCall(null).then((r) => ({ ok: r.ok, shifts: r.shifts })).catch(() => ({ ok: false, shifts: 0 }));
    // 0230 � dashboards emailed on a schedule; a failure is kept on its row.
    const dashboard_emails = await import('../services/dashboardEmails.js')
      .then((m) => m.runDueDashboardEmails())
      .catch(() => ({ sent: 0, failed: 0 }));
    // 0276 · clients who stopped sending work orders (never throws).
    const client_alerts = await import('../services/clientAlerts.js').then((m) => m.sweepClientAlerts());
    return { ok: true, ...(await runDueClientUpdates()), client_alerts, dashboard_emails, dispatch_advanced: dispatch.advanced, quotes_due, late_quotes, on_call };
  };
  app.get('/webhooks/client-updates-run', async (req) => clientUpdatesRun(req));
  app.post('/webhooks/client-updates-run', async (req) => clientUpdatesRun(req));

  // 0071 · what SharePoint still owes: files and folders that failed or were
  // missed. Every 10 minutes since 2026-12-04 (it rode the hourly cron above).
  const sharePointRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    // 0267 � the escalation bot's follow-ups, for the client dashboards (never throws).
    const { readReportFollowUps } = await import('../services/reportFollowUps.js');
    const [followUps, { sweepSharePoint }] = await Promise.all([readReportFollowUps(), import('../services/sharepoint.js')]);
    return { ok: true, follow_ups: followUps, ...(await sweepSharePoint()) };
  };
  app.get('/webhooks/sharepoint-run', async (req) => sharePointRun(req));
  app.post('/webhooks/sharepoint-run', async (req) => sharePointRun(req));

  // 0261 · Komobi: warns the Innovation Team with 12 hours left on a bug, and
  // when its promised time has passed.
  const holoRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    const { sweepHolo } = await import('../services/holo.js');
    return { ok: true, ...(await sweepHolo()) };
  };
  app.get('/webhooks/holo-run', async (req) => holoRun(req));
  app.post('/webhooks/holo-run', async (req) => holoRun(req));

  // 0078 · ClickUp: Vercel's cron calls it every minute (same CRON_SECRET) —
  // the backstop for the push that runs straight after each write.
  const clickUpRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    // 2026-12-03 · finished jobs complete before ClickUp is told (never throws).
    const { autoOpsCompleted } = await import('../services/opsAuto.js');
    const opsCompleted = await autoOpsCompleted();
    const { runClickUpSync } = await import('../services/clickup.js');
    const sync = await runClickUpSync('cron');
    // 0164 · then the sync monitor (it runs every few minutes; never throws).
    const { runClickUpMonitor } = await import('../services/clickupMonitor.js');
    const monitor = await runClickUpMonitor('cron').catch((e: unknown) => ({ note: `failed: ${(e as Error).message}` }));
    // 0174 · Yoda's PPR comment may land just after the cost change.
    const { recheckClickUpPayments, fillEcotrakSharePointLinks } = await import('../services/clickupInbound.js');
    const payments = await recheckClickUpPayments();
    // 2026-12-02 · Ecotrak work orders: ClickUp's folder link, a minute on.
    const ecotrakFolders = await fillEcotrakSharePointLinks();
    return { ok: true, ...sync, monitor: monitor.note, payments, ecotrak_folders: ecotrakFolders, ops_completed: opsCompleted };
  };
  app.get('/webhooks/clickup-sync', async (req) => clickUpRun(req));
  app.post('/webhooks/clickup-sync', async (req) => clickUpRun(req));

  // 0079 · Ecotrak → OBI: Vercel's cron calls it every minute (same
  // CRON_SECRET). Read only against Ecotrak; switched off in Admin ›
  // Integrations = it answers straight away without contacting Ecotrak.
  const ecotrakRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    const { runEcotrakCron } = await import('../services/ecotrakAdmin.js');
    return { ok: true, ...(await runEcotrakCron()) };
  };
  // 0171 · Email intake: Vercel's cron calls it every minute (same
  // CRON_SECRET). Each source whose switch is off answers at once without
  // contacting Gmail.
  const emailIntakeRun = async (req: { headers: Record<string, unknown> }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.cronSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The cron is not configured (CRON_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'Cron secret missing or invalid');
    // 0253 . the scheduled check-outs ride this minute cron (never throws).
    const { runScheduledCheckOuts } = await import('../services/visits.js');
    const checkouts = await runScheduledCheckOuts();
    // 0275 . and so does reading the Teams payment group (never throws).
    const { runEmailIntake } = await import('../services/emailIntake.js');
    const { runTeamsPayments } = await import('../services/teamsPayments.js');
    const [teamsPayments, sources] = await Promise.all([runTeamsPayments(), runEmailIntake('cron')]);
    return { ok: true, sources, scheduled_checkouts: checkouts, teams_payments: teamsPayments };
  };
  app.get('/webhooks/email-intake-run', async (req) => emailIntakeRun(req));
  app.post('/webhooks/email-intake-run', async (req) => emailIntakeRun(req));

  app.get('/webhooks/ecotrak-sync', async (req) => ecotrakRun(req));
  app.post('/webhooks/ecotrak-sync', async (req) => ecotrakRun(req));

  // 0114 · Ecotrak calls us when a work order changes or gets a comment
  // (registered from Admin › Integrations › Ecotrak). The key in the URL is
  // the credential (its sha256 is in ecotrak_webhook). The delivery is only a
  // signal: services/ecotrakWebhooks.ts reads the work order back from
  // Ecotrak with GETs. A good key always gets a 200, so Ecotrak never retries
  // something we already kept.
  const ecotrakDelivery = async (req: { query: unknown; body: unknown }) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const key = (req.query as { key?: unknown } | null)?.key;
    const { ecotrakWebhookKeyOk, handleEcotrakDelivery } = await import('../services/ecotrakWebhooks.js');
    if (!(await ecotrakWebhookKeyOk(typeof key === 'string' ? key : null))) {
      throw new ApiError('UNAUTHORIZED', 'Webhook key missing or invalid');
    }
    return { ok: true, ...(await handleEcotrakDelivery(req.body)) };
  };
  app.post('/webhooks/ecotrak', async (req) => ecotrakDelivery(req));
  app.put('/webhooks/ecotrak', async (req) => ecotrakDelivery(req));
  app.patch('/webhooks/ecotrak', async (req) => ecotrakDelivery(req));

  // 0169 · ClickUp's webhook (registered from Admin › Integrations › ClickUp).
  // Signed by ClickUp with the secret it handed us (X-Signature); a delivery
  // is only a signal — services/clickupInbound.ts reads the task back with
  // GETs. A well-signed delivery always gets a 200 (ClickUp disables a
  // webhook that keeps failing); what was done with it is recorded.
  app.post('/webhooks/clickup', async (req) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const { verifyClickUpDelivery, handleClickUpDelivery } = await import('../services/clickupInbound.js');
    const header = req.headers['x-signature'];
    const outcome = await verifyClickUpDelivery(req.rawBody ?? '', Array.isArray(header) ? header[0] : header);
    if (outcome === 'unregistered') throw new ApiError('FORBIDDEN', 'No ClickUp webhook is registered.');
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', 'ClickUp signature missing or invalid');
    return { ok: true, ...(await handleClickUpDelivery(req.body)) };
  });

  // 0174 · a ClickUp automation ("When 34. Cost changes → Call webhook") calls
  // this only for that field. ClickUp does not sign automation calls: the key
  // in the URL is the credential (its sha256 in clickup_automation_hook). The
  // call is only a signal; the task is read back with GETs.
  app.post('/webhooks/clickup-automation', async (req) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    const key = (req.query as { key?: unknown } | null)?.key;
    const { clickUpAutomationKeyOk, handleClickUpAutomation } = await import('../services/clickupInbound.js');
    if (!(await clickUpAutomationKeyOk(typeof key === 'string' ? key : null))) {
      throw new ApiError('UNAUTHORIZED', 'Webhook key missing or invalid');
    }
    return { ok: true, ...(await handleClickUpAutomation(req.body)) };
  });

  app.post('/webhooks/email-escalation', async (req) => {
    // The public demo runs on seed data with the dev bypass; a reachable
    // receiver there would let anyone flag demo rows from the internet.
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    // 0074 / 0131 · the switch in Admin › Integrations. While it is off an
    // email is acknowledged and dropped (not refused), so a sender's retries
    // never replay it once the switch is back on.
    if (!integrationOn('email_escalations')) return { ok: true, ignored: 'switched_off' };

    const outcome = checkWebhookSecret(presentedSecret(req.headers), config.escalationWebhookSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The escalation webhook is not configured (ESCALATION_WEBHOOK_SECRET is unset).');
    }
    if (outcome !== 'ok') {
      throw new ApiError('UNAUTHORIZED', 'Webhook secret missing or invalid');
    }

    const body = parse(emailEscalationSchema, req.body);
    const result = await escalateFromEmail(body);
    return { ok: true, ...result };
  });

  app.post('/webhooks/quo', async (req) => {
    if (config.demoMode) throw new ApiError('FORBIDDEN', 'Webhooks are disabled in the public demo.');
    // 0074 / 0131 · the switch in Admin › Integrations. While it is off the
    // event is acknowledged and dropped: refusing it would make Quo retry and
    // replay calls and texts from before the switch went back on.
    if (!integrationOn('quo')) return { ok: true, ignored: 'switched_off' };
    const outcome = verifyQuoSignature(req.headers, req.rawBody ?? '', config.quoWebhookSecret);
    if (outcome === 'unconfigured') {
      throw new ApiError('FORBIDDEN', 'The Quo webhook is not configured (QUO_WEBHOOK_SECRET is unset).');
    }
    if (outcome !== 'ok') throw new ApiError('UNAUTHORIZED', `Quo signature ${outcome}`);
    const event = (req.body ?? {}) as QuoEvent;
    const result = await handleQuoEvent(event);
    return { ok: true, event: event.id ?? null, ...result };
  });
}
