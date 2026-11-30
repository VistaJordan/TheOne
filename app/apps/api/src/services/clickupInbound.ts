// 0169 · ClickUp → OBI (Elise, 2026-11-30).
//
// Payments are made in Yoda for now, not requested in OBI. Yoda keeps the
// ClickUp task's `34. Cost` and its bot (Ion) posts one "PPR: …" comment per
// payment it processes. While the "ClickUp → OBI" switch is on, OBI takes both
// back:
//   * COST — when a delivery says `34. Cost` changed on the task, the task is
//     read and OBI's Cost takes ClickUp's figure (ClickUp wins). The write is
//     an ordinary audited change `via: 'clickup'` signed "ClickUp sync", and
//     the outbound sync is told the figure is already on ClickUp so it never
//     sends it back over a newer one.
//   * PAYMENTS — on a new comment, the task's newest comments are read and
//     every PPR comment by Ion posted since the switch went on and not filed
//     yet becomes a PAID payment on the work order (fileClickUpPayment): one
//     per comment id, only the columns Payments on this work order shows.
//     Cost is not added to (the cost above already carries it).
//
// SAFETY: ClickUp signs each delivery with the secret it handed us when OBI
// registered the webhook (HMAC-SHA256 of the raw body, X-Signature); an
// unsigned or wrongly signed delivery is refused. A delivery is a signal only:
// what OBI files is read back from ClickUp with GETs. Registering is the only
// write, a super admin's button; nothing here edits a task.

import {
  CLICKUP_INBOUND_EVENTS,
  CLICKUP_PAYMENT_POSTER_IDS,
  type ClickUpInboundState,
  type RegisterClickUpOutcome,
  clickUpMoney,
  isClickUpCostField,
  parsePprComment,
  yodaLink,
} from '@theone/shared';
import { config } from '../config.js';
import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  ClickUpError,
  clickUpToken,
  createWebhook,
  getMembers,
  getTask,
  getTaskComments,
  listWebhooks,
} from '../lib/clickupApi.js';
import { clickUpSignatureOk } from '../lib/clickupSignature.js';
import { sig, toCuFieldValue } from '../lib/clickupValues.js';
import { logAdminEvent } from './adminAudit.js';
import { getConfig } from './clickup.js';
import { integrationOnNow, integrationOnSince } from './integrations.js';
import { serviceActorId } from './serviceActors.js';

export const CLICKUP_WEBHOOK_PATH = '/api/webhooks/clickup';

export function clickUpWebhookUrl(origin = config.webOrigin): string | null {
  const o = origin.replace(/\/+$/, '');
  return o.startsWith('https://') ? `${o}${CLICKUP_WEBHOOK_PATH}` : null;
}

const clickUpSyncActorId = () => serviceActorId('ClickUp sync', 'CU');

// ── The YODA link ────────────────────────────────────────────────────────────

/** The work order's ClickUp custom id: the link's own, else the copy of the
    space (0165) for its task, else a task whose custom id IS our WO # (the
    work orders imported from ClickUp). */
export async function clickUpCustomIdFor(taskId: string): Promise<string | null> {
  try {
    const r = await query<{ custom_id: string | null }>(
      `SELECT COALESCE(NULLIF(l.clickup_custom_id, ''), r.custom_id,
                       (SELECT r2.custom_id FROM clickup_recent_task r2
                         WHERE upper(r2.custom_id) = upper(t.wo_number) LIMIT 1)) AS custom_id
         FROM task t
         LEFT JOIN clickup_link l ON l.task_id = t.id
         LEFT JOIN clickup_recent_task r ON r.cu_task_id = l.clickup_task_id
        WHERE t.id = $1`,
      [taskId],
    );
    return r.rows[0]?.custom_id ?? null;
  } catch {
    return null; // before 0169
  }
}

export async function yodaLinkFor(taskId: string): Promise<string | null> {
  return yodaLink(await clickUpCustomIdFor(taskId));
}

// ── The webhook ──────────────────────────────────────────────────────────────

interface WebhookRow {
  webhook_id: string;
  team_id: string;
  endpoint: string;
  secret: string;
  events: string[];
  registered_at: Date;
}

async function webhookRow(): Promise<WebhookRow | null> {
  try {
    const r = await query<WebhookRow>(`SELECT webhook_id, team_id, endpoint, secret, events, registered_at FROM clickup_webhook WHERE id = 1`);
    return r.rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function clickUpInboundState(): Promise<ClickUpInboundState> {
  const hook = await webhookRow();
  const state: ClickUpInboundState = {
    url: clickUpWebhookUrl(),
    registered_at: hook ? new Date(hook.registered_at).toISOString() : null,
    last_delivery_at: null,
    deliveries_24h: 0,
    payments_filed_30d: 0,
    recent: [],
  };
  try {
    const d = await query<{ last: Date | null; n: string; paid: string }>(
      `SELECT max(received_at) AS last,
              count(*) FILTER (WHERE received_at > now() - interval '24 hours')::text AS n,
              (SELECT count(*) FROM payment_request WHERE source = 'clickup' AND created_at > now() - interval '30 days')::text AS paid
         FROM clickup_inbound_event`,
    );
    state.last_delivery_at = d.rows[0]?.last ? new Date(d.rows[0].last).toISOString() : null;
    state.deliveries_24h = Number(d.rows[0]?.n ?? 0);
    state.payments_filed_30d = Number(d.rows[0]?.paid ?? 0);
    const r = await query<{ at: Date; event: string | null; outcome: string; detail: string | null; wo_number: string | null }>(
      `SELECT e.received_at AS at, e.event, e.outcome, e.detail, t.wo_number
         FROM clickup_inbound_event e LEFT JOIN task t ON t.id = e.task_id
        ORDER BY e.received_at DESC LIMIT 15`,
    );
    state.recent = r.rows.map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
  } catch {
    /* before 0169 */
  }
  return state;
}

/**
 * Register OBI's webhook on the ClickUp workspace (the Space the sync uses).
 * Super admins only, the real person. The one write: a webhook added under
 * the API token's user; no task is touched. ClickUp hands back the secret it
 * will sign every delivery with, kept in clickup_webhook (never shown).
 */
export async function registerClickUpWebhook(actor: { id: string; isSuperAdmin: boolean }): Promise<RegisterClickUpOutcome> {
  if (!actor.isSuperAdmin) throw new ApiError('FORBIDDEN', 'Only a super admin can register the ClickUp webhook');
  if (!clickUpToken()) throw new ApiError('CONFLICT', 'CLICKUP_API_TOKEN is not set on the server.');
  const url = clickUpWebhookUrl();
  if (!url) throw new ApiError('CONFLICT', 'Webhooks need the app’s public https address (WEB_ORIGIN); this server has none.');
  const have = await webhookRow();
  if (have && have.endpoint === url) return { result: 'already_registered', url };

  const cfg = await getConfig();
  let teamId = cfg.team_id;
  if (!teamId) {
    teamId = (await getMembers()).teamId;
    if (!teamId) throw new ApiError('CONFLICT', 'ClickUp did not say which workspace the token belongs to.');
  }
  // One of ours already on ClickUp for this address (made before a re-seed,
  // or by hand) would deliver every event twice: refuse rather than add one.
  const existing = await listWebhooks(teamId);
  if (existing.some((w) => String(w.endpoint ?? '').split('?')[0].replace(/\/+$/, '') === url)) {
    throw new ApiError(
      'CONFLICT',
      'ClickUp already has a webhook for this address, but OBI does not hold its secret, so its deliveries cannot be checked. It has to be removed through the ClickUp API before registering again.',
    );
  }
  const spaceId = cfg.space_id && /^\d+$/.test(cfg.space_id) ? Number(cfg.space_id) : undefined;
  const made = await createWebhook(teamId, { endpoint: url, events: [...CLICKUP_INBOUND_EVENTS], ...(spaceId ? { space_id: spaceId } : {}) });
  const secret = made.webhook?.secret;
  const webhookId = made.id ?? made.webhook?.id;
  if (!secret || !webhookId) throw new ApiError('CONFLICT', 'ClickUp made the webhook but sent no secret back; it cannot be verified.');
  await query(
    `INSERT INTO clickup_webhook (id, webhook_id, team_id, space_id, endpoint, secret, events, registered_by)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET webhook_id = EXCLUDED.webhook_id, team_id = EXCLUDED.team_id, space_id = EXCLUDED.space_id,
            endpoint = EXCLUDED.endpoint, secret = EXCLUDED.secret, events = EXCLUDED.events,
            registered_by = EXCLUDED.registered_by, registered_at = now()`,
    [String(webhookId), teamId, cfg.space_id, url, secret, [...CLICKUP_INBOUND_EVENTS], actor.id],
  );
  await logAdminEvent({
    actorId: actor.id,
    entity: 'integration',
    entityId: 'clickup_inbound',
    action: 'clickup_webhook_registered',
    after: { name: 'ClickUp webhook', url, events: [...CLICKUP_INBOUND_EVENTS], webhook_id: String(webhookId) },
  });
  return { result: 'registered', url };
}

/** Authenticate a delivery: our registered webhook, and its signature. */
export async function verifyClickUpDelivery(rawBody: string, signature: string | null | undefined): Promise<'ok' | 'unregistered' | 'bad_signature'> {
  const hook = await webhookRow();
  if (!hook) return 'unregistered';
  return clickUpSignatureOk(rawBody, signature, hook.secret) ? 'ok' : 'bad_signature';
}

// ── A delivery ───────────────────────────────────────────────────────────────

interface HistoryItem {
  field?: string;
  custom_field?: { id?: string; name?: string } | null;
}

interface Delivery {
  event?: string;
  task_id?: string;
  webhook_id?: string;
  history_items?: HistoryItem[];
}

interface TaskRead {
  id: string;
  custom_id?: string | null;
  custom_fields?: Array<{ id: string; name: string; type?: string; value?: unknown }>;
}

type Outcome =
  | 'switched_off'
  | 'not_ours'
  | 'other_webhook'
  | 'ignored'
  | 'cost_updated'
  | 'cost_same'
  | 'payments_filed'
  | 'no_new_payment'
  | 'failed';

/** Which OBI work order this ClickUp task is: the sync's link, else a work
    order whose WO # is the task's custom id. */
async function workOrderFor(cuTaskId: string, task: TaskRead | null): Promise<string | null> {
  const l = await query<{ task_id: string }>(
    `SELECT l.task_id FROM clickup_link l JOIN task t ON t.id = l.task_id
      WHERE l.clickup_task_id = $1 AND t.deleted_at IS NULL LIMIT 1`,
    [cuTaskId],
  );
  if (l.rows[0]) return l.rows[0].task_id;
  const custom = task?.custom_id?.trim();
  if (!custom) return null;
  const t = await query<{ id: string }>(
    `SELECT id FROM task WHERE upper(wo_number) = upper($1) AND deleted_at IS NULL LIMIT 1`,
    [custom],
  );
  return t.rows[0]?.id ?? null;
}

/** The task's custom id onto its link (the YODA link), when the link has none:
    from the task already read, else one GET. */
async function rememberCustomId(cuTaskId: string, task: TaskRead | null): Promise<void> {
  const l = await query<{ clickup_custom_id: string | null }>(
    `SELECT clickup_custom_id FROM clickup_link WHERE clickup_task_id = $1 LIMIT 1`,
    [cuTaskId],
  );
  if (!l.rows[0] || l.rows[0].clickup_custom_id) return;
  const t = task ?? (await getTask<TaskRead>(cuTaskId).catch(() => null));
  const id = t?.custom_id?.trim();
  if (id) await query(`UPDATE clickup_link SET clickup_custom_id = $2 WHERE clickup_task_id = $1 AND clickup_custom_id IS NULL`, [cuTaskId, id]);
}

async function record(event: string | null, cuTaskId: string | null, taskId: string | null, outcome: Outcome, detail: string | null): Promise<void> {
  await query(
    `INSERT INTO clickup_inbound_event (event, cu_task_id, task_id, outcome, detail) VALUES ($1, $2, $3, $4, $5)`,
    [event, cuTaskId, taskId, outcome, detail ? detail.slice(0, 500) : null],
  ).catch(() => undefined);
  await query(`DELETE FROM clickup_inbound_event WHERE received_at < now() - interval '30 days'`).catch(() => undefined);
}

/** Cost: ClickUp's figure onto OBI's Cost, and onto what the outbound sync
    believes ClickUp holds, so it never pushes an older figure back. */
async function takeCost(taskId: string, task: TaskRead): Promise<Outcome> {
  const f = (task.custom_fields ?? []).find((c) => isClickUpCostField(c.name));
  if (!f) return 'ignored';
  const value = clickUpMoney(f.value);
  const actor = await clickUpSyncActorId();
  const { setCostFromClickUp } = await import('./moneySync.js');
  const changes = await withTransaction((tx) => setCostFromClickUp(tx, taskId, actor, value));
  // Tell the outbound sync the figure is already on ClickUp.
  // The List's own copy of the field when the sync has read it, else the
  // task's (same id, name and type — a currency figure is sent as a number).
  const cfg = await getConfig().catch(() => null);
  const field = cfg?.cu_fields.find((x) => x.id === f.id) ?? { id: f.id, name: f.name, type: f.type ?? 'currency' };
  {
    const v = toCuFieldValue(field, value, new Map());
    const s = v.kind === 'set' ? sig(v.options?.time === undefined ? v.value : [v.value, v.options.time]) : v.kind === 'clear' ? sig(null) : null;
    if (s !== null) {
      await query(
        `UPDATE clickup_link SET pushed = jsonb_set(pushed, ARRAY[$2], to_jsonb($3::text), true) WHERE task_id = $1`,
        [taskId, `cf:${f.id}`, s],
      ).catch(() => undefined);
    }
  }
  if (changes.length === 0) return 'cost_same';
  const { dispatchAutomations } = await import('./automations.js');
  await dispatchAutomations({ taskId, kind: 'changed', changes }).catch((e: unknown) => console.warn('[clickup inbound] automations:', e));
  return 'cost_updated';
}

/** Payments: every PPR comment by Yoda's bot on the task, posted since the
    switch went on, not filed yet. */
async function takePayments(taskId: string, cuTaskId: string): Promise<{ outcome: Outcome; detail: string | null }> {
  const since = (await integrationOnSince('clickup_inbound'))?.getTime() ?? 0;
  const comments = await getTaskComments(cuTaskId);
  const { fileClickUpPayment } = await import('./payments.js');
  const actor = await clickUpSyncActorId();
  let filed = 0;
  const unread: string[] = [];
  for (const c of comments) {
    if (!CLICKUP_PAYMENT_POSTER_IDS.includes(String(c.user?.id ?? ''))) continue;
    const postedAt = new Date(Number(c.date) || Date.now());
    if (postedAt.getTime() < since) continue;
    if (!/^\s*PPR\s*:/im.test(c.comment_text ?? '')) continue;
    const ppr = parsePprComment(c.comment_text);
    if (!ppr) {
      unread.push(String(c.id));
      continue;
    }
    const r = await fileClickUpPayment(
      {
        taskId,
        commentId: String(c.id),
        postedAt,
        postedBy: c.user?.username ?? null,
        recipient: ppr.recipient,
        method: ppr.method,
        purpose: ppr.purpose,
        amount: ppr.amount,
        reference: ppr.reference,
      },
      actor,
    );
    if (r.created) filed++;
  }
  const detail = [filed ? `${filed} payment(s) filed` : '', unread.length ? `could not read comment(s) ${unread.join(', ')}` : '']
    .filter(Boolean)
    .join(' · ');
  return { outcome: filed ? 'payments_filed' : 'no_new_payment', detail: detail || null };
}

/** One authenticated delivery. Never throws: the outcome is recorded and
    ClickUp always gets its 200 (it would otherwise retry and then disable). */
export async function handleClickUpDelivery(payload: unknown): Promise<{ outcome: Outcome }> {
  const d = (payload ?? {}) as Delivery;
  const event = typeof d.event === 'string' ? d.event : null;
  const cuTaskId = typeof d.task_id === 'string' ? d.task_id : null;
  let taskId: string | null = null;
  let outcome: Outcome = 'failed';
  let detail: string | null = null;
  try {
    const hook = await webhookRow();
    if (hook && d.webhook_id && String(d.webhook_id) !== hook.webhook_id) {
      outcome = 'other_webhook';
    } else if (!(await integrationOnNow('clickup_inbound'))) {
      outcome = 'switched_off';
    } else if (!cuTaskId || !event) {
      outcome = 'ignored';
    } else if (event === 'taskUpdated') {
      const costChanged = (d.history_items ?? []).some((h) => h.field === 'custom_field' && isClickUpCostField(h.custom_field?.name));
      if (!costChanged) {
        outcome = 'ignored';
      } else {
        const task = await getTask<TaskRead>(cuTaskId);
        taskId = await workOrderFor(cuTaskId, task);
        if (taskId) await rememberCustomId(cuTaskId, task).catch(() => undefined);
        outcome = taskId ? await takeCost(taskId, task) : 'not_ours';
      }
    } else if (event === 'taskCommentPosted') {
      taskId = await workOrderFor(cuTaskId, null);
      if (!taskId) taskId = await workOrderFor(cuTaskId, await getTask<TaskRead>(cuTaskId));
      if (!taskId) outcome = 'not_ours';
      else {
        await rememberCustomId(cuTaskId, null).catch(() => undefined);
        ({ outcome, detail } = await takePayments(taskId, cuTaskId));
      }
    } else {
      outcome = 'ignored';
    }
  } catch (e) {
    outcome = 'failed';
    detail = e instanceof ClickUpError ? e.message : (e as Error).message;
  }
  await record(event, cuTaskId, taskId, outcome, detail);
  return { outcome };
}
