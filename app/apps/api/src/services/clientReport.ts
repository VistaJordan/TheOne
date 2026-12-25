// The client dashboards (migration 0256, /green-thumb): OBI's own copy of
// every Ecotrak work order of the client, who may read it, and the page's data.
//
// The page never contacts Ecotrak. The copy follows the Ecotrak sync: each
// work order a webhook or the poll brings (accepted or not) is kept here with
// its whole history, and every sync looks again at a few of the rows checked
// longest ago, so a missed webhook is caught. It is only ever GETs, behind the
// "Ecotrak → OBI" switch like the rest of the sync.

import { createHash } from 'node:crypto';
import {
  NOT_IN_OBI,
  clientReport,
  intakeTimeZone,
  normalizeState,
  reportStatusLabel,
  reportAcceptance,
  reportArrival,
  reportChecks,
  reportDay,
  reportForCustomer,
  reportClickUpBfi,
  reportClickUpKey,
  reportClickUpMod,
  reportClickUpMoney,
  reportDays,
  reportFinished,
  reportInvoiced,
  reportFirstFix,
  reportInvoiceRejects,
  reportFollowKind,
  reportInvoiceTimes,
  reportInvoicing,
  reportMoments,
  reportProposal,
  reportQuote,
  reportReopened,
  reportRepeats,
  reportRevisions,
  reportStage,
  reportSteps,
  reportStore,
  reportStoreNote,
  type ClientReportResponse,
  type ClientReportWoDetail,
  type EcotrakHistoryEntry,
  type ReportProposal,
} from '@theone/shared';
import { query } from '../db.js';
import { ApiError } from '../errors.js';
import type { EcotrakClient, EcotrakInvoice, EcotrakWorkOrder } from '../modules/integrations/ecotrak/client.js';
import { ecotrakInstant } from '../modules/integrations/ecotrak/ecotrakFields.js';
import type { AuthContext } from './auth.js';

// ── Who may open it ──────────────────────────────────────────────────────────

/**
 * Named people only. A super admin who is not named does not pass, and neither
 * does one viewing as a person who is: the person signed in AND the person
 * acted as must both be on the list.
 */
export async function reportsFor(auth: Pick<AuthContext, 'user' | 'actingAs'>): Promise<string[]> {
  const ids = [...new Set([auth.user.id, auth.actingAs.id])];
  const r = await query<{ report: string }>(
    `SELECT report FROM client_report_access WHERE principal_id = ANY($1::uuid[]) GROUP BY report HAVING count(*) = $2`,
    [ids, ids.length],
  );
  return r.rows.map((x) => x.report);
}

export async function assertReportAccess(auth: Pick<AuthContext, 'user' | 'actingAs'>, code: string): Promise<void> {
  if (!clientReport(code) || !(await reportsFor(auth)).includes(code)) {
    throw new ApiError('FORBIDDEN', 'This dashboard is not available to you');
  }
}

// ── Keeping the copy ─────────────────────────────────────────────────────────

/** jsonb hands a payload back with its keys in another order, so the
    fingerprint is taken with them sorted. */
const sorted = (_k: string, v: unknown): unknown =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;

/** Files one work order; `history` undefined = not read this time. */
export async function saveReportWorkOrder(report: string, wo: EcotrakWorkOrder, history?: EcotrakHistoryEntry[]): Promise<void> {
  const created = ecotrakInstant(wo.date_created)?.toISOString() ?? null;
  const m = reportMoments(history ?? [], created);
  const clean = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ') || null;
  const payload = JSON.stringify(wo, sorted);
  const quote = Number(wo.proposal?.total_amount) || null;
  await query(
    `INSERT INTO client_report_wo AS r
       (report, external_id, status, assigned_at, accepted_at, completed_at, place, city, state, zip, trade, priority, problem,
        payload, payload_hash, history, history_due, quote, proposal)
     VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16::jsonb, $16::jsonb IS NULL, $17, $18)
     ON CONFLICT (report, external_id) DO UPDATE SET
       status = EXCLUDED.status, place = EXCLUDED.place, city = EXCLUDED.city, state = EXCLUDED.state, zip = EXCLUDED.zip,
       trade = EXCLUDED.trade, priority = EXCLUDED.priority, problem = EXCLUDED.problem, payload = EXCLUDED.payload,
       assigned_at  = CASE WHEN EXCLUDED.history IS NULL THEN COALESCE(r.assigned_at, EXCLUDED.assigned_at) ELSE EXCLUDED.assigned_at END,
       accepted_at  = CASE WHEN EXCLUDED.history IS NULL THEN r.accepted_at  ELSE EXCLUDED.accepted_at  END,
       completed_at = CASE WHEN EXCLUDED.history IS NULL THEN r.completed_at ELSE EXCLUDED.completed_at END,
       quote        = COALESCE(EXCLUDED.quote, r.quote),
       proposal     = CASE WHEN EXCLUDED.history IS NULL THEN COALESCE(r.proposal, EXCLUDED.proposal) ELSE EXCLUDED.proposal END,
       history      = COALESCE(EXCLUDED.history, r.history),
       history_due  = EXCLUDED.history IS NULL AND (r.history_due OR r.payload_hash <> EXCLUDED.payload_hash),
       updated_at   = CASE WHEN r.payload_hash <> EXCLUDED.payload_hash OR EXCLUDED.history IS NOT NULL THEN now() ELSE r.updated_at END,
       payload_hash = EXCLUDED.payload_hash, checked_at = now(), gone_at = NULL`,
    [
      report, String(wo.id), String(wo.status ?? 'UNKNOWN'), m.assigned_at, m.accepted_at, m.completed_at,
      clean(wo.location?.name), clean(wo.location?.city), clean(wo.location?.state)?.toUpperCase() ?? null,
      clean(wo.location?.zip)?.slice(0, 5) ?? null, clean(wo.trade)?.replace(/^misc$/i, 'Miscellaneous') ?? null, clean(wo.priority_type), clean(wo.problem_type),
      payload, createHash('sha256').update(payload).digest('hex'), history ? JSON.stringify(history) : null,
      quote, reportProposal(history ?? [], wo.proposal),
    ],
  );
}

/** Histories read per pass; the rest stay due and are read by the next ones. */
const HISTORY_PER_PASS = 20;
const RECHECK_PER_RUN = 10;
const FINISHED = `status IN ('COMPLETED', 'CANCELLED', 'REJECTED')`;

const failed = (what: string, id: string, e: unknown) => console.error(`client report: ${what} ${id}: ${(e as Error).message}`);

/** One work order Ecotrak cannot answer for does not hold up the others; three
    in a row means Ecotrak itself is down, so the pass ends. */
async function eachRow<T extends { external_id: string }>(what: string, rows: T[], work: (row: T) => Promise<unknown>): Promise<void> {
  let bad = 0;
  for (const row of rows) {
    try {
      await work(row);
      bad = 0;
    } catch (e) {
      failed(what, row.external_id, e);
      if (++bad === 3) return;
    }
  }
}

/** Keeps whatever the sync just read. Nothing here throws: the dashboard must
    not be able to stop the sync. */
export async function captureReportWorkOrders(orders: EcotrakWorkOrder[]): Promise<void> {
  for (const wo of orders) {
    const report = reportForCustomer(wo.customer?.customer_id);
    if (!report) continue;
    try {
      await saveReportWorkOrder(report.code, wo);
    } catch (e) {
      failed('save', String(wo.id), e);
    }
  }
}

const markGone = (report: string, id: string) =>
  query(
    `UPDATE client_report_wo SET gone_at = COALESCE(gone_at, now()), history_due = false, checked_at = now() WHERE report = $1 AND external_id = $2`,
    [report, id],
  );

/** The histories of what changed, at the end of a pass. */
export async function readReportHistories(client: EcotrakClient): Promise<void> {
  try {
    const due = await query<{ report: string; external_id: string; payload: EcotrakWorkOrder }>(
      `SELECT report, external_id, payload FROM client_report_wo
        WHERE history_due AND gone_at IS NULL ORDER BY history IS NOT NULL, random() LIMIT $1`,
      [HISTORY_PER_PASS],
    );
    await eachRow('history', due.rows, async (d) => {
      const history = await client.fetchHistory(d.external_id);
      if (history) await saveReportWorkOrder(d.report, d.payload, history);
      else await markGone(d.report, d.external_id);
    });
  } catch (e) {
    failed('histories', '', e);
  }
}

/** The safety net for a missed webhook: open work orders are looked at again
    once a day, finished ones once a week, a few at random. */
export async function recheckReportWorkOrders(client: EcotrakClient): Promise<void> {
  try {
    const old = await query<{ report: string; external_id: string }>(
      `SELECT report, external_id FROM client_report_wo
        WHERE gone_at IS NULL AND checked_at < now() - CASE WHEN ${FINISHED} THEN interval '7 days' ELSE interval '1 day' END
        ORDER BY ${FINISHED}, random() LIMIT $1`,
      [RECHECK_PER_RUN],
    );
    await eachRow('re-check', old.rows, async (o) => {
      const wo = await client.fetchWorkOrder(o.external_id);
      if (wo) await saveReportWorkOrder(o.report, wo);
      else await markGone(o.report, o.external_id);
    });
  } catch (e) {
    failed('re-check', '', e);
  }
}

/** Files what Ecotrak answered about a work order's invoice; null = none yet. */
export async function saveReportInvoice(report: string, externalId: string, found: EcotrakInvoice | null): Promise<void> {
  const held = await query<{ history: EcotrakHistoryEntry[] | null }>(`SELECT history FROM client_report_wo WHERE report = $1 AND external_id = $2`, [report, externalId]);
  const t = found ? reportInvoiceTimes(held.rows[0]?.history ?? [], found.history) : { submitted_at: null, ready_at: null };
  await query(
    `UPDATE client_report_wo SET invoice = $3::jsonb, invoice_history = $4::jsonb, invoice_status = $5,
            invoice_submitted_at = $6::timestamptz, invoice_ready_at = $7::timestamptz, invoice_checked_at = now()
      WHERE report = $1 AND external_id = $2`,
    [report, externalId, found && JSON.stringify(found.invoice), found && JSON.stringify(found.history), found?.invoice.status ?? null, t.submitted_at, t.ready_at],
  );
}

const INVOICES_PER_RUN = 15;
/** Ecotrak sends nothing when an invoice is submitted, so a few are asked for
    each run: finished jobs without one hourly for a month, then daily; an
    invoice not settled daily, an approved one weekly, one filed without its
    amount (before 2026-12-25) at once. The submitted time comes
    off Ecotrak's history, so asking late never changes it. */
export async function readReportInvoices(client: EcotrakClient): Promise<void> {
  try {
    const due = await query<{ report: string; external_id: string }>(
      `SELECT report, external_id FROM client_report_wo
        WHERE gone_at IS NULL AND history IS NOT NULL AND (status = 'COMPLETED' OR invoice IS NOT NULL)
          AND (invoice_checked_at IS NULL OR NOT invoice ? 'amount' OR invoice_checked_at < now() - CASE
                 WHEN invoice IS NULL AND completed_at > now() - interval '30 days' THEN interval '1 hour'
                 WHEN invoice_status = 'APPROVED' AND invoice_submitted_at < now() - interval '30 days' THEN interval '7 days'
                 ELSE interval '1 day' END)
        ORDER BY invoice_checked_at IS NOT NULL AND COALESCE(invoice ? 'amount', true), invoice IS NOT NULL, random() LIMIT $1`,
      [INVOICES_PER_RUN],
    );
    await eachRow('invoice', due.rows, async (d) => saveReportInvoice(d.report, d.external_id, await client.fetchInvoice(d.external_id)));
  } catch (e) {
    failed('invoices', '', e);
  }
}

// ── ClickUp's cost and invoiced ──────────────────────────────────────────────

export interface ReportClickUpTask {
  id: string;
  name?: string;
  status?: { status?: string } | null;
  custom_fields?: { name?: string; value?: unknown; type_config?: { options?: { id?: string; name?: string; orderindex?: number | string }[] } }[];
}

/** Keeps the money of whichever tasks belong to a reported work order. Fed by
    the ClickUp monitor's reads, so it costs no call of its own. Never throws. */
export async function captureReportTasks(tasks: ReportClickUpTask[]): Promise<number> {
  try {
    const named = tasks.map((t) => ({ t, key: reportClickUpKey(t.name) })).filter((x) => x.key !== '');
    if (!named.length) return 0;
    const ours = new Map(
      (
        await query<{ external_id: string; report: string }>(`SELECT external_id, report FROM client_report_wo WHERE external_id = ANY($1::text[])`, [named.map((x) => x.key)])
      ).rows.map((r) => [r.external_id, r.report]),
    );
    const rows = named
      .filter((x) => ours.has(x.key))
      .map(({ t, key }) => {
        const mod = reportClickUpMod(t.custom_fields);
        return { id: t.id, report: ours.get(key), key, status: t.status?.status ?? null, bfi: reportClickUpBfi(t.custom_fields), ...reportClickUpMoney(t.custom_fields), mod_call: mod?.call ?? null, mod_note: mod?.note ?? null, mod_on: mod?.on ?? null };
      });
    if (rows.length) {
      await query(
        `INSERT INTO client_report_clickup AS k (cu_task_id, report, external_id, status, cost, invoiced, bfi, mod_call, mod_note, mod_on, mod_read_at, statuses)
         SELECT x.id, x.report, x.key, x.status, x.cost, x.invoiced, x.bfi, x.mod_call, x.mod_note, x.mod_on, now(),
                CASE WHEN x.status IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(lower(x.status), now()) END
           FROM jsonb_to_recordset($1::jsonb) AS x(id text, report text, key text, status text, cost numeric, invoiced numeric, bfi boolean, mod_call text, mod_note text, mod_on date)
         ON CONFLICT (cu_task_id) DO UPDATE SET report = EXCLUDED.report, external_id = EXCLUDED.external_id, status = EXCLUDED.status,
           cost = EXCLUDED.cost, invoiced = EXCLUDED.invoiced, bfi = COALESCE(EXCLUDED.bfi, k.bfi),
           -- 0266 · '' = left blank; NULL = that account cannot see the field, so the last answer stays.
           mod_on = CASE WHEN EXCLUDED.mod_call IS NULL THEN k.mod_on ELSE EXCLUDED.mod_on END,
           mod_call = COALESCE(EXCLUDED.mod_call, k.mod_call), mod_note = COALESCE(EXCLUDED.mod_note, k.mod_note), mod_read_at = now(),
           -- A status already known keeps the time it was entered.
           statuses = EXCLUDED.statuses || k.statuses, read_at = now()`,
        [JSON.stringify(rows)],
      );
    }
    return rows.length;
  } catch (e) {
    failed('ClickUp', '', e);
    return 0;
  }
}

/** The tasks the monitor has not brought: those whose store reported a problem
    and whose note was never read (0266), then a work order with no task read yet
    (found in OBI's copy of the ClickUp space) and the other unread calls, mixed so
    neither holds up the other, then those last read a week ago. `read` answers null for a deleted task. Never throws. */
export async function fillReportTasks(read: (cuTaskId: string) => Promise<ReportClickUpTask | null>, limit = 5): Promise<void> {
  try {
    const due = await query<{ external_id: string }>(
      `SELECT x.id AS external_id /* the ClickUp task */ FROM (
         SELECT s.cu_task_id AS id, 2 AS rank FROM client_report_wo r
           JOIN LATERAL (SELECT c.cu_task_id FROM clickup_recent_task c WHERE c.name_key = r.external_id LIMIT 1) s ON true
          WHERE NOT EXISTS (SELECT 1 FROM client_report_clickup k WHERE k.report = r.report AND k.external_id = r.external_id)
         UNION ALL
         SELECT cu_task_id, CASE WHEN mod_read_at IS NOT NULL THEN 4 WHEN COALESCE(mod_call, '') = '' OR mod_call ~* 'positive|no call' THEN 2 ELSE 1 END
           FROM client_report_clickup WHERE mod_read_at IS NULL OR read_at < now() - interval '7 days') x
       ORDER BY x.rank, random() LIMIT $1`,
      [limit],
    );
    await eachRow('ClickUp task', due.rows, async (d) => {
      const t = await read(d.external_id);
      if (t) await captureReportTasks([t]);
      else await query(`DELETE FROM client_report_clickup WHERE cu_task_id = $1`, [d.external_id]);
    });
  } catch (e) {
    failed('ClickUp', '', e);
  }
}

/** Every status a task has been in, a hundred tasks a call: those never asked
    for first, then once a week. `read` answers task id → status → since. Never
    throws; true = a call was made. */
export async function fillReportStatuses(read: (cuTaskIds: string[]) => Promise<Map<string, Record<string, string>>>): Promise<boolean> {
  try {
    const due = await query<{ id: string }>(
      `SELECT cu_task_id AS id FROM client_report_clickup WHERE statuses_at IS NULL OR statuses_at < now() - interval '7 days'
        ORDER BY statuses_at IS NOT NULL, random() LIMIT 100`,
    );
    if (!due.rows.length) return false;
    const ids = due.rows.map((d) => d.id);
    const found = await read(ids);
    await query(
      `UPDATE client_report_clickup k SET statuses = k.statuses || COALESCE(x.statuses, '{}'::jsonb), statuses_at = now()
         FROM jsonb_to_recordset($1::jsonb) AS x(id text, statuses jsonb) WHERE k.cu_task_id = x.id`,
      [JSON.stringify(ids.map((id) => ({ id, statuses: found.get(id) ?? null })))],
    );
    return true;
  } catch (e) {
    failed('ClickUp statuses', '', e);
    return true;
  }
}

// ── The page ─────────────────────────────────────────────────────────────────

/** Ecotrak id → the live OBI work order: the sync's link first, else the one
    whose Client WO # (or Ecotrak ID) is that number. */
async function obiWorkOrders(ids: string[]): Promise<Map<string, { id: string; wo_number: string; status: string | null }>> {
  const r = await query<{ ext: string; id: string; wo_number: string; status: string | null }>(
    `SELECT DISTINCT ON (x.ext) x.ext, t.id::text AS id, t.wo_number, s.name AS status
       FROM (SELECT l.external_id AS ext, l.task_id, 1 AS rank FROM cmms_wo_link l WHERE l.external_id = ANY($1::text[])
             UNION ALL
             SELECT btrim(k.ext_name), k.id, 2 FROM task k WHERE btrim(k.ext_name) = ANY($1::text[])
             UNION ALL
             SELECT btrim(k.fields->>'Ecotrak ID'), k.id, 3 FROM task k WHERE btrim(k.fields->>'Ecotrak ID') = ANY($1::text[])) x
       JOIN task t ON t.id = x.task_id AND t.deleted_at IS NULL
       LEFT JOIN status s ON s.id = t.status_id
      ORDER BY x.ext, x.rank, t.created_at`,
    [ids],
  );
  return new Map(r.rows.map((x) => [x.ext, x]));
}

interface Stored {
  external_id: string; status: string; assigned_at: Date | null; accepted_at: Date | null; completed_at: Date | null;
  place: string | null; city: string | null; state: string | null; trade: string | null; priority: string | null; problem: string | null;
  quote: string | null; proposal: ReportProposal | null; cost: string | null; invoice_amount: string | null;
  invoice_status: string | null; invoice_submitted_at: Date | null; invoice_ready_at: Date | null; invoice_checked_at: Date | null; rejected_invoice: EcotrakHistoryEntry[] | null;
  current_eta: string | null; nte: string | null; asset: string | null; description: string | null; visits: EcotrakHistoryEntry[] | null;
  bfi: boolean | null; cu_statuses: Record<string, string>[] | null;
  mod_call: string | null; mod_note: string | null; mod_on: string | null;
}
// The state is the ZIP's: Ecotrak leaves it blank on many sites and writes it
// both ways ("PA", "PENNSYLVANIA") on the rest.
// visits: of the history, only the arrival dates, the check-ins, the completions, what says we went back, the proposals and the NTE.
// Invoices filed before 2026-12-25 hold no amount: ClickUp's stands in until the sync has read it.
const INVOICE_AMOUNT = `CASE WHEN r.invoice IS NULL OR r.invoice ? 'amount' THEN r.invoice->>'amount' ELSE k.invoiced::text END`;
const STORED_SQL = `SELECT r.external_id, r.status, r.assigned_at, r.accepted_at, r.completed_at, r.place, r.city,
         COALESCE(z.state, r.state) AS state, r.trade, r.priority, r.problem, r.quote, r.proposal, k.cost, k.bfi, k.cu_statuses, k.mod_call, k.mod_note, k.mod_on,
         r.invoice_status, ${INVOICE_AMOUNT} AS invoice_amount, r.invoice_submitted_at, r.invoice_ready_at, r.invoice_checked_at,
         CASE WHEN r.invoice_history::text LIKE '%"Rejected"%' THEN r.invoice_history END AS rejected_invoice,
         r.payload->>'current_eta' AS current_eta, r.payload->>'not_to_exceed' AS nte,
         r.payload#>>'{asset,name}' AS asset, left(r.payload->>'description', 300) AS description,
         (SELECT jsonb_agg(jsonb_build_object('dateCreated', e->'dateCreated', 'historyChanges', e->'historyChanges',
                                              'user', jsonb_build_object('companyName', e#>'{user,companyName}')))
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.history) = 'array' THEN r.history ELSE '[]'::jsonb END) e
           WHERE e->'historyChanges' @? '$[*] ? (@.field == "eta" || @.field == "nte")'
              OR e->'historyChanges' @? '$[*] ? (@.to == "Arrived" || @.to == "Return Visit Required" || @.to == "Not Fixed" || @.to == "Pending Parts" ||
                                                 @.to == "Completed" || @.to == "Proposal Submitted" || @.to == "Proposal Approved")') AS visits
    FROM client_report_wo r
    LEFT JOIN (SELECT report, external_id, sum(cost) AS cost, sum(invoiced) AS invoiced,
                      bool_or(bfi) AS bfi, jsonb_agg(statuses) AS cu_statuses,
                      (array_agg(mod_call ORDER BY mod_on DESC NULLS LAST) FILTER (WHERE mod_call <> ''))[1] AS mod_call,
                      string_agg(NULLIF(mod_note, ''), E'\\n' ORDER BY mod_on) AS mod_note, max(mod_on)::text AS mod_on
                 FROM client_report_clickup GROUP BY 1, 2) k ON k.report = r.report AND k.external_id = r.external_id
    LEFT JOIN LATERAL (SELECT g.state FROM geo_zip g WHERE g.zip = r.zip LIMIT 1) z ON true`;
const amounts = (r: Stored) => ({
  cost: r.cost === null ? null : Number(r.cost),
  invoiced: reportInvoiced(r.invoice_status, r.invoice_amount),
  quote: r.quote === null ? null : Number(r.quote),
  // Rows filed before the rename (2026-12-23) still hold 'None sent'.
  proposal: (r.proposal as string) === 'None sent' ? ('Not sent yet' as const) : r.proposal ?? ('Not needed' as const),
});
const iso = (d: Date | null) => d?.toISOString() ?? null;
const arrival = (r: Stored) => {
  const a = reportArrival(r.visits ?? [], r.current_eta);
  const zone = intakeTimeZone(normalizeState(r.state) ?? '');
  return { ...a, zone, ...reportChecks(a, zone, reportStage(r.status), reportAcceptance(r.status, iso(r.accepted_at))) };
};
const oneLine = (v: string | null) => (v ?? '').replace(/\s+/g, ' ').trim();
const repaired = (r: Stored) => ({ asset: oneLine(r.asset), reopened: reportReopened(r.visits ?? [], iso(r.assigned_at)) });
const quoted = (r: Stored) => reportQuote(r.visits ?? [], iso(r.assigned_at), reportArrival(r.visits ?? [], r.current_eta).checked_in_at, r.nte);
/** The visits our team logged in OBI, by OBI work order. */
async function obiVisits(taskIds: string[]): Promise<Map<string, { n: number; back: boolean }>> {
  const r = await query<{ id: string; n: number; back: boolean }>(
    `SELECT task_id::text AS id, count(*)::int AS n, bool_or(COALESCE(checkout_outcome IN ('return', 'parts'), false)) AS back
       FROM wo_visit WHERE task_id = ANY($1::uuid[]) AND checked_in_at IS NOT NULL GROUP BY 1`,
    [taskIds],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}
/** A job split over several tasks: the latest time it entered each status. */
const cuStatuses = (all: Record<string, string>[] | null) => {
  const out: Record<string, string> = {};
  for (const one of all ?? []) for (const [k, at] of Object.entries(one)) if (!out[k] || Date.parse(at) > Date.parse(out[k])) out[k] = at;
  return out;
};
const firstFix = (r: Stored, seen: { n: number; back: boolean } | undefined) =>
  reportFirstFix(reportStage(r.status), r.visits ?? [], iso(r.assigned_at), amounts(r).proposal, {
    bfi: r.bfi === true, statuses: cuStatuses(r.cu_statuses), obiVisits: seen?.n ?? 0, obiReturn: seen?.back ?? false,
  });
const storeSaid = (r: Stored) => ({ store: reportStore(reportStage(r.status), r.mod_call, r.bfi === true, r.mod_note), store_note: reportStoreNote(r.mod_note), store_on: r.mod_on });
/** Not waiting for an invoice until Ecotrak has been asked for one. */
const invoiceTimes = (r: Stored) => {
  const stage = reportStage(r.status);
  const submitted_at = iso(r.invoice_submitted_at);
  const days = reportDays(iso(r.invoice_ready_at), submitted_at);
  const group = reportInvoicing(days, r.invoice_status, stage);
  const invoicing = group === 'Not invoiced yet' && (!r.invoice_checked_at || submitted_at) ? ('Not read yet' as const) : group;
  const waiting = invoicing === 'Not invoiced yet';
  const received = iso(r.assigned_at);
  const completed_at = stage === 'Completed' ? iso(r.completed_at) : null;
  const invoice_days = invoicing === 'No invoice needed' ? null : days;
  return {
    submitted_at, invoicing, invoice_status: r.invoice_status ? reportStatusLabel(r.invoice_status) : null,
    ready_at: waiting ? iso(r.completed_at) : iso(r.invoice_ready_at),
    invoice_days, completed_at, complete_days: reportDays(received, completed_at), cycle_days: invoice_days === null ? null : reportDays(received, submitted_at),
    invoice_rejects: reportInvoiceRejects(r.rejected_invoice ?? [], Date.now()),
    waiting_days: waiting ? reportDays(iso(r.completed_at), Date.now()) : null,
  };
};

export async function getClientReport(code: string): Promise<ClientReportResponse> {
  const def = clientReport(code)!;
  const [stored, seen, rejected, follow] = await Promise.all([
    query<Stored>(`${STORED_SQL} WHERE r.report = $1 AND r.assigned_at IS NOT NULL ORDER BY r.assigned_at DESC`, [code]),
    // The last finished read of Ecotrak, whether or not it brought this client anything.
    query<{ at: Date | null }>(
      `SELECT GREATEST((SELECT max(checked_at) FROM client_report_wo WHERE report = $1),
                       (SELECT max(last_synced_at) FROM cmms_connection WHERE provider = 'ecotrak' AND active)) AS at`,
      [code],
    ),
    // Only the few rejected ones bring their history along.
    query<{ external_id: string; history: EcotrakHistoryEntry[] }>(
      `SELECT external_id, history FROM client_report_wo WHERE report = $1 AND proposal <> 'Not needed' AND history::text LIKE '%Proposal Rejected%'`,
      [code],
    ),
    query<{ id: string; asked_at: Date; channel: string; wo_number: string | null; ask_kind: string | null; summary: string | null; author: string | null }>(
      `SELECT id, asked_at, channel, wo_number, ask_kind, summary, author FROM client_report_follow_up WHERE report = $1 AND asks_us ORDER BY asked_at DESC, id`,
      [code],
    ),
  ]);
  const revised = new Map(rejected.rows.map((r) => [r.external_id, reportRevisions(r.history)]));
  const obi = await obiWorkOrders(stored.rows.map((r) => r.external_id));
  const logged = await obiVisits([...obi.values()].map((o) => o.id));
  const rows = stored.rows.map((r) => {
    const o = obi.get(r.external_id);
    const day = reportDay(r.assigned_at!);
    const accepted = iso(r.accepted_at);
    return {
      wo: r.external_id, obi_wo: o?.wo_number ?? null, assigned_at: iso(r.assigned_at)!, accepted_at: accepted,
      accept_days: reportDays(iso(r.assigned_at), accepted), month: day.slice(0, 7), day,
      acceptance: reportAcceptance(r.status, accepted), stage: reportStage(r.status),
      eco: reportStatusLabel(r.status), obi: o ? o.status ?? 'No status' : NOT_IN_OBI,
      place: r.place ?? 'Unknown', city: r.city ?? '', state: normalizeState(r.state) ?? r.state ?? 'Unknown', trade: r.trade ?? 'Unknown', priority: r.priority ?? 'None',
      ...amounts(r), ...(revised.get(r.external_id) ?? { rejections: 0, revisions: 0 }), finished: reportFinished(r.status, amounts(r).invoiced), ...invoiceTimes(r), ...arrival(r), ...quoted(r), ...repaired(r),
      problem_type: r.problem ?? '', description: oneLine(r.description), ...storeSaid(r), ...firstFix(r, logged.get(o?.id ?? '')),
    };
  });
  // A repeat follows another job, so it takes all of them.
  const repeats = reportRepeats(rows);
  const wos = new Set(rows.map((r) => r.wo));
  return {
    report: code,
    title: def.title,
    updated_at: iso(seen.rows[0]?.at ?? null),
    today: reportDay(Date.now()),
    rows: rows.map((r) => ({ ...r, ...repeats.get(r.wo)! })),
    follow_ups: follow.rows.map((u) => {
      const day = reportDay(u.asked_at);
      return {
        id: u.id, at: iso(u.asked_at)!, day, month: day.slice(0, 7), channel: u.channel === 'email' ? ('Email' as const) : ('CMMS' as const),
        kind: reportFollowKind(u.ask_kind), wo: u.wo_number && wos.has(u.wo_number) ? u.wo_number : null, summary: u.summary ?? '', author: u.author ?? '',
      };
    }),
  };
}

export async function getClientReportWorkOrder(code: string, externalId: string): Promise<ClientReportWoDetail> {
  const r = (
    await query<Stored & { history: EcotrakHistoryEntry[] | null }>(
      `SELECT s.*, h.history FROM (${STORED_SQL} WHERE r.report = $1 AND r.external_id = $2) s
         JOIN client_report_wo h ON h.report = $1 AND h.external_id = $2`,
      [code, externalId],
    )
  ).rows[0];
  if (!r) throw new ApiError('NOT_FOUND', 'That work order is not on this dashboard');
  const o = (await obiWorkOrders([externalId])).get(externalId);
  const inv = invoiceTimes(r);
  const t = o
    ? (
        await query<{ description: string | null; address: string | null; assignee: string | null; nte: string | null; due: string | null }>(
          `SELECT description, fields->>'17. Address' AS address, fields->>'Assignee' AS assignee, nte::text AS nte, fields->>'Due Date' AS due
             FROM task WHERE id = $1`,
          [o.id],
        )
      ).rows[0]
    : null;
  return {
    wo: r.external_id, obi_wo: o?.wo_number ?? null, place: r.place ?? 'Unknown', problem: r.problem, priority: r.priority ?? 'None', trade: r.trade ?? 'Unknown',
    eco: reportStatusLabel(r.status), obi: o ? o.status ?? 'No status' : NOT_IN_OBI,
    assigned_at: iso(r.assigned_at), accepted_at: iso(r.accepted_at), completed_at: iso(r.completed_at), ...amounts(r),
    submitted_at: inv.submitted_at, invoice_status: inv.invoice_status, invoice_days: inv.invoice_days, invoice_rejects: inv.invoice_rejects, ...arrival(r), ...quoted(r), ...repaired(r),
    ...firstFix(r, o && (await obiVisits([o.id])).get(o.id)),
    ...storeSaid(r),
    steps: reportSteps(r.history ?? []),
    obi_details: t ? { ...t, nte: t.nte === null ? null : Number(t.nte) } : null,
  };
}
