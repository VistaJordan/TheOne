// 0059 · In-app notifications: the rows behind the bell in the top bar.
//
// `notify` is called AFTER the act it reports has committed and never throws:
// a notice that fails to write must not undo, or fail, the thing it is about.
// The person who did the thing is never told about it.
//
// Nothing here sends an email (held on purpose).

import {
  NOTICE_KINDS_ALWAYS_SHOWN,
  PULSE_NOTICE_PREFIX,
  QUOTE_DUE_AFTER_HOURS,
  QUOTE_DUE_INBOX_KINDS,
  QUOTE_DUE_NOTICE_KIND,
  QUOTE_DUE_ROLE_CODES,
  QUOTE_DUE_SEAT_KEYS,
  DONE_STATUS_NAME,
  NO_CHARGE_KEY,
  QUOTE_DUE_STATUS_NAME,
  QUOTE_ON_ITS_WAY_STATUSES,
  VENDOR_REVIEW_PERM_KEY,
  businessDay,
  parseNoticeCursor,
  quoteDueNoticeTitle,
  quoteDueState,
  noticeWithClientWo,
} from '@theone/shared';
import type {
  AppNotification,
  AppNotificationsResponse,
  NoticeInboxItem,
  NoticeInboxResponse,
  NoticeReadFilter,
  NoticeSource,
  WoNotification,
  WoNotificationsResponse,
} from '@theone/shared';
import { query } from '../db.js';
import { notFound } from '../errors.js';
import { addWorkingHours, wallStamp } from '../lib/businessDays.js';
import { holidayDays } from './holidays.js';
import { STATUS_SINCE_SQL } from './obligations.js';
import { assignedToSql } from './woScope.js';
import { settleNotices } from './noticeSettle.js';
import { HISTORY_START_SQL } from '../lib/historyStart.js';
import { personClientNamesSql } from '../lib/personClients.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NotifyInput {
  kind: string;
  title: string;
  body?: string | null;
  /** An in-app path, e.g. /vendors/<id>. */
  link?: string | null;
  /** Who did it — they are skipped if they are among the recipients. */
  actorId?: string | null;
  /** One notice per person per key (0059's unique index): a second call
      with the same key writes nothing. */
  dedupeKey?: string | null;
  /** The work order it is about (0144). Absent = read off a
      `/work-orders/<WO #>` link, so every work-order notice carries it. */
  taskId?: string | null;
}

/** The WO # a `/work-orders/<WO #>[?…|#…|/…]` link points at, else null. */
export function woNumberOfLink(link: string | null | undefined): string | null {
  const m = /^\/work-orders\/([^/?#]+)/.exec(link ?? '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/** A notice just written, as the pop-up sender needs it. */
export interface RaisedNotice {
  id: string;
  principal_id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
}

/** Elise 2026-12-20 · pop-up notifications: called with the rows `notify`
    wrote, after they are written (services/popupNotices.ts registers it). A
    hook rather than an import, so this file does not depend on the sender. */
let afterNotify: ((rows: RaisedNotice[]) => Promise<void>) | null = null;
export function onNoticesRaised(fn: (rows: RaisedNotice[]) => Promise<void>): void {
  afterNotify = fn;
}

export async function notify(principalIds: (string | null | undefined)[], n: NotifyInput): Promise<void> {
  const to = [...new Set(principalIds.filter((id): id is string => Boolean(id) && UUID_RE.test(id!) && id !== n.actorId))];
  if (to.length === 0) return;
  let raised: RaisedNotice[] = [];
  try {
    const res = await query<RaisedNotice>(
      `INSERT INTO app_notice (principal_id, kind, title, body, link, actor_id, dedupe_key, task_id)
       SELECT p.id, $2, $3, $4, $5, $6, $7,
              COALESCE($8::uuid, (SELECT t.id FROM task t WHERE t.wo_number = $9::text LIMIT 1))
         FROM principal p
        WHERE p.id = ANY($1::uuid[]) AND p.kind = 'human' AND p.status <> 'disabled'
       ON CONFLICT (principal_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING id::text, principal_id::text, kind, title, body, link`,
      [
        to,
        n.kind,
        n.title.slice(0, 300),
        n.body ? n.body.slice(0, 1000) : null,
        n.link ?? null,
        n.actorId ?? null,
        n.dedupeKey ?? null,
        n.taskId && UUID_RE.test(n.taskId) ? n.taskId : null,
        woNumberOfLink(n.link),
      ],
    );
    raised = res.rows;
  } catch (err) {
    console.error('[notices] could not write a notification', err);
  }
  if (raised.length > 0 && afterNotify) {
    try {
      await afterNotify(raised);
    } catch (err) {
      console.error('[notices] pop-ups failed', err);
    }
  }
}

/** Everyone who decides the vendor review queue: super admins, and people
 *  whose ROLE grants `vendors/review` approve. A per-person override is not
 *  read here — a notice going to one person too many or too few is harmless,
 *  and the queue itself is still gated properly. */
export async function vendorReviewerIds(): Promise<string[]> {
  const res = await query<{ id: string }>(
    `SELECT p.id::text AS id
       FROM principal p LEFT JOIN role r ON r.code = p.role
      WHERE p.kind = 'human' AND p.status <> 'disabled'
        AND (p.is_super_admin OR (r.permissions -> $1 ->> 'approve') = 'true')`,
    [VENDOR_REVIEW_PERM_KEY],
  );
  return res.rows.map((r) => r.id);
}

// ── Insurance dates ──────────────────────────────────────────────────────────
//
// There is no clock: the bell's own read raises these, at most once every few
// minutes per process. Each (date, band) is raised once per owner — the
// dedupe key makes every later run a no-op — so an owner hears about a date
// when it comes within 30 days, again within 14, and once more when it passes.

let lastExpirySweep = 0;
const EXPIRY_SWEEP_EVERY_MS = 10 * 60 * 1000;

export async function raiseExpiryNotifications(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastExpirySweep < EXPIRY_SWEEP_EVERY_MS) return;
  lastExpirySweep = now;
  try {
    await query(
      `WITH cur AS (
         SELECT DISTINCT ON (e.vendor_id, COALESCE(e.entity, ''), lower(btrim(e.insurance_type)))
                e.id, e.vendor_id, e.insurance_type, e.expires_on
           FROM vendor_expiry e
          ORDER BY e.vendor_id, COALESCE(e.entity, ''), lower(btrim(e.insurance_type)), e.expires_on DESC
       )
       INSERT INTO app_notice (principal_id, kind, title, link, dedupe_key)
       SELECT v.owner_id, 'vendor_expiry',
              v.name || ': ' || btrim(cur.insurance_type) ||
                CASE WHEN cur.expires_on < CURRENT_DATE THEN ' expired on ' ELSE ' expires on ' END ||
                to_char(cur.expires_on, 'Mon FMDD, YYYY'),
              '/vendors/' || v.id::text,
              'expiry:' || cur.id::text || ':' ||
                CASE WHEN cur.expires_on < CURRENT_DATE THEN 'expired'
                     WHEN cur.expires_on <= CURRENT_DATE + 14 THEN 'two_weeks'
                     ELSE 'month' END
         FROM cur
         JOIN vendor v ON v.id = cur.vendor_id
         JOIN principal p ON p.id = v.owner_id
        WHERE v.deleted_at IS NULL AND p.kind = 'human' AND p.status <> 'disabled'
          AND cur.expires_on <= CURRENT_DATE + 30
       ON CONFLICT (principal_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
    );
  } catch (err) {
    console.error('[notices] expiry sweep failed', err);
  }
}

// ── Quotes due (Elise, 2026-11-16) ──────────────────────────────────────────
//
// A work order in Waiting for Quote owes its quote QUOTE_DUE_AFTER_HOURS
// working hours after it got there (weekends and holidays skipped, as the
// quote clock does). From that Eastern day on, while it still sits there with
// no quote on its way (a draft or a declined one still owes it), the dispatcher
// in its Assignee seat (nobody else, Elise 2026-12-03) gets one reminder a day:
// "due today" on the day, "overdue" after. The dedupe key (work order, the
// time it entered the status, the day) makes every later sweep that day a
// no-op, and a work order sent back to Waiting for Quote starts a new clock.
// Raised on the inbox's own reads (at most every few minutes per process) and
// by the hourly cron, so nobody has to open the page for it to be written.

let lastQuoteSweep = 0;
const QUOTE_SWEEP_EVERY_MS = 5 * 60 * 1000;

export interface QuoteDueSweep {
  /** Work orders in Waiting for Quote with no quote submitted. */
  checked: number;
  /** Of those, due today or overdue (a reminder written, or already there). */
  due: number;
}

export async function raiseQuoteDueNotifications(force = false, now = new Date()): Promise<QuoteDueSweep> {
  const out: QuoteDueSweep = { checked: 0, due: 0 };
  if (!force && now.getTime() - lastQuoteSweep < QUOTE_SWEEP_EVERY_MS) return out;
  lastQuoteSweep = now.getTime();
  try {
    const rows = await query<{ task_id: string; wo_number: string; title: string | null; status_name: string; entered_at: Date; people: string[] }>(
      `SELECT t.id::text AS task_id, t.wo_number, t.title,
              s.name AS status_name,
              ${STATUS_SINCE_SQL} AS entered_at,
              ARRAY(
                SELECT p.id::text FROM principal p
                 WHERE p.kind = 'human' AND p.status <> 'disabled' AND btrim(p.display_name) <> ''
                   AND p.role = ANY($2::text[])
                   AND ${assignedToSql('p.display_name', 't', QUOTE_DUE_SEAT_KEYS)}
              ) AS people
         FROM task t JOIN status s ON s.id = t.status_id
        WHERE t.deleted_at IS NULL
          -- 2026-12-03 (Elise): a finished job still owes its quote, unless it was
          -- in Done before Ops Completed or came with its quote from ClickUp.
          AND (s.name = $1
               OR (s.name = $4 AND NOT t.done_before_ops
                   AND (btrim(COALESCE(t.fields ->> $5::text, '')) = ''
                        OR EXISTS (SELECT 1 FROM quote q WHERE q.task_id = t.id))))
          -- Still owed: no quote on its way. A draft, or one the client declined
          -- (re-quoted in a new round), still has to be submitted.
          -- The same test as Late Quote (QUOTE_ON_ITS_WAY_STATUSES, shared lateQuote.ts).
          AND NOT EXISTS (SELECT 1 FROM quote q WHERE q.task_id = t.id AND q.status = ANY($3::text[]))
          -- 0228: No Charge ticked owes no quote.
          AND lower(COALESCE(t.fields ->> $6::text, '')) <> 'true'`,
      [QUOTE_DUE_STATUS_NAME, [...QUOTE_DUE_ROLE_CODES], [...QUOTE_ON_ITS_WAY_STATUSES], DONE_STATUS_NAME, 'Client Quote', NO_CHARGE_KEY],
    );
    out.checked = rows.rows.length;
    if (rows.rows.length === 0) return out;
    const holidays = await holidayDays();
    const today = businessDay(now);
    for (const r of rows.rows) {
      const dueDay = wallStamp(addWorkingHours(r.entered_at, QUOTE_DUE_AFTER_HOURS, holidays)).slice(0, 10);
      const state = quoteDueState(dueDay, today);
      if (state === 'not_yet') continue;
      out.due += 1;
      if (r.people.length === 0) continue;
      await notify(r.people, {
        kind: QUOTE_DUE_NOTICE_KIND,
        title: quoteDueNoticeTitle(r.wo_number, state, dueDay),
        body: `${r.title ? `${r.title} — ` : ''}in ${r.status_name} since ${wallStamp(r.entered_at).replace('T', ' ')}; submit the quote.`,
        link: `/work-orders/${encodeURIComponent(r.wo_number)}?tab=quotes`,
        taskId: r.task_id,
        dedupeKey: `quote_due:${r.task_id}:${r.entered_at.getTime()}:${today}`,
      });
    }
  } catch (err) {
    console.error('[notices] quote-due sweep failed', err);
  }
  return out;
}

// ── The bell ─────────────────────────────────────────────────────────────────

type Row = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  a_id: string | null;
  a_name: string | null;
  a_kind: 'human' | 'service' | null;
  read_at: Date | null;
  created_at: Date;
};

export async function listNotifications(principalId: string): Promise<AppNotificationsResponse> {
  await raiseExpiryNotifications();
  const [rows, unread] = await Promise.all([
    query<Row>(
      `SELECT n.id::text AS id, n.kind, n.title, n.body, n.link,
              a.id::text AS a_id, a.display_name AS a_name, a.kind AS a_kind, n.read_at, n.created_at
         FROM app_notice n LEFT JOIN principal a ON a.id = n.actor_id
        WHERE n.principal_id = $1 AND n.created_at >= ${HISTORY_START_SQL}
        ORDER BY (n.read_at IS NOT NULL), n.created_at DESC
        LIMIT 60`,
      [principalId],
    ),
    unreadCount(principalId, true),
  ]);
  const items: AppNotification[] = rows.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    link: r.link,
    actor: r.a_id ? { id: r.a_id, name: r.a_name ?? 'Unknown', kind: r.a_kind ?? 'human' } : null,
    read: r.read_at !== null,
    created_at: r.created_at.toISOString(),
  }));
  return { items, unread };
}

export async function unreadCount(principalId: string, skipSweep = false): Promise<number> {
  if (!skipSweep) await raiseExpiryNotifications();
  const res = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app_notice WHERE principal_id = $1 AND read_at IS NULL`,
    [principalId],
  );
  return res.rows[0]?.n ?? 0;
}

export async function markRead(principalId: string, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw notFound('Notification not found');
  await query(`UPDATE app_notice SET read_at = now() WHERE id = $1 AND principal_id = $2 AND read_at IS NULL`, [id, principalId]);
}

export async function markAllRead(principalId: string): Promise<void> {
  await query(`UPDATE app_notice SET read_at = now() WHERE principal_id = $1 AND read_at IS NULL`, [principalId]);
}

/** Read notices older than 60 days go; unread ones stay until they are read. */
export async function pruneNotifications(principalId: string): Promise<void> {
  await query(
    `DELETE FROM app_notice WHERE principal_id = $1 AND read_at IS NOT NULL AND created_at < now() - interval '60 days'`,
    [principalId],
  );
}

// ── The Notifications page (2026-11-04) ─────────────────────────────────────
//
// One inbox over two tables: the person's `app_notice` rows and, when they
// hold the Pulse (the route decides `withPulse`), the Pulse's pings
// (`notification`), whose kind is `pulse.<rule_key>`. Both are the person's
// own rows; nothing here takes another principal's id. Read and unread are
// both settable: unread is `read_at` back to NULL.

// Elise 2026-11-16 · a notice about a work order shows only while the person
// is ON that work order (an assigned seat, `assignedToSql`), unless After
// hours is on ($3) — a mention, or the answer to their own request, always
// shows. Parameters: $1 the person, $2 with the Pulse, $3 every work order,
// $4 their display name; $5 their entities; the filters start at $6.
const ON_THE_JOB = (alias: string) => `($3::boolean OR ${assignedToSql('$4::text', alias)})`;
// Elise 2026-12-04 · a By-entity person ($5, their entities; null = not
// limited) gets nothing about another entity's work order, whatever its kind.
const IN_ENTITY = `($5::text[] IS NULL OR t.id IS NULL OR upper(btrim(COALESCE(t.billing_entity, ''))) = ANY($5::text[])
       OR lower(btrim(COALESCE(t.client, ''))) IN (${personClientNamesSql('$1')}))`;
const ALWAYS_SHOWN = NOTICE_KINDS_ALWAYS_SHOWN.map((k) => `'${k}'`).join(', ');

// Elise 2026-12-03 · a quote due shows only to the dispatcher who owes it, so
// the reminders already sent to TLs, ATLs and OP Admins leave their inboxes
// too, and one follows the work order when it is reassigned.
const sqlList = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
const OWES_THE_QUOTE = (kind: string) => `(${kind} NOT IN (${sqlList(QUOTE_DUE_INBOX_KINDS)})
       OR (EXISTS (SELECT 1 FROM principal me WHERE me.id = $1 AND me.role IN (${sqlList(QUOTE_DUE_ROLE_CODES)}))
           AND ${assignedToSql('$4::text', 't', QUOTE_DUE_SEAT_KEYS)}))`;

const INBOX_CTE = `WITH inbox AS (
  SELECT 'notice'::text AS source, n.id::text AS id, n.kind, n.title, n.body, n.link,
         n.actor_id, NULL::text AS wo_number, NULL::int AS tier, n.read_at, n.created_at,
         t.wo_number AS obi_wo, t.ext_name AS client_wo
    FROM app_notice n
    LEFT JOIN task t ON t.id = n.task_id
   WHERE n.principal_id = $1 AND n.created_at >= ${HISTORY_START_SQL}
     AND (n.task_id IS NULL OR t.id IS NULL OR n.kind IN (${ALWAYS_SHOWN}) OR ${ON_THE_JOB('t')})
     AND ${OWES_THE_QUOTE('n.kind')}
     AND ${IN_ENTITY}
  UNION ALL
  SELECT 'pulse', n.id::text, '${PULSE_NOTICE_PREFIX}' || o.rule_key, n.title, n.body, NULL,
         NULL, n.wo_number, n.tier, n.read_at, n.created_at,
         t.wo_number, t.ext_name
    FROM notification n JOIN obligation o ON o.id = n.obligation_id
    LEFT JOIN task t ON t.id = o.task_id
   WHERE $2::boolean AND n.principal_id = $1 AND n.created_at >= ${HISTORY_START_SQL}
     AND (t.id IS NULL OR ${ON_THE_JOB('t')})
     AND ${OWES_THE_QUOTE(`('${PULSE_NOTICE_PREFIX}' || o.rule_key)`)}
     AND ${IN_ENTITY}
)`;

/** Which of these notices sit in this person's inbox, by the very rule the
    Notifications page reads (`INBOX_CTE`), with the work order's numbers for
    the Client WO # rewording. A pop-up is only ever a notice the bell shows. */
export async function noticesInInbox(
  principalId: string,
  ids: readonly string[],
  name: string,
  allWorkOrders: boolean,
  entities: string[] | null,
): Promise<{ id: string; obi_wo: string | null; client_wo: string | null }[]> {
  if (ids.length === 0) return [];
  const res = await query<{ id: string; obi_wo: string | null; client_wo: string | null }>(
    `${INBOX_CTE} SELECT id, obi_wo, client_wo FROM inbox WHERE source = 'notice' AND id = ANY($6::text[])`,
    [principalId, false, allWorkOrders, name, entities, [...ids]],
  );
  return res.rows;
}

export interface InboxOptions {
  read: NoticeReadFilter;
  /** null = every type. */
  kinds: string[] | null;
  q: string | null;
  before: string | null;
  limit: number;
  withPulse: boolean;
  /** The person's display name — what the assigned seats hold. */
  name: string;
  /** After hours: every work order, not only the person's own jobs. */
  allWorkOrders: boolean;
  /** By entity: their entities, upper-cased; null = not limited. */
  entities: string[] | null;
}

type InboxRow = {
  source: NoticeSource;
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  wo_number: string | null;
  tier: number | null;
  obi_wo: string | null;
  client_wo: string | null;
  a_id: string | null;
  a_name: string | null;
  a_kind: 'human' | 'service' | null;
  read_at: Date | null;
  created_at: Date;
  at_us: string;
};

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The filter half every inbox query shares, from parameter `$6` on. */
function inboxFilter(o: Pick<InboxOptions, 'read' | 'kinds' | 'q'>, params: unknown[]): string {
  const where: string[] = [];
  if (o.read === 'unread') where.push('read_at IS NULL');
  if (o.read === 'read') where.push('read_at IS NOT NULL');
  if (o.kinds) {
    params.push(o.kinds);
    where.push(`kind = ANY($${params.length}::text[])`);
  }
  if (o.q) {
    params.push(likePattern(o.q));
    const p = `$${params.length}`;
    where.push(`(title ILIKE ${p} OR COALESCE(body, '') ILIKE ${p} OR COALESCE(wo_number, '') ILIKE ${p} OR COALESCE(client_wo, '') ILIKE ${p})`);
  }
  return where.length ? `WHERE ${where.join(' AND ')}` : '';
}

export async function listInbox(principalId: string, o: InboxOptions): Promise<NoticeInboxResponse> {
  await raiseExpiryNotifications();
  await raiseQuoteDueNotifications();
  await settleNotices(principalId);
  const base: unknown[] = [principalId, o.withPulse, o.allWorkOrders, o.name, o.entities];

  const listParams = [...base];
  let where = inboxFilter(o, listParams);
  const cursor = parseNoticeCursor(o.before);
  if (cursor) {
    listParams.push(cursor.at, cursor.key);
    const c = `(created_at, source || ':' || id) < ($${listParams.length - 1}::timestamptz, $${listParams.length})`;
    where = where ? `${where} AND ${c}` : `WHERE ${c}`;
  }
  listParams.push(o.limit + 1);

  const countParams = [...base];
  const countWhere = inboxFilter(o, countParams);

  const [rows, matching, types] = await Promise.all([
    query<InboxRow>(
      `${INBOX_CTE}, page AS (
         SELECT * FROM inbox
         ${where}
         ORDER BY created_at DESC, source || ':' || id DESC
         LIMIT $${listParams.length}
       )
       SELECT x.source, x.id, x.kind, x.title, x.body, x.link, x.wo_number, x.tier, x.obi_wo, x.client_wo,
              a.id::text AS a_id, a.display_name AS a_name, a.kind AS a_kind, x.read_at, x.created_at,
              to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at_us
         FROM page x LEFT JOIN principal a ON a.id = x.actor_id
        ORDER BY x.created_at DESC, x.source || ':' || x.id DESC`,
      listParams,
    ),
    query<{ n: number }>(`${INBOX_CTE} SELECT count(*)::int AS n FROM inbox ${countWhere}`, countParams),
    query<{ kind: string; total: number; unread: number }>(
      `${INBOX_CTE}
       SELECT kind, count(*)::int AS total, count(*) FILTER (WHERE read_at IS NULL)::int AS unread
         FROM inbox GROUP BY kind ORDER BY kind`,
      base,
    ),
  ]);

  const more = rows.rows.length > o.limit;
  const page = more ? rows.rows.slice(0, o.limit) : rows.rows;
  const items: NoticeInboxItem[] = page.map((r) => ({
    source: r.source,
    id: r.id,
    kind: r.kind,
    // Elise, 2026-12-11 · the work order by its task name (Client WO #).
    title: noticeWithClientWo(r.title, r.obi_wo, r.client_wo),
    body: r.body === null ? null : noticeWithClientWo(r.body, r.obi_wo, r.client_wo),
    link: r.source === 'pulse' ? (r.wo_number ? `/work-orders/${encodeURIComponent(r.wo_number)}` : '/pulse') : r.link,
    actor: r.a_id ? { id: r.a_id, name: r.a_name ?? 'Unknown', kind: r.a_kind ?? 'human' } : null,
    wo_number: r.wo_number,
    tier: r.tier,
    read: r.read_at !== null,
    created_at: r.created_at.toISOString(),
  }));
  const last = page[page.length - 1];
  return {
    items,
    matching: matching.rows[0]?.n ?? 0,
    unread: types.rows.reduce((n, t) => n + t.unread, 0),
    total: types.rows.reduce((n, t) => n + t.total, 0),
    types: types.rows,
    next_before: more && last ? `${last.at_us}|${last.source}:${last.id}` : null,
    includes_pulse: o.withPulse,
    all_work_orders: o.allWorkOrders,
  };
}

/** The sidebar badge: every unread row of the inbox as the page shows it by
    default — the person's own jobs, or every work order while they are on
    call with After hours on (2026-11-17). */
export async function inboxUnread(principalId: string, withPulse: boolean, name: string, allWorkOrders = false, entities: string[] | null = null): Promise<number> {
  await raiseExpiryNotifications();
  await raiseQuoteDueNotifications();
  await settleNotices(principalId);
  const res = await query<{ n: number }>(
    `${INBOX_CTE} SELECT count(*)::int AS n FROM inbox WHERE read_at IS NULL`,
    [principalId, withPulse, allWorkOrders, name, entities],
  );
  return res.rows[0]?.n ?? 0;
}

export interface MarkInboxInput {
  read: boolean;
  /** These rows; absent = every row of `kinds` (absent too = everything). */
  items?: { source: NoticeSource; id: string }[];
  kinds?: string[] | null;
}

/** Marks rows read or unread; answers how many changed. Only rows whose state
    differs are touched, so a row read last week keeps its read time. */
export async function markInbox(principalId: string, withPulse: boolean, input: MarkInboxInput): Promise<number> {
  const set = input.read ? 'now()' : 'NULL';
  const differs = input.read ? 'read_at IS NULL' : 'read_at IS NOT NULL';
  let changed = 0;
  if (input.items) {
    const ids = (source: NoticeSource) => input.items!.filter((i) => i.source === source && UUID_RE.test(i.id)).map((i) => i.id);
    const notices = ids('notice');
    const pings = withPulse ? ids('pulse') : [];
    if (notices.length) {
      const r = await query(`UPDATE app_notice SET read_at = ${set} WHERE principal_id = $1 AND id = ANY($2::uuid[]) AND ${differs}`, [principalId, notices]);
      changed += r.rowCount ?? 0;
    }
    if (pings.length) {
      const r = await query(`UPDATE notification SET read_at = ${set} WHERE principal_id = $1 AND id = ANY($2::uuid[]) AND ${differs}`, [principalId, pings]);
      changed += r.rowCount ?? 0;
    }
    return changed;
  }
  const kinds = input.kinds ?? null;
  const noticeKinds = kinds?.filter((k) => !k.startsWith(PULSE_NOTICE_PREFIX)) ?? null;
  const rules = kinds?.filter((k) => k.startsWith(PULSE_NOTICE_PREFIX)).map((k) => k.slice(PULSE_NOTICE_PREFIX.length)) ?? null;
  if (noticeKinds === null || noticeKinds.length > 0) {
    const r = await query(
      `UPDATE app_notice SET read_at = ${set}
        WHERE principal_id = $1 AND ${differs} AND ($2::text[] IS NULL OR kind = ANY($2::text[]))`,
      [principalId, noticeKinds],
    );
    changed += r.rowCount ?? 0;
  }
  if (withPulse && (rules === null || rules.length > 0)) {
    const r = await query(
      `UPDATE notification n SET read_at = ${set}
         FROM obligation o
        WHERE o.id = n.obligation_id AND n.principal_id = $1 AND n.${differs}
          AND ($2::text[] IS NULL OR o.rule_key = ANY($2::text[]))`,
      [principalId, rules],
    );
    changed += r.rowCount ?? 0;
  }
  return changed;
}

// ── A message seen is a notice read (Elise, 2026-11-14) ─────────────────────
//
// Opening the Messages tab on a work order marks read the person's own notices
// that point at a message it is showing (a mention, a message on a work order
// they hold — every such link is `/work-orders/<WO #>?tab=messages&msg=<id>`),
// so they leave the Unread view of Notifications without a second click.

/** Marks read the unread notices of `principalId` whose link names one of
    these messages on this work order. Returns how many changed. */
export async function markMessageNoticesSeen(principalId: string, woNumber: string, messageIds: readonly string[]): Promise<number> {
  const ids = messageIds.filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return 0;
  const links = ids.map((id) => `/work-orders/${encodeURIComponent(woNumber)}?tab=messages&msg=${id}`);
  const r = await query(
    `UPDATE app_notice SET read_at = now()
      WHERE principal_id = $1 AND read_at IS NULL AND link = ANY($2::text[])`,
    [principalId, links],
  );
  return r.rowCount ?? 0;
}

// ── One work order's notifications (2026-11-02) ─────────────────────────────
//
// The work order's Notifications tab: every notice raised ABOUT it, to
// whoever got it — the bell's own rows (`app_notice`, matched by their link,
// which every work-order notice points at `/work-orders/<WO #>`, with or
// without `?tab=…`) and the Pulse's escalation pings (`notification`, through
// their obligation's work order). The route has already resolved the work
// order through the viewer's scope; a notice that points at a tab the viewer
// may not open is left out by the caller (`canOpenLink`).

const WO_NOTICE_LIMIT = 300;

type WoNoticeRow = {
  id: string;
  source: 'notice' | 'pulse';
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  r_id: string;
  r_name: string | null;
  a_id: string | null;
  a_name: string | null;
  read_at: Date | null;
  created_at: Date;
};

export async function listWorkOrderNotices(
  taskId: string,
  woNumber: string,
  canOpenLink: (link: string | null) => boolean,
): Promise<WoNotificationsResponse> {
  const base = `/work-orders/${encodeURIComponent(woNumber)}`;
  const ext = await query<{ ext_name: string | null }>(`SELECT ext_name FROM task WHERE id = $1`, [taskId]);
  const clientWo = ext.rows[0]?.ext_name ?? null;
  const res = await query<WoNoticeRow>(
    `SELECT * FROM (
       SELECT n.id::text AS id, 'notice' AS source, n.kind, n.title, n.body, n.link,
              r.id::text AS r_id, r.display_name AS r_name,
              a.id::text AS a_id, a.display_name AS a_name, n.read_at, n.created_at
         FROM app_notice n
         JOIN principal r ON r.id = n.principal_id
         LEFT JOIN principal a ON a.id = n.actor_id
        WHERE n.link = $1 OR left(n.link, length($1) + 1) IN ($1 || '?', $1 || '#')
           -- UAT #6: an NTE increase request opens Approvals, not the work order.
           OR (n.kind = 'nte_increase' AND n.task_id = $2)
       UNION ALL
       SELECT n.id::text, 'pulse', o.rule_key, n.title, n.body, $1,
              r.id::text, r.display_name, NULL, NULL, n.read_at, n.created_at
         FROM notification n
         JOIN obligation o ON o.id = n.obligation_id
         JOIN principal r ON r.id = n.principal_id
        WHERE o.task_id = $2
     ) x
     WHERE x.created_at >= ${HISTORY_START_SQL}
     ORDER BY created_at DESC
     LIMIT ${WO_NOTICE_LIMIT}`,
    [base, taskId],
  );
  const items: WoNotification[] = res.rows
    .filter((r) => canOpenLink(r.link))
    .map((r) => ({
      id: r.id,
      source: r.source,
      kind: r.kind,
      title: noticeWithClientWo(r.title, woNumber, clientWo),
      body: r.body === null ? null : noticeWithClientWo(r.body, woNumber, clientWo),
      link: r.link,
      recipient: { id: r.r_id, name: r.r_name ?? 'Unknown' },
      actor: r.a_id ? { id: r.a_id, name: r.a_name ?? 'Unknown' } : null,
      read: r.read_at !== null,
      read_at: r.read_at ? r.read_at.toISOString() : null,
      created_at: r.created_at.toISOString(),
    }));
  return { items };
}
