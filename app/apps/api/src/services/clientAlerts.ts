// 0276 · Client Alerts (Elise, 2026-12-29): which clients stopped sending work
// orders, or send far fewer than they usually do.
//
// Nothing the page shows is stored: every read counts the work orders again
// (ClickUp's daily counts before CLIENT_ALERTS_OBI_FROM, OBI's own work orders
// from it) and works the rest out with the pure rules of shared
// clientAlerts.ts. What IS stored is what people decide — the days per client,
// the days off, and one row per alert — so `syncAlerts` runs on every read and
// on the hourly cron to open, close or bring back the alerts the counts ask for.
//
// Seamless (SFM) only. A person sees the clients they may see (`visibleIds`);
// the counts of a client they see are the whole client's.

import { createHash } from 'node:crypto';
import {
  CLIENT_ALERT_NOTICE_KIND,
  CLIENT_ALERTS_DAYS_OFF_PERM_KEY,
  CLIENT_ALERTS_DAYS_PERM_KEY,
  CLIENT_ALERTS_ENTITY,
  CLIENT_ALERTS_MAX_DAYS,
  CLIENT_ALERTS_OBI_FROM,
  CLIENT_ALERTS_PERM_KEY,
  CLIENT_ALERTS_STOPPED_AFTER,
  CLIENT_ALERTS_STOPPED_PERM_KEY,
  CLIENT_ALERTS_WINDOW_DAYS,
  OBI_TIME_ZONE,
  addDays,
  alertStep,
  clientAlertMath,
  easternDay,
  handleProblem,
  isWeekendDay,
  permAllows,
  plural,
  resolvePersonName,
  seatNames,
  shortDay,
  summaryFacts,
  usualText,
} from '@theone/shared';
import type {
  AfmCount,
  ClientAlertDetail,
  ClientAlertHistoryItem,
  ClientAlertKind,
  ClientAlertMath,
  ClientAlertOutcome,
  ClientAlertRow,
  ClientAlertsResponse,
  ClientAlertSummary,
  DayCounts,
} from '@theone/shared';
import { query } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { personClientNamesSql } from '../lib/personClients.js';
import type { ActingPrincipal } from './activity.js';
import { logAdminEvent } from './adminAudit.js';
import { loadPrincipalById } from './auth.js';
import { writeClientSummary } from './clientAlertSummary.js';
import { listHolidays } from './holidays.js';
import { notify } from './notices.js';
import { requirePerm } from './permissions.js';
import { Params } from './woFields.js';
import { woScopeOf, woScopeSql } from './woScope.js';

const AFM_KEY = '✅ Client AFM';
const VIEW_REFUSED = 'You do not have access to Client Alerts';
const EDIT_REFUSED = 'You are not allowed to change Client Alerts';

/** The work orders the page counts, and the day each one counts on. */
const COUNTED = `t.deleted_at IS NULL AND t.pm_schedule_id IS NULL AND upper(btrim(COALESCE(t.billing_entity, ''))) = '${CLIENT_ALERTS_ENTITY}'`;
const DAY = `COALESCE(t.date_received, (t.created_at AT TIME ZONE '${OBI_TIME_ZONE}')::date)`;

// ── Counting ─────────────────────────────────────────────────────────────────

interface Person { id: string; name: string; role: string | null }
interface Loaded {
  client_id: string;
  client: string;
  key: string;
  am: string | null;
  tl: string | null;
  atl: string | null;
  /** The accounts of the three, for the notifications. */
  people: string[];
  set_days: number | null;
  decided: boolean;
  ended: boolean;
  counts: DayCounts;
  math: ClientAlertMath;
}

const keyOf = (name: string): string => name.trim().toLowerCase();

/** 0277's rows never change while the API runs. */
let history: Map<string, DayCounts> | null = null;
async function clickUpHistory(): Promise<Map<string, DayCounts>> {
  if (history) return history;
  const r = await query<{ client_key: string; days: DayCounts }>(`SELECT client_key, days FROM client_wo_history`);
  const m = new Map(r.rows.map((x) => [x.client_key, x.days]));
  if (m.size > 0) history = m;
  return m;
}

async function daysOff(): Promise<ClientAlertsResponse['days_off']> {
  const [holidays, own] = await Promise.all([
    listHolidays(),
    query<{ day: string; name: string }>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, name FROM client_alert_day_off`),
  ]);
  const out = holidays.map((h) => ({ day: h.day, name: h.name, holiday: true }));
  const known = new Set(out.map((d) => d.day));
  for (const d of own.rows) if (!known.has(d.day)) out.push({ ...d, holiday: false });
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * Every Seamless client with its counts worked out. A client whose account
 * teams are all another company's (EMCOR is BKR's) is not one.
 */
async function loadClients(today: string, off: ReadonlySet<string>): Promise<Loaded[]> {
  const [clients, live, past, people] = await Promise.all([
    query<{ id: string; name: string; am: string | null; tl: string | null; atl: string | null; days: number | null; ended_on: string | null; decided: boolean }>(
      `SELECT c.id::text AS id, btrim(c.name) AS name, ct.am, ct.tl, ct.atl, s.days,
              CASE WHEN s.ended THEN to_char(s.decided_at AT TIME ZONE '${OBI_TIME_ZONE}', 'YYYY-MM-DD') END AS ended_on,
              s.decided_at IS NOT NULL AS decided
         FROM client c
         LEFT JOIN client_team ct ON ct.client_id = c.id AND upper(btrim(ct.billing_entity)) = '${CLIENT_ALERTS_ENTITY}'
         LEFT JOIN client_alert_setting s ON s.client_id = c.id
        WHERE c.deleted_at IS NULL AND c.is_active
          AND (ct.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM client_team x WHERE x.client_id = c.id))`,
    ),
    query<{ key: string; day: string; n: number }>(
      `SELECT lower(btrim(t.client)) AS key, to_char(${DAY}, 'YYYY-MM-DD') AS day, count(*)::int AS n
         FROM task t
        WHERE ${COUNTED} AND ${DAY} BETWEEN $1::date AND $2::date AND btrim(COALESCE(t.client, '')) <> ''
        GROUP BY 1, 2`,
      [CLIENT_ALERTS_OBI_FROM, today],
    ),
    clickUpHistory(),
    query<Person>(`SELECT id::text AS id, display_name AS name, role FROM principal WHERE kind = 'human' AND status <> 'disabled'`),
  ]);
  const obi = new Map<string, DayCounts>();
  for (const r of live.rows) {
    const m = obi.get(r.key) ?? {};
    m[r.day] = r.n;
    obi.set(r.key, m);
  }
  const pool = { am: seatNames(people.rows, 'am'), tl: seatNames(people.rows, 'tl'), atl: seatNames(people.rows, 'atl') };
  const out: Loaded[] = [];
  for (const c of clients.rows) {
    const key = keyOf(c.name);
    const counts = { ...(past.get(key) ?? {}), ...(obi.get(key) ?? {}) };
    const math = clientAlertMath({ counts, today, off, set_days: c.days });
    if (!math.last_day) continue;
    const seat = { am: resolvePersonName(c.am, pool.am), tl: resolvePersonName(c.tl, pool.tl), atl: resolvePersonName(c.atl, pool.atl) };
    const names = Object.values(seat).filter((n): n is string => n !== null);
    out.push({
      client_id: c.id,
      client: c.name,
      key,
      am: seat.am ?? c.am,
      tl: seat.tl ?? c.tl,
      atl: seat.atl ?? c.atl,
      people: people.rows.filter((p) => names.includes(p.name)).map((p) => p.id),
      set_days: c.days,
      decided: c.decided,
      // One who sends again after being ended is a client again.
      ended: c.ended_on !== null && math.last_day < c.ended_on,
      counts,
      math,
    });
  }
  return out;
}

async function snapshot() {
  const today = easternDay();
  const days_off = await daysOff();
  const off = new Set(days_off.map((d) => d.day));
  return { today, days_off, off, clients: await loadClients(today, off) };
}

// ── The alerts on file ───────────────────────────────────────────────────────

interface LiveAlert {
  id: string;
  client_id: string;
  kind: ClientAlertKind;
  status: 'open' | 'handled';
  last_day: string | null;
  opened_on: string;
  outcome: ClientAlertOutcome | null;
  check_again_on: string | null;
}

async function liveAlerts(): Promise<Map<string, LiveAlert>> {
  const r = await query<LiveAlert>(
    `SELECT id::text AS id, client_id::text AS client_id, kind, status, to_char(last_day, 'YYYY-MM-DD') AS last_day,
            to_char(opened_on, 'YYYY-MM-DD') AS opened_on, outcome, to_char(check_again_on, 'YYYY-MM-DD') AS check_again_on
       FROM client_alert WHERE status <> 'closed'`,
  );
  return new Map(r.rows.map((x) => [x.client_id, x]));
}

/** Opens them in ONE statement, so two people opening the page together can
    neither see half of them nor both tell the team. Answers the ones this
    call opened. */
async function openAlerts(cs: Loaded[], today: string): Promise<Set<string>> {
  if (cs.length === 0) return new Set();
  const r = await query<{ client_id: string }>(
    `INSERT INTO client_alert (client_id, kind, last_day, opened_on)
     SELECT x.client_id, x.kind, x.last_day, $4::date FROM unnest($1::uuid[], $2::text[], $3::date[]) AS x(client_id, kind, last_day)
     ON CONFLICT (client_id) WHERE status <> 'closed' DO NOTHING RETURNING client_id::text AS client_id`,
    [cs.map((c) => c.client_id), cs.map((c) => c.math.kind), cs.map((c) => c.math.last_day), today],
  );
  return new Set(r.rows.map((x) => x.client_id));
}

async function closeAlert(a: LiveAlert, today: string): Promise<boolean> {
  const r = await query(`UPDATE client_alert SET status = 'closed', closed_on = $3::date WHERE id = $1 AND status = $2 RETURNING id`, [a.id, a.status, today]);
  return r.rows.length > 0;
}

/** Tells the client's AM, TL and ATL, those who can open the page. Once per
    silence, and once a week at most while a client is Slow. */
async function tellTeam(c: Loaded, today: string): Promise<void> {
  const to: string[] = [];
  for (const id of c.people) {
    const p = await loadPrincipalById(id);
    if (p && permAllows(p.perms, CLIENT_ALERTS_PERM_KEY, 'view', p.isSuperAdmin)) to.push(id);
  }
  const none = c.math.kind === 'none';
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  await notify(to, {
    kind: CLIENT_ALERT_NOTICE_KIND,
    title: none ? `${c.client}: ${plural(c.math.quiet, 'working day')} without a work order` : `${c.client} is sending fewer work orders than usual`,
    body: none
      ? `Their last one came on ${shortDay(c.math.last_day!)}.`
      : `${c.math.lately.got} in the last ${c.math.lately.days} working days, usually about ${usualText(c.math.lately.usual)}.`,
    link: `/client-alerts?client=${c.client_id}`,
    dedupeKey: `client-alert:${c.client_id}:${none ? `none:${c.math.last_day}` : `slow:${monday}`}`,
  });
}

/** Opens, closes and brings back alerts so the stored ones match the counts. */
async function syncAlerts(clients: Loaded[], today: string): Promise<Map<string, LiveAlert>> {
  const cur = await liveAlerts();
  // The day the page goes live every quiet client opens at once: no notices.
  const first = cur.size === 0 && (await query(`SELECT 1 FROM client_alert LIMIT 1`)).rows.length === 0;
  let changed = false;
  const opening: Loaded[] = [];
  const tell: Loaded[] = [];
  for (const c of clients) {
    const a = cur.get(c.client_id) ?? null;
    const step = c.ended ? (a ? 'close' : 'keep') : alertStep(c.math, a, today, c.decided);
    if (step === 'keep' || step === 'stopped') continue;
    changed = true;
    if (step === 'open') opening.push(c);
    else if (step === 'close') await closeAlert(a!, today);
    else if (step === 'reopen') {
      if (await closeAlert(a!, today)) opening.push(c);
    } else {
      const r = await query(`UPDATE client_alert SET kind = $2, last_day = $3::date WHERE id = $1 AND status = 'open' AND kind = $4 RETURNING id`, [a!.id, c.math.kind, c.math.last_day, a!.kind]);
      if (r.rows.length > 0 && a!.kind === 'slow' && c.math.kind === 'none') tell.push(c);
    }
  }
  const opened = await openAlerts(opening, today);
  tell.push(...opening.filter((c) => opened.has(c.client_id)));
  if (!first) for (const c of tell) await tellTeam(c, today);
  return changed ? liveAlerts() : cur;
}

/** The hourly run. Never throws. */
export async function sweepClientAlerts(): Promise<{ open: number }> {
  try {
    const s = await snapshot();
    const live = await syncAlerts(s.clients, s.today);
    return { open: [...live.values()].filter((a) => a.status === 'open').length };
  } catch (err) {
    console.error('[client alerts] the hourly run failed', err);
    return { open: 0 };
  }
}

// ── Who sees which clients ───────────────────────────────────────────────────

/**
 * The clients the person may see: every one with Everything or Seamless as an
 * entity; otherwise those assigned to them, those they lead (the Seamless
 * account team) and those with a work order they can open.
 */
async function visibleOf<T extends Loaded>(actor: ActingPrincipal, clients: T[]): Promise<T[]> {
  if (actor.isSuperAdmin) return clients;
  const scope = woScopeOf(actor);
  const seamless = scope.entities.some((e) => e.trim().toUpperCase() === CLIENT_ALERTS_ENTITY);
  if (!actor.siteRestricted && (actor.afterHoursWide || scope.all || (seamless && !scope.clientsOnly))) return clients;
  const p = new Params();
  const inScope = woScopeSql({ ...actor, assignedOnly: false }, p, 't');
  const withWork = `SELECT DISTINCT lower(btrim(t.client)) AS key FROM task t WHERE ${COUNTED} AND btrim(COALESCE(t.client, '')) <> ''${inScope ? ` AND ${inScope}` : ''}`;
  const assigned = actor.siteRestricted ? null : personClientNamesSql(p.add(actor.id));
  const r = await query<{ key: string }>(assigned ? `${withWork} UNION ${assigned}` : withWork, p.values);
  const keys = new Set(r.rows.map((x) => x.key));
  const leads = !actor.siteRestricted && scope.own && !scope.clientsOnly;
  return clients.filter((c) => keys.has(c.key) || (leads && c.people.includes(actor.id)));
}

async function visibleClient(id: string, actor: ActingPrincipal) {
  requirePerm(actor, CLIENT_ALERTS_PERM_KEY, 'view', VIEW_REFUSED);
  const s = await snapshot();
  const c = (await visibleOf(actor, s.clients)).find((x) => x.client_id === id);
  if (!c) throw notFound('Client not found');
  return { ...s, c };
}

// ── The page ─────────────────────────────────────────────────────────────────

export async function listClientAlerts(actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_PERM_KEY, 'view', VIEW_REFUSED);
  const { today, days_off, clients } = await snapshot();
  const live = await syncAlerts(clients, today);
  const can = (key: string) => permAllows(actor.perms, key, 'edit', actor.isSuperAdmin);
  const from = addDays(today, -CLIENT_ALERTS_WINDOW_DAYS);
  const out: ClientAlertsResponse = {
    today,
    through: addDays(today, -1),
    clients: [],
    stopped: [],
    ended: [],
    days_off,
    can: { handle: can(CLIENT_ALERTS_PERM_KEY), days: can(CLIENT_ALERTS_DAYS_PERM_KEY), days_off: can(CLIENT_ALERTS_DAYS_OFF_PERM_KEY), stopped: can(CLIENT_ALERTS_STOPPED_PERM_KEY) },
  };
  for (const c of await visibleOf(actor, clients)) {
    if (c.ended) {
      out.ended.push({ client_id: c.client_id, client: c.client });
      continue;
    }
    const a = live.get(c.client_id);
    if (!a && !c.decided && c.math.kind === 'none' && c.math.quiet >= CLIENT_ALERTS_STOPPED_AFTER) {
      const peak = c.math.months.reduce((x, y) => (y.n > x.n ? y : x));
      const year = c.math.months.reduce((n, m) => n + m.n, 0);
      if (year >= 10) out.stopped.push({ client_id: c.client_id, client: c.client, last_day: c.math.last_day!, peak });
      continue;
    }
    if (!a && c.math.last_day! < from) continue;
    out.clients.push({
      ...c.math,
      client_id: c.client_id,
      client: c.client,
      am: c.am,
      tl: c.tl,
      atl: c.atl,
      set_days: c.set_days,
      alert: a ? { id: a.id, kind: a.kind, status: a.status, opened_on: a.opened_on, outcome: a.outcome, check_again_on: a.check_again_on } : null,
    } satisfies ClientAlertRow);
  }
  const rank = (r: ClientAlertRow) => (r.alert?.status === 'open' ? (r.kind === 'none' ? 0 : 1) : r.alert ? 2 : 3);
  out.clients.sort((a, b) => rank(a) - rank(b) || b.quiet - a.quiet || a.client.localeCompare(b.client));
  out.stopped.sort((a, b) => b.last_day.localeCompare(a.last_day));
  out.ended.sort((a, b) => a.client.localeCompare(b.client));
  return out;
}

/** The badge: open alerts among the clients the person sees. */
export async function countClientAlerts(actor: ActingPrincipal): Promise<{ open: number }> {
  requirePerm(actor, CLIENT_ALERTS_PERM_KEY, 'view', VIEW_REFUSED);
  const { today, clients } = await snapshot();
  const live = await syncAlerts(clients, today);
  return { open: (await visibleOf(actor, clients)).filter((c) => live.get(c.client_id)?.status === 'open').length };
}

// ── One client, opened ───────────────────────────────────────────────────────

async function detailOf(c: Loaded, today: string, off: ReadonlySet<string>): Promise<ClientAlertDetail> {
  const from30 = addDays(today, -29);
  // The last 5 working days, through yesterday, and today so far.
  let from5 = today;
  for (let n = 0; n < 5; ) {
    from5 = addDays(from5, -1);
    if (!isWeekendDay(from5) && !off.has(from5)) n++;
  }
  const [rows, flags, ratings, how, past] = await Promise.all([
    query<{ afm: string | null; place: string; n: number; n5: number }>(
      `SELECT NULLIF(btrim(t.fields ->> $4), '') AS afm,
              COALESCE(NULLIF(concat_ws(', ', NULLIF(btrim(t.city), ''), NULLIF(btrim(t.state), '')), ''), 'Location not filled in') AS place,
              count(*)::int AS n, count(*) FILTER (WHERE ${DAY} >= $3::date)::int AS n5
         FROM task t WHERE ${COUNTED} AND lower(btrim(t.client)) = $1 AND ${DAY} >= $2::date
        GROUP BY 1, 2`,
      [c.key, from30, from5, AFM_KEY],
    ),
    query<{ late: number; esc: number }>(
      `SELECT count(*) FILTER (WHERE ${ticked('Late Quote')})::int AS late, count(*) FILTER (WHERE ${ticked('Escalated')})::int AS esc
         FROM task t WHERE ${COUNTED} AND lower(btrim(t.client)) = $1`,
      [c.key, from30],
    ),
    query<{ n: number; low: number }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE s.signed_rating <= 3)::int AS low
         FROM wo_signoff s JOIN task t ON t.id = s.task_id
        WHERE ${COUNTED} AND lower(btrim(t.client)) = $1 AND s.signed_rating IS NOT NULL
          AND (s.signed_at AT TIME ZONE '${OBI_TIME_ZONE}')::date >= $2::date`,
      [c.key, from30],
    ),
    query<{ portal: string; last: string }>(
      `WITH mine AS (
         SELECT btrim(t.fields ->> 'Client Portal Type') AS portal
           FROM task t WHERE ${COUNTED} AND lower(btrim(t.client)) = $1 AND btrim(COALESCE(t.fields ->> 'Client Portal Type', '')) <> ''
          ORDER BY ${DAY} DESC LIMIT 50),
       top AS (SELECT portal FROM mine GROUP BY portal ORDER BY count(*) DESC, portal LIMIT 1)
       SELECT top.portal, to_char(max(${DAY}), 'YYYY-MM-DD') AS last
         FROM top JOIN task t ON btrim(t.fields ->> 'Client Portal Type') = top.portal
        WHERE ${COUNTED} GROUP BY top.portal`,
      [c.key],
    ),
    query<ClientAlertHistoryItem>(
      `SELECT a.id::text AS id, a.kind, a.status, to_char(a.opened_on, 'YYYY-MM-DD') AS opened_on, to_char(a.closed_on, 'YYYY-MM-DD') AS closed_on,
              a.outcome, a.spoke_to, a.note, to_char(a.check_again_on, 'YYYY-MM-DD') AS check_again_on, p.display_name AS handled_by,
              to_char(a.handled_at AT TIME ZONE '${OBI_TIME_ZONE}', 'YYYY-MM-DD') AS handled_on
         FROM client_alert a LEFT JOIN principal p ON p.id = a.handled_by
        WHERE a.client_id = $1 ORDER BY a.created_at DESC LIMIT 20`,
      [c.client_id],
    ),
  ]);
  const byAfm = new Map<string | null, AfmCount>();
  for (const r of rows.rows) {
    const a = byAfm.get(r.afm) ?? { afm: r.afm, recent: 0, last5: 0, locations: [] };
    a.recent += r.n;
    a.last5 += r.n5;
    a.locations.push({ name: r.place, recent: r.n, last5: r.n5 });
    byAfm.set(r.afm, a);
  }
  const afms = [...byAfm.values()].sort((a, b) => Number(a.afm === null) - Number(b.afm === null) || b.recent - a.recent || (a.afm ?? '').localeCompare(b.afm ?? ''));
  for (const a of afms) a.locations.sort((x, y) => y.recent - x.recent || x.name.localeCompare(y.name));
  const total = afms.reduce((n, a) => n + a.recent, 0);
  return {
    afms,
    recent_total: total,
    recent_with_afm: total - (byAfm.get(null)?.recent ?? 0),
    reasons: {
      late_quotes: flags.rows[0].late,
      escalations: flags.rows[0].esc,
      low_ratings: ratings.rows[0].low,
      ratings: ratings.rows[0].n,
      arrives_by: how.rows[0]?.portal ?? null,
      arrives_by_last: how.rows[0]?.last ?? null,
    },
    history: past.rows,
  };
}

/** The box was ticked since $2, or the work order came in since with it ticked. */
function ticked(key: string): string {
  return `((${DAY} >= $2::date AND lower(COALESCE(t.fields ->> '${key}', '')) = 'true')
    OR EXISTS (SELECT 1 FROM activity_log a WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.field = 'fields.${key}'
                AND (a.after ->> 'value') = 'true' AND (a.created_at AT TIME ZONE '${OBI_TIME_ZONE}')::date >= $2::date))`;
}

export async function clientAlertDetail(id: string, actor: ActingPrincipal): Promise<ClientAlertDetail> {
  const { c, today, off } = await visibleClient(id, actor);
  return detailOf(c, today, off);
}

/** The AI summary, written again only when its facts changed. */
export async function clientAlertSummary(id: string, actor: ActingPrincipal, userId: string): Promise<ClientAlertSummary> {
  const { c, today, off } = await visibleClient(id, actor);
  const d = await detailOf(c, today, off);
  const facts = summaryFacts(c.math, { afms: d.afms, late_quotes: d.reasons.late_quotes, escalations: d.reasons.escalations });
  const hash = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  const kept = await query<ClientAlertSummary>(`SELECT text, source FROM client_alert_summary WHERE client_id = $1 AND facts_hash = $2`, [c.client_id, hash]);
  if (kept.rows[0]) return kept.rows[0];
  const { keep, ...made } = await writeClientSummary(c.client, facts, c.math.kind, userId);
  if (keep) {
    await query(
      `INSERT INTO client_alert_summary (client_id, facts_hash, text, source) VALUES ($1, $2, $3, $4)
       ON CONFLICT (client_id) DO UPDATE SET facts_hash = EXCLUDED.facts_hash, text = EXCLUDED.text, source = EXCLUDED.source, created_at = now()`,
      [c.client_id, hash, made.text, made.source],
    );
  }
  return made;
}

// ── What people decide ───────────────────────────────────────────────────────

const logClient = (actor: ActingPrincipal, c: Loaded, action: string, after: Record<string, unknown>, before?: Record<string, unknown>) =>
  logAdminEvent({
    actorId: actor.id,
    entity: 'client',
    entityId: c.client_id,
    action,
    before: before ? { name: c.client, ...before } : null,
    after: { name: c.client, ...after },
  });

export interface HandleInput { outcome: ClientAlertOutcome; spoke_to?: string | null; note: string; check_again_on: string }

export async function handleClientAlert(id: string, input: HandleInput, actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_PERM_KEY, 'edit', EDIT_REFUSED);
  const { c, today } = await visibleClient(id, actor);
  const problem = handleProblem(input, today);
  if (problem) throw badRequest(problem);
  const spoke = input.spoke_to?.trim() || null;
  const r = await query(
    `UPDATE client_alert SET status = 'handled', outcome = $2, spoke_to = $3, note = $4, check_again_on = $5::date, handled_by = $6, handled_at = now()
      WHERE client_id = $1 AND status = 'open' RETURNING id`,
    [id, input.outcome, spoke, input.note.trim(), input.check_again_on, actor.id],
  );
  if (r.rows.length === 0) throw conflict('This client has no open alert any more. Refresh the page.', { code: 'CLIENT_ALERT_MOVED' });
  await logClient(actor, c, 'client_alert_handled', { outcome: input.outcome, spoke_to: spoke, note: input.note.trim(), check_again_on: input.check_again_on });
  return listClientAlerts(actor);
}

export async function reopenClientAlert(id: string, actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_PERM_KEY, 'edit', EDIT_REFUSED);
  const { c, today } = await visibleClient(id, actor);
  const a = (await liveAlerts()).get(id);
  if (a?.status !== 'handled' || !(await closeAlert(a, today))) throw conflict('This client is not handled any more. Refresh the page.', { code: 'CLIENT_ALERT_MOVED' });
  if (c.math.kind !== 'ok') await openAlerts([c], today);
  await logClient(actor, c, 'client_alert_reopened', { reopened: true });
  return listClientAlerts(actor);
}

/** One client or many (the bulk edit, and its Undo). days null = suggested. */
export async function setClientAlertDays(items: { client_id: string; days: number | null }[], actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_DAYS_PERM_KEY, 'edit', 'You are not allowed to change the days');
  for (const i of items) {
    if (i.days !== null && (!Number.isInteger(i.days) || i.days < 1 || i.days > CLIENT_ALERTS_MAX_DAYS)) throw badRequest(`Type a number of days from 1 to ${CLIENT_ALERTS_MAX_DAYS}`);
  }
  const seen = new Map((await visibleOf(actor, (await snapshot()).clients)).map((c) => [c.client_id, c]));
  if (items.some((i) => !seen.has(i.client_id))) throw notFound('Client not found');
  for (const i of items) {
    const c = seen.get(i.client_id)!;
    if (c.set_days === i.days) continue;
    await query(
      `INSERT INTO client_alert_setting (client_id, days, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (client_id) DO UPDATE SET days = EXCLUDED.days, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [i.client_id, i.days, actor.id],
    );
    await logClient(actor, c, 'client_alert_days_changed', { days: i.days ?? 'suggested' }, { days: c.set_days ?? 'suggested' });
  }
  return listClientAlerts(actor);
}

export async function decideStoppedClient(id: string, stillClient: boolean, actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_STOPPED_PERM_KEY, 'edit', 'You are not allowed to decide whether they are still a client');
  const { c } = await visibleClient(id, actor);
  await query(
    `INSERT INTO client_alert_setting (client_id, ended, decided_at, updated_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (client_id) DO UPDATE SET ended = EXCLUDED.ended, decided_at = now(), updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [id, !stillClient, actor.id],
  );
  await logClient(actor, c, stillClient ? 'client_alert_kept' : 'client_alert_ended', { still_a_client: stillClient });
  return listClientAlerts(actor);
}

export async function addClientAlertDayOff(day: string, name: string, actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_DAYS_OFF_PERM_KEY, 'edit', 'You are not allowed to change the days off');
  const today = easternDay();
  if (day < addDays(today, -366) || day > addDays(today, 366)) throw badRequest('Pick a day within a year of today');
  if (isWeekendDay(day)) throw badRequest('Weekends already never count');
  const known = (await daysOff()).find((d) => d.day === day);
  if (known) throw conflict(`${shortDay(day)} is already a day off (${known.name})`);
  const label = name.trim() || 'Day off';
  await query(`INSERT INTO client_alert_day_off (day, name, created_by) VALUES ($1::date, $2, $3) ON CONFLICT (day) DO NOTHING`, [day, label, actor.id]);
  await logAdminEvent({ actorId: actor.id, entity: 'client_alert_day_off', entityId: day, action: 'client_alert_day_off_added', after: { name: label, day } });
  return listClientAlerts(actor);
}

export async function removeClientAlertDayOff(day: string, actor: ActingPrincipal): Promise<ClientAlertsResponse> {
  requirePerm(actor, CLIENT_ALERTS_DAYS_OFF_PERM_KEY, 'edit', 'You are not allowed to change the days off');
  const r = await query<{ name: string }>(`DELETE FROM client_alert_day_off WHERE day = $1::date RETURNING name`, [day]);
  if (!r.rows[0]) throw notFound('That day off is not one added here');
  await logAdminEvent({ actorId: actor.id, entity: 'client_alert_day_off', entityId: day, action: 'client_alert_day_off_removed', before: { name: r.rows[0].name, day } });
  return listClientAlerts(actor);
}
