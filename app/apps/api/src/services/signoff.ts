// 0070 · Sign-off sheets.
//
// The blank sheet is generated the moment the work order is assigned to a
// dispatcher (`Assignee` set, on any write path — services/automations.ts
// calls ensureSignoff after every commit) and kept as the newest
// `wo_signoff` row; the '21. Comp' entity picks the drawing, the
// client's work order number and the service address are printed. Share
// texts the technician a download link through Quo — by API when
// QUO_API_KEY / QUO_FROM_NUMBER are set, otherwise by opening the Quo app on
// the dispatcher's PC with the text pre-filled. The signed copy comes back as
// a text with a file: Quo's message.received webhook lands here, the sender's
// number is matched to the sheets shared with it, and the file is filed as a
// 'signoff' attachment (0061, quarantined until a reviewer approves — rule
// 1.3.1) with '24. Sign-Off Link' pointing at it. A number holding more than
// one open sheet parks the file in `wo_signoff_reply` until a person says
// which work order it belongs to.
//
// 0156 (Elise, 2026-11-17): the sheet is also a FORM. The link texted as
// "Form link" opens /signoff/<token> in the web app (no sign-in, the token is
// the credential, like the PDF's): the manager types their name (and an
// EMCOR closeout number) and signs with a finger; Submit draws the signed PDF
// in the entity's design (lib/signoffPdf.ts), files it on the work order as a
// sign-off file APPROVED as it lands (Drive, named SO1…) and — through the
// same path an approval takes — copies it to the work order's SharePoint
// folder when that integration copies files. A sheet is signed on the form
// once; a new sheet (new token) is how it is signed again.
//
// Nothing here writes to a client system; Quo is our own line.

import { randomBytes } from 'node:crypto';
import { del, get, put } from '@vercel/blob';
import {
  ATTACHMENT_ALLOWED_TYPES,
  ATTACHMENT_MAX_BYTES,
  SIGNOFF_ENTITY_NAMES,
  SIGNOFF_LOW_RATING_NOTICE_KIND,
  SIGNOFF_RATING_MAX,
  SIGNOFF_PERM_KEY,
  SIGNOFF_SIGNATURE_MAX_BYTES,
  SIGNOFF_TOKEN_RE,
  VISIT_MIRROR_KEYS,
  normalizePhone,
  signoffFormMessageText,
  signoffFormPath,
  signoffFormProblem,
  signoffLayoutFor,
  signoffMessageText,
  signoffPublicPath,
  signoffRatingNoticeTitle,
  signoffRatingSeats,
  type SignoffFormSubmit,
  type SignoffFormView,
  type SignoffLayout,
  type SignoffReply,
  type SignoffShare,
  type SignoffShareInput,
  type SignoffShareResult,
  type SignoffTechnician,
  type WoSignoff,
  type WoSignoffResponse,
} from '@theone/shared';
import { config } from '../config.js';
import { query, withTransaction } from '../db.js';
import type { Queryable } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { fetchQuoMedia, quoApiReady, sendQuoText } from '../lib/quoApi.js';
import { renderSignoffSheet } from '../lib/signoffPdf.js';
import type { ActingPrincipal } from './activity.js';
import { addSystemAttachment, storageReady } from './attachments.js';
import { notify } from './notices.js';
import { dispatchAutomations } from './automations.js';
import { allowFor, requirePerm } from './permissions.js';
import { serviceActorId } from './serviceActors.js';
import { changed, logTaskChanges, type TaskChange } from './woAudit.js';

const K_ADDRESS = '17. Address';
const K_LINK = '24. Sign-Off Link';
/** How long a shared sheet keeps matching replies from that number. */
const REPLY_WINDOW_DAYS = 45;

function blobToken(): string {
  const t = process.env.BLOB_READ_WRITE_TOKEN;
  if (!t) throw conflict('File storage is not connected to this environment yet, so sheets cannot be generated', { code: 'ATTACHMENT_STORAGE_MISSING' });
  return t;
}

const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// ── Reading ──────────────────────────────────────────────────────────────────

interface Facts {
  id: string;
  wo_number: string;
  ext_name: string | null;
  billing_entity: string | null;
  client: string | null;
  address: string | null;
  fields: Record<string, unknown>;
}

async function facts(q: Queryable, taskId: string): Promise<Facts> {
  const res = await q.query<Facts>(
    `SELECT id::text AS id, wo_number, ext_name, billing_entity, client,
            fields->>$2 AS address, fields
       FROM task WHERE id = $1 AND deleted_at IS NULL`,
    [taskId, K_ADDRESS],
  );
  if (!res.rows[0]) throw notFound('Work order not found');
  return { ...res.rows[0], fields: res.rows[0].fields ?? {} };
}

/** What the sheet prints: the client's number first, ours as the fallback. */
function refOf(f: Facts): string {
  return (f.ext_name ?? '').trim() || f.wo_number;
}

function layoutOf(f: Facts): SignoffLayout | null {
  return signoffLayoutFor(f.billing_entity, f.client);
}

interface SheetRow {
  id: string;
  layout: SignoffLayout;
  entity: string | null;
  wo_ref: string;
  address: string | null;
  storage_key: string;
  token: string;
  created_by_id: string | null;
  created_by_name: string | null;
  created_at: Date | string;
  signed_attachment_id: string | null;
  signed_at: Date | string | null;
  signed_name: string | null;
  signed_via: 'form' | 'text' | null;
}

const SHEET_SQL = `
  SELECT g.id::text AS id, g.layout, g.entity, g.wo_ref, g.address, g.storage_key, g.token,
         g.created_by::text AS created_by_id, p.display_name AS created_by_name,
         g.created_at, g.signed_attachment_id::text AS signed_attachment_id, g.signed_at,
         g.signed_name, g.signed_via
    FROM wo_signoff g LEFT JOIN principal p ON p.id = g.created_by`;

async function currentSheet(q: Queryable, taskId: string): Promise<SheetRow | null> {
  const res = await q.query<SheetRow>(
    `${SHEET_SQL} WHERE g.task_id = $1 AND g.superseded_at IS NULL ORDER BY g.created_at DESC LIMIT 1`,
    [taskId],
  );
  return res.rows[0] ?? null;
}

/** The PDF shares of one sheet (`signoffId`), or every form-link share on the
    work order (`taskId`, 0116). */
async function sharesOf(by: { signoffId: string } | { taskId: string }): Promise<SignoffShare[]> {
  const where = 'signoffId' in by ? `s.signoff_id = $1 AND s.kind = 'pdf'` : `s.task_id = $1 AND s.kind = 'link'`;
  const res = await query<{ id: string; vendor_id: string | null; tech_name: string | null; phone: string; channel: 'quo_api' | 'quo_app'; kind: 'pdf' | 'link'; sent_by_id: string | null; sent_by_name: string | null; sent_at: Date }>(
    `SELECT s.id::text AS id, s.vendor_id::text AS vendor_id, s.tech_name, s.phone, s.channel, s.kind,
            s.sent_by::text AS sent_by_id, p.display_name AS sent_by_name, s.sent_at
       FROM wo_signoff_share s LEFT JOIN principal p ON p.id = s.sent_by
      WHERE ${where} ORDER BY s.sent_at DESC`,
    ['signoffId' in by ? by.signoffId : by.taskId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    vendor_id: r.vendor_id,
    tech_name: r.tech_name,
    phone: r.phone,
    channel: r.channel,
    kind: r.kind,
    sent_by: r.sent_by_id ? { id: r.sent_by_id, name: r.sent_by_name ?? 'Unknown' } : null,
    sent_at: iso(r.sent_at)!,
  }));
}

function publicUrl(token: string): string {
  return `${config.linkOrigin}${signoffPublicPath(token)}`;
}

/** 0156: the sign-off form the manager signs on (the web app's page). */
function formUrl(token: string): string {
  return `${config.linkOrigin}${signoffFormPath(token)}`;
}

async function present(row: SheetRow, f: Facts): Promise<WoSignoff> {
  return {
    id: row.id,
    layout: row.layout,
    entity_name: SIGNOFF_ENTITY_NAMES[row.layout] ?? row.entity,
    wo_ref: row.wo_ref,
    address: row.address,
    created_by: row.created_by_id ? { id: row.created_by_id, name: row.created_by_name ?? 'Unknown' } : null,
    created_at: iso(row.created_at)!,
    stale: row.wo_ref !== refOf(f) || (row.address ?? '') !== (f.address ?? '') || row.layout !== layoutOf(f),
    url: publicUrl(row.token),
    shares: await sharesOf({ signoffId: row.id }),
    signed_attachment_id: row.signed_attachment_id,
    signed_at: iso(row.signed_at),
    signed_name: row.signed_name,
    signed_via: row.signed_via,
    form_url: formUrl(row.token),
  };
}

/** Everyone the sheet could go to: the hired technicians with a number, and
    the technicians named on visits — one entry per phone number. */
async function techniciansOf(taskId: string, f: Facts): Promise<SignoffTechnician[]> {
  const out: SignoffTechnician[] = [];
  const seen = new Set<string>();
  const push = (t: Omit<SignoffTechnician, 'key'>) => {
    if (seen.has(t.phone)) return;
    seen.add(t.phone);
    out.push({ key: `${t.vendor_id ?? 'visit'}:${t.phone}`, ...t });
  };
  const hired = await query<{ vendor_id: string; name: string; phone: string | null; phones: string[] | null }>(
    `SELECT v.id::text AS vendor_id, v.name, v.phone,
            (SELECT array_agg(ph.display ORDER BY ph.position) FROM vendor_phone ph WHERE ph.vendor_id = v.id) AS phones
       FROM wo_technician w JOIN vendor v ON v.id = w.vendor_id
      WHERE w.task_id = $1 AND w.released_at IS NULL AND v.deleted_at IS NULL
      ORDER BY w.hired_at`,
    [taskId],
  );
  for (const h of hired.rows) {
    for (const raw of [h.phone, ...(h.phones ?? [])]) {
      const phone = normalizePhone(raw);
      if (phone) push({ vendor_id: h.vendor_id, name: h.name, phone, source: 'Hired on this work order' });
    }
  }
  const visits = await query<{ tech_name: string | null; tech_phone: string | null; seq: number }>(
    `SELECT tech_name, tech_phone, seq FROM (
       SELECT tech_name, tech_phone, seq, 0::bigint AS n FROM wo_visit WHERE task_id = $1
       UNION ALL
       SELECT x.t->>'name', x.t->>'phone', v.seq, x.n
         FROM wo_visit v, jsonb_array_elements(v.extra_techs) WITH ORDINALITY AS x(t, n) WHERE v.task_id = $1
     ) q WHERE tech_phone IS NOT NULL ORDER BY seq DESC, n`,
    [taskId],
  );
  for (const v of visits.rows) {
    const phone = normalizePhone(v.tech_phone);
    if (phone) push({ vendor_id: null, name: v.tech_name?.trim() || 'Technician', phone, source: `Visit ${v.seq}` });
  }
  const mirrorPhone = normalizePhone(String(f.fields[VISIT_MIRROR_KEYS.techPhone] ?? ''));
  if (mirrorPhone) {
    push({ vendor_id: null, name: String(f.fields[VISIT_MIRROR_KEYS.techName] ?? '').trim() || 'Technician', phone: mirrorPhone, source: 'Latest visit' });
  }
  return out;
}

async function openRepliesFor(taskId: string): Promise<SignoffReply[]> {
  const res = await query<{ id: string; phone: string; tech_name: string | null; file_name: string; content_type: string; body: string | null; received_at: Date }>(
    `SELECT id::text AS id, phone, tech_name, file_name, content_type, body, received_at
       FROM wo_signoff_reply
      WHERE resolved_at IS NULL AND dismissed_at IS NULL AND $1::uuid = ANY(candidate_task_ids)
      ORDER BY received_at DESC`,
    [taskId],
  );
  return res.rows.map((r) => ({ ...r, received_at: iso(r.received_at)! }));
}

function canWrite(actor: ActingPrincipal): boolean {
  const allow = allowFor(actor);
  return allow('work_orders', 'edit') && allow(SIGNOFF_PERM_KEY, 'edit');
}

/** M26 (UAT Wave D): drawing a sheet is a check-in / check-out job — anyone
    with `work_orders/fields/cico` edit may Generate one, whatever their grant
    on the Sign-Off Link field itself (which only the signed copy writes). */
const CICO_SECTION_KEY = 'work_orders/fields/cico';

function canGenerate(actor: ActingPrincipal): boolean {
  return allowFor(actor)(CICO_SECTION_KEY, 'edit');
}

function requireGenerate(actor: ActingPrincipal): void {
  requirePerm(actor, CICO_SECTION_KEY, 'edit', 'You cannot edit check-in / check-out');
}

function requireWrite(actor: ActingPrincipal): void {
  requirePerm(actor, 'work_orders', 'edit', 'You cannot edit work orders');
  requirePerm(actor, SIGNOFF_PERM_KEY, 'edit', 'You cannot manage sign-off sheets');
}

export async function getSignoff(taskId: string, actor: ActingPrincipal): Promise<WoSignoffResponse> {
  requirePerm(actor, 'work_orders', 'view', 'You cannot view work orders');
  requirePerm(actor, SIGNOFF_PERM_KEY, 'view', 'You cannot view sign-off sheets');
  const f = await facts({ query }, taskId);
  const row = await currentSheet({ query }, taskId);
  const writable = canWrite(actor);
  const layout = layoutOf(f);
  return {
    signoff: row ? await present(row, f) : null,
    form_link: row ? formUrl(row.token) : null,
    link_shares: await sharesOf({ taskId }),
    layout,
    technicians: await techniciansOf(taskId, f),
    replies: await openRepliesFor(taskId),
    can: { generate: canGenerate(actor), share: writable },
    storage_ready: storageReady(),
    quo_api_ready: quoApiReady(),
  };
}

// ── Generating ───────────────────────────────────────────────────────────────

async function logSignoff(q: Queryable, actorId: string, taskId: string, action: string, signoffId: string | null, after: Record<string, unknown>): Promise<void> {
  await q.query(
    `INSERT INTO activity_log (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, 'task', $2, $3, $4, NULL, $5::jsonb)`,
    [actorId, taskId, action, signoffId ? `signoff:${signoffId}` : null, JSON.stringify(after)],
  );
}

/** Draw, store and record a fresh blank sheet; the previous one is superseded. */
async function generate(taskId: string, actorId: string, via: 'button' | 'assignment'): Promise<SheetRow> {
  const token = blobToken();
  const f = await facts({ query }, taskId);
  const layout = layoutOf(f);
  if (!layout) {
    throw badRequest(`Set Comp on the work order first — ${f.billing_entity ? `"${f.billing_entity}" has no sign-off sheet` : 'the sheet is drawn in the billing entity\'s branding'}`);
  }
  const wo_ref = refOf(f);
  const bytes = await renderSignoffSheet({ layout, wo_ref, address: f.address });
  const safeWo = f.wo_number.replace(/[^A-Za-z0-9._-]+/g, '-');
  const pathname = `work-orders/${safeWo}/signoff/${Date.now()}-blank.pdf`;
  const blob = await put(pathname, Buffer.from(bytes), { access: 'private', token, contentType: 'application/pdf', addRandomSuffix: false });
  const linkToken = randomBytes(24).toString('base64url');

  return withTransaction(async (tx) => {
    // The task row is locked FIRST, before the sheet rows: their foreign key
    // takes a KEY SHARE on it, and under FOR UPDATE two sheets drawn at once
    // — or a sheet and a visit — would each hold that share and wait for the
    // other's to lift before upgrading, a deadlock Postgres settles by
    // aborting one. The lock is FOR NO KEY UPDATE now (why: woFieldValues.ts),
    // which a KEY SHARE never blocks; the order stays as belt and braces. The
    // bag is read here, not taken from `f`: the pool read above is fine for
    // drawing the sheet, but the write merges over the row as it is now
    // (W3-3).
    const locked = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!locked.rows[0]) throw notFound('Work order not found');
    const bag = locked.rows[0].fields ?? {};
    const old = await tx.query<{ id: string; storage_key: string }>(
      `UPDATE wo_signoff SET superseded_at = now() WHERE task_id = $1 AND superseded_at IS NULL RETURNING id::text AS id, storage_key`,
      [taskId],
    );
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO wo_signoff (task_id, layout, entity, wo_ref, address, storage_key, token, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
      [taskId, layout, f.billing_entity, wo_ref, f.address, blob.pathname, linkToken, actorId],
    );
    await logSignoff(tx, actorId, taskId, 'signoff_generated', ins.rows[0].id, {
      layout, entity: f.billing_entity, wo_ref, address: f.address, via, replaced: old.rows.map((r) => r.id),
    });
    // The field shows the sheet from the start: its sign-off form (0156)
    // until the signed copy replaces it (fileSignedCopy).
    const before = bag[K_LINK] ?? null;
    const link = formUrl(linkToken);
    if (changed(before, link)) {
      await tx.query(`UPDATE task SET fields = $2::jsonb, updated_at = now() WHERE id = $1`, [taskId, JSON.stringify({ ...bag, [K_LINK]: link })]);
      await logTaskChanges(tx, actorId, taskId, [{ field: `fields.${K_LINK}`, before, after: link }], 'signoff');
    }
    const res = await tx.query<SheetRow>(`${SHEET_SQL} WHERE g.id = $1`, [ins.rows[0].id]);
    // The old blank is of no use to anyone; its link dies with the row's
    // superseded_at, and the bytes go once the row is safely replaced.
    for (const o of old.rows) {
      try { await del(o.storage_key, { token }); } catch { /* already gone */ }
    }
    return res.rows[0];
  }).catch(async (err: unknown) => {
    // Nothing recorded the upload: the blank drawn above would sit orphaned
    // in the store (the work order was trashed meanwhile, or the transaction
    // failed for any other reason), so it goes before the error does.
    try { await del(blob.pathname, { token }); } catch { /* best effort */ }
    throw err;
  });
}

/** The button: a new sheet, or a fresh one when the details changed. */
export async function generateSignoff(taskId: string, actor: ActingPrincipal): Promise<WoSignoffResponse> {
  requireGenerate(actor);
  await generate(taskId, actor.id, 'button');
  return getSignoff(taskId, actor);
}

/**
 * The hook: called after any commit that assigned the work order to a
 * dispatcher. Makes the sheet when there is none yet and the pieces are in
 * place (Comp set, storage connected); never throws — an assignment must not
 * fail because the sheet could not be drawn.
 */
export async function ensureSignoff(taskId: string, actorId: string): Promise<void> {
  try {
    if (!storageReady()) return;
    if (await currentSheet({ query }, taskId)) return;
    const f = await facts({ query }, taskId);
    if (!layoutOf(f)) return;
    await generate(taskId, actorId, 'assignment');
  } catch (err) {
    console.warn(`[signoff] could not generate the sheet for ${taskId}: ${(err as Error).message}`);
  }
}

// ── Reading the blank ────────────────────────────────────────────────────────

export interface SheetFile { stream: ReadableStream; fileName: string }

async function streamOf(storageKey: string): Promise<ReadableStream> {
  const blob = await get(storageKey, { access: 'private', token: blobToken() });
  if (!blob || blob.statusCode !== 200 || !blob.stream) throw notFound('That sheet is no longer in storage');
  return blob.stream;
}

export async function readSignoffFile(taskId: string, actor: ActingPrincipal): Promise<SheetFile> {
  requirePerm(actor, 'work_orders', 'view', 'You cannot view work orders');
  requirePerm(actor, SIGNOFF_PERM_KEY, 'view', 'You cannot view sign-off sheets');
  const row = await currentSheet({ query }, taskId);
  if (!row) throw notFound('No sign-off sheet has been generated for this work order');
  return { stream: await streamOf(row.storage_key), fileName: `Signoff-${row.wo_ref.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf` };
}

/** The technician's download. The token is the whole credential; a
    superseded sheet's link answers 404 so a stale address cannot be signed. */
export async function publicSignoffFile(token: string): Promise<SheetFile> {
  if (!SIGNOFF_TOKEN_RE.test(token)) throw notFound('No such sheet');
  const res = await query<{ storage_key: string; wo_ref: string }>(
    `SELECT storage_key, wo_ref FROM wo_signoff WHERE token = $1 AND superseded_at IS NULL`,
    [token],
  );
  const row = res.rows[0];
  if (!row) throw notFound('No such sheet');
  return { stream: await streamOf(row.storage_key), fileName: `Signoff-${row.wo_ref.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf` };
}

// ── Sharing ──────────────────────────────────────────────────────────────────

export async function shareSignoff(taskId: string, input: SignoffShareInput, actor: ActingPrincipal): Promise<SignoffShareResult> {
  requireWrite(actor);
  const phone = normalizePhone(input.phone);
  if (!phone) throw badRequest('That is not a phone number we can text', { field: 'phone' });
  const kind = input.kind ?? 'pdf';

  // 0156: the form link is OBI's own sign-off form for the current sheet
  // (0116 sent the entity's Paperform), so a sheet is drawn first when there
  // is none.
  let row: SheetRow | null = null;
  let text: string;
  let link: string | null = null;
  if (kind === 'link') {
    const f = await facts({ query }, taskId);
    const layout = layoutOf(f);
    if (!layout) {
      throw badRequest('Set the Comp (billing entity) first — it picks which form the link opens', { code: 'SIGNOFF_NO_FORM' });
    }
    row = await currentSheet({ query }, taskId);
    if (!row) row = await generate(taskId, actor.id, 'button');
    link = formUrl(row.token);
    text = signoffFormMessageText(SIGNOFF_ENTITY_NAMES[row.layout] ?? row.entity, row.wo_ref, row.address, link);
  } else {
    row = await currentSheet({ query }, taskId);
    if (!row) row = await generate(taskId, actor.id, 'button');
    text = signoffMessageText(SIGNOFF_ENTITY_NAMES[row.layout] ?? row.entity, row.wo_ref, row.address, publicUrl(row.token));
  }

  let channel: 'quo_api' | 'quo_app';
  let quoMessageId: string | null = null;
  let sms: string | null = null;
  if (quoApiReady()) {
    const sent = await sendQuoText(phone, text);
    channel = 'quo_api';
    quoMessageId = sent.id;
  } else {
    channel = 'quo_app';
    sms = `sms:${phone}?body=${encodeURIComponent(text)}`;
  }

  const techName = (input.tech_name ?? '').trim() || null;
  await withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO wo_signoff_share (signoff_id, task_id, vendor_id, tech_name, phone, channel, quo_message_id, sent_by, kind)
       VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8, $9)`,
      [kind === 'pdf' ? row?.id ?? null : null, taskId, input.vendor_id ?? null, techName, phone, channel, quoMessageId, actor.id, kind],
    );
    await logSignoff(tx, actor.id, taskId, 'signoff_shared', row?.id ?? null, {
      phone, tech_name: techName, vendor_id: input.vendor_id ?? null, channel, quo_message_id: quoMessageId,
      kind, ...(link ? { link } : {}),
    });
  });
  return { ...(await getSignoff(taskId, actor)), channel, sms };
}

// ── The signed copy coming back ──────────────────────────────────────────────

function quoActorId(): Promise<string> {
  return serviceActorId('Quo', 'QU');
}

/** File a signed copy on the work order and point the field at it. A copy
    signed on the form (0156) is filed approved, against that sheet. */
async function fileSignedCopy(
  taskId: string,
  src: { bytes?: Buffer; storageKey?: string; byteSize?: number; fileName: string; contentType: string },
  actorId: string,
  via: string,
  extra: Record<string, unknown>,
  opts: { approved?: boolean; sheetId?: string } = {},
): Promise<string> {
  const f = await facts({ query }, taskId);
  const attachment = await addSystemAttachment(taskId, f.wo_number, {
    bytes: src.bytes,
    storageKey: src.storageKey,
    byteSize: src.byteSize,
    fileName: src.fileName,
    contentType: src.contentType,
    kind: 'signoff',
    actorId,
    via,
    approved: opts.approved,
  });
  const link = `${config.linkOrigin}/api/work-orders/${encodeURIComponent(f.wo_number)}/attachments/${attachment.id}`;
  let changes: TaskChange[] = [];
  await withTransaction(async (tx) => {
    // The bag as the row holds it now, locked FOR NO KEY UPDATE for this
    // write (W3-3; the strength is explained in woFieldValues.ts) — `f` was
    // read on the pool for the attachment's file path only. Task row first,
    // sheet row second: the order generate() takes, so the two never wait on
    // each other.
    const locked = await tx.query<{ fields: Record<string, unknown> | null }>(
      `SELECT fields FROM task WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
      [taskId],
    );
    if (!locked.rows[0]) throw notFound('Work order not found');
    const bag = locked.rows[0].fields ?? {};
    const sheet = await tx.query<{ id: string }>(
      `UPDATE wo_signoff
          SET signed_attachment_id = $2, signed_at = now(),
              signed_via = CASE WHEN $3::text = 'form' THEN 'form' ELSE COALESCE(signed_via, 'text') END
        WHERE task_id = $1 AND (CASE WHEN $4::uuid IS NULL THEN superseded_at IS NULL ELSE id = $4::uuid END)
        RETURNING id::text AS id`,
      [taskId, attachment.id, via, opts.sheetId ?? null],
    );
    const before = bag[K_LINK] ?? null;
    if (changed(before, link)) {
      const merged = { ...bag, [K_LINK]: link };
      await tx.query(`UPDATE task SET fields = $2::jsonb, updated_at = now() WHERE id = $1`, [taskId, JSON.stringify(merged)]);
      changes = [{ field: `fields.${K_LINK}`, before, after: link }];
      await logTaskChanges(tx, actorId, taskId, changes, 'signoff');
    }
    await logSignoff(tx, actorId, taskId, 'signoff_received', sheet.rows[0]?.id ?? null, {
      attachment_id: attachment.id, file_name: attachment.file_name, content_type: attachment.content_type, via, ...extra,
    });
  });
  if (changes.length) await dispatchAutomations({ taskId, kind: 'changed', changes });
  return attachment.id;
}

/** The work orders a number holds an open sheet for, newest share first. */
// (open = shared, current, and not signed more than two days ago)
async function candidatesFor(phone: string): Promise<string[]> {
  const res = await query<{ task_id: string }>(
    `SELECT s.task_id::text AS task_id
       FROM wo_signoff_share s
       JOIN wo_signoff g ON g.id = s.signoff_id
       JOIN task t ON t.id = s.task_id
      WHERE s.phone = $1 AND g.superseded_at IS NULL AND t.deleted_at IS NULL
        -- a sheet stays matchable for two days after its first signed page,
        -- so a second photo of the same sheet lands on the same work order
        AND (g.signed_at IS NULL OR g.signed_at > now() - interval '2 days')
        AND s.sent_at > now() - make_interval(days => $2::int)
      GROUP BY s.task_id ORDER BY MAX(s.sent_at) DESC`,
    [phone, REPLY_WINDOW_DAYS],
  );
  return res.rows.map((r) => r.task_id);
}

export type SignoffInboundOutcome =
  | { handled: false; reason: string }
  | { handled: true; signoff: 'filed' | 'held'; task_ids: string[]; files: number };

/**
 * Quo's `message.received`. Both payload generations are read: the legacy
 * one (`data.object.from / body / media`) and the versioned one
 * (`data.resource.text / media`, `data.context.senderIdentifier`). A text
 * with no file, or from a number that holds no open sheet, is acknowledged
 * and ignored — Quo must not retry it.
 */
export async function onInboundMessage(data: { object?: Record<string, unknown>; resource?: Record<string, unknown>; context?: Record<string, unknown> } | undefined): Promise<SignoffInboundOutcome> {
  const obj = data?.object ?? data?.resource ?? {};
  const ctx = data?.context ?? {};
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  const direction = str(obj.direction);
  if (direction && direction !== 'incoming') return { handled: false, reason: 'not an incoming message' };
  const from = normalizePhone(str(obj.from) ?? str(ctx.senderIdentifier));
  if (!from) return { handled: false, reason: 'message has no sender number' };
  const media = Array.isArray(obj.media) ? (obj.media as Record<string, unknown>[]) : [];
  const urls = media.map((m) => str(m.url)).filter((u): u is string => !!u);
  if (urls.length === 0) return { handled: false, reason: 'no file on the message' };
  if (!storageReady()) return { handled: false, reason: 'file storage is not connected' };

  const candidates = await candidatesFor(from);
  if (candidates.length === 0) return { handled: false, reason: 'no open sign-off sheet was shared with this number' };

  const quoMessageId = str(obj.id);
  const body = str(obj.body) ?? str(obj.text);
  const techName = await nameFor(from, candidates);
  const actorId = await quoActorId();
  let files = 0;

  for (const [i, url] of urls.entries()) {
    const fetched = await fetchQuoMedia(url, ATTACHMENT_MAX_BYTES);
    if (!fetched) continue;
    const contentType = ATTACHMENT_ALLOWED_TYPES.includes(fetched.contentType) ? fetched.contentType : guessType(url);
    if (!contentType) continue;
    const ext = contentType === 'application/pdf' ? 'pdf' : contentType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin';
    const fileName = `signed-signoff${urls.length > 1 ? `-${i + 1}` : ''}.${ext}`;

    if (candidates.length === 1) {
      await fileSignedCopy(candidates[0], { bytes: fetched.bytes, fileName, contentType }, actorId, 'quo', {
        phone: from, tech_name: techName, quo_message_id: quoMessageId, body,
      });
      files++;
      continue;
    }
    // More than one open sheet on this number: hold it for a person.
    const pathname = `signoff-replies/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${fileName}`;
    const blob = await put(pathname, fetched.bytes, { access: 'private', token: blobToken(), contentType, addRandomSuffix: false });
    const ins = await query<{ id: string }>(
      `INSERT INTO wo_signoff_reply (quo_message_id, phone, tech_name, storage_key, file_name, content_type, byte_size, body, candidate_task_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[])
       ON CONFLICT (quo_message_id) DO UPDATE SET received_at = wo_signoff_reply.received_at
       RETURNING id::text AS id`,
      [urls.length > 1 && quoMessageId ? `${quoMessageId}#${i + 1}` : quoMessageId, from, techName, blob.pathname, fileName, contentType, fetched.bytes.length, body, candidates],
    );
    for (const taskId of candidates) {
      await logSignoff({ query }, actorId, taskId, 'signoff_reply_held', null, {
        reply_id: ins.rows[0].id, phone: from, tech_name: techName, file_name: fileName, candidates,
      });
    }
    files++;
  }
  if (files === 0) return { handled: false, reason: 'no usable file on the message' };
  return { handled: true, signoff: candidates.length === 1 ? 'filed' : 'held', task_ids: candidates, files };
}

function guessType(url: string): string | null {
  const m = /\.([a-z0-9]+)(?:\?|$)/i.exec(url);
  switch ((m?.[1] ?? '').toLowerCase()) {
    case 'pdf': return 'application/pdf';
    case 'jpg': case 'jpeg': return 'image/jpeg';
    case 'png': return 'image/png';
    case 'heic': return 'image/heic';
    case 'webp': return 'image/webp';
    default: return null;
  }
}

/** The name we texted this number under, from the newest share. */
async function nameFor(phone: string, taskIds: string[]): Promise<string | null> {
  const res = await query<{ tech_name: string | null }>(
    `SELECT tech_name FROM wo_signoff_share WHERE phone = $1 AND task_id = ANY($2::uuid[]) AND tech_name IS NOT NULL
      ORDER BY sent_at DESC LIMIT 1`,
    [phone, taskIds],
  );
  return res.rows[0]?.tech_name ?? null;
}

// ── Held replies ─────────────────────────────────────────────────────────────

async function openReply(replyId: string, taskId: string) {
  const res = await query<{ id: string; storage_key: string; file_name: string; content_type: string; byte_size: number; phone: string; tech_name: string | null; quo_message_id: string | null; candidate_task_ids: string[] }>(
    `SELECT id::text AS id, storage_key, file_name, content_type, byte_size, phone, tech_name, quo_message_id, candidate_task_ids::text[] AS candidate_task_ids
       FROM wo_signoff_reply
      WHERE id = $1 AND resolved_at IS NULL AND dismissed_at IS NULL AND $2::uuid = ANY(candidate_task_ids)`,
    [replyId, taskId],
  );
  if (!res.rows[0]) throw notFound('That signed copy is no longer waiting here');
  return res.rows[0];
}

/** "This is ours": file the held copy on this work order. */
export async function claimReply(taskId: string, replyId: string, actor: ActingPrincipal): Promise<WoSignoffResponse> {
  requireWrite(actor);
  const r = await openReply(replyId, taskId);
  const attachmentId = await fileSignedCopy(
    taskId,
    { storageKey: r.storage_key, byteSize: r.byte_size, fileName: r.file_name, contentType: r.content_type },
    actor.id,
    'quo',
    { phone: r.phone, tech_name: r.tech_name, quo_message_id: r.quo_message_id, reply_id: r.id, claimed: true },
  );
  await query(
    `UPDATE wo_signoff_reply SET attached_task_id = $2, attachment_id = $3, resolved_by = $4, resolved_at = now() WHERE id = $1`,
    [replyId, taskId, attachmentId, actor.id],
  );
  return getSignoff(taskId, actor);
}

/** "Not ours": the copy stops waiting on this work order; when no candidate
    is left it is dismissed and its bytes dropped. */
export async function dismissReply(taskId: string, replyId: string, actor: ActingPrincipal): Promise<WoSignoffResponse> {
  requireWrite(actor);
  const r = await openReply(replyId, taskId);
  const remaining = r.candidate_task_ids.filter((id) => id !== taskId);
  await query(
    `UPDATE wo_signoff_reply SET candidate_task_ids = $2::uuid[], dismissed_at = CASE WHEN cardinality($2::uuid[]) = 0 THEN now() ELSE dismissed_at END
      WHERE id = $1`,
    [replyId, remaining],
  );
  await logSignoff({ query }, actor.id, taskId, 'signoff_reply_dismissed', null, { reply_id: r.id, phone: r.phone, file_name: r.file_name, remaining });
  if (remaining.length === 0) {
    try { await del(r.storage_key, { token: blobToken() }); } catch { /* already gone */ }
  }
  return getSignoff(taskId, actor);
}

// ── 0156 · The sign-off form ─────────────────────────────────────────────────

const EASTERN_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
const EASTERN_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

function formActorId(): Promise<string> {
  return serviceActorId('Sign-off form', 'SF');
}

/** The current (not superseded) sheet a token names, or a 404. */
async function sheetByToken(token: string): Promise<SheetRow & { task_id: string; signed_closeout: string | null }> {
  if (!SIGNOFF_TOKEN_RE.test(token)) throw notFound('No such sheet');
  const res = await query<SheetRow & { task_id: string; signed_closeout: string | null }>(
    `${SHEET_SQL.replace('SELECT g.id::text AS id,', 'SELECT g.id::text AS id, g.task_id::text AS task_id, g.signed_closeout,')}
      WHERE g.token = $1 AND g.superseded_at IS NULL`,
    [token],
  );
  if (!res.rows[0]) throw notFound('No such sheet');
  return res.rows[0];
}

/** What the form page shows: the sheet's own facts as they are on the work
    order now, and whether it has been signed. Nothing else is sent. */
export async function publicSignoffForm(token: string): Promise<SignoffFormView> {
  const row = await sheetByToken(token);
  const f = await facts({ query }, row.task_id);
  const layout = layoutOf(f) ?? row.layout;
  return {
    layout,
    entity_name: SIGNOFF_ENTITY_NAMES[layout],
    wo_ref: refOf(f),
    address: f.address,
    closeout_required: layout === 'bkr_emcor',
    date_label: EASTERN_DAY.format(new Date()),
    signed: row.signed_name ? { name: row.signed_name, at: iso(row.signed_at) ?? new Date().toISOString() } : null,
    pdf_url: signoffPublicPath(token),
  };
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Submit: the signed sheet is drawn, filed on the work order (approved) and
 * sent to SharePoint. The sheet is claimed first — `signed_name` set where it
 * was NULL — so two presses, or two phones, never file it twice; when the
 * filing fails the claim is undone and the form can be sent again.
 */
export async function submitSignoffForm(token: string, input: SignoffFormSubmit): Promise<SignoffFormView> {
  const row = await sheetByToken(token);
  if (row.signed_name) throw conflict('This sheet has already been signed', { code: 'SIGNOFF_ALREADY_SIGNED' });
  const f = await facts({ query }, row.task_id);
  const layout = layoutOf(f) ?? row.layout;
  const closeoutRequired = layout === 'bkr_emcor';

  const raw = (input.signature_png ?? '').replace(/^data:image\/png;base64,/, '');
  const png = Buffer.from(raw, 'base64');
  const hasSignature = png.length > PNG_MAGIC.length && png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
  const problem = signoffFormProblem(
    { manager_name: input.manager_name, closeout_number: input.closeout_number, rating: input.rating, has_signature: hasSignature },
    closeoutRequired,
  );
  if (problem) throw badRequest(problem, { code: 'VALIDATION' });
  if (png.length > SIGNOFF_SIGNATURE_MAX_BYTES) throw badRequest('The signature is too large — clear it and sign again', { code: 'VALIDATION' });
  if (!storageReady()) throw conflict('The sheet cannot be filed right now. Try again in a few minutes.', { code: 'ATTACHMENT_STORAGE_MISSING' });

  const name = input.manager_name.trim();
  const closeout = closeoutRequired ? (input.closeout_number ?? '').trim() : null;
  const rating = input.rating;
  const claim = await query(
    `UPDATE wo_signoff SET signed_name = $2, signed_closeout = $3, signed_rating = $4, signed_via = 'form'
      WHERE id = $1 AND superseded_at IS NULL AND signed_name IS NULL`,
    [row.id, name, closeout, rating],
  );
  if (claim.rowCount === 0) throw conflict('This sheet has already been signed', { code: 'SIGNOFF_ALREADY_SIGNED' });

  try {
    const now = new Date();
    const dateLabel = EASTERN_DAY.format(now);
    const wo_ref = refOf(f);
    const bytes = await renderSignoffSheet({
      layout,
      wo_ref,
      address: f.address,
      signed: {
        manager_name: name,
        date_label: dateLabel,
        closeout_number: closeout,
        rating,
        signature_png: new Uint8Array(png),
        stamp: `Signed electronically · ${dateLabel}, ${EASTERN_TIME.format(now)} ET`,
      },
    });
    const actorId = await formActorId();
    await fileSignedCopy(
      row.task_id,
      { bytes: Buffer.from(bytes), fileName: `Signoff-${wo_ref.replace(/[^A-Za-z0-9._-]+/g, '-')}-signed.pdf`, contentType: 'application/pdf' },
      actorId,
      'form',
      { manager_name: name, rating, ...(closeout ? { closeout_number: closeout } : {}), sheet_id: row.id },
      { approved: true, sheetId: row.id },
    );
  } catch (err) {
    await query(
      `UPDATE wo_signoff SET signed_name = NULL, signed_closeout = NULL, signed_rating = NULL,
              signed_via = CASE WHEN signed_attachment_id IS NULL THEN NULL ELSE 'text' END
        WHERE id = $1 AND signed_via = 'form' AND signed_name = $2`,
      [row.id, name],
    ).catch(() => undefined);
    throw err;
  }
  await notifyLowRating(row.task_id, row.id, f, rating, name);
  return publicSignoffForm(token);
}

/**
 * A low rating goes to the people who lead the job (Elise, 2026-11-19): 3
 * stars or fewer to the work order's TL and ATL, 2 or fewer to its AM too
 * (`signoffRatingSeats`). The seats hold display names (comma-joined); each is
 * matched to an active person. After the filing committed; never throws.
 */
async function notifyLowRating(taskId: string, sheetId: string, f: Facts, rating: number, managerName: string): Promise<void> {
  const seats = signoffRatingSeats(rating);
  if (seats.length === 0) return;
  try {
    const names = seats
      .flatMap((k) => String(f.fields[k] ?? '').split(','))
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
    if (names.length === 0) return;
    const people = await query<{ id: string }>(
      `SELECT id::text AS id FROM principal
        WHERE kind = 'human' AND status <> 'disabled' AND lower(btrim(display_name)) = ANY($1::text[])`,
      [[...new Set(names)]],
    );
    if (people.rows.length === 0) return;
    await notify(people.rows.map((p) => p.id), {
      kind: SIGNOFF_LOW_RATING_NOTICE_KIND,
      title: signoffRatingNoticeTitle(f.wo_number, rating),
      body: `${managerName} rated the work ${rating} of ${SIGNOFF_RATING_MAX} on the sign-off sheet.`,
      link: `/work-orders/${encodeURIComponent(f.wo_number)}?tab=drive`,
      taskId,
      dedupeKey: `signoff_rating:${sheetId}`,
    });
  } catch (err) {
    console.error('[signoff] could not send the low-rating notice', err);
  }
}
