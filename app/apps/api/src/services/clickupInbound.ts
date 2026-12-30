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
  type ClickUpAutomationLink,
  type ClickUpFieldDef,
  type ClickUpHistoryItem,
  type ClickUpInboundState,
  automationTaskId,
  commentDeliveryKind,
  type RegisterClickUpOutcome,
  CLICKUP_REOPEN_FILTERS,
  type ClickUpReopenFilter,
  clickUpReopenChoices,
  clickUpMoney,
  clickUpBillingMove,
  clickUpFlagRemoved,
  clickUpReopenMove,
  isClickUpCostField,
  parsePprComment,
  pprLink,
  SHAREPOINT_LINK_FIELD_KEY,
  clickUpLinkValue,
  isClickUpSharePointField,
} from '@theone/shared';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { query, withTransaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  ClickUpError,
  clickUpToken,
  createWebhook,
  deleteWebhook,
  getMembers,
  getTask,
  getTaskComments,
  listWebhooks,
} from '../lib/clickupApi.js';
import { clickUpSignatureOk } from '../lib/clickupSignature.js';
import { recordClickUpChanges } from './clickupChanges.js';
import { sig, toCuFieldValue } from '../lib/clickupValues.js';
import { logAdminEvent } from './adminAudit.js';
import { logTaskChanges, type TaskChange } from './woAudit.js';
import { getConfig } from './clickup.js';
import { integrationOnNow, integrationOnSince } from './integrations.js';
import { serviceActorId } from './serviceActors.js';
import type { ReopenTask } from './clickupReopen.js';

export const CLICKUP_WEBHOOK_PATH = '/api/webhooks/clickup';

export function clickUpWebhookUrl(origin = config.webOrigin): string | null {
  const o = origin.replace(/\/+$/, '');
  return o.startsWith('https://') ? `${o}${CLICKUP_WEBHOOK_PATH}` : null;
}

const clickUpSyncActorId = () => serviceActorId('ClickUp sync', 'CU');

// ── The PPR link ─────────────────────────────────────────────────────────────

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

/** The PPR link (Yoda's payment page) for the work order's ClickUp task. With
    no custom id known yet, the `26. PPR Link` the ClickUp import brought in
    (the field is retired, its value stays in the bag). */
export async function pprLinkFor(taskId: string): Promise<string | null> {
  const fromId = pprLink(await clickUpCustomIdFor(taskId));
  if (fromId) return fromId;
  try {
    const r = await query<{ v: string | null }>(`SELECT fields->>'26. PPR Link' AS v FROM task WHERE id = $1`, [taskId]);
    const v = r.rows[0]?.v?.trim();
    return v && /^https:\/\//i.test(v) ? v : null;
  } catch {
    return null;
  }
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
  const auto = await automationRow();
  let watching = 0;
  try {
    const w = await query<{ n: string }>(`SELECT count(*)::text AS n FROM clickup_payment_watch WHERE until_at > now()`);
    watching = Number(w.rows[0]?.n ?? 0);
  } catch {
    /* before 0174 */
  }
  const state: ClickUpInboundState = {
    url: clickUpWebhookUrl(),
    registered_at: hook ? new Date(hook.registered_at).toISOString() : null,
    automation_link_at: auto ? new Date(auto.created_at).toISOString() : null,
    watching,
    last_delivery_at: null,
    deliveries_24h: 0,
    payments_filed_30d: 0,
    reopen: { fm: [], comp: [] },
    recent: [],
  };
  try {
    const cfg = await getConfig();
    for (const filter of ['fm', 'comp'] as const) {
      state.reopen[filter] = clickUpReopenChoices(filter, cfg.cu_fields ?? [], cfg.reopen_fms_off ?? []);
    }
  } catch {
    /* ClickUp is not set up on this database */
  }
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
    // Only what mattered: a cost or a payment taken, or a failure. The other
    // tasks' changes ClickUp sends ("nothing to take") are counted above.
    const r = await query<{ at: Date; event: string | null; outcome: string; detail: string | null; wo_number: string | null }>(
      `SELECT e.received_at AS at, e.event, e.outcome, e.detail, t.wo_number
         FROM clickup_inbound_event e LEFT JOIN task t ON t.id = e.task_id
        WHERE e.outcome NOT IN ('ignored', 'switched_off', 'other_webhook')
        ORDER BY e.received_at DESC LIMIT 15`,
    );
    state.recent = r.rows.map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
  } catch {
    /* before 0169 */
  }
  return state;
}

/** 0203 · the FMs or Comps whose reopened tasks are followed: `off` = the
    unticked ones of that list; the other list keeps its own. */
export async function setClickUpReopenChoices(actorId: string, filter: ClickUpReopenFilter, off: string[]): Promise<ClickUpInboundState> {
  const changed = await withTransaction(async (tx) => {
    const r = await tx.query<{ cu_fields: ClickUpFieldDef[]; reopen_fms_off: string[] }>(
      `SELECT cu_fields, reopen_fms_off FROM clickup_config WHERE id = 1 FOR UPDATE`,
    );
    const row = r.rows[0];
    const before = clickUpReopenChoices(filter, row?.cu_fields ?? [], row?.reopen_fms_off ?? []);
    if (before.length === 0) throw new ApiError('CONFLICT', 'ClickUp’s fields have not been read yet. Press Re-read ClickUp on the ClickUp row first.');
    const after = before.map((c) => ({ ...c, on: !off.includes(c.id) }));
    if (after.every((c, i) => c.on === before[i].on)) return null;
    await tx.query(`UPDATE clickup_config SET reopen_fms_off = $1::jsonb, updated_at = now() WHERE id = 1`, [
      JSON.stringify([
        ...(row?.reopen_fms_off ?? []).filter((id) => !before.some((c) => c.id === id)),
        ...after.filter((c) => !c.on).map((c) => c.id),
      ]),
    ]);
    const unticked = (list: typeof after) => list.filter((c) => !c.on).map((c) => c.name);
    return { before: unticked(before), after: unticked(after) };
  });
  if (changed) {
    await logAdminEvent({
      actorId,
      entity: 'integration',
      entityId: 'clickup_inbound',
      action: 'clickup_reopen_filter_changed',
      before: { name: 'ClickUp → OBI', list: CLICKUP_REOPEN_FILTERS[filter].label, not_synced: changed.before },
      after: { name: 'ClickUp → OBI', list: CLICKUP_REOPEN_FILTERS[filter].label, not_synced: changed.after },
    });
  }
  return clickUpInboundState();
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

// ── 0174 · the ClickUp automation ────────────────────────────────────────────
//
// A ClickUp automation ("When 34. Cost changes → Call webhook") calls
// CLICKUP_AUTOMATION_PATH?key=… only when the cost changes, instead of the
// workspace webhook's every change to every task. ClickUp does not sign those
// calls, so the key in the address is the credential (sha256 kept, the key
// shown once). Nothing in ClickUp is changed by any of it.

export const CLICKUP_AUTOMATION_PATH = '/api/webhooks/clickup-automation';

/** Minutes a task is re-read for Yoda's PPR comment after a call. */
export const PAYMENT_WATCH_MINUTES = 10;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function automationRow(): Promise<{ key_hash: string; created_at: Date } | null> {
  try {
    const r = await query<{ key_hash: string; created_at: Date }>(`SELECT key_hash, created_at FROM clickup_automation_hook WHERE id = 1`);
    return r.rows[0] ?? null;
  } catch {
    return null; // before 0174
  }
}

/** Make (or replace) the automation's address. Super admins, the real person.
    The old address stops working at once. */
export async function makeClickUpAutomationLink(actor: { id: string; isSuperAdmin: boolean }): Promise<ClickUpAutomationLink> {
  if (!actor.isSuperAdmin) throw new ApiError('FORBIDDEN', 'Only a super admin can make the ClickUp automation link');
  const origin = config.webOrigin.replace(/\/+$/, '');
  if (!origin.startsWith('https://')) {
    throw new ApiError('CONFLICT', 'The link needs the app’s public https address (WEB_ORIGIN); make it from the live site.');
  }
  const key = randomBytes(24).toString('base64url'); // 32 characters
  const replaced = Boolean(await automationRow());
  await query(
    `INSERT INTO clickup_automation_hook (id, key_hash, created_by) VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET key_hash = EXCLUDED.key_hash, created_by = EXCLUDED.created_by, created_at = now()`,
    [sha256(key), actor.id],
  );
  await logAdminEvent({
    actorId: actor.id,
    entity: 'integration',
    entityId: 'clickup_inbound',
    action: 'clickup_automation_link_made',
    after: { name: 'ClickUp automation link', replaced }, // never the key
  });
  return { url: `${origin}${CLICKUP_AUTOMATION_PATH}?key=${key}` };
}

export async function clickUpAutomationKeyOk(key: string | null): Promise<boolean> {
  if (!key) return false;
  const row = await automationRow();
  if (!row) return false;
  const a = Buffer.from(sha256(key), 'hex');
  const b = Buffer.from(row.key_hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Remove the 0169 workspace webhook (the one that sends every change). Super
    admins, the real person. Deletes OBI's own webhook on ClickUp — no task. */
export async function removeClickUpWebhook(actor: { id: string; isSuperAdmin: boolean }): Promise<{ removed: boolean }> {
  if (!actor.isSuperAdmin) throw new ApiError('FORBIDDEN', 'Only a super admin can remove the ClickUp webhook');
  const hook = await webhookRow();
  if (!hook) return { removed: false };
  try {
    await deleteWebhook(hook.webhook_id);
  } catch (e) {
    // Already gone on ClickUp: forget it here too.
    if (!(e instanceof ClickUpError && e.status === 404)) throw new ApiError('CONFLICT', `ClickUp did not remove the webhook: ${(e as Error).message}`);
  }
  await query(`DELETE FROM clickup_webhook WHERE id = 1`);
  await logAdminEvent({
    actorId: actor.id,
    entity: 'integration',
    entityId: 'clickup_inbound',
    action: 'clickup_webhook_removed',
    before: { name: 'ClickUp webhook', url: hook.endpoint, webhook_id: hook.webhook_id },
  });
  return { removed: true };
}

async function watchForPayment(cuTaskId: string, taskId: string, filed: boolean): Promise<void> {
  if (filed) {
    await query(`DELETE FROM clickup_payment_watch WHERE cu_task_id = $1`, [cuTaskId]).catch(() => undefined);
    return;
  }
  await query(
    `INSERT INTO clickup_payment_watch (cu_task_id, task_id, until_at) VALUES ($1, $2, now() + make_interval(mins => $3))
     ON CONFLICT (cu_task_id) DO UPDATE SET task_id = EXCLUDED.task_id, until_at = EXCLUDED.until_at`,
    [cuTaskId, taskId, PAYMENT_WATCH_MINUTES],
  ).catch(() => undefined);
}

/** One call from the ClickUp automation: the task's cost, then any new PPR
    comment. Never throws (a good key always gets its 200). */
export async function handleClickUpAutomation(body: unknown): Promise<{ outcome: Outcome }> {
  const cuTaskId = automationTaskId(body);
  let taskId: string | null = null;
  let outcome: Outcome = 'failed';
  let detail: string | null = null;
  try {
    if (!(await integrationOnNow('clickup_inbound'))) {
      outcome = 'switched_off';
    } else if (!cuTaskId) {
      outcome = 'failed';
      detail = 'The call named no task (the automation must send the task)';
    } else {
      const task = await getTask<TaskRead>(cuTaskId);
      taskId = await workOrderFor(cuTaskId, task);
      if (!taskId) outcome = 'not_ours';
      else {
        await rememberCustomId(cuTaskId, task).catch(() => undefined);
        outcome = await takeCost(taskId, task);
        const pay = await takePayments(taskId, cuTaskId);
        await watchForPayment(cuTaskId, taskId, pay.outcome === 'payments_filed');
        if (pay.outcome === 'payments_filed') outcome = 'payments_filed';
        detail = pay.detail;
      }
    }
  } catch (e) {
    outcome = 'failed';
    detail = e instanceof ClickUpError ? e.message : (e as Error).message;
  }
  await record('automation', cuTaskId, taskId, outcome, detail);
  return { outcome };
}

/** The minute cron: re-read the comments of the tasks the automation named in
    the last PAYMENT_WATCH_MINUTES, in case Yoda posted its PPR comment after
    changing the cost. Never throws. */
export async function recheckClickUpPayments(): Promise<{ checked: number; filed: number }> {
  let checked = 0;
  let filed = 0;
  try {
    await query(`DELETE FROM clickup_payment_watch WHERE until_at <= now()`);
    if (!(await integrationOnNow('clickup_inbound'))) return { checked, filed };
    const r = await query<{ cu_task_id: string; task_id: string }>(
      `SELECT cu_task_id, task_id FROM clickup_payment_watch ORDER BY until_at LIMIT 20`,
    );
    for (const w of r.rows) {
      checked++;
      try {
        const pay = await takePayments(w.task_id, w.cu_task_id);
        if (pay.outcome === 'payments_filed') {
          filed++;
          await watchForPayment(w.cu_task_id, w.task_id, true);
          await record('automation_recheck', w.cu_task_id, w.task_id, 'payments_filed', pay.detail);
        }
      } catch (e) {
        await record('automation_recheck', w.cu_task_id, w.task_id, 'failed', (e as Error).message);
      }
    }
  } catch {
    /* before 0174 */
  }
  return { checked, filed };
}

// ── A delivery ───────────────────────────────────────────────────────────────

type HistoryItem = ClickUpHistoryItem;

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
  /** Read only by the reopen path (clickupReopen.ts). */
  status?: { status?: string | null } | null;
  /** The flag: null = none. */
  priority?: { priority?: string | null } | null;
}

type Outcome =
  | 'switched_off'
  | 'not_ours'
  | 'other_webhook'
  | 'ignored'
  | 'cost_updated'
  | 'cost_same'
  | 'sharepoint_updated'
  | 'payments_filed'
  | 'no_new_payment'
  // 2026-12-02 · a task reopened in ClickUp (clickupReopen.ts).
  | 'status_updated'
  | 'status_same'
  | 'work_order_created'
  | 'reopen_skipped'
  // 2026-12-30 · the flag emptied on an Ops Completed job (clickupFlag.ts).
  | 'flag_removed'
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
    // 0275: the request read from Teams becomes this payment's line at once.
    if (r.created) {
      const { linkPaid } = await import('./teamsPayments.js');
      await linkPaid(taskId).catch((e: unknown) => console.warn('[teams payments] link:', e));
    }
    // 0179: the technician the comment names is on the vendor list (added
    // when we did not have them), with this method as their last one and the
    // work order's dispatchers as theirs. Never stops the payment being filed.
    try {
      const { recordClickUpTechnician } = await import('./paymentVendors.js');
      await recordClickUpTechnician(
        { taskId, recipient: ppr.recipient, phone: ppr.phone, method: ppr.method, postedAt },
        actor,
      );
    } catch (e) {
      console.warn('[clickup inbound] technician:', e);
    }
  }
  const detail = [filed ? `${filed} payment(s) filed` : '', unread.length ? `could not read comment(s) ${unread.join(', ')}` : '']
    .filter(Boolean)
    .join(' · ');
  return { outcome: filed ? 'payments_filed' : 'no_new_payment', detail: detail || null };
}

/** Sync from ClickUp (2026-12-03, clickupSync.ts): the task's cost and payments
    now, by the same writers. Only while "ClickUp → OBI" is on; a cost empty on
    ClickUp clears nothing. Null = the switch is off. */
export async function takeMoneyNow(taskId: string, cuTaskId: string, task: TaskRead): Promise<{ cost: boolean; filed: boolean; payments: string | null } | null> {
  if (!(await integrationOnNow('clickup_inbound'))) return null;
  const f = (task.custom_fields ?? []).find((c) => isClickUpCostField(c.name));
  const cost = f && clickUpMoney(f.value) !== null ? (await takeCost(taskId, task)) === 'cost_updated' : false;
  const pay = await takePayments(taskId, cuTaskId);
  return { cost, filed: pay.outcome === 'payments_filed', payments: pay.detail };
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
      const items = d.history_items ?? [];
      await recordClickUpChanges(cuTaskId, items); // 0211 · who changed what
      const costChanged = items.some((h) => h.field === 'custom_field' && isClickUpCostField(h.custom_field?.name));
      // 2026-12-02 · the task left a finished status for a live one: OBI
      // follows (the status, or the work order made when OBI lacks it).
      // 2026-12-15 · or it moved to Ready to Invoice / Invoiced Not Paid /
      // Invoiced: a work order OBI has takes that status; one it lacks is
      // created only at Invoiced Not Paid.
      const billing = clickUpBillingMove(items);
      const reopen = billing ? null : clickUpReopenMove(items);
      if (!costChanged && !reopen && !billing) {
        outcome = 'ignored';
      } else {
        const task = await getTask<TaskRead>(cuTaskId);
        taskId = await workOrderFor(cuTaskId, task);
        if (taskId) await rememberCustomId(cuTaskId, task).catch(() => undefined);
        let reopened: Outcome | null = null;
        let madeNow = false;
        if (billing) {
          const { takeBillingStatus } = await import('./clickupReopen.js');
          const r = await takeBillingStatus(task as ReopenTask, billing, taskId, await clickUpSyncActorId());
          taskId = r.taskId;
          reopened = r.outcome;
          detail = r.detail;
          madeNow = r.created;
        } else if (reopen) {
          const { takeReopenedTask } = await import('./clickupReopen.js');
          const r = await takeReopenedTask(cuTaskId, task as ReopenTask, reopen, taskId, await clickUpSyncActorId());
          taskId = r.taskId ?? taskId;
          reopened = r.outcome;
          detail = r.detail;
          madeNow = r.created;
        }
        if (!taskId) outcome = reopened ?? 'not_ours';
        else {
          // A work order just made takes its Cost too.
          outcome = costChanged || madeNow ? await takeCost(taskId, task) : 'ignored';
          if (reopened && (reopened !== 'status_same' || outcome === 'ignored' || outcome === 'cost_same')) outcome = reopened;
        }
      }
      // 2026-12-30 · somebody emptied the flag: an Ops Completed job goes back
      // to Done, on hold. Last, so a status the same delivery brought is in.
      const flag = clickUpFlagRemoved(items);
      if (flag) {
        const flagged = taskId ?? (await workOrderFor(cuTaskId, null));
        if (flagged) {
          const { takeFlagRemoved } = await import('./clickupFlag.js');
          const now = async () => (await getTask<TaskRead>(cuTaskId)).priority?.priority ?? null;
          const r = await takeFlagRemoved(flagged, flag, now, await clickUpSyncActorId());
          if (r.outcome === 'flag_removed') {
            taskId = flagged;
            outcome = r.outcome;
            detail = [detail, r.detail].filter(Boolean).join(' · ');
          }
        }
      }
    } else if (event === 'taskCommentPosted' && commentDeliveryKind(d.history_items) === 'other') {
      await recordClickUpChanges(cuTaskId, d.history_items);
      outcome = 'ignored'; // someone else's comment, or not a PPR line: nothing read
    } else if (event === 'taskCommentPosted') {
      await recordClickUpChanges(cuTaskId, d.history_items);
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
  // ClickUp has no per-field webhook: every change to every task in the space
  // is delivered as taskUpdated. Those carry nothing for us and are dropped
  // without a ClickUp read; they are counted, not listed.
  await record(event, cuTaskId, taskId, outcome, detail);
  return { outcome };
}

// ── The SharePoint Link (0176) ───────────────────────────────────────────────
//
// 2026-12-03 (Elise) · "ClickUp → OBI" no longer takes SharePoint Links: not
// from a delivery, not from the automation's call, and nothing is back-filled.
// What is left is the SharePoint switch's own read for Ecotrak work orders.

/** ClickUp's `28. Sharepoint Link` onto the work order's own field (ClickUp
    wins; a blank on ClickUp clears ours). An ordinary audited change `via:
    'clickup'` signed "ClickUp sync", written under the row lock. Returns
    whether the value changed. Also records that the task was read. */
async function takeSharePoint(taskId: string, cuTaskId: string, task: TaskRead): Promise<boolean> {
  const f = (task.custom_fields ?? []).find((c) => isClickUpSharePointField(c.name));
  const cuValue = f ? clickUpLinkValue(f.value) : null;
  const actor = await clickUpSyncActorId();
  const changes = await withTransaction(async (tx) => {
    const t = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!t.rows[0]) return [] as TaskChange[];
    await tx.query(
      `INSERT INTO clickup_sharepoint_read (task_id, cu_task_id, found, read_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (task_id) DO UPDATE SET cu_task_id = EXCLUDED.cu_task_id, found = EXCLUDED.found, read_at = now()`,
      [taskId, cuTaskId, cuValue !== null],
    );
    // A field the task does not carry is not an instruction to clear ours.
    if (!f) return [] as TaskChange[];
    // 2026-12-01 (Elise) · a blank on ClickUp does not take away the folder
    // OBI made for the work order: the link falls back to that folder.
    let value = cuValue;
    if (value === null) {
      const own = await tx.query<{ web_url: string | null }>(
        `SELECT web_url FROM sharepoint_folder
          WHERE kind = 'work_order' AND entity_id = $1::text AND status = 'created' AND web_url IS NOT NULL`,
        [taskId],
      );
      value = own.rows[0]?.web_url ?? null;
    }
    const fields = t.rows[0].fields ?? {};
    const raw = fields[SHAREPOINT_LINK_FIELD_KEY];
    const before = typeof raw === 'string' && raw !== '' ? raw : null;
    if (before === value) return [] as TaskChange[];
    const merged: Record<string, unknown> = { ...fields };
    if (value === null) delete merged[SHAREPOINT_LINK_FIELD_KEY];
    else merged[SHAREPOINT_LINK_FIELD_KEY] = value;
    await tx.query(`UPDATE task SET fields = $1::jsonb, updated_at = now() WHERE id = $2`, [JSON.stringify(merged), taskId]);
    const ch: TaskChange[] = [{ field: `fields.${SHAREPOINT_LINK_FIELD_KEY}`, before, after: value }];
    await logTaskChanges(tx, actor, taskId, ch, 'clickup');
    return ch;
  });
  if (changes.length === 0) return false;
  const { dispatchAutomations } = await import('./automations.js');
  await dispatchAutomations({ taskId, kind: 'changed', changes }).catch((e: unknown) => console.warn('[clickup inbound] automations:', e));
  return true;
}

const SHAREPOINT_READS_PER_RUN = 15;

/**
 * 2026-12-02 (Elise) · Ecotrak work orders take the folder ClickUp's
 * automation makes: while SharePoint is on (whatever "ClickUp → OBI" says),
 * each Ecotrak work order created since it went on and still without a link
 * has its ClickUp task read for the SharePoint Link once it is a minute old,
 * again every 2 minutes for a day, then daily. When the link lands, the work
 * order is filed in that folder and its approved files are copied
 * (fileFromClickUpLink). Read only against ClickUp. Never throws.
 */
export async function fillEcotrakSharePointLinks(): Promise<{ read: number; updated: number }> {
  let read = 0;
  let updated = 0;
  try {
    if (!clickUpToken() || !(await integrationOnNow('sharepoint'))) return { read, updated };
    const since = await integrationOnSince('sharepoint');
    if (!since) return { read, updated };
    const r = await query<{ task_id: string; cu_task_id: string | null }>(
      `SELECT t.id AS task_id,
              COALESCE(l.clickup_task_id,
                       (SELECT r2.cu_task_id FROM clickup_recent_task r2
                         WHERE upper(r2.custom_id) = upper(t.wo_number) LIMIT 1)) AS cu_task_id
         FROM task t
         LEFT JOIN clickup_link l ON l.task_id = t.id
         LEFT JOIN clickup_sharepoint_read s ON s.task_id = t.id
        WHERE t.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM cmms_wo_link e WHERE e.task_id = t.id)
          AND t.created_at >= $2::timestamptz
          AND t.created_at < now() - interval '1 minute'
          AND COALESCE(btrim(t.fields->>'${SHAREPOINT_LINK_FIELD_KEY}'), '') = ''
          AND (s.task_id IS NULL
               OR s.read_at < now() - CASE WHEN t.created_at > now() - interval '1 day'
                                           THEN interval '2 minutes' ELSE interval '1 day' END)
        ORDER BY s.task_id IS NOT NULL, t.created_at DESC
        LIMIT $1`,
      [SHAREPOINT_READS_PER_RUN, since.toISOString()],
    );
    const started = Date.now();
    for (const w of r.rows) {
      if (!w.cu_task_id || Date.now() - started > SHAREPOINT_RUN_MS) continue;
      let task: TaskRead;
      try {
        task = await getTask<TaskRead>(w.cu_task_id);
      } catch (e) {
        if (e instanceof ClickUpError && e.status === 404) continue;
        break;
      }
      read++;
      if (await takeSharePoint(w.task_id, w.cu_task_id, task)) {
        updated++;
        const { fileFromClickUpLink } = await import('./sharepoint.js');
        await fileFromClickUpLink(w.task_id);
      }
    }
  } catch (e) {
    console.warn('[clickup inbound] ecotrak sharepoint links:', e instanceof Error ? e.message : e);
  }
  return { read, updated };
}
const SHAREPOINT_RUN_MS = 20_000;
