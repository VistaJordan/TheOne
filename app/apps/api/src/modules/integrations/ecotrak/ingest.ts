/* Ecotrak ingestion: fetch -> land raw -> map -> upsert a work order.
 *
 * SHADOW-SAFE. While cmms_connection.shadow_mode is true this creates and
 * refreshes work orders but NEVER lets an inbound status overwrite one a human
 * has since moved. Nothing is written back to Ecotrak from here — the client
 * exposes no mutating call at all.
 *
 * Dedupe is on Ecotrak's immutable `id` via cmms_wo_link, never on
 * `work_order_id` (ours to set, null on 100% of production records).
 */

import { createHash } from 'node:crypto';
import { ecotrakAddressLine, ecotrakSwitchedBag, normalizeZip, reportMoments, type EcotrakFieldSwitches } from '@theone/shared';
import { query, withTransaction, type Queryable } from '../../../db.js';
import { captureReportWorkOrders, readReportHistories, readReportInvoices, recheckReportWorkOrders } from '../../../services/clientReport.js';
import { EcotrakClient, configFromEnv, type EcotrakWorkOrder } from './client.js';
import { classifyInbound } from './statusMap.js';
import { resolveTrade } from './tradeMap.js';
import { ecotrakGeneralTrade } from './ecotrakFields.js';
import { planFolder, stateAbbr } from './sharepointPath.js';
import { raiseAcceptanceTasks, settleAcceptanceFromClient } from '../../../services/approvals.js';
import { adoptClientsFromRecords, clientRecordNames } from '../../../services/dataRules.js';
import {
  ECOTRAK_COMP,
  bagBlank,
  ecotrakCustomerName,
  ecotrakDescription,
  ecotrakFillWhenEmpty,
  ecotrakInstant,
  ecotrakStore,
  ecotrakWallTime,
  resolveEcotrakClient,
} from './ecotrakFields.js';
import { integrationOnNow, integrationOnSince, requireIntegration } from '../../../services/integrations.js';
import { K_DATE_CREATED } from '../../../services/dateCreated.js';
import { wallStamp } from '../../../lib/businessDays.js';
import { logTaskChanges, type TaskChange } from '../../../services/woAudit.js';
import { K_NTE } from '../../../services/money.js';
import { ecotrakSyncActorId } from '../../../services/serviceActors.js';
import { syncEcotrakNotes } from '../../../services/ecotrakNotes.js';
import { fileEcotrakDocuments } from '../../../services/ecotrakDocuments.js';
import { ecotrakFieldSwitchesNow } from '../../../services/ecotrakFieldSwitches.js';

export { ecotrakInstant };
export const MAP_VERSION = '2026-12-01.1';

/**
 * Ecotrak status -> the internal status NAME on the seeded pipeline.
 *
 * PROPOSAL_REJECTED goes to done/incurred, not back to quoting: per plan §8.2
 * a rejected proposal is BFI (Bill For Incurred), so the job completes and
 * bills the incurred work.
 */
// Targets the S8 operational vocabulary (the 20-status pipeline in the seed —
// the legacy lowercase/'!!'-prefixed names were renamed wholesale; existing
// databases converge via migration 0020). Lookup is lowercased on both sides.
const INTERNAL_STATUS_BY_ECOTRAK: Record<string, string> = {
  PENDING_SP_ACCEPTANCE: 'Open',
  UNASSIGNED: 'Open',
  ACCEPTED: 'Open',
  REASSIGN: 'Open',
  SUBMITTING_PROPOSAL: 'Waiting for Quote',
  PROPOSAL_SUBMITTED: 'Quote Ready',
  PROPOSAL_APPROVED: 'Approved',
  PROPOSAL_REJECTED: 'Done',
  ENROUTE: 'On Site (Job)',
  ARRIVED: 'On Site (Job)',
  PENDING_PARTS: 'Waiting for Parts',
  RETURN_VISIT_REQUIRED: 'Return Trip Needed',
  NOT_FIXED: 'Waiting for Advice',
  SOFT_COMPLETED: 'Done',
  PENDING_COMPLETION_REVIEW: 'Done',
  COMPLETED: 'Ready to Invoice',
  REJECTED: 'Cancelled / Postponed',
  CANCELLED: 'Cancelled / Postponed',
};

/** L1-L8 and P2-P7 both occur in production; only L1 drives urgency today.
 *  Exported for test: 45% of production WOs carry a code outside L1-L4, which
 *  the legacy field-mapping proposal did not anticipate. */
export function mapPriority(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const token = raw.trim().split(/\s|-/)[0]?.toUpperCase();
  switch (token) {
    case 'L1': return 'urgent';
    case 'L2': return 'high';
    case 'L3': case 'P2': return 'normal';
    case 'L4': case 'L5': case 'L6': case 'L7': case 'L8':
    case 'P3': case 'P4': case 'P5': case 'P7': return 'low';
    default: return null;
  }
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** First meaningful line, for the task title. */
function titleOf(wo: EcotrakWorkOrder): string {
  const t = (wo.problem_type || wo.description || '').trim().split('\n')[0]?.trim();
  return t && t.length > 0 ? t.slice(0, 200) : `Ecotrak WO ${wo.id}`;
}

/** 2026-12-02 · the status a work order from Ecotrak starts in; never synced after. */
export const ECOTRAK_START_STATUS_NAME = 'Open';

export interface IngestResult {
  fetched: number;
  created: number;
  updated: number;
  skippedHumanMoved: number;
  /** 0079 · seen again with nothing changed on Ecotrak's side: not touched. */
  unchanged: number;
  /** 2026-12-01 · seen on Ecotrak but not accepted there yet (or turned down
   *  before it ever was): no work order is made for it. */
  notAccepted: number;
  /** 2026-12-01 · accepted on Ecotrak before the switch last went on (or
   *  while it was off): not brought in. */
  beforeOn: number;
  /** 0223 · accepted on Ecotrak but not created: New work orders is switched off. */
  newOff: number;
  /** 2026-12-01 · work orders already here and not assigned whose empty
   *  fields (Trade, Comp, Due Date, account team…) were filled. */
  backfilled: number;
  /** 2026-12-01 · work orders whose Ecotrak sheet and files were put on Drive. */
  docsFiled: number;
  /** Incoming items closed because Ecotrak says accepted / rejected. */
  accepted: number;
  declined: number;
  /** 0114 · Ecotrak comments filed in Messages / updated after an edit there. */
  notesAdded: number;
  notesUpdated: number;
  /** 2026-12-14 · Ecotrak work orders linked to the work order already in OBI
   *  with their Client WO # (instead of a duplicate), or moved off a trashed
   *  duplicate onto it. */
  relinked: number;
  unmappedStatus: string[];
  unmappedTrade: string[];
  errors: string[];
  /** 0079 · one line for Admin › Integrations. */
  note: string;
}

/** where a work order stands on Ecotrak's side of the acceptance:
    still waiting for us (PENDING_SP_ACCEPTANCE, UNASSIGNED, REASSIGN),
    turned down (REJECTED, CANCELLED), or accepted (every other status —
    ACCEPTED and everything that can only follow it). */
const WAITING_ON_ECOTRAK = new Set(['PENDING_SP_ACCEPTANCE', 'UNASSIGNED', 'REASSIGN']);
const DECLINED_ON_ECOTRAK = new Set(['REJECTED', 'CANCELLED']);
export function ecotrakAcceptance(status: string | null | undefined): 'waiting' | 'declined' | 'accepted' {
  const s = (status ?? '').toUpperCase();
  if (WAITING_ON_ECOTRAK.has(s)) return 'waiting';
  if (DECLINED_ON_ECOTRAK.has(s)) return 'declined';
  return 'accepted';
}

/**
 * 2026-12-01 (Elise) · accepting the work order on Ecotrak is what brings it
 * into OBI. One we have never filed is created only once Ecotrak says it was
 * accepted (ACCEPTED or any status that can only follow it); while it still
 * waits for us there, or was rejected / cancelled before it ever was accepted,
 * it is left on Ecotrak and looked at again on the next read. A work order
 * already on file is refreshed whatever Ecotrak says.
 */
export function ecotrakBringsIn(status: string | null | undefined): boolean {
  return ecotrakAcceptance(status) === 'accepted';
}

/**
 * 2026-12-01 (Elise) · "when I turn it on, it should only take the ones after
 * it's on". Ecotrak does not say WHEN a work order was accepted, so an
 * accepted one we have never filed is brought in only when the acceptance
 * provably happened after the switch last went on:
 *   - we saw it still waiting on Ecotrak since then (`seenWaiting`), or
 *   - it was raised on Ecotrak after then (so its acceptance was too).
 * Anything accepted before the switch went on, or while it was off, stays out.
 * No switch-on time on file = nothing is brought in (fail closed).
 */
export function ecotrakAcceptedSinceOn(
  wo: Pick<EcotrakWorkOrder, 'date_created'>,
  onSince: Date | null,
  seenWaiting: boolean,
): boolean {
  if (!onSince) return false;
  if (seenWaiting) return true;
  const raised = ecotrakInstant(wo.date_created);
  return raised !== null && raised.getTime() >= onSince.getTime();
}

/** Work orders whose acceptance was answered on Ecotrak in this run. */
interface Settle {
  accepted: string[];
  rejected: string[];
  /** 0114 · every work order this pass created or changed: its notes are
   *  read after the commits. */
  touched: Array<{ taskId: string; externalId: string }>;
  /** 0119 · NTEs Ecotrak changed: dispatched to the automations after the
   *  commits, so the cost-over-NTE task is raised or cleared. */
  nte: Array<{ taskId: string; change: TaskChange }>;
  /** 2026-12-01 · work orders this pass created: their Ecotrak sheet and
   *  files go on Drive after the commits. */
  created: Array<{ taskId: string; wo: EcotrakWorkOrder }>;
}

interface ConnectionRow {
  id: string;
  credentials_ref: string;
  shadow_mode: boolean;
  last_synced_at: string | null;
}

export async function getEcotrakConnection(): Promise<ConnectionRow | null> {
  const r = await query<ConnectionRow>(
    `SELECT id, credentials_ref, shadow_mode, last_synced_at
       FROM cmms_connection
      WHERE provider = 'ecotrak' AND active = true
      ORDER BY created_at LIMIT 1`,
  );
  return r.rows[0] ?? null;
}

/** Who started a run: Vercel's 10-minute cron, or Sync now in Admin. */
export type IngestTrigger = 'cron' | 'manual' | 'webhook';

/**
 * Pull work orders updated since the last sync (or `sinceDays` back on a cold
 * start) and upsert them. Every payload is landed raw BEFORE mapping, so a
 * mapping bug is always replayable without re-fetching.
 *
 * 0079 · the switch is read from the table itself before anything else (off =
 * Ecotrak is not contacted, not even for a token); one run at a time per
 * connection (a 5-minute lease, so a crashed run cannot block the next);
 * the outcome of every run is kept on the connection for the Admin panel.
 */
export async function ingestEcotrak(opts: { sinceDays?: number; trigger?: IngestTrigger } = {}): Promise<IngestResult> {
  // 0074 · the switch in Admin › Integrations (manual trigger and the poll).
  await integrationOnNow('ecotrak');
  requireIntegration('ecotrak');
  const trigger: IngestTrigger = opts.trigger ?? 'manual';
  const res: IngestResult = emptyResult();

  const conn = await getEcotrakConnection();
  if (!conn) {
    res.errors.push('no active ecotrak connection (run migration 0005)');
    res.note = 'No Ecotrak connection on file.';
    return res;
  }

  const lease = await query<{ started: string }>(
    `UPDATE cmms_connection SET run_started_at = now()
      WHERE id = $1 AND (run_started_at IS NULL OR run_started_at < now() - interval '5 minutes')
      RETURNING run_started_at::text AS started`,
    [conn.id],
  );
  if (lease.rows.length === 0) {
    res.note = 'A sync is already running; this one was skipped.';
    return res;
  }
  // The cursor moves to when this run STARTED, so a change made on Ecotrak
  // while it runs is picked up next time rather than lost.
  const startedAt = lease.rows[0].started;

  let fetchedOk = false;
  try {
    const client = new EcotrakClient(configFromEnv(conn.credentials_ref));

    // An explicit sinceDays OVERRIDES the incremental cursor. Without this a
    // backfill is impossible once last_synced_at is set: the caller asks for 21
    // days and silently gets today only, which is how the first re-run after a
    // mapping fix missed the 19 records it was meant to repair.
    // 0079 · the incremental cursor always reaches back one extra day: the API
    // filters by Ecotrak's calendar day, which is not ours at midnight.
    const dayAgo = new Date(Date.now() - 86_400_000);
    const since =
      typeof opts.sinceDays === 'number'
        ? new Date(Date.now() - opts.sinceDays * 86_400_000)
        : conn.last_synced_at
          ? new Date(Math.min(new Date(conn.last_synced_at).getTime(), dayAgo.getTime()))
          : new Date(Date.now() - 21 * 86_400_000);

    const orders = await client.fetchUpdatedSince(since);
    fetchedOk = true;
    res.fetched = orders.length;

    await processOrders(client, conn, orders, res);
    await relinkTrashedDuplicates(client, conn, res);
    await backfillNotes(client, conn, res);
    await backfillFields(client, conn, res);
    await backfillDocuments(client, conn, res);
    await recheckReportWorkOrders(client);
    await readReportInvoices(client);
  } catch (e) {
    // Never the response body: an auth error can echo the request back.
    res.errors.push((e as Error).message);
  } finally {
    const parts = [
      fetchedOk ? `${res.fetched} read from Ecotrak` : 'Could not read from Ecotrak',
      res.created > 0 && `${res.created} new`,
      res.accepted > 0 && `${res.accepted} accepted on Ecotrak`,
      res.notesAdded > 0 && `${res.notesAdded} new comment${res.notesAdded === 1 ? '' : 's'}`,
      res.declined > 0 && `${res.declined} rejected on Ecotrak`,
      res.updated + res.skippedHumanMoved > 0 && `${res.updated + res.skippedHumanMoved} updated`,
      res.unchanged > 0 && `${res.unchanged} unchanged`,
      res.relinked > 0 && `${res.relinked} linked to the work order already in OBI with their Client WO #`,
      res.backfilled > 0 && `${res.backfilled} unassigned work order${res.backfilled === 1 ? '' : 's'} had empty fields filled`,
      res.notAccepted > 0 && `${res.notAccepted} not accepted on Ecotrak yet, left there`,
      res.beforeOn > 0 && `${res.beforeOn} accepted before the switch was turned on, not added`,
      res.newOff > 0 && `${res.newOff} new on Ecotrak, not added (New work orders is switched off)`,
      res.docsFiled > 0 && `Ecotrak sheet and files put on ${res.docsFiled} work order${res.docsFiled === 1 ? '' : 's'}`,
      res.unmappedStatus.length > 0 && `unknown Ecotrak status: ${res.unmappedStatus.join(', ')} (fields still updated; new work orders in it wait)`,
      res.errors.length > 0 && `${res.errors.length} error${res.errors.length === 1 ? '' : 's'}`,
    ].filter(Boolean);
    res.note = `${parts.join(' · ')}.`;
    const run = {
      at: new Date().toISOString(),
      trigger,
      ok: fetchedOk && res.errors.length === 0,
      fetched: res.fetched,
      created: res.created,
      updated: res.updated + res.skippedHumanMoved,
      unchanged: res.unchanged,
      note: res.note,
      errors: res.errors.slice(0, 20),
    };
    await query(
      `UPDATE cmms_connection
          SET run_started_at = NULL,
              last_run = $2::jsonb,
              last_synced_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE last_synced_at END
        WHERE id = $1`,
      [conn.id, JSON.stringify(run), fetchedOk, startedAt],
    );
  }
  return res;
}

/** Notes read per pass, at most: each is one GET, and a pass must finish
 *  well inside the function's time. */
const NOTES_PER_PASS = 40;
/** Work orders whose notes were never read, caught up a few per run. */
const NOTES_BACKFILL_PER_RUN = 15;

/**
 * Upsert a batch of Ecotrak work orders, then everything that waits for the
 * commits: the acceptance queue, client records, acceptances answered on
 * Ecotrak, and (0114) the notes of every work order that changed. Shared by
 * the poll and the webhook so both do exactly the same thing.
 */
async function processOrders(
  client: EcotrakClient,
  conn: ConnectionRow,
  orders: EcotrakWorkOrder[],
  res: IngestResult,
  force = false,
): Promise<void> {
  // Resolve status ids once — the pipeline is small and static.
  const statusRows = await query<{ id: string; name: string; status_group: string }>(
    `SELECT s.id, s.name, s.status_group FROM status s`,
  );
  const statusByName = new Map(statusRows.rows.map((s) => [s.name.toLowerCase(), s]));
  const actorId = await ecotrakSyncActorId();
  // 2026-12-01 · only work orders accepted after the switch last went on.
  const onSince = await integrationOnSince('ecotrak');
  // 0223 · what the sync brings in (Admin › Integrations › Ecotrak).
  const on = await ecotrakFieldSwitchesNow();

  // 0256 · the client dashboards keep their own copy, waiting and cancelled
  // work orders included. Never throws.
  await captureReportWorkOrders(orders);

  // Rule 7.1.1 (0036): every work order this run CREATES goes to the
  // manager's Pending Acceptance queue. Raised after each commit (the queue
  // row must never fail the sync), signed by the sync's own service
  // principal so the trail says which system put it there.
  const createdIds: string[] = [];
  const settle: Settle = { accepted: [], rejected: [], touched: [], nte: [], created: [] };
  for (const wo of orders) {
    try {
      await withTransaction(async (tx) => {
        await upsertOne(tx, client, conn, wo, statusByName, res, createdIds, actorId, settle, onSince, on, force);
      });
    } catch (e) {
      res.errors.push(`WO ${wo.id}: ${(e as Error).message}`);
    }
  }
  if (createdIds.length > 0) {
    try {
      await raiseAcceptanceTasks(createdIds, actorId, 'ecotrak');
    } catch (e) {
      res.errors.push(`acceptance queue: ${(e as Error).message}`);
    }
  }
  // #11 (Wave D): a client Ecotrak names for the first time gets its client
  // record, after the commits (our database only — nothing goes to Ecotrak).
  if (res.created > 0 || res.updated > 0) await adoptClientsFromRecords();
  // accepted (or rejected) on Ecotrak = answered here too.
  for (const id of settle.accepted) {
    if (await settleAcceptanceFromClient(id, 'accepted', 'Ecotrak', actorId)) res.accepted++;
  }
  for (const id of settle.rejected) {
    if (await settleAcceptanceFromClient(id, 'rejected', 'Ecotrak', actorId)) res.declined++;
  }
  // 0119 · an NTE Ecotrak changed is a field change like any other: the
  // rules see it (and the cost-over-NTE task is reconciled). Never throws.
  if (settle.nte.length > 0) {
    // Dynamic: the automations engine imports half the services.
    const { dispatchAutomations } = await import('../../../services/automations.js');
    for (const n of settle.nte) {
      await dispatchAutomations({ taskId: n.taskId, kind: 'changed', changes: [n.change] });
    }
  }
  // 2026-12-01 · the Ecotrak sheet (details + photos) and the client's files
  // on Drive, as the old automation attached them to the ClickUp task. Past
  // the cap, the backfill files them on a later run.
  for (const c of settle.created.slice(0, DOCS_PER_PASS)) {
    try {
      const r = await fileEcotrakDocuments(client, c.taskId, `ECO-${String(c.wo.id)}`, c.wo, actorId);
      if (r.outcome === 'filed') res.docsFiled++;
    } catch (e) {
      res.errors.push(`files for WO ${String(c.wo.id)}: ${(e as Error).message}`);
    }
  }
  // 0114 · the comments on what changed, client-visible in Messages.
  for (const t of settle.touched.slice(0, NOTES_PER_PASS)) {
    try {
      const n = await syncEcotrakNotes(client, conn.id, t.taskId, t.externalId);
      res.notesAdded += n.added;
      res.notesUpdated += n.updated;
    } catch (e) {
      res.errors.push(`notes for WO ${t.externalId}: ${(e as Error).message}`);
    }
  }
  // Past the cap: marked unread, so the backfill below reads them next.
  const later = settle.touched.slice(NOTES_PER_PASS).map((t) => t.externalId);
  if (later.length > 0) {
    await query(
      `UPDATE cmms_wo_link SET notes_synced_at = NULL WHERE connection_id = $1 AND external_id = ANY($2::text[])`,
      [conn.id, later],
    );
  }
  await readReportHistories(client);
}

/** 0114 · work orders linked before notes were read: a few per run, newest
 *  first, so their existing comments arrive without a burst of calls. */
async function backfillNotes(client: EcotrakClient, conn: ConnectionRow, res: IngestResult): Promise<void> {
  if (!(await ecotrakFieldSwitchesNow()).comments) return; // 0223 · Comments switched off
  const r = await query<{ task_id: string; external_id: string }>(
    `SELECT l.task_id::text AS task_id, l.external_id
       FROM cmms_wo_link l JOIN task t ON t.id = l.task_id
      WHERE l.connection_id = $1 AND l.notes_synced_at IS NULL AND t.deleted_at IS NULL
      ORDER BY l.created_at DESC
      LIMIT $2`,
    [conn.id, NOTES_BACKFILL_PER_RUN],
  );
  for (const row of r.rows) {
    try {
      const n = await syncEcotrakNotes(client, conn.id, row.task_id, row.external_id);
      res.notesAdded += n.added;
      res.notesUpdated += n.updated;
    } catch (e) {
      res.errors.push(`notes for WO ${row.external_id}: ${(e as Error).message}`);
    }
  }
}

/** Work orders whose Ecotrak files are filed per pass / caught up per run:
 *  each is a handful of GETs and uploads. */
const DOCS_PER_PASS = 10;
const DOCS_BACKFILL_PER_RUN = 4;

/**
 * 2026-12-01 · open Ecotrak work orders the sync has filed nothing on yet get
 * their sheet and files, a few per run. Picked at random among those left, so
 * one that keeps failing (storage off, gone from Ecotrak) never holds up the
 * rest.
 */
async function backfillDocuments(client: EcotrakClient, conn: ConnectionRow, res: IngestResult): Promise<void> {
  const sw = await ecotrakFieldSwitchesNow();
  if (!sw.sheet && !sw.files) return; // 0223 · both switched off
  const actorId = await ecotrakSyncActorId();
  const r = await query<{ task_id: string; external_id: string; wo_number: string }>(
    `SELECT l.task_id::text AS task_id, l.external_id, t.wo_number
       FROM cmms_wo_link l JOIN task t ON t.id = l.task_id
      WHERE l.connection_id = $1 AND t.deleted_at IS NULL
        AND t.status_group IN ('open', 'active', 'pending')
        AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.task_id = t.id AND a.uploaded_by = $2)
      ORDER BY random()
      LIMIT $3`,
    [conn.id, actorId, DOCS_BACKFILL_PER_RUN],
  );
  for (const row of r.rows) {
    try {
      const wo = await client.fetchWorkOrder(row.external_id);
      if (!wo) continue;
      const out = await fileEcotrakDocuments(client, row.task_id, row.wo_number, wo, actorId);
      if (out.outcome === 'no_storage') return;
      if (out.outcome === 'filed') res.docsFiled++;
    } catch (e) {
      res.errors.push(`files for WO ${row.external_id}: ${(e as Error).message}`);
    }
  }
}

/** Unassigned work orders caught up per run: each is one GET. */
const FIELDS_BACKFILL_PER_RUN = 20;

/**
 * 2026-12-01 (Elise) · the Ecotrak work orders already in OBI and not yet
 * assigned to a dispatcher get the fields the sync did not use to fill
 * (Trade, Comp, Due Date, the account team, the Store name, the description):
 * each is read again from Ecotrak and run through the ordinary refresh, which
 * fills only what is empty. An empty Comp is the mark of one not done yet —
 * the refresh always fills it — so the pass ends by itself; so is an empty
 * Trade field beside a trade column (a Comp typed by hand hid those).
 */
async function backfillFields(client: EcotrakClient, conn: ConnectionRow, res: IngestResult): Promise<void> {
  // 0223 · with Comp and Trade both switched off the pass has nothing to fill;
  // with one off, its own test is left out (it would pick the same work
  // orders again on every run).
  const on = await ecotrakFieldSwitchesNow();
  if (!on.comp && !on.trade) return;
  const compTest = on.comp ? `btrim(COALESCE(t.fields->>'21. Comp', '')) = ''` : 'false';
  const tradeTest = on.trade ? 'true' : 'false';
  const r = await query<{ task_id: string; external_id: string }>(
    `SELECT l.task_id::text AS task_id, l.external_id
       FROM cmms_wo_link l JOIN task t ON t.id = l.task_id
      WHERE l.connection_id = $1 AND t.deleted_at IS NULL
        AND t.status_group IN ('open', 'active', 'pending')
        AND btrim(COALESCE(t.fields->>'Assignee', '')) = ''
        AND (${compTest}
             -- a Comp set by hand before the fill existed, the Trade still
             -- missing: asked again at most every 30 minutes, since a trade
             -- the Trade list refuses can never be filled
             OR (${tradeTest} AND btrim(COALESCE(t.fields->>'Trade', '')) = '' AND btrim(COALESCE(t.trade, '')) <> ''
                 AND (l.last_seen_at IS NULL OR l.last_seen_at < now() - interval '30 minutes')))
      ORDER BY l.last_seen_at ASC NULLS FIRST
      LIMIT $2`,
    [conn.id, FIELDS_BACKFILL_PER_RUN],
  );
  if (r.rows.length === 0) return;
  const orders: EcotrakWorkOrder[] = [];
  for (const row of r.rows) {
    try {
      // A work order Ecotrak no longer shows us (taken back, given to
      // another provider) is filled from its last payload on file.
      const wo = (await client.fetchWorkOrder(row.external_id)) ?? (await lastPayload(conn.id, row.external_id));
      if (wo) orders.push(wo);
      else if (on.comp) await fillCompOnly(row.task_id);
    } catch (e) {
      res.errors.push(`fields for WO ${row.external_id}: ${(e as Error).message}`);
    }
  }
  const before = res.updated + res.skippedHumanMoved;
  await processOrders(client, conn, orders, res, true);
  res.backfilled += res.updated + res.skippedHumanMoved - before;
}

// ── 2026-12-14 (Elise) · match by Client WO # ───────────────────────────────
// A work order the CSV import (or a person) filed before Ecotrak's sync saw
// it holds Ecotrak's number as its Client WO #. The sync used to know a work
// order only by its own link, so it created a second one (ECO-<id>); that
// duplicate went to the Trash and kept the link, and every later change on
// Ecotrak (the NTE of 8094703) landed in the Trash.

/** Live work orders with no Ecotrak link whose Client WO #, WO # or Ecotrak ID
    is this Ecotrak id (case and spaces ignored). At most two: two = ambiguous. */
async function liveMatchesFor(q: Queryable, externalId: string): Promise<string[]> {
  const r = await q.query<{ id: string }>(
    `SELECT t.id FROM task t
      WHERE t.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM cmms_wo_link l WHERE l.task_id = t.id)
        AND (lower(btrim(t.ext_name)) = lower(btrim($1))
             OR lower(btrim(t.wo_number)) = lower(btrim($1))
             OR btrim(t.fields->>'Ecotrak ID') = btrim($1))
      ORDER BY t.created_at
      LIMIT 2`,
    [externalId],
  );
  return r.rows.map((x) => x.id);
}

/** Link (or move the link) to the one live work order with this Client WO #.
    'linked' = done; 'several' = more than one answers (nothing done);
    null = none. Logged `ecotrak_linked` on the work order. */
async function linkToLiveWorkOrder(
  tx: Queryable,
  conn: ConnectionRow,
  externalId: string,
  trashedTaskId: string | null,
  actorId: string,
): Promise<'linked' | 'several' | null> {
  const hits = await liveMatchesFor(tx, externalId);
  if (hits.length === 0) return null;
  if (hits.length > 1) return 'several';
  const taskId = hits[0];
  if (trashedTaskId) {
    // last_payload_hash cleared: the next read refreshes the live work order.
    await tx.query(
      `UPDATE cmms_wo_link SET task_id = $3, last_payload_hash = NULL, last_seen_external_status = NULL
        WHERE connection_id = $1 AND external_id = $2`,
      [conn.id, externalId, taskId],
    );
  } else {
    await tx.query(
      `INSERT INTO cmms_wo_link (connection_id, external_id, task_id, last_seen_at) VALUES ($1, $2, $3, now())`,
      [conn.id, externalId, taskId],
    );
  }
  await tx.query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, 'ecotrak_linked', NULL, NULL, $3::jsonb)`,
    [actorId, taskId, JSON.stringify({ ecotrak_id: externalId, matched_by: 'client_wo_number', moved_from: trashedTaskId })],
  );
  return 'linked';
}

/** Links stuck on a trashed duplicate, moved a few per run. */
const RELINK_PER_RUN = 25;

/** 2026-12-14 · every run: a link whose work order is in the Trash while ONE
    live work order holds its Client WO # is read again; the refresh moves the
    link (`linkToLiveWorkOrder`) and takes Ecotrak's values, the NTE included. */
async function relinkTrashedDuplicates(client: EcotrakClient, conn: ConnectionRow, res: IngestResult): Promise<void> {
  const r = await query<{ external_id: string }>(
    `SELECT l.external_id
       FROM cmms_wo_link l JOIN task dead ON dead.id = l.task_id AND dead.deleted_at IS NOT NULL
      WHERE l.connection_id = $1
        AND (SELECT count(*) FROM task t
              WHERE t.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM cmms_wo_link l2 WHERE l2.task_id = t.id)
                AND (lower(btrim(t.ext_name)) = lower(btrim(l.external_id))
                     OR lower(btrim(t.wo_number)) = lower(btrim(l.external_id))
                     OR btrim(t.fields->>'Ecotrak ID') = btrim(l.external_id))) = 1
      ORDER BY l.last_seen_at DESC NULLS LAST
      LIMIT $2`,
    [conn.id, RELINK_PER_RUN],
  );
  if (r.rows.length === 0) return;
  const orders: EcotrakWorkOrder[] = [];
  for (const row of r.rows) {
    try {
      const wo = (await client.fetchWorkOrder(row.external_id)) ?? (await lastPayload(conn.id, row.external_id));
      if (wo) orders.push(wo);
    } catch (e) {
      res.errors.push(`relink WO ${row.external_id}: ${(e as Error).message}`);
    }
  }
  await processOrders(client, conn, orders, res, true);
}

/** The newest payload we processed for a work order, as Ecotrak sent it. */
async function lastPayload(connectionId: string, externalId: string): Promise<EcotrakWorkOrder | null> {
  const r = await query<{ payload: EcotrakWorkOrder }>(
    `SELECT payload FROM cmms_event_raw
      WHERE connection_id = $1 AND external_id = $2 AND processed_at IS NOT NULL
      ORDER BY received_at DESC LIMIT 1`,
    [connectionId, externalId],
  );
  const wo = r.rows[0]?.payload;
  return wo && wo.id != null ? wo : null;
}

/** A work order Ecotrak no longer answers for: the Comp alone, so the
 *  backfill does not ask for it again on every run. */
async function fillCompOnly(taskId: string): Promise<void> {
  const actorId = await ecotrakSyncActorId();
  await withTransaction(async (tx) => {
    const cur = await tx.query<{ comp: string | null }>(
      `SELECT fields->>'21. Comp' AS comp FROM task WHERE id = $1 FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!cur.rows[0] || !bagBlank(cur.rows[0].comp)) return;
    await tx.query(
      `UPDATE task SET fields = COALESCE(fields, '{}'::jsonb) || jsonb_build_object('21. Comp', $2::text),
              billing_entity = COALESCE(NULLIF(btrim(billing_entity), ''), $2::text)
        WHERE id = $1`,
      [taskId, ECOTRAK_COMP],
    );
    await logTaskChanges(tx, actorId, taskId, [{ field: 'fields.21. Comp', before: null, after: ECOTRAK_COMP }], 'ecotrak');
  });
}

/** The fill-when-empty values, each checked the way the field editor checks
 *  it: one that does not fit (a trade the list lacks) is left out. */
async function checkedFill(fill: Record<string, unknown>): Promise<Record<string, unknown>> {
  // Dynamic: the field service imports the automations engine.
  const { validateBagValues } = await import('../../../services/woFieldValues.js');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fill)) {
    try {
      Object.assign(out, await validateBagValues({ [k]: v }));
    } catch {
      // left out; a person fills it
    }
  }
  return out;
}

/** AM, TL, ATL (and whatever else the client's account team gives) for the
 *  bag's Client + Comp, into the seats that are empty. Never throws. */
async function fillTeam(bag: Record<string, unknown>): Promise<void> {
  try {
    const { fillFromClientTeam } = await import('../../../services/clientTeams.js');
    await fillFromClientTeam(bag);
  } catch {
    // the team is a convenience: the work order comes in without it
  }
}

/**
 * 0114 · the webhook's path: read the named work orders back from Ecotrak
 * (never trusting the delivery's own copy) and run them through the same
 * pass as the poll. Answers which ids Ecotrak knew. Read only against Ecotrak.
 */
export async function refreshEcotrakWorkOrders(externalIds: string[]): Promise<{ found: string[]; result: IngestResult }> {
  await integrationOnNow('ecotrak');
  requireIntegration('ecotrak');
  const res = emptyResult();
  const conn = await getEcotrakConnection();
  if (!conn) {
    res.errors.push('no active ecotrak connection');
    return { found: [], result: res };
  }
  const client = new EcotrakClient(configFromEnv(conn.credentials_ref));
  const orders: EcotrakWorkOrder[] = [];
  for (const id of externalIds) {
    const wo = await client.fetchWorkOrder(id);
    if (wo) {
      orders.push(wo);
      break; // the first id Ecotrak knows is the one the delivery meant
    }
  }
  res.fetched = orders.length;
  await processOrders(client, conn, orders, res);
  // A comment does not always move the work order's own payload: read its
  // notes even when the work order itself came back unchanged.
  if (orders.length > 0 && res.created + res.updated + res.skippedHumanMoved === 0) {
    const ext = String(orders[0].id);
    const link = await query<{ task_id: string }>(
      `SELECT task_id::text AS task_id FROM cmms_wo_link WHERE connection_id = $1 AND external_id = $2`,
      [conn.id, ext],
    );
    if (link.rows[0]) {
      const n = await syncEcotrakNotes(client, conn.id, link.rows[0].task_id, ext);
      res.notesAdded += n.added;
      res.notesUpdated += n.updated;
    }
  }
  return { found: orders.map((o) => String(o.id)), result: res };
}

function emptyResult(): IngestResult {
  return {
    fetched: 0, created: 0, updated: 0, skippedHumanMoved: 0, unchanged: 0, notAccepted: 0, beforeOn: 0, newOff: 0, backfilled: 0, docsFiled: 0, accepted: 0, declined: 0,
    notesAdded: 0, notesUpdated: 0, relinked: 0,
    unmappedStatus: [], unmappedTrade: [], errors: [], note: '',
  };
}

/** What the payload looked like last time, to leave an unchanged one alone. */
function fingerprint(wo: EcotrakWorkOrder): string {
  return createHash('sha256').update(JSON.stringify(wo)).digest('hex');
}

/** The task as it stands, for the audit rows a refresh writes. */
interface TaskNow {
  title: string | null;
  description: string | null;
  status_id: string | null;
  status_name: string | null;
  client: string | null;
  trade: string | null;
  city: string | null;
  state: string | null;
  nte: string | null;
  date_received: string | null;
  priority: string | null;
  site_id: string | null;
  asset_id: string | null;
  fields: Record<string, unknown> | null;
}

/** Same value? Numbers compare as numbers ('250.00' is 250), the rest as text. */
function same(a: unknown, b: unknown, numeric = false): boolean {
  if (numeric) return num(a) === num(b);
  return String(a ?? '') === String(b ?? '');
}

/** How long the history of a new work order may take before OBI goes on without it. */
const HISTORY_WAIT_MS = 10_000;

/**
 * 2026-12-23 (Elise) · when the client assigned a new work order to us and when
 * we accepted it, off Ecotrak's own history (the Green Thumb dashboard's rule,
 * shared `reportMoments`). Null when the history cannot be read: the work order
 * still comes in, on what the sync saw itself.
 */
async function newWorkOrderMoments(client: EcotrakClient, wo: EcotrakWorkOrder): Promise<{ assigned: Date | null; accepted: Date | null } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const history = await Promise.race([
      client.fetchHistory(String(wo.id)),
      new Promise<null>((done) => { timer = setTimeout(() => done(null), HISTORY_WAIT_MS); }),
    ]);
    if (!history?.length) return null;
    const m = reportMoments(history, ecotrakInstant(wo.date_created)?.toISOString() ?? null);
    return { assigned: ecotrakInstant(m.assigned_at), accepted: ecotrakInstant(m.accepted_at) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function upsertOne(
  tx: Queryable,
  ecotrak: EcotrakClient,
  conn: ConnectionRow,
  wo: EcotrakWorkOrder,
  statusByName: Map<string, { id: string; name: string; status_group: string }>,
  res: IngestResult,
  createdIds: string[],
  actorId: string,
  settle: Settle,
  onSince: Date | null,
  on: EcotrakFieldSwitches,
  force = false,
): Promise<void> {
  const externalId = String(wo.id);
  const hash = fingerprint(wo);

  const existing = await tx.query<{
    task_id: string;
    last_seen_external_status: string | null;
    last_payload_hash: string | null;
    ecotrak_nte: string | null;
    ecotrak_nte_seen_at: string | null;
    our_nte: unknown;
  }>(
    `SELECT l.task_id, l.last_seen_external_status, l.last_payload_hash,
            l.ecotrak_nte::text AS ecotrak_nte, l.ecotrak_nte_seen_at::text AS ecotrak_nte_seen_at,
            COALESCE(t.fields->$3::text, to_jsonb(t.nte)) AS our_nte
       FROM cmms_wo_link l
       LEFT JOIN task t ON t.id = l.task_id
      WHERE l.connection_id = $1 AND l.external_id = $2`,
    [conn.id, externalId, K_NTE],
  );
  // 2026-12-14 (Elise) · matched by the Client WO #: a work order already in
  // OBI with this number is linked instead of a duplicate being created, and
  // a link left on a trashed duplicate moves to it. Two live matches = nothing
  // created (it is reported), so no third copy appears.
  const linkedTo = existing.rows[0]?.task_id ?? null;
  const trashed = linkedTo
    ? (await tx.query<{ gone: boolean }>(`SELECT deleted_at IS NOT NULL AS gone FROM task WHERE id = $1`, [linkedTo])).rows[0]?.gone === true
    : false;
  if (!linkedTo || trashed) {
    const linked = await linkToLiveWorkOrder(tx, conn, externalId, trashed ? linkedTo : null, actorId);
    if (linked === 'several' && !linkedTo) {
      res.errors.push(`WO ${externalId}: several work orders in OBI have Client WO # ${externalId}; none created`);
      return;
    }
    if (linked === 'linked') {
      res.relinked++;
      const again = await tx.query<(typeof existing.rows)[number]>(
        `SELECT l.task_id, l.last_seen_external_status, l.last_payload_hash,
                l.ecotrak_nte::text AS ecotrak_nte, l.ecotrak_nte_seen_at::text AS ecotrak_nte_seen_at,
                COALESCE(t.fields->$3::text, to_jsonb(t.nte)) AS our_nte
           FROM cmms_wo_link l
           LEFT JOIN task t ON t.id = l.task_id
          WHERE l.connection_id = $1 AND l.external_id = $2`,
        [conn.id, externalId, K_NTE],
      );
      existing.rows.splice(0, existing.rows.length, ...again.rows);
    }
  }

  // 0079 · the poll runs every minute and re-reads today and yesterday:
  // a work order nobody touched on Ecotrak since the last look is left alone
  // (no raw row, no write, no audit row).
  // 2026-11-16 · …unless our NTE no longer matches Ecotrak's: the NTE is the
  // sync's alone, so the next look puts Ecotrak's figure back.
  const prior = existing.rows[0];
  const nteAligned = !on.nte || !prior || prior.ecotrak_nte === null || same(prior.our_nte, prior.ecotrak_nte, true);
  if (prior?.last_payload_hash === hash && nteAligned && !force) {
    res.unchanged++;
    return;
  }

  // 2026-12-01 · the trigger is the acceptance on Ecotrak: a work order we
  // have never filed and that is not accepted there yet leaves no trace here
  // (no site, no task). The read that follows the acceptance creates it.
  if (!prior && !ecotrakBringsIn(wo.status)) {
    // Remembered once per switch-on (one raw row, already closed): seeing it
    // waiting NOW is what later proves its acceptance came after the switch.
    if (onSince && ecotrakAcceptance(wo.status) === 'waiting') {
      await tx.query(
        `INSERT INTO cmms_event_raw
           (connection_id, external_id, source, payload, external_status, external_updated_at, map_version, processed_at)
         SELECT $1, $2, 'poll', $3::jsonb, $4, $5, $6, now()
          WHERE NOT EXISTS (
            SELECT 1 FROM cmms_event_raw
             WHERE connection_id = $1 AND external_id = $2 AND received_at >= $7::timestamptz)`,
        [conn.id, externalId, JSON.stringify(wo), wo.status ?? null, wo.date_updated ?? null, MAP_VERSION, onSince.toISOString()],
      );
    }
    res.notAccepted++;
    return;
  }
  // 0223 · New work orders switched off on the Ecotrak panel: nothing is
  // created (no raw row, no site, no task); work orders already linked still
  // refresh. Switched back on, the next read of one accepted after the
  // integration went on creates it.
  if (!prior && !on.new_work_orders) {
    res.newOff++;
    return;
  }
  // …and only an acceptance made after the switch last went on.
  // 2026-12-08 (Elise) · the FIRST time we saw it waiting for us is when it was
  // assigned to us: Ecotrak's own "updated" time on that sighting (else when we
  // read it) is the work order's Date-Time Received, not when it was raised.
  let assignedAt: Date | null = null;
  if (!prior) {
    const seen = onSince
      ? await tx.query<{ updated: string | null; received_at: Date }>(
          `SELECT payload->>'date_updated' AS updated, received_at FROM cmms_event_raw
            WHERE connection_id = $1 AND external_id = $2 AND received_at >= $3::timestamptz
              AND upper(external_status) = ANY($4::text[])
            ORDER BY received_at, id
            LIMIT 1`,
          [conn.id, externalId, onSince.toISOString(), [...WAITING_ON_ECOTRAK]],
        )
      : { rows: [] };
    const first = seen.rows[0];
    if (first) assignedAt = ecotrakInstant(first.updated) ?? first.received_at;
    if (!ecotrakAcceptedSinceOn(wo, onSince, seen.rows.length > 0)) {
      res.beforeOn++;
      return;
    }
  }

  // 1. Land the raw payload FIRST, verbatim and immutable (a forced re-read
  //    of a payload already landed adds no second copy).
  //    2026-12-01 · nor does a payload already landed in the last day: a work
  //    order parked on a status the map does not know is read every minute,
  //    and used to leave a copy of itself each time (770 rows for one).
  if (prior?.last_payload_hash !== hash) {
    await tx.query(
      `INSERT INTO cmms_event_raw
         (connection_id, external_id, source, payload, external_status, external_updated_at, map_version)
       SELECT $1, $2, 'poll', $3::jsonb, $4, $5, $6
        WHERE NOT EXISTS (
          SELECT 1 FROM cmms_event_raw
           WHERE connection_id = $1 AND external_id = $2
             AND received_at > now() - interval '1 day' AND payload = $3::jsonb)`,
      [conn.id, externalId, JSON.stringify(wo), wo.status ?? null, wo.date_updated ?? null, MAP_VERSION],
    );
  }

  // 2. Map. An unknown status is PARKED, never default-mapped.
  // 2026-12-14 (Elise) · parked = no status is taken from it, nothing more.
  // OBI's status does not follow Ecotrak's (2026-12-02), so a work order
  // already linked here is still refreshed: its NTE and every other mapped
  // field follow Ecotrak whatever status Ecotrak reports (8069599 sat in
  // PENDING_COMPLETION_REVIEW and its raised NTE never came over). Only a NEW
  // work order waits for a status we know.
  const rule = classifyInbound(wo.status);
  const internalName = INTERNAL_STATUS_BY_ECOTRAK[wo.status];
  const known = rule && internalName ? statusByName.get(internalName.toLowerCase()) : undefined;
  if (!rule || !internalName) {
    if (!res.unmappedStatus.includes(wo.status)) res.unmappedStatus.push(wo.status);
  } else if (!known) {
    res.errors.push(`internal status "${internalName}" not found for ${wo.status}`);
  }
  const startStatus = statusByName.get(ECOTRAK_START_STATUS_NAME.toLowerCase());
  const mapped = known ?? (prior ? startStatus : undefined);
  if (!mapped) return;
  // `statusKnown` false: the status below is a placeholder, never written.
  const statusKnown = known !== undefined;
  // 2026-12-02 (Elise) · OBI's status is never synced from Ecotrak: a new
  // work order starts Open like every other creator (the mapped status only
  // when there is no Open), and a refresh leaves the status as it stands.
  // Ecotrak's own status still lands in the `Ecotrak Status` key and still
  // settles an acceptance.
  // 0223 · the Status switch on the Ecotrak panel (off by default): on, a new
  // work order starts in the mapped status and a change of Ecotrak's status
  // moves ours (below).
  const status = on.status && statusKnown ? mapped : (startStatus ?? mapped);

  // 2026-12-23 (Elise) · a new work order: Received on = when the client
  // assigned it to us, Date Created = when we accepted it on Ecotrak, which is
  // when it comes into OBI. Both off Ecotrak's history; without it, the first
  // time we saw it waiting, and now.
  const moments = prior ? null : await newWorkOrderMoments(ecotrak, wo);
  if (moments?.assigned) assignedAt = moments.assigned;

  const tradeRule = resolveTrade(wo.trade);
  if (!tradeRule && wo.trade && !res.unmappedTrade.includes(wo.trade)) {
    res.unmappedTrade.push(wo.trade);
  }
  // 2026-12-01 (Elise) · a trade the map does not know is Handyman, as the old
  // automation had it (still listed in `unmappedTrade`, so the map can learn
  // it); a work order with NO trade on Ecotrak keeps the trade empty.
  const generalTrade = ecotrakGeneralTrade(wo.trade);

  // Site and asset are upserted BEFORE the task so both foreign keys are
  // available whether this is a create or a refresh. Both are keyed on Ecotrak's
  // stable ids, so re-running the poll cannot duplicate them.
  // 2026-12-01 · the client under OUR record's name (aliases included) — on
  // the site as well as the work order: a site holding Ecotrak's own name
  // ("Flynn Restaurant Group") made the client list adopt it as a second
  // client (0185 merged those back).
  const customer = ecotrakCustomerName(wo);
  const client = resolveEcotrakClient(customer, await clientRecordNames()) ?? customer;
  // 0223 · Site and asset records switched off: neither record is touched and
  // the work order keeps the site / asset it has (none on a new one).
  const siteId = on.site_asset ? await upsertSite(tx, wo, client) : null;
  const assetId = on.site_asset ? await upsertAsset(tx, wo, siteId) : null;

  const fields: Record<string, unknown> = {
    // Rule 2.6.1: the portal the work order came from (0033 field_def).
    'Client Portal Type': 'Ecotrak',
    'Ecotrak ID': externalId,
    'Ecotrak Status': wo.status,
    // 2026-12-01 · the location's NAME ("Wendy's Franklin 8752"), as the old
    // automation wrote it; the store number only when there is no name.
    'Store': ecotrakStore(wo),
    'Asset': wo.asset_type_name ?? null,
    'Category': wo.category_type ?? null,
    'Requested By': wo.requested_by ?? null,
    'PO': wo.purchase_order ?? null,
    'Subtrade': tradeRule?.sub ?? null,
  };
  // 0114 · the address, as the team writes it, and its parts (rule 11.1.1
  // asks for all four). Only what Ecotrak actually sends: a blank there never
  // empties what is on file here.
  const stateCode = stateAbbr(wo.location?.state) ?? (wo.location?.state?.trim() || null);
  const place: Record<string, unknown> = {
    '17. Address': ecotrakAddressLine(wo.location, stateCode),
    City: wo.location?.city?.trim() || null,
    State: stateCode,
    'Zip Code': normalizeZip(wo.location?.zip) ?? (wo.location?.zip?.trim() || null),
  };
  for (const [k, v] of Object.entries(place)) if (v) fields[k] = v;

  // 2026-12-01 · the client (resolved above) and the WO Description as
  // Problem / Type / Asset. Both are Ecotrak's own, like the keys above; a
  // blank there never empties ours.
  const woDescription = ecotrakDescription(wo);
  if (client) fields['Client'] = client;
  if (woDescription) fields['35. WO Description'] = woDescription;
  // 0223 · a field whose switch is off is left as it stands.
  const fieldsOn = ecotrakSwitchedBag(fields, on);
  for (const k of Object.keys(fields)) if (!(k in fieldsOn)) delete fields[k];
  // …and what is filled only while EMPTY: Trade, Comp, Received on, Due Date.
  // A refresh fills an EMPTY Received on the same way: the first time we saw it waiting.
  if (!assignedAt && prior) {
    const first = await tx.query<{ updated: string | null; received_at: Date }>(
      `SELECT payload->>'date_updated' AS updated, received_at FROM cmms_event_raw
        WHERE connection_id = $1 AND external_id = $2 AND upper(external_status) = ANY($3::text[])
        ORDER BY received_at, id LIMIT 1`,
      [conn.id, externalId, [...WAITING_ON_ECOTRAK]],
    );
    const row = first.rows[0];
    if (row) assignedAt = ecotrakInstant(row.updated) ?? row.received_at;
  }
  const fill = ecotrakSwitchedBag(await checkedFill(ecotrakFillWhenEmpty(wo, generalTrade, assignedAt)), on);
  const receivedDay =
    (typeof fill['Date-Time Received'] === 'string' ? fill['Date-Time Received'].slice(0, 10) : null) ??
    ecotrakWallTime(wo.date_created)?.slice(0, 10) ??
    (wo.date_created ? wo.date_created.slice(0, 10) : null);

  // 0119 · Ecotrak's NTE (the raised one when there is one). It goes into the
  // Client NTE FIELD, which `task.nte` mirrors — never the column alone.
  const ecoNte = num(wo.raised_not_to_exceed ?? wo.not_to_exceed);
  // 0223 · the NTE switch: off = Ecotrak's figure is remembered on the link,
  // never written on the work order.
  const writeNte = on.nte && ecoNte !== null;

  // The promoted columns, each following its field's switch (null when off:
  // on a create the column stays empty, on a refresh it keeps its value).
  const common = [
    on.title ? titleOf(wo) : null,
    on.description ? (woDescription ?? wo.description ?? null) : null,
    status.id,
    status.status_group,
    on.client ? client : null,
    on.trade ? generalTrade : null,
    on.address ? (wo.location?.city?.trim() || null) : null,
    on.address ? stateCode : null,
    writeNte ? ecoNte : null,
    on.received ? receivedDay : null,
    JSON.stringify(fields),
    on.priority ? mapPriority(wo.priority_type) : null,
  ];

  if (existing.rows.length === 0) {
    // 3a. Create. wo_number is namespaced so an Ecotrak import can never
    //     collide with a ClickUp-seeded WO-#####.
    // 0119 · the new work order's Client NTE field holds Ecotrak's NTE too.
    // 2026-12-01 · with Trade, Comp, the dates and the client's account team.
    // 2026-12-23 · Date Created = our acceptance; a refresh never writes it.
    let newBag: Record<string, unknown> = { ...fields, ...fill, [K_DATE_CREATED]: wallStamp(moments?.accepted ?? new Date()) };
    if (writeNte) newBag[K_NTE] = ecoNte;
    if (on.team) await fillTeam(newBag);
    newBag = ecotrakSwitchedBag(newBag, on);
    common[10] = JSON.stringify(newBag);
    const created = await tx.query<{ id: string }>(
      `INSERT INTO task
         (wo_number, ext_name, title, description, status_id, status_group,
          client, trade, city, state, nte, date_received, fields, priority,
          site_id, asset_id, billing_entity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17)
       RETURNING id`,
      [`ECO-${externalId}`, externalId, common[0] ?? titleOf(wo), ...common.slice(1), siteId, assetId, typeof newBag['21. Comp'] === 'string' ? newBag['21. Comp'] : null],
    );
    const taskId = created.rows[0].id;

    let sp: { fullPath: string } | null = null;
    try {
      sp = planFolder(wo, new Date().getUTCFullYear());
    } catch {
      // No customer name — the folder cannot be resolved. Not fatal to ingest.
    }

    await tx.query(
      `INSERT INTO cmms_wo_link
         (connection_id, external_id, task_id, last_seen_external_status, last_seen_at, sharepoint_path, last_payload_hash,
          ecotrak_nte, ecotrak_nte_seen_at)
       VALUES ($1, $2, $3, $4, now(), $5, $6, $7::numeric, now())`,
      [conn.id, externalId, taskId, wo.status, sp?.fullPath ?? null, hash, ecoNte],
    );
    // 0079 · the creation row every other path writes (source ecotrak).
    await tx.query(
      `INSERT INTO activity_log
         (actor_principal_id, entity_type, entity_id, action, field, before, after)
       VALUES ($1, 'task', $2, 'created', NULL, NULL, $3::jsonb)`,
      [actorId, taskId, JSON.stringify({ wo_number: `ECO-${externalId}`, source: 'ecotrak', ecotrak_id: externalId, ecotrak_status: wo.status })],
    );
    await markProcessed(tx, conn.id, externalId);
    res.created++;
    // 2026-12-01 · a work order is created only once accepted on Ecotrak, so
    // none is raised for acceptance here any more; `createdIds` stays for a
    // status that is neither (never the case with the lists above).
    if (ecotrakAcceptance(wo.status) === 'waiting') createdIds.push(taskId);
    settle.touched.push({ taskId, externalId });
    settle.created.push({ taskId, wo });
    return;
  }

  // 3b. Refresh an existing record.
  const link = existing.rows[0];
  const taskId = link.task_id;

  const nowRow = await tx.query<TaskNow>(
    `SELECT t.title, t.description, t.status_id::text AS status_id, s.name AS status_name,
            t.client, t.trade, t.city, t.state, t.nte::text AS nte, t.date_received::text AS date_received,
            t.priority, t.site_id::text AS site_id, t.asset_id::text AS asset_id, t.fields
       FROM task t LEFT JOIN status s ON s.id = t.status_id
      WHERE t.id = $1
      FOR UPDATE OF t`,
    [taskId],
  );
  const before = nowRow.rows[0];

  // 2026-12-01 · while nobody is assigned, the empty Trade, Comp, dates and
  // account-team seats are filled; once a dispatcher has it, only Ecotrak's
  // own keys follow. A Trade a person set is what the column mirrors.
  const bag0: Record<string, unknown> = before?.fields ?? {};
  const extra: Record<string, unknown> = {};
  if (bagBlank(bag0['Assignee'])) {
    for (const [k, v] of Object.entries(fill)) if (bagBlank(bag0[k])) extra[k] = v;
    const merged: Record<string, unknown> = { ...bag0, ...fields, ...extra };
    const asWas = { ...merged };
    if (on.team) await fillTeam(merged);
    for (const [k, v] of Object.entries(merged)) if (asWas[k] !== v) extra[k] = v;
  }
  const patch: Record<string, unknown> = ecotrakSwitchedBag({ ...fields, ...extra }, on);
  const patchJson = JSON.stringify(patch);
  const trade = !on.trade
    ? (before?.trade ?? null)
    : bagBlank(bag0['Trade']) ? ((extra['Trade'] as string | undefined) ?? common[5]) : String(bag0['Trade']);
  // 0223 · a column whose field is switched off keeps what it holds.
  const keep = <T,>(isOn: boolean, next: T, cur: T): T => (isOn ? next : cur);
  const colTitle = keep(on.title, common[0], before?.title ?? null);
  const colDesc = keep(on.description, common[1], before?.description ?? null);
  const colClient = keep(on.client, common[4], before?.client ?? null);
  // 2026-12-20 (Elise) · a blank on Ecotrak never empties the City / State
  // columns, as it never empties the fields: Ecotrak's single read and its
  // search list did not always both carry the state, so every other refresh
  // set it and cleared it again ("Ecotrak sync cleared it (was PA)").
  const colCity = keep(on.address, common[6] ?? before?.city ?? null, before?.city ?? null);
  const colState = keep(on.address, common[7] ?? before?.state ?? null, before?.state ?? null);
  const colReceived = keep(on.received, common[9], before?.date_received ?? null);
  const colPriority = keep(on.priority, common[11], before?.priority ?? null);
  const colSite = keep(on.site_asset, siteId, before?.site_id ?? null);
  const colAsset = keep(on.site_asset, assetId, before?.asset_id ?? null);
  // 0223 · the Status switch on: a change of Ecotrak's status since the last
  // look moves ours to the mapped status (the old shadow-mode rule: an
  // unchanged Ecotrak status never drags back a move made here).
  const moveStatus = on.status && statusKnown && link.last_seen_external_status !== wo.status && before?.status_id !== status.id;

  // Whether Ecotrak's own status moved since the last look: it settles an open
  // acceptance. OBI's status is never written from Ecotrak (2026-12-02).
  const externalUnchanged = link.last_seen_external_status === wo.status;

  // 0079 · the bag is MERGED: Ecotrak's keys over what is on file, so every
  // key a person set (Assignee, FM, Comp, …) survives a refresh. Before 0079
  // the refresh replaced the whole bag with Ecotrak's ten keys.
  const mergedFields = (p: string) =>
    `COALESCE(fields, '{}'::jsonb) || ${p}::jsonb`;
  // 0119 · neither UPDATE touches the NTE: it is written below, through the
  // field, whenever Ecotrak's figure differs from ours (2026-11-16).
  {
    await tx.query(
      `UPDATE task SET title=$2, description=$3, client=$4, trade=$5, city=$6,
              state=$7, date_received=$8,
              fields=${mergedFields('$9')},
              priority=$10, site_id=$11, asset_id=$12
         WHERE id=$1`,
      [taskId, colTitle, colDesc, colClient, trade, colCity,
       colState, colReceived, patchJson, colPriority, colSite, colAsset],
    );
    if (moveStatus) {
      await tx.query(
        `UPDATE task SET status_id = $2, status_group = $3 WHERE id = $1`,
        [taskId, status.id, status.status_group],
      );
    }
    res.updated++;
  }
  if (!externalUnchanged && on.acceptance) {
    // Ecotrak's status moved: if that answers the acceptance, the
    // Incoming item is closed after this transaction commits.
    const answer = ecotrakAcceptance(wo.status);
    if (answer === 'accepted') settle.accepted.push(taskId);
    else if (answer === 'declined') settle.rejected.push(taskId);
  }

  if (typeof extra['21. Comp'] === 'string') {
    await tx.query(
      `UPDATE task SET billing_entity = $2 WHERE id = $1 AND btrim(COALESCE(billing_entity, '')) = ''`,
      [taskId, extra['21. Comp']],
    );
  }

  // 0079 · every change Ecotrak made is an audit row, signed "Ecotrak sync"
  // and stamped via: 'ecotrak' (rule 1.2.1). It is also what tells the
  // ClickUp sync the work order moved.
  if (before) {
    const changes: TaskChange[] = [];
    const col = (field: string, b: unknown, a: unknown, numeric = false) => {
      if (!same(b, a, numeric)) changes.push({ field, before: b ?? null, after: a ?? null });
    };
    col('title', before.title, colTitle);
    if (moveStatus) {
      changes.push({
        field: 'status_id',
        before: { status_id: before.status_id, status_name: before.status_name },
        after: { status_id: status.id, status_name: status.name, ecotrak_status: wo.status },
      });
    }
    // description, client and (when filled) trade are logged as their FIELD
    // below — the column is the field's mirror.
    if (!('35. WO Description' in patch)) col('description', before.description, colDesc);
    if (!('Client' in patch)) col('client', before.client, colClient);
    if (!('Trade' in patch)) col('trade', before.trade, trade);
    col('city', before.city, colCity);
    col('state', before.state, colState);
    // 0220 · the day of Date-Time Received wins (the database keeps it): Ecotrak's
    // day is the column only while the field is empty, so only then is it a change.
    if (bagBlank({ ...(before.fields ?? {}), ...patch }['Date-Time Received'])) {
      col('date_received', before.date_received, colReceived);
    }
    col('priority', before.priority, colPriority);
    col('site_id', before.site_id, colSite);
    col('asset_id', before.asset_id, colAsset);
    const bagBefore = before.fields ?? {};
    for (const [k, v] of Object.entries(patch)) {
      col(`fields.${k}`, bagBefore[k], v);
    }

    // 2026-11-16 (Elise) · the NTE IS Ecotrak's: whenever Ecotrak sends one
    // and ours differs, Ecotrak's goes in. Nothing else writes the NTE of a
    // linked work order while this sync is on (services/nteSync.ts), so this
    // only corrects figures set here before that rule (0119's "last change
    // wins" and first-sighting record are gone). A blank on Ecotrak still
    // never empties ours.
    if (writeNte) {
      const ours = bagBefore[K_NTE] ?? before.nte ?? null;
      if (!same(ours, ecoNte, true)) {
        await tx.query(
          `UPDATE task SET fields = COALESCE(fields, '{}'::jsonb) || jsonb_build_object($2::text, $3::numeric),
                  nte = $3::numeric
            WHERE id = $1`,
          [taskId, K_NTE, ecoNte],
        );
        const change: TaskChange = { field: `fields.${K_NTE}`, before: ours, after: ecoNte };
        changes.push(change);
        settle.nte.push({ taskId, change });
      }
    }
    await logTaskChanges(tx, actorId, taskId, changes, 'ecotrak');
  }

  await tx.query(
    `UPDATE cmms_wo_link
        SET last_seen_external_status = $1, last_seen_at = now(), last_payload_hash = $4,
            ecotrak_nte = COALESCE($5::numeric, ecotrak_nte),
            ecotrak_nte_seen_at = COALESCE(ecotrak_nte_seen_at, now())
      WHERE connection_id = $2 AND external_id = $3`,
    [wo.status, conn.id, externalId, hash, ecoNte],
  );
  settle.touched.push({ taskId, externalId });

  await markProcessed(tx, conn.id, externalId);
}

/** Close out the raw rows for this work order. Both the create and the refresh
 *  path call it, so an unprocessed row always means a genuine failure. */
async function markProcessed(tx: Queryable, connectionId: string, externalId: string): Promise<void> {
  await tx.query(
    `UPDATE cmms_event_raw SET processed_at = now()
      WHERE connection_id = $1 AND external_id = $2 AND processed_at IS NULL`,
    [connectionId, externalId],
  );
}

/**
 * Upsert the site this work order happened at.
 *
 * Keyed on Ecotrak's `location.id`, which is stable — never on store number or
 * name, both of which are display strings that clients edit. Details refresh on
 * every sighting so a re-addressed store stays current.
 */
async function upsertSite(tx: Queryable, wo: EcotrakWorkOrder, client: string | null): Promise<string | null> {
  const loc = wo.location;
  const extId = loc?.id != null ? String(loc.id) : null;
  if (!extId) return null;

  const r = await tx.query<{ id: string }>(
    `INSERT INTO site (external_source, external_id, client, name, store_number,
                       address1, address2, city, state, zip)
     VALUES ('ecotrak', $1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (external_source, external_id) DO UPDATE
        SET client = EXCLUDED.client, name = EXCLUDED.name,
            store_number = EXCLUDED.store_number, address1 = EXCLUDED.address1,
            address2 = EXCLUDED.address2, city = EXCLUDED.city,
            state = EXCLUDED.state, zip = EXCLUDED.zip
     RETURNING id`,
    [
      extId,
      client,
      loc?.name ?? null,
      loc?.store_number ?? null,
      loc?.address1 ?? null,
      loc?.address2 ?? null,
      loc?.city ?? null,
      loc?.state ?? null,
      loc?.zip ?? null,
    ],
  );
  return r.rows[0]?.id ?? null;
}

/**
 * Upsert the asset the work order was raised against.
 *
 * `site_id` is set on first sight and NOT overwritten afterwards — the same
 * asset id appearing at a second location is a vendor data conflict, and
 * silently relocating equipment would destroy the service history that having
 * assets exists to build.
 */
async function upsertAsset(
  tx: Queryable,
  wo: EcotrakWorkOrder,
  siteId: string | null,
): Promise<string | null> {
  const a = wo.asset;
  const extId = a?.id != null ? String(a.id) : null;
  if (!extId) return null;

  const r = await tx.query<{ id: string }>(
    `INSERT INTO asset (external_source, external_id, site_id, name, asset_type,
                        model_number, description, alt_description)
     VALUES ('ecotrak', $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (external_source, external_id) DO UPDATE
        SET name = EXCLUDED.name, asset_type = EXCLUDED.asset_type,
            model_number = COALESCE(EXCLUDED.model_number, asset.model_number),
            description = COALESCE(EXCLUDED.description, asset.description),
            alt_description = COALESCE(EXCLUDED.alt_description, asset.alt_description),
            site_id = COALESCE(asset.site_id, EXCLUDED.site_id)
     RETURNING id`,
    [
      extId,
      siteId,
      (a?.name ?? '').trim() || 'Unnamed asset',
      wo.asset_type_name ?? null,
      (a?.model_number ?? '') || null,
      (a?.description ?? '') || null,
      (a?.alt_description ?? '') || null,
    ],
  );
  return r.rows[0]?.id ?? null;
}
