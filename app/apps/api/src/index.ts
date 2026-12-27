// Local dev / server entrypoint — builds the app (see app.ts), binds the
// port, and starts the delayed-automations scheduler. The Vercel deployment
// uses app.ts through its own handler and never runs this file.

import { buildApp } from './app.js';
import { config, describeAuth } from './config.js';
import { startAutomationScheduler } from './services/automations.js';
import { runClickUpSync } from './services/clickup.js';
import { fillEcotrakSharePointLinks, recheckClickUpPayments } from './services/clickupInbound.js';
import { runClickUpMonitor } from './services/clickupMonitor.js';
import { autoOpsCompleted } from './services/opsAuto.js';
import { sweepLateQuotes } from './services/lateQuote.js';

async function main(): Promise<void> {
  const app = await buildApp();

  await app.listen({ port: config.port, host: config.host });

  // Delayed automations: sweep the DB-backed timer queue (catches anything
  // that came due while the process was down, then polls every 30 s).
  startAutomationScheduler();

  // 0078 · ClickUp: the local stand-in for Vercel's minute cron.
  setInterval(() => {
    void autoOpsCompleted() // 2026-12-03, never throws
      .then(() => runClickUpSync('timer'))
      .catch((e: unknown) => app.log.warn({ err: e }, 'ClickUp sync failed'))
      .then(() => runClickUpMonitor('timer'))
      .catch((e: unknown) => app.log.warn({ err: e }, 'ClickUp monitor failed'))
      .then(() => recheckClickUpPayments()) // 0174, never throws
      .then(() => fillEcotrakSharePointLinks()); // 2026-12-02, never throws
  }, 60_000);

  // 0171 · Email intake: the local stand-in for Vercel's minute cron (each
  // source answers at once while its switch is off).
  setInterval(() => {
    void import('./services/emailIntake.js')
      .then(({ runEmailIntake }) => runEmailIntake('timer'))
      .catch((e: unknown) => app.log.warn({ err: e }, 'Email intake failed'));
  }, 60_000);

  // 0253 · scheduled check-outs: the local stand-in for the minute cron
  // (Vercel runs them from /webhooks/email-intake-run). Never throws.
  setInterval(() => {
    void import('./services/visits.js').then(({ runScheduledCheckOuts }) => runScheduledCheckOuts());
  }, 30_000);

  // 0275 · the Teams payment group: the local stand-in for the minute cron.
  // Answers at once while its switch is off; never throws.
  setInterval(() => {
    void import('./services/teamsPayments.js').then(({ runTeamsPayments }) => runTeamsPayments());
  }, 60_000);

  // Late Quote: the local stand-in for the hourly cron's sweep (every 15 min).
  setInterval(() => {
    void sweepLateQuotes();
  }, 15 * 60_000);

  app.log.info(describeAuth());
  if (config.authMode === 'bypass') {
    app.log.warn(
      'DEV BYPASS ACTIVE — anyone who can reach this port can sign in as any user. ' +
        'Set ENTRA_* credentials to switch on Microsoft sign-in.',
    );
  }
}

main().catch((err) => {
  console.error('API failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
