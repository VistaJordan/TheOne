// 0171 · Email intake — client emails become work orders in Incoming Work
// Orders (Elise, 2026-11-30), as the n8n "Entramos" workflows made ClickUp
// tasks. The sources, their Gmail searches, labels and parsers are pure, in
// packages/shared/src/emailIntake.ts; this file does the rest:
//
//   the mailboxes  Admin › Integrations › Connect mailbox: Google sign-in AS
//                  the mailbox (OAuth web client, scope gmail.modify), the
//                  refresh token sealed in gmail_mailbox (lib/gmailApi.ts).
//   the run        every minute (Vercel's cron, the dev timer) and Check now.
//                  Per source whose switch is on: a lease, the Gmail search,
//                  each email read ONCE (email_intake_message is keyed by
//                  mailbox + Gmail id), parsed, filed, then labelled — Done /
//                  WO Created when a work order was made or already exists,
//                  Error when it could not be filed, the Entramos label
//                  taken off either way, as n8n did.
//   the write      a work order with no assignee, status Open, the fields the
//                  email gives (Client = a client record: an email naming a
//                  client OBI has no record of is NOT filed), signed by the
//                  'Email intake' service principal, then the create rules,
//                  the SharePoint folder, the email kept as a "From client"
//                  pdf (Trulieve's own pdf too), and the 7.1 acceptance task —
//                  so it lands in Incoming Work Orders › To accept.
//
// Read only against the client: nothing is ever sent from a mailbox. Never
// throws out of the cron: a failure is the source's last-run note and the
// email's own row.

import {
  ADDRESS_KEY,
  EMAIL_INTAKE,
  EMAIL_INTAKE_BATCH,
  EMAIL_INTAKE_COMP,
  EMAIL_INTAKE_LABELS,
  EMAIL_INTAKE_PARSERS,
  isEmailIntakeClientSource,
  intakeSourceForPortal,
  type EmailIntakeClientSource,
  type IntakeClientRule,
  EMAIL_INTAKE_SOURCES,
  GMAIL_OAUTH_CALLBACK_PATH,
  INTEGRATIONS_PERM_KEY,
  intakeEmailText,
  looseKey,
  matchClientRecord,
  normalizeWoNumber,
  type EmailIntakeLabel,
  type EmailIntakeMailbox,
  type EmailIntakeMessageRow,
  type EmailIntakeOutcome,
  type EmailIntakeOverview,
  type EmailIntakeSource,
  type IntakeEmail,
  type ParsedIntake,
} from '@theone/shared';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { query, withTransaction } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { wallStamp } from '../lib/businessDays.js';
import { clickUpClientAlias } from '../lib/clickupValues.js';
import { emailToPdf } from '../lib/emailPdf.js';
import {
  GmailError,
  exchangeGmailCode,
  forgetGmailAccess,
  getGmailAttachment,
  getGmailMessage,
  gmailAccessToken,
  gmailConsentUrl,
  gmailOAuthReady,
  listGmailLabels,
  listGmailMessageIds,
  modifyGmailLabels,
  sealToken,
  type GmailAttachmentRef,
  type GmailMessage,
} from '../lib/gmailApi.js';
import { logAdminEvent } from './adminAudit.js';
import { addressWritten, fillFromAddress } from './addressFill.js';
import { clientRecordNames } from './dataRules.js';
import { stampDateCreated } from './dateCreated.js';
import { integrationOnNow, integrationOnSince } from './integrations.js';
import { applyProfitFormula } from './money.js';
import { allowFor, requirePerm, type PermissionBearer } from './permissions.js';
import { serviceActorId } from './serviceActors.js';

type Admin = PermissionBearer & { id: string };

/** The machine that signs what the intake writes. */
export function emailIntakeActorId(): Promise<string> {
  return serviceActorId('Email intake', 'EI');
}

/** A run stops starting new emails after this long (the cron is every minute). */
const RUN_BUDGET_MS = 40_000;
/** How long a run holds a source before another may take it over. */
const LEASE_MINUTES = 5;
/** Ids asked of Gmail per source and run: more than the batch, because ids
    already on file are skipped before the batch is counted. */
const LIST_MAX = 50;
/** A failed email still carrying its queue label is tried again after this. */
const ERROR_RETRY_MINUTES = 10;

// ── Bag keys ────────────────────────────────────────────────────────────────

const K = {
  client: 'Client',
  comp: '21. Comp',
  store: 'Store',
  city: 'City',
  state: 'State',
  zip: 'Zip Code',
  trade: 'Trade',
  description: '35. WO Description',
  nte: '16. Client NTE 🔴',
  received: 'Date-Time Received',
  due: 'Due Date',
  sla: 'SLA Due Date',
  afm: '✅ Client AFM',
  portalId: 'Portal ID',
} as const;

// ── The run ─────────────────────────────────────────────────────────────────

export interface EmailIntakeRunResult {
  source: EmailIntakeSource;
  ran: boolean;
  note: string;
  read: number;
  created: number;
}

/** Every source whose switch is on (or just `only`). Never throws. */
export async function runEmailIntake(trigger: 'cron' | 'timer' | 'manual', only?: EmailIntakeSource): Promise<EmailIntakeRunResult[]> {
  const started = Date.now();
  const out: EmailIntakeRunResult[] = [];
  for (const source of only ? [only] : EMAIL_INTAKE_SOURCES) {
    try {
      out.push(await runSource(source, started, trigger));
    } catch (e) {
      const note = `Stopped: ${(e as Error).message}`;
      console.error('[email-intake]', source, e);
      await finishRun(source, false, note).catch(() => undefined);
      out.push({ source, ran: true, note, read: 0, created: 0 });
    }
  }
  return out;
}

async function settingRow(source: EmailIntakeSource): Promise<{ mailbox: string | null } | null> {
  const r = await query<{ mailbox: string | null }>(`SELECT mailbox FROM email_intake_setting WHERE source = $1`, [source]);
  return r.rows[0] ?? null;
}

function mailboxOf(source: EmailIntakeSource, row: { mailbox: string | null } | null): string {
  return (row?.mailbox ?? EMAIL_INTAKE[source].mailbox).toLowerCase();
}

async function finishRun(source: EmailIntakeSource, ok: boolean, note: string): Promise<void> {
  await query(
    `UPDATE email_intake_setting SET run_started_at = NULL, last_run_at = now(), last_run_ok = $2, last_run_note = $3 WHERE source = $1`,
    [source, ok, note.slice(0, 1000)],
  );
}

async function runSource(source: EmailIntakeSource, started: number, trigger: string): Promise<EmailIntakeRunResult> {
  const def = EMAIL_INTAKE[source];
  const idle = (note: string): EmailIntakeRunResult => ({ source, ran: false, note, read: 0, created: 0 });
  if (!(await integrationOnNow(def.integration))) return idle('Switched off.');
  if (!gmailOAuthReady()) return idle('GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET are not set on the server.');

  // The lease: one run per source at a time, taken over after LEASE_MINUTES.
  await query(`INSERT INTO email_intake_setting (source) VALUES ($1) ON CONFLICT (source) DO NOTHING`, [source]);
  const lease = await query<{ mailbox: string | null }>(
    `UPDATE email_intake_setting SET run_started_at = now()
      WHERE source = $1 AND (run_started_at IS NULL OR run_started_at < now() - ($2 || ' minutes')::interval)
      RETURNING mailbox`,
    [source, String(LEASE_MINUTES)],
  );
  if (!lease.rows[0]) return idle('Another run is reading this source.');
  const mailbox = mailboxOf(source, lease.rows[0]);

  const box = await query<{ refresh_token_enc: string }>(`SELECT refresh_token_enc FROM gmail_mailbox WHERE email = $1`, [mailbox]);
  if (!box.rows[0]) {
    const note = `The mailbox ${mailbox} is not connected: use Connect mailbox below.`;
    await finishRun(source, false, note);
    return { source, ran: true, note, read: 0, created: 0 };
  }

  let token: string;
  try {
    token = await gmailAccessToken(mailbox, box.rows[0].refresh_token_enc);
  } catch (e) {
    const msg = (e as Error).message;
    await query(`UPDATE gmail_mailbox SET last_error = $2, last_error_at = now() WHERE email = $1`, [mailbox, msg.slice(0, 500)]);
    const note = `Could not open ${mailbox}: ${msg}`;
    await finishRun(source, false, note);
    return { source, ran: true, note, read: 0, created: 0 };
  }
  await query(`UPDATE gmail_mailbox SET last_error = NULL, last_error_at = NULL WHERE email = $1 AND last_error IS NOT NULL`, [mailbox]);

  // The labels, found by n8n's id first, else by name.
  const labels = await listGmailLabels(token);
  const labelId = (l: EmailIntakeLabel): string | null => {
    const spec = EMAIL_INTAKE_LABELS[l];
    const byId = labels.find((x) => spec.ids.includes(x.id));
    if (byId) return byId.id;
    const names = spec.names.map((n) => n.toLowerCase());
    return labels.find((x) => names.includes(x.name.toLowerCase()))?.id ?? null;
  };
  const missing: string[] = [];
  const idsOf = (ls: EmailIntakeLabel[]) =>
    ls.flatMap((l) => {
      const id = labelId(l);
      if (!id) missing.push(EMAIL_INTAKE_LABELS[l].names[0]);
      return id ? [id] : [];
    });
  const queueId = def.queueLabel ? labelId(def.queueLabel) : null;
  if (def.queueLabel && !queueId) {
    const note = `There is no "${EMAIL_INTAKE_LABELS[def.queueLabel].names[0]}" label in ${mailbox}, so there is nothing to read.`;
    await finishRun(source, false, note);
    return { source, ran: true, note, read: 0, created: 0 };
  }
  // Only the queue label brings an email in (Elise, 2026-12-02: "work orders
  // from the emails labelled Entramos only"). The Test label of 2026-11-30 is
  // no longer read: a Corrigo message notice labelled by hand created
  // R009-000267 with no description or NTE.
  const queueIds = queueId ? [queueId] : [];
  const doneIds = [...idsOf(def.doneLabels), ...(def.toInbox ? ['INBOX'] : [])];
  const errorIds = [...idsOf(def.errorLabels), ...(def.toInbox ? ['INBOX'] : [])];

  // The search. A source with no queue label reads only what arrived after
  // its switch went on (else the whole mailbox's history would come in).
  let q = def.query;
  if (!def.queueLabel) {
    const since = await integrationOnSince(def.integration);
    if (since) q += ` after:${Math.floor(since.getTime() / 1000)}`;
    // What it labelled before is left out of the search (the log would skip
    // it anyway; this keeps the 50 ids for new emails).
    for (const l of def.doneLabels) {
      const name = labels.find((x) => x.id === labelId(l))?.name;
      if (name) q += ` -label:${name.toLowerCase().replace(/[\s/]+/g, '-')}`;
    }
  }
  const ids = await listGmailMessageIds(token, q, queueId ? [queueId] : [], LIST_MAX);
  const queued = new Set(queueId ? ids : []);

  // What is on file already: done = only (re)label it; a failure still in the
  // queue = try again once ERROR_RETRY_MINUTES have passed; never twice for a
  // source without a queue label (its failures stay in the mailbox).
  const known = new Map<string, { id: string; outcome: EmailIntakeOutcome; stale: boolean }>();
  if (ids.length) {
    const r = await query<{ id: string; gmail_id: string; outcome: EmailIntakeOutcome; stale: boolean }>(
      `SELECT id::text AS id, gmail_id, outcome, processed_at < now() - ($3 || ' minutes')::interval AS stale
         FROM email_intake_message WHERE mailbox = $1 AND gmail_id = ANY($2::text[])`,
      [mailbox, ids, String(ERROR_RETRY_MINUTES)],
    );
    for (const row of r.rows) known.set(row.gmail_id, row);
  }

  let read = 0;
  let created = 0;
  const errors: string[] = [];
  for (const gid of ids) {
    if (read >= EMAIL_INTAKE_BATCH || Date.now() - started > RUN_BUDGET_MS) break;
    const seen = known.get(gid);
    if (seen && !queued.has(gid)) continue;
    if (seen && seen.outcome !== 'error') {
      // Filed before; the labels did not stick. Label it again, file nothing.
      await relabel(token, gid, seen.outcome === 'skipped' ? [] : doneIds, queueIds, def.markRead).catch(() => undefined);
      continue;
    }
    if (seen && !seen.stale) continue;
    read += 1;
    const res = await handleMessage(source, mailbox, token, gid, seen?.id ?? null);
    if (res.outcome === 'created') created += 1;
    if (res.outcome === 'error') errors.push(res.note ?? 'not filed');
    const add = res.outcome === 'error' ? errorIds : res.outcome === 'skipped' ? [] : doneIds;
    await relabel(token, gid, add, queueIds, res.outcome !== 'error' && res.outcome !== 'skipped' && def.markRead).catch(
      (e: unknown) => errors.push(`Could not label an email: ${(e as Error).message}`),
    );
  }

  const parts = [
    read === 0 ? 'No new emails.' : `${read} email${read === 1 ? '' : 's'} read, ${created} work order${created === 1 ? '' : 's'} created.`,
    errors.length ? `${errors.length} not filed (see below).` : '',
    missing.length ? `No "${[...new Set(missing)].join('", "')}" label in ${mailbox}: those emails are not labelled.` : '',
    trigger === 'manual' ? '(Check now)' : '',
  ].filter(Boolean);
  await finishRun(source, errors.length === 0 && missing.length === 0, parts.join(' '));
  return { source, ran: true, note: parts.join(' '), read, created };
}

async function relabel(token: string, gid: string, add: string[], queueIds: string[], markRead: boolean): Promise<void> {
  const remove = [...queueIds, ...(markRead ? ['UNREAD'] : [])];
  await modifyGmailLabels(token, gid, add, remove);
}

// ── One email ───────────────────────────────────────────────────────────────

interface Handled {
  outcome: EmailIntakeOutcome;
  note: string | null;
}

/** 2026-12-08 (Elise) · the clients of this source decide which client an
    email is for: every active client whose record names the source (its
    name in the email) or whose Client portal is it, with that name (null =
    the client's own name). Nothing in code lists clients any more. */
async function intakeClientRules(source: EmailIntakeClientSource): Promise<IntakeClientRule[]> {
  const r = await query<{ name: string; src: string | null; portal: string | null; match: string | null }>(
    `SELECT name, email_intake_source AS src, portal_type AS portal, NULLIF(btrim(email_intake_match), '') AS match
       FROM client WHERE deleted_at IS NULL AND is_active`,
  );
  return r.rows
    .filter((x) => (x.src && x.match ? x.src : intakeSourceForPortal(x.portal) ?? x.src) === source)
    .map((x) => ({ source, match: x.src === source ? x.match : null, client: x.name }));
}

async function handleMessage(source: EmailIntakeSource, mailbox: string, token: string, gid: string, existingRowId: string | null): Promise<Handled> {
  const def = EMAIL_INTAKE[source];
  let msg: GmailMessage | null = null;
  let res: { outcome: EmailIntakeOutcome; note: string | null; woNumber: string | null; taskId: string | null };
  try {
    msg = await getGmailMessage(token, gid);
    const email: IntakeEmail = {
      subject: msg.subject,
      from: msg.from,
      receivedMs: msg.internalDate,
      html: msg.html,
      text: msg.text,
      attachmentNames: msg.attachments.map((a) => a.fileName),
    };
    let pdf: GmailAttachmentRef | null = null;
    if (def.needs === 'htm') {
      const ref =
        msg.attachments.find((a) => /^TN\d+\.html?$/i.test(a.fileName)) ?? msg.attachments.find((a) => /\.html?$/i.test(a.fileName)) ?? null;
      if (ref) email.htm = (await getGmailAttachment(token, gid, ref)).toString('utf8');
    } else if (def.needs === 'pdf') {
      pdf = msg.attachments.find((a) => /pdf/i.test(a.mimeType) || /\.pdf$/i.test(a.fileName)) ?? null;
      email.hasPdf = pdf !== null;
    }
    if (isEmailIntakeClientSource(source)) email.clientRules = await intakeClientRules(source);
    const parsed = EMAIL_INTAKE_PARSERS[source](email);
    if (parsed.skip) res = { outcome: 'skipped', note: parsed.skip, woNumber: parsed.woNumber || null, taskId: null };
    else if (!parsed.ok) res = { outcome: 'error', note: parsed.problems.join(' '), woNumber: parsed.woNumber || null, taskId: null };
    else {
      const filed = await fileWorkOrder(source, mailbox, parsed, email, pdf ? { ref: pdf, gid, token } : null);
      res = { ...filed, woNumber: filed.woNumber };
    }
  } catch (e) {
    const msgText = e instanceof GmailError || e instanceof ApiError ? e.message : `Unexpected error: ${(e as Error).message}`;
    if (!(e instanceof GmailError) && !(e instanceof ApiError)) console.error('[email-intake]', source, gid, e);
    res = { outcome: 'error', note: msgText, woNumber: null, taskId: null };
  }

  const values = [
    source,
    mailbox,
    gid,
    msg?.threadId ?? null,
    msg ? msg.subject.slice(0, 500) : null,
    msg ? msg.from.slice(0, 300) : null,
    msg ? new Date(msg.internalDate).toISOString() : null,
    res.outcome,
    res.woNumber,
    res.taskId,
    res.note ? res.note.slice(0, 2000) : null,
  ];
  if (existingRowId) {
    // 2026-12-09: only the values the UPDATE names. Postgres cannot type a
    // parameter the statement never uses, and every retry stopped the run.
    await query(
      `UPDATE email_intake_message SET thread_id = COALESCE($1, thread_id), subject = COALESCE($2, subject), from_addr = COALESCE($3, from_addr),
              received_at = COALESCE($4::timestamptz, received_at), outcome = $5, wo_number = $6, task_id = $7::uuid, note = $8,
              attempts = attempts + 1, processed_at = now()
        WHERE id = $9::uuid`,
      [...values.slice(3), existingRowId],
    );
  } else {
    await query(
      `INSERT INTO email_intake_message (source, mailbox, gmail_id, thread_id, subject, from_addr, received_at, outcome, wo_number, task_id, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10::uuid, $11)
       ON CONFLICT (mailbox, gmail_id) DO UPDATE SET outcome = EXCLUDED.outcome, wo_number = EXCLUDED.wo_number, task_id = EXCLUDED.task_id,
              note = EXCLUDED.note, attempts = email_intake_message.attempts + 1, processed_at = now()`,
      values,
    );
  }
  return { outcome: res.outcome, note: res.note };
}

// ── The write ───────────────────────────────────────────────────────────────

/** The client record an email names: the first of its names on file — the
    exact name (case and spaces ignored), then without punctuation, then the
    ClickUp spelling (CLICKUP_OPTION_ALIASES, read backwards). */
export function resolveIntakeClient(names: string[], records: readonly { name: string; is_active: boolean; clickup_name?: string | null }[]): string | null {
  for (const n of names) {
    const hit =
      matchClientRecord(n, records) ??
      records.find((r) => r.is_active && looseKey(r.name) === looseKey(n))?.name ??
      clickUpClientAlias(n, records);
    if (hit) return hit;
  }
  return null;
}

/** The bag a parsed email gives, before any check (pure). */
export function intakeBag(p: ParsedIntake, client: string): Record<string, unknown> {
  const bag: Record<string, unknown> = {
    [K.client]: client,
    [K.comp]: EMAIL_INTAKE_COMP,
    [K.received]: wallStamp(new Date(p.receivedMs)),
  };
  const put = (k: string, v: unknown) => {
    if (v === null || v === undefined) return;
    if (typeof v === 'string' && v.trim() === '') return;
    bag[k] = typeof v === 'string' ? v.trim() : v;
  };
  put(K.store, p.store);
  put(ADDRESS_KEY, p.address);
  put(K.city, p.city);
  put(K.state, p.state);
  put(K.zip, p.zip);
  put(K.trade, p.trade);
  put(K.description, p.description);
  put(K.nte, p.nte);
  put(K.afm, p.afm);
  put(K.portalId, p.portalId);
  if (p.dueMs !== null) {
    put(K.due, wallStamp(new Date(p.dueMs)));
    if (p.dueIsSla) put(K.sla, wallStamp(new Date(p.dueMs)));
  }
  return bag;
}

function titleOf(description: string | null, woNumber: string): string {
  const line = (description ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return woNumber;
  return line.length > 120 ? line.slice(0, 120) : line;
}

async function existingWo(woNumber: string): Promise<{ id: string; wo_number: string } | null> {
  const n = normalizeWoNumber(woNumber);
  if (!n) return null;
  const { checkWoNumber } = await import('./woCreate.js');
  const check = await checkWoNumber(woNumber);
  if (!check.existing) return null;
  const r = await query<{ id: string }>(`SELECT id::text AS id FROM task WHERE wo_number = $1 LIMIT 1`, [check.existing.wo_number]);
  return { id: r.rows[0]?.id ?? '', wo_number: check.existing.wo_number };
}

/** The fields a new work order's bag holds, as audit changes: everything the
    email, the address, the account team and the portal type filled. The
    system's own stamps (Date Created, Profit) are not somebody's fill. */
const NOT_A_FILL = new Set(['Date Created', 'Profit']);
export function intakeFilledChanges(bag: Record<string, unknown>): { field: string; before: null; after: unknown }[] {
  return Object.entries(bag)
    .filter(([k, v]) => !NOT_A_FILL.has(k) && v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === ''))
    .map(([k, v]) => ({ field: `fields.${k}`, before: null, after: v }));
}

/** Exported for the local check script and tests; the run calls it per email. */
export async function fileWorkOrder(
  source: EmailIntakeSource,
  mailbox: string,
  p: ParsedIntake,
  email: IntakeEmail,
  pdf: { ref: GmailAttachmentRef; gid: string; token: string } | null,
): Promise<{ outcome: EmailIntakeOutcome; note: string | null; woNumber: string | null; taskId: string | null }> {
  const def = EMAIL_INTAKE[source];
  const woNumber = p.woNumber.trim();
  const dup = await existingWo(woNumber);
  if (dup) return { outcome: 'duplicate', note: `${dup.wo_number} is already in OBI.`, woNumber: dup.wo_number, taskId: dup.id || null };

  const client = resolveIntakeClient(p.clients, await clientRecordNames());
  if (!client) {
    const name = p.clients[0] ?? '(none)';
    const again = def.queueLabel ? ' then put the Entramos label back on the email' : ' then press Retry on this email';
    return {
      outcome: 'error',
      note: `The client "${name}" is not on file in Clients. Add it (Clients › Add client),${again}.`,
      woNumber,
      taskId: null,
    };
  }

  const warnings: string[] = [];
  let bag = intakeBag(p, client);
  if (addressWritten(null, bag[ADDRESS_KEY])) {
    // City / State / Zip Code the email gave win over what the address says.
    await fillFromAddress(bag, new Set(Object.keys(bag)));
  }
  // Every value checked the way the field editor checks it, one at a time: a
  // value that does not fit (a trade the list lacks…) is left out with a
  // note, never the whole work order.
  const { validateBagValues } = await import('./woFieldValues.js');
  const checked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(bag)) {
    try {
      Object.assign(checked, await validateBagValues({ [k]: v }));
    } catch (e) {
      if (k === K.client) throw e;
      warnings.push(`${k.replace(/^[^A-Za-z]+/, '')} "${String(v)}" left out: ${(e as Error).message}`);
    }
  }
  bag = checked;
  try {
    await validateBagValues(bag);
  } catch (e) {
    // Received after the due date (a same-day job emailed in the afternoon):
    // the due date is left out rather than the work order.
    for (const k of [K.due, K.sla]) {
      if (bag[k] !== undefined) {
        warnings.push(`${k} "${String(bag[k])}" left out: ${(e as Error).message}`);
        delete bag[k];
      }
    }
  }
  {
    const { fillFromClientTeam } = await import('./clientTeams.js');
    await fillFromClientTeam(bag);
    const { fillPortalType } = await import('./clientCico.js');
    await fillPortalType(bag);
  }
  applyProfitFormula(bag);
  stampDateCreated(bag);

  const { INTAKE_START_STATUS_NAME } = await import('./intake.js');
  const start = await query<{ id: string; status_group: string }>(
    `SELECT id::text AS id, status_group::text AS status_group FROM status WHERE lower(name) = lower($1) LIMIT 1`,
    [INTAKE_START_STATUS_NAME],
  );
  if (!start.rows[0]) throw new ApiError('CONFLICT', `There is no "${INTAKE_START_STATUS_NAME}" status to start the work order in.`);

  const actorId = await emailIntakeActorId();
  const description = typeof bag[K.description] === 'string' ? (bag[K.description] as string) : null;
  const str = (k: string) => (typeof bag[k] === 'string' && (bag[k] as string).trim() !== '' ? (bag[k] as string).trim() : null);
  const nte = typeof bag[K.nte] === 'number' ? (bag[K.nte] as number) : null;
  let taskId = '';
  try {
    await withTransaction(async (tx) => {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO task
           (wo_number, ext_name, title, description, client, city, state, trade,
            billing_entity, nte, priority, date_received, home_list_id,
            status_id, status_group, fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::numeric, NULL, $11::date, NULL, $12, $13, $14::jsonb)
         RETURNING id::text AS id`,
        [
          woNumber,
          p.clientWoNumber || woNumber,
          titleOf(description, woNumber),
          description,
          str(K.client),
          str(K.city),
          str(K.state),
          str(K.trade),
          str(K.comp),
          nte,
          String(bag[K.received] ?? '').slice(0, 10) || null,
          start.rows[0].id,
          start.rows[0].status_group,
          JSON.stringify(bag),
        ],
      );
      taskId = ins.rows[0].id;
      await tx.query(
        `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
         VALUES ($1, 'task', $2, 'created', NULL, NULL, $3::jsonb)`,
        [
          actorId,
          taskId,
          JSON.stringify({
            wo_number: woNumber,
            source: 'email',
            email_source: def.name,
            mailbox,
            subject: email.subject.slice(0, 300),
            from: email.from.slice(0, 300),
            ...(warnings.length ? { left_out: warnings } : {}),
          }),
        ],
      );
      // What the email filled, one row per field (Elise, 2026-12-02), so the
      // Logs tab and each field's history show it like any later edit.
      const { logTaskChanges } = await import('./woAudit.js');
      await logTaskChanges(tx, actorId, taskId, intakeFilledChanges(bag), 'email');
    });
  } catch (e) {
    // Another path took the number in between: it is a duplicate, not a fault.
    if ((e as { code?: string }).code === '23505') {
      const d = await existingWo(woNumber);
      return { outcome: 'duplicate', note: `${woNumber} is already in OBI.`, woNumber: d?.wo_number ?? woNumber, taskId: d?.id || null };
    }
    throw e;
  }

  // After the commit, as the other creators do: the create rules, the
  // SharePoint folder, the email kept on the work order, the acceptance.
  {
    const { dispatchAutomations } = await import('./automations.js');
    await dispatchAutomations({ taskId, kind: 'created' }).catch((e: unknown) => warnings.push(`Rules: ${(e as Error).message}`));
    const { fileWorkOrder: fileFolder } = await import('./sharepoint.js');
    await fileFolder(taskId, actorId).catch(() => undefined);
  }
  await keepFiles(taskId, woNumber, actorId, mailbox, email, pdf, p.pdfName).catch((e: unknown) => warnings.push(`Files: ${(e as Error).message}`));
  {
    const { raiseAcceptanceTasks } = await import('./approvals.js');
    await raiseAcceptanceTasks([taskId], actorId, 'email');
  }
  return { outcome: 'created', note: warnings.length ? warnings.join(' · ') : null, woNumber, taskId };
}

/** The email as a pdf (and Trulieve's own pdf), filed "From client" and
    approved as they land, like the files on Add work order. Skipped while
    file storage is off; a failure is a note on the email's row. */
async function keepFiles(
  taskId: string,
  woNumber: string,
  actorId: string,
  mailbox: string,
  email: IntakeEmail,
  pdf: { ref: GmailAttachmentRef; gid: string; token: string } | null,
  pdfName: string,
): Promise<void> {
  const { addSystemAttachment, storageReady } = await import('./attachments.js');
  if (!storageReady()) return;
  const bytes = await emailToPdf({ subject: email.subject, from: email.from, receivedAt: new Date(email.receivedMs), mailbox, text: intakeEmailText(email) });
  await addSystemAttachment(taskId, woNumber, {
    bytes,
    fileName: `Email ${woNumber}.pdf`,
    contentType: 'application/pdf',
    kind: 'client',
    actorId,
    via: 'email_intake',
    approved: true,
  });
  if (pdf) {
    const raw = await getGmailAttachment(pdf.token, pdf.gid, pdf.ref);
    if (raw.length > 0) {
      await addSystemAttachment(taskId, woNumber, {
        bytes: raw,
        fileName: pdfName || pdf.ref.fileName,
        contentType: 'application/pdf',
        kind: 'client',
        actorId,
        via: 'email_intake',
        approved: true,
      });
    }
  }
}

// ── Connect mailbox ─────────────────────────────────────────────────────────

function requireView(user: Admin): void {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
}
function requireEdit(user: Admin): void {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
}

function stateKey(secret?: string): Buffer {
  if (secret) return createHmac('sha256', 'obi-gmail-oauth-state').update(secret).digest();
  if (!config.gmailOAuth) throw new ApiError('CONFLICT', 'GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET are not set on the server');
  return Buffer.from(createHmac('sha256', 'obi-gmail-oauth-state').update(config.gmailOAuth.clientSecret).digest());
}

export function signState(payload: Record<string, unknown>, secret?: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = createHmac('sha256', stateKey(secret)).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** `for` names another flow (services/onCallGoogle.ts); absent = Connect mailbox. */
export function readState(state: string, secret?: string): { uid: string; origin: string; exp: number; for?: string } | null {
  const [body, mac] = state.split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', stateKey(secret)).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { uid?: string; origin?: string; exp?: number; for?: string };
    if (typeof p.uid !== 'string' || typeof p.origin !== 'string' || typeof p.exp !== 'number' || p.exp < Date.now()) return null;
    return { uid: p.uid, origin: p.origin, exp: p.exp, for: p.for };
  } catch {
    return null;
  }
}

/** Where Google may send the person back: this app's own address — the one
    configured, the one the request came in on, or a local dev address. */
export function allowedOrigin(origin: string, requestHost: string | null): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.origin !== origin) return false;
  if (origin === config.webOrigin) return true;
  if (requestHost && u.host === requestHost && u.protocol === 'https:') return true;
  if (!config.isProduction && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
  return false;
}

export async function startGmailConnect(user: Admin, input: { origin: string; mailbox: string | null; host: string | null }): Promise<{ url: string }> {
  requireEdit(user);
  if (!gmailOAuthReady()) throw new ApiError('CONFLICT', 'GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET are not set on the server');
  if (!allowedOrigin(input.origin, input.host)) throw badRequest('Connect mailbox can only be started from OBI itself');
  const state = signState({ uid: user.id, origin: input.origin, exp: Date.now() + 10 * 60_000, n: randomBytes(8).toString('hex') });
  return { url: gmailConsentUrl(input.origin + GMAIL_OAUTH_CALLBACK_PATH, state, input.mailbox) };
}

/** Google's redirect back. Answers the page to send the person to. */
export async function finishGmailConnect(user: Admin, input: { code?: string; state?: string; error?: string }): Promise<string> {
  const back = (qs: Record<string, string>) => `/admin/integrations?${new URLSearchParams(qs).toString()}#email-intake`;
  if (input.error) return back({ mailbox_error: input.error === 'access_denied' ? 'Google sign-in was cancelled.' : `Google said: ${input.error}` });
  const st = input.state ? readState(input.state) : null;
  if (!st || st.for || st.uid !== user.id) return back({ mailbox_error: 'That sign-in link expired or was started by someone else. Press Connect mailbox again.' });
  try {
    requireEdit(user);
    if (!input.code) return back({ mailbox_error: 'Google sent no code back.' });
    const got = await exchangeGmailCode(input.code, st.origin + GMAIL_OAUTH_CALLBACK_PATH);
    const before = await query<{ email: string }>(`SELECT email FROM gmail_mailbox WHERE email = $1`, [got.email]);
    await query(
      `INSERT INTO gmail_mailbox (email, refresh_token_enc, scope, connected_by, connected_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (email) DO UPDATE SET refresh_token_enc = EXCLUDED.refresh_token_enc, scope = EXCLUDED.scope,
              connected_by = EXCLUDED.connected_by, connected_at = now(), last_error = NULL, last_error_at = NULL`,
      [got.email, sealToken(got.refreshToken), got.scope, user.id],
    );
    forgetGmailAccess(got.email);
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: `gmail:${got.email}`,
      action: 'gmail_mailbox_connected',
      before: before.rows[0] ? { name: got.email, connected: true } : null,
      after: { name: got.email, connected: true, reconnected: Boolean(before.rows[0]) },
    });
    return back({ mailbox: got.email });
  } catch (e) {
    return back({ mailbox_error: (e as Error).message });
  }
}

export async function disconnectMailbox(user: Admin, email: string): Promise<EmailIntakeMailbox[]> {
  requireEdit(user);
  const r = await query(`DELETE FROM gmail_mailbox WHERE email = $1`, [email.toLowerCase()]);
  if (!r.rowCount) throw notFound('That mailbox is not connected');
  forgetGmailAccess(email.toLowerCase());
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: `gmail:${email.toLowerCase()}`,
    action: 'gmail_mailbox_disconnected',
    before: { name: email.toLowerCase(), connected: true },
    after: { name: email.toLowerCase(), connected: false },
  });
  return listMailboxes();
}

async function listMailboxes(): Promise<EmailIntakeMailbox[]> {
  const r = await query<{ email: string; by: string | null; connected_at: Date; last_error: string | null }>(
    `SELECT m.email, p.display_name AS by, m.connected_at, m.last_error
       FROM gmail_mailbox m LEFT JOIN principal p ON p.id = m.connected_by ORDER BY m.email`,
  );
  return r.rows.map((x) => ({ email: x.email, connected_by: x.by, connected_at: new Date(x.connected_at).toISOString(), last_error: x.last_error }));
}

// ── The panel ───────────────────────────────────────────────────────────────

export function parseSource(raw: string): EmailIntakeSource {
  if (!(EMAIL_INTAKE_SOURCES as readonly string[]).includes(raw)) throw notFound('That email source does not exist');
  return raw as EmailIntakeSource;
}

export async function emailIntakeOverview(user: Admin, source: EmailIntakeSource): Promise<EmailIntakeOverview> {
  requireView(user);
  const def = EMAIL_INTAKE[source];
  const [mailboxes, row, enabled, counts, recent] = await Promise.all([
    listMailboxes(),
    query<{ mailbox: string | null; last_run_at: Date | null; last_run_ok: boolean | null; last_run_note: string | null }>(
      `SELECT mailbox, last_run_at, last_run_ok, last_run_note FROM email_intake_setting WHERE source = $1`,
      [source],
    ),
    integrationOnNow(def.integration),
    query<{ outcome: EmailIntakeOutcome; n: string }>(
      `SELECT outcome, count(*)::text AS n FROM email_intake_message
        WHERE source = $1 AND processed_at > now() - interval '30 days' GROUP BY outcome`,
      [source],
    ),
    query<{
      id: string;
      received_at: Date | null;
      subject: string | null;
      outcome: EmailIntakeOutcome;
      wo_number: string | null;
      task_wo: string | null;
      note: string | null;
      processed_at: Date;
    }>(
      `SELECT m.id::text AS id, m.received_at, m.subject, m.outcome, m.wo_number, t.wo_number AS task_wo, m.note, m.processed_at
         FROM email_intake_message m LEFT JOIN task t ON t.id = m.task_id AND t.deleted_at IS NULL
        WHERE m.source = $1 ORDER BY m.processed_at DESC LIMIT 15`,
      [source],
    ),
  ]);
  const s = row.rows[0] ?? null;
  const mailbox = mailboxOf(source, s);
  const c: Record<EmailIntakeOutcome, number> = { created: 0, duplicate: 0, skipped: 0, error: 0 };
  for (const x of counts.rows) c[x.outcome] = Number(x.n);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    oauth_set: gmailOAuthReady(),
    mailboxes,
    source: {
      source,
      name: def.name,
      enabled,
      rule: def.rule,
      mailbox,
      mailbox_connected: mailboxes.some((m) => m.email === mailbox),
      last_run_at: iso(s?.last_run_at ?? null),
      last_run_note: s?.last_run_note ?? null,
      last_run_ok: s?.last_run_ok ?? null,
      counts: c,
      recent: recent.rows.map(
        (x): EmailIntakeMessageRow => ({
          id: x.id,
          received_at: iso(x.received_at),
          subject: x.subject ?? '',
          outcome: x.outcome,
          wo_number: x.wo_number,
          task_wo: x.task_wo,
          note: x.note,
          processed_at: new Date(x.processed_at).toISOString(),
        }),
      ),
    },
    can: { edit: allowFor(user)(INTEGRATIONS_PERM_KEY, 'edit') },
  };
}

export async function setSourceMailbox(user: Admin, source: EmailIntakeSource, mailbox: string | null): Promise<EmailIntakeOverview> {
  requireEdit(user);
  const want = mailbox ? mailbox.trim().toLowerCase() : null;
  if (want && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(want)) throw badRequest('That is not an email address');
  const before = await settingRow(source);
  await query(
    `INSERT INTO email_intake_setting (source, mailbox, updated_by, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (source) DO UPDATE SET mailbox = EXCLUDED.mailbox, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [source, want, user.id],
  );
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: EMAIL_INTAKE[source].integration,
    action: 'email_intake_mailbox_set',
    before: { name: EMAIL_INTAKE[source].name, mailbox: mailboxOf(source, before) },
    after: { name: EMAIL_INTAKE[source].name, mailbox: mailboxOf(source, { mailbox: want }) },
  });
  return emailIntakeOverview(user, source);
}

export async function checkSourceNow(user: Admin, source: EmailIntakeSource): Promise<EmailIntakeOverview> {
  requireEdit(user);
  await runEmailIntake('manual', source);
  return emailIntakeOverview(user, source);
}

/** Read this email again on the next run: its row is forgotten and, for a
    source with a queue label, the label is put back on it in Gmail. */
export async function retryIntakeMessage(user: Admin, source: EmailIntakeSource, id: string): Promise<EmailIntakeOverview> {
  requireEdit(user);
  const def = EMAIL_INTAKE[source];
  const r = await query<{ mailbox: string; gmail_id: string; subject: string | null; outcome: string }>(
    `SELECT mailbox, gmail_id, subject, outcome FROM email_intake_message WHERE id = $1::uuid AND source = $2`,
    [id, source],
  );
  const row = r.rows[0];
  if (!row) throw notFound('That email is not on file');
  if (row.outcome === 'created') throw badRequest('That email already made a work order');
  if (def.queueLabel) {
    const box = await query<{ refresh_token_enc: string }>(`SELECT refresh_token_enc FROM gmail_mailbox WHERE email = $1`, [row.mailbox]);
    if (!box.rows[0]) throw badRequest(`The mailbox ${row.mailbox} is not connected`);
    const token = await gmailAccessToken(row.mailbox, box.rows[0].refresh_token_enc);
    const labels = await listGmailLabels(token);
    const spec = EMAIL_INTAKE_LABELS[def.queueLabel];
    const queue = labels.find((l) => spec.ids.includes(l.id)) ?? labels.find((l) => spec.names.map((n) => n.toLowerCase()).includes(l.name.toLowerCase()));
    if (!queue) throw badRequest(`There is no "${spec.names[0]}" label in ${row.mailbox}`);
    await modifyGmailLabels(token, row.gmail_id, [queue.id], []);
  }
  await query(`DELETE FROM email_intake_message WHERE id = $1::uuid`, [id]);
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: def.integration,
    action: 'email_intake_retried',
    before: { name: def.name, subject: row.subject, outcome: row.outcome },
    after: { name: def.name, subject: row.subject, outcome: 'queued again' },
  });
  return emailIntakeOverview(user, source);
}

/** Admin › Integrations' "set up?" line for an email source. */
export async function emailIntakeConfigured(source: EmailIntakeSource): Promise<{ configured: boolean; note: string }> {
  if (!gmailOAuthReady()) return { configured: false, note: 'GMAIL_OAUTH_CLIENT_ID / GMAIL_OAUTH_CLIENT_SECRET are not set on the server.' };
  try {
    const mailbox = mailboxOf(source, await settingRow(source));
    const r = await query<{ last_error: string | null }>(`SELECT last_error FROM gmail_mailbox WHERE email = $1`, [mailbox]);
    if (!r.rows[0]) return { configured: false, note: `Reads ${mailbox}, which is not connected yet.` };
    if (r.rows[0].last_error) return { configured: false, note: `Reads ${mailbox}: ${r.rows[0].last_error}` };
    return { configured: true, note: `Reads ${mailbox} · ${EMAIL_INTAKE[source].rule}` };
  } catch {
    return { configured: false, note: 'Email intake tables are not there yet (migration 0171).' };
  }
}
