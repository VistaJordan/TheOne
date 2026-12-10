// A dashboard emailed on a schedule (migration 0230, Elise 2026-12-10).
//
// The email is the board AS THE PERSON WHO SET IT UP SEES IT: their own view
// of the cards (hidden, changed, added), their filters and period, counted
// with their own scope. That is the Client Updates rule (a tracker is built as
// its owner): the recipients see what the sender could see, never more, and a
// disabled sender sends nothing. Setting one up spreads the board's figures,
// so it needs the same grant as sharing a board (`dashboard` create).
//
// The hourly client-updates cron sends the due ones (runDueDashboardEmails),
// each row claimed by moving next_run_at first, so overlapping runs never send
// twice. Every send, and every change to a schedule, is an audit row on the
// dashboard.

import {
  CANCELLED_STATUS_FALLBACK,
  DASHBOARD_EMAIL_MAX_RECIPIENTS,
  SCHEDULE_FREQUENCIES,
  easternDay,
  isCancelStatusName,
  isEmail,
  isValidScheduleTime,
  nextRunAt,
  pageFiltersToSet,
  previousPeriod,
  resolvePeriod,
  type ClientUpdateSchedule,
  type DashboardEmail,
  type WidgetResult,
} from '@theone/shared';
import { query } from '../db.js';
import { config } from '../config.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { actingFromPrincipal, type ActingPrincipal } from './activity.js';
import { loadPrincipalById } from './auth.js';
import { logAdminEvent } from './adminAudit.js';
import { MailNotConfiguredError, sendEmail } from './mailer.js';
import { boardCards, boardViewOf, canSee, readDashboardData, requireDashboardCreate, requireDashboardView, rowById } from './dashboards.js';
import { renderDashboardEmail } from '../lib/dashboardEmail.js';

interface Row {
  id: string;
  dashboard_id: string;
  created_by: string;
  created_by_name: string | null;
  recipients: string[];
  subject: string | null;
  schedule: ClientUpdateSchedule;
  next_run_at: string | null;
  last_sent_at: string | null;
  last_status: 'sent' | 'failed' | null;
  last_error: string | null;
}

const SELECT = `SELECT e.id::text AS id, e.dashboard_id::text AS dashboard_id, e.created_by::text AS created_by,
       p.display_name AS created_by_name, e.recipients, e.subject, e.schedule,
       e.next_run_at::text AS next_run_at, e.last_sent_at::text AS last_sent_at, e.last_status, e.last_error
  FROM dashboard_email e LEFT JOIN principal p ON p.id = e.created_by`;

function mayEdit(r: Row, viewer: ActingPrincipal): boolean {
  return viewer.isSuperAdmin || r.created_by === viewer.id;
}

function mapRow(r: Row, viewer: ActingPrincipal): DashboardEmail {
  return {
    id: r.id,
    dashboard_id: r.dashboard_id,
    created_by: { id: r.created_by, name: r.created_by_name ?? 'Unknown' },
    recipients: r.recipients ?? [],
    subject: r.subject,
    schedule: r.schedule,
    next_run_at: r.next_run_at,
    last_sent_at: r.last_sent_at,
    last_status: r.last_status,
    last_error: r.last_error,
    can_edit: mayEdit(r, viewer),
  };
}

export interface DashboardEmailInput {
  recipients?: string[];
  subject?: string | null;
  schedule?: ClientUpdateSchedule;
}

function cleanSchedule(s: ClientUpdateSchedule): ClientUpdateSchedule {
  if (!(SCHEDULE_FREQUENCIES as readonly string[]).includes(s.frequency)) throw badRequest('Unknown schedule frequency');
  if (!isValidScheduleTime(s.time)) throw badRequest('A schedule time is HH:MM (24-hour)');
  const weekdays = [...new Set((s.weekdays ?? []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  if (s.frequency === 'weekly' && weekdays.length === 0) throw badRequest('Pick at least one day of the week');
  const dom = Math.round(Number(s.day_of_month ?? 1));
  if (!(dom >= 1 && dom <= 28)) throw badRequest('The day of the month is 1 to 28');
  return { enabled: Boolean(s.enabled), frequency: s.frequency, weekdays, day_of_month: dom, time: s.time };
}

function cleanRecipients(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const e = raw.trim().replace(/^mailto:/i, '');
    if (!e) continue;
    if (!isEmail(e)) throw badRequest(`“${e}” is not an email address`);
    if (seen.has(e.toLowerCase())) continue;
    seen.add(e.toLowerCase());
    out.push(e);
  }
  if (out.length === 0) throw badRequest('Add at least one address to send it to');
  if (out.length > DASHBOARD_EMAIL_MAX_RECIPIENTS) throw badRequest(`Up to ${DASHBOARD_EMAIL_MAX_RECIPIENTS} addresses`);
  return out;
}

async function loadRow(id: string): Promise<Row> {
  const r = await query<Row>(`${SELECT} WHERE e.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('No such scheduled email');
  return r.rows[0];
}

async function boardFor(dashboardId: string, viewer: ActingPrincipal) {
  requireDashboardView(viewer);
  const row = await rowById(dashboardId);
  if (!canSee(row, viewer)) throw notFound('No such dashboard');
  return row;
}

const snapshot = (r: { recipients: string[]; subject: string | null; schedule: ClientUpdateSchedule }, board: string) => ({
  name: board,
  recipients: r.recipients,
  subject: r.subject,
  schedule: r.schedule as unknown as Record<string, unknown>,
});

export async function listDashboardEmails(dashboardId: string, viewer: ActingPrincipal): Promise<DashboardEmail[]> {
  await boardFor(dashboardId, viewer);
  // A schedule is its maker's: others see only their own, super admins all.
  const r = await query<Row>(
    `${SELECT} WHERE e.dashboard_id = $1 ${viewer.isSuperAdmin ? '' : 'AND e.created_by = $2'} ORDER BY e.created_at`,
    viewer.isSuperAdmin ? [dashboardId] : [dashboardId, viewer.id],
  );
  return r.rows.map((x) => mapRow(x, viewer));
}

export async function createDashboardEmail(
  dashboardId: string,
  input: DashboardEmailInput,
  viewer: ActingPrincipal,
): Promise<DashboardEmail> {
  const board = await boardFor(dashboardId, viewer);
  requireDashboardCreate(viewer);
  if (!input.schedule) throw badRequest('A scheduled email needs its schedule');
  const schedule = cleanSchedule(input.schedule);
  const recipients = cleanRecipients(input.recipients ?? []);
  const subject = input.subject?.trim() || null;
  const next = nextRunAt(schedule, new Date());
  const ins = await query<{ id: string }>(
    `INSERT INTO dashboard_email (dashboard_id, created_by, recipients, subject, schedule, next_run_at)
     VALUES ($1, $2, $3::text[], $4, $5::jsonb, $6) RETURNING id::text AS id`,
    [dashboardId, viewer.id, recipients, subject, JSON.stringify(schedule), next ? next.toISOString() : null],
  );
  await logAdminEvent({
    actorId: viewer.id,
    entity: 'dashboard',
    entityId: dashboardId,
    action: 'dashboard_email_created',
    field: `email:${ins.rows[0].id}`,
    after: snapshot({ recipients, subject, schedule }, board.name),
  });
  return mapRow(await loadRow(ins.rows[0].id), viewer);
}

export async function updateDashboardEmail(id: string, input: DashboardEmailInput, viewer: ActingPrincipal): Promise<DashboardEmail> {
  const before = await loadRow(id);
  const board = await boardFor(before.dashboard_id, viewer);
  requireDashboardCreate(viewer);
  if (!mayEdit(before, viewer)) throw new ApiError('FORBIDDEN', 'Only the person who set up this email (or a super admin) can change it');
  const schedule = input.schedule ? cleanSchedule(input.schedule) : before.schedule;
  const recipients = input.recipients ? cleanRecipients(input.recipients) : before.recipients;
  const subject = input.subject !== undefined ? input.subject?.trim() || null : before.subject;
  const next = input.schedule ? nextRunAt(schedule, new Date()) : null;
  await query(
    `UPDATE dashboard_email SET recipients = $2::text[], subject = $3, schedule = $4::jsonb,
            next_run_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE next_run_at END, updated_at = now()
      WHERE id = $1`,
    [id, recipients, subject, JSON.stringify(schedule), Boolean(input.schedule), next ? next.toISOString() : null],
  );
  await logAdminEvent({
    actorId: viewer.id,
    entity: 'dashboard',
    entityId: before.dashboard_id,
    action: 'dashboard_email_updated',
    field: `email:${id}`,
    before: snapshot(before, board.name),
    after: snapshot({ recipients, subject, schedule }, board.name),
  });
  return mapRow(await loadRow(id), viewer);
}

export async function deleteDashboardEmail(id: string, viewer: ActingPrincipal): Promise<void> {
  const before = await loadRow(id);
  const board = await boardFor(before.dashboard_id, viewer);
  if (!mayEdit(before, viewer)) throw new ApiError('FORBIDDEN', 'Only the person who set up this email (or a super admin) can remove it');
  await query(`DELETE FROM dashboard_email WHERE id = $1`, [id]);
  await logAdminEvent({
    actorId: viewer.id,
    entity: 'dashboard',
    entityId: before.dashboard_id,
    action: 'dashboard_email_deleted',
    field: `email:${id}`,
    before: snapshot(before, board.name),
  });
}

/** Build and send one schedule's email, as its maker; record what happened. */
async function sendRow(r: Row, actorId: string, trigger: 'manual' | 'scheduled'): Promise<{ status: 'sent' | 'failed'; error: string | null }> {
  let status: 'sent' | 'failed' = 'sent';
  let error: string | null = null;
  let boardName = '';
  try {
    const maker = await loadPrincipalById(r.created_by);
    if (!maker || maker.status === 'disabled') throw new Error('The person who set up this email is no longer active');
    const viewer = actingFromPrincipal(maker);
    const row = await rowById(r.dashboard_id);
    boardName = row.name;
    if (!canSee(row, viewer)) throw new Error('The person who set up this email can no longer open this dashboard');
    const view = await boardViewOf(row, r.created_by);
    const span = resolvePeriod(view.period);
    const before = previousPeriod(view.period);
    const statuses = await query<{ name: string }>(`SELECT name FROM status`);
    const cancelled = statuses.rows.map((s) => s.name).filter(isCancelStatusName);
    const page = pageFiltersToSet(view.filters, view.show_cancelled ? [] : cancelled.length > 0 ? cancelled : CANCELLED_STATUS_FALLBACK);
    const [cards, data] = await Promise.all([
      boardCards(row, r.created_by),
      readDashboardData(row.id, viewer, { from: span.from, to: span.to }, page, r.created_by, { previous: before }),
    ]);
    const { subject, html, text } = renderDashboardEmail({
      board: row.name,
      period: span.label,
      narrowed: view.filters.length > 0,
      cards,
      results: new Map<string, WidgetResult>(data.results.map((x) => [x.widget_id, x])),
      link: `${config.linkOrigin}/dashboard?board=${row.id}`,
      subject: r.subject,
      today: easternDay(new Date()),
    });
    await sendEmail({ to: r.recipients, cc: [], subject, html, text });
  } catch (e) {
    status = 'failed';
    error = e instanceof MailNotConfiguredError || e instanceof Error ? e.message : 'The email could not be sent';
  }
  await query(
    `UPDATE dashboard_email SET last_status = $2, last_error = $3, last_sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE last_sent_at END
      WHERE id = $1`,
    [r.id, status, error],
  );
  await logAdminEvent({
    actorId,
    entity: 'dashboard',
    entityId: r.dashboard_id,
    action: status === 'sent' ? 'dashboard_emailed' : 'dashboard_email_failed',
    field: `email:${r.id}`,
    after: { name: boardName, to: r.recipients, trigger, status, error },
  });
  return { status, error };
}

/** "Send now": the schedule's email, at once. */
export async function sendDashboardEmailNow(id: string, viewer: ActingPrincipal): Promise<DashboardEmail> {
  const r = await loadRow(id);
  await boardFor(r.dashboard_id, viewer);
  requireDashboardCreate(viewer);
  if (!mayEdit(r, viewer)) throw new ApiError('FORBIDDEN', 'Only the person who set up this email (or a super admin) can send it');
  await sendRow(r, viewer.id, 'manual');
  return mapRow(await loadRow(id), viewer);
}

/** The cron: every schedule that is due, each claimed first. */
export async function runDueDashboardEmails(now = new Date()): Promise<{ sent: number; failed: number }> {
  const due = await query<Row>(`${SELECT} WHERE e.next_run_at IS NOT NULL AND e.next_run_at <= $1`, [now.toISOString()]);
  let sent = 0;
  let failed = 0;
  for (const r of due.rows) {
    const next = nextRunAt(r.schedule, now);
    const claim = await query(
      `UPDATE dashboard_email SET next_run_at = $2 WHERE id = $1 AND next_run_at = $3::timestamptz`,
      [r.id, next ? next.toISOString() : null, r.next_run_at],
    );
    if ((claim as { rowCount?: number | null }).rowCount === 0) continue;
    if (!r.schedule?.enabled) continue;
    const out = await sendRow(r, r.created_by, 'scheduled');
    if (out.status === 'sent') sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}
