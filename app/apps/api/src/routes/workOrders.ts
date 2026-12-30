// Routes: GET /work-orders, GET /work-orders/:id, PATCH /work-orders/:id/status,
// (S2) GET /work-orders/:id/feed + POST /work-orders/:id/comments, and
// (S6) the list-wide operations the saved-view UI is built on:
//
//   GET  /work-orders/ids           every id the current filters match
//   GET  /work-orders/export        those rows as CSV, in the chosen columns
//   POST /work-orders/bulk          apply one patch to many work orders
//   POST /work-orders/bulk/delete   soft-delete many
//   POST /work-orders/import        create/update from parsed CSV rows
//
// Permissions (0015) are checked on the ACTING principal — viewing as a
// read-only role behaves as one. Reads are trimmed (redactWorkOrder) to the
// fields the caller may see; writes 403 on the first field they may not edit.
//
// (Registered under the /api prefix in index.ts.)

import { CREATE_ORIGINS, easternDay, GROUP_ORDER_MAX, GROUP_ROWS_MAX, OPEN_GROUPS_MAX, ROW_ORDER_PREF_KEY, cleanRowOrder } from '@theone/shared';
import { getPref } from '../services/prefs.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  APPROVAL_REMINDER_NOTE_MAX,
  WO_SHARE_ACCESS,
  WO_SHARE_MAX_ORDERS,
  WO_SHARE_MAX_PEOPLE,
  WO_SHARE_PERM_KEY,
  CLIENT_MESSAGE_PERM_KEY,
  mayViewClientMessages,
  MENTION_MAX,
  MESSAGE_FILES_MAX,
  MESSAGE_PERM_KEY,
  MESSAGE_REACTIONS,
  TECH_HUB_TAB,
  STATUS_PERM_KEY,
  WO_MESSAGE_MAX,
  AI_IMPROVE_MODES,
  AI_IMPROVE_INSTRUCTION_MAX,
  fieldPermKey,
  fillableOnCreate,
  REOPEN_REQUIRED_CODE,
  REOPEN_REQUIRED_MESSAGE,
  isCancelStatusName,
  onlyHeaderFlags,
  onlyViewLevelFields,
  permAllows,
  mayTrashIncoming,
  statusMoveNeedsNoApproval,
  statusApprovalNeedsNote,
  statusMoveNeedsScheduledDate,
  SCHEDULED_DATE_KEY,
  mayMoveToApprovedDirectly,
  tabPermKey,
  SITE_HISTORY_TAB,
} from '@theone/shared';
import { ApiError, parse, notFound, badRequest } from '../errors.js';
import {
  listWorkOrders,
  listMatchingIds,
  getWorkOrderDetail,
  changeStatus,
  type ListFilters,
} from '../services/workOrders.js';
import {
  resolveTaskId,
  actorFromRequest,
  actorIdFromRequest,
  actingPrincipalFromRequest,
} from '../services/activity.js';
import { updateWorkOrderFields, getFieldHistory } from '../services/woFieldValues.js';
import { renameWorkOrder } from '../services/woName.js';
import { planApprovedMove } from '../services/quotes.js';
import { getFieldTimes } from '../services/woMetrics.js';
import { getFeed } from '../services/feed.js';
import { getMessages as getQuoMessages, resolveConversationId, sendMessage } from '../services/messages.js';
import {
  deleteMessage,
  editMessage,
  listMessages,
  mentionCandidates,
  postMessage,
  reactToMessage,
  readMessageFile,
} from '../services/woMessages.js';
import { improveMessage } from '../services/aiImprove.js';
import { evaluateForTask } from '../services/obligations.js';
import { listWorkOrderNotices } from '../services/notices.js';
import { listPendingApprovals, sendApprovalReminder } from '../services/approvalReminders.js';
import { opsPendingFor } from '../services/statusGates.js';
import { assertHandMove } from '../services/completedLock.js';
import { scheduledDateForMove, writeScheduledDate } from '../services/scheduledDate.js';
import { assertAllIncoming, bulkDelete, bulkUpdate, exportCsv, importWorkOrders, IMPORT_CAP } from '../services/woBulk.js';
import { assertIdsInScope, mayReadAnyWorkOrder, readingAll, sharedWith } from '../services/woScope.js';
import { listShares, sharePeople, shareWorkOrders, unshareWorkOrder } from '../services/woShares.js';
import { getSiteHistory } from '../services/siteHistory.js';
import { boardViewer, requireBoardView } from '../services/dashboards.js';
import { boardQuery } from './kpis.js';
import {
  addSubcategory,
  checkWoNumber,
  createWorkOrder,
  deleteCreateTemplate,
  getCreateForm,
  listCreateTemplates,
  listSubcategories,
  requireWoCreate,
  saveCreateTemplate,
  updateSubcategory,
} from '../services/woCreate.js';
import { zipPlace } from '../services/addressFill.js';
import {
  addAttachment,
  startAttachmentUpload,
  canReviewAttachments,
  listAttachments,
  readAttachment,
  removeAttachment,
  reviewAttachment,
  startMessageFileUpload,
  storageReady,
} from '../services/attachments.js';
import { connectionOf, fileWorkOrderNow, getSharePointSettings, workOrderFolder } from '../services/sharepoint.js';
import { query } from '../db.js';
import { activeSubcategoryGroups, activeSubcategoryMap } from '../services/dataRules.js';
import { logExport } from '../services/adminAudit.js';
import {
  allowFor,
  assertFieldWrites,
  canViewField,
  redactWorkOrder,
  requirePerm,
  visibleColumns,
} from '../services/permissions.js';
import { filterSetSchema, sortSchema } from './views.js';

/** A query-string parameter carrying JSON — `filters` and `sort`. Decoding here
    rather than inventing a flat encoding keeps ONE representation of a filter
    set: the same object the saved view stores, the browser holds, and the
    compiler in woFields.ts reads. */
export const jsonParam = <S extends z.ZodTypeAny>(schema: S) =>
  z.preprocess((v) => {
    if (typeof v !== 'string') return v;
    if (v.trim() === '') return undefined;
    try {
      return JSON.parse(v);
    } catch {
      throw badRequest('Malformed JSON in a query parameter');
    }
  }, schema);

/** A comma-separated list — `columns=wo_number,client,status`. */
const csvParam = z.preprocess(
  (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v),
  z.array(z.string().min(1)).max(60),
);

// The shape shared by the list, the CSV export, and "select everything that
// matches". They must read the same parameters or the three would disagree
// about which rows the user is looking at.
const listCriteriaSchema = z.object({
  // A status_group_def code; since 0013 admins can add groups, so no enum here.
  // An unknown code simply matches nothing.
  status_group: z.string().trim().min(1).max(60).optional(),
  status_id: z.string().uuid().optional(),
  search: z.string().trim().min(1).optional(),
  filters: jsonParam(filterSetSchema).optional(),
  sort: jsonParam(sortSchema).nullish(),
  group_by: z.string().min(1).optional(),
  /** Elise, 2026-12-14 · the person's own group order, as JSON (a key may hold a comma). */
  group_order: jsonParam(z.array(z.string().max(300)).max(GROUP_ORDER_MAX)).optional(),
  /** Elise, 2026-12-20 · `1` = the Work Orders page's order: with no column
      sort, Due Date soonest first, in the person's own dragged order when
      they have one (user_pref `wo.row_order`, read here, not sent: it holds
      hundreds of ids). Other readers keep the newest first. */
  manual_order: z.enum(['1', 'true']).optional(),
  columns: csvParam.optional(),
});

/** The signed-in person's dragged row order when the list asks for it (prefs
    are the real person's, as routes/prefs.ts keeps them). */
async function rowOrderFor(
  req: { auth?: { user: { id: string } } | null },
  q: z.output<typeof listCriteriaSchema>,
): Promise<string[] | null> {
  if (!q.manual_order || q.sort || !req.auth) return null;
  const order = cleanRowOrder(await getPref(req.auth.user.id, ROW_ORDER_PREF_KEY));
  return order.length ? order : null;
}

const listQuerySchema = listCriteriaSchema.extend({
  // Raised from 200: a grouped list renders every bucket at once, and a view
  // grouped by trade over a few hundred work orders is an ordinary thing to ask.
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  /** Elise, 2026-12-24 · grouped: the open groups, key → rows wanted (shared groupedList.ts). */
  open_groups: jsonParam(
    z
      .record(z.string().max(4000), z.number().int().min(1).max(GROUP_ROWS_MAX))
      .refine((o) => Object.keys(o).length <= OPEN_GROUPS_MAX, 'Too many open groups'),
  ).optional(),
  /** S5 · the board's "Sort by breach" toggle — ahead of (not instead of) `sort`. */
  breach: z.coerce.boolean().optional(),
  /** 0279 · everybody's work orders, not only theirs: the All work orders tab
      (`tab`) or the search box (`search`), each with its own tick in Roles. */
  all: z.enum(['tab', 'search']).optional(),
  // 0284 · the Shared with me tab.
  shared: z.literal('true').optional(),
});

function criteriaOf(q: z.output<typeof listCriteriaSchema>): Omit<ListFilters, 'limit' | 'offset'> {
  return {
    status_group: q.status_group,
    status_id: q.status_id,
    search: q.search,
    filters: q.filters,
    sort: q.sort ?? null,
    group_by: q.group_by ?? null,
    group_order: q.group_order ?? null,
    columns: q.columns,
    due_date_default: !!q.manual_order,
  };
}

// ── Bulk / import bodies ─────────────────────────────────────────────────────

const BULK_ID_CAP = 5000;

const bulkPatchSchema = z
  .object({
    status_id: z.string().uuid().optional(),
    home_list_id: z.string().uuid().nullable().optional(),
    client: z.string().trim().max(200).nullable().optional(),
    trade: z.string().trim().max(120).nullable().optional(),
    city: z.string().trim().max(120).nullable().optional(),
    state: z.string().trim().max(60).nullable().optional(),
    billing_entity: z.string().trim().max(120).nullable().optional(),
    priority: z.enum(['urgent', 'high', 'normal', 'low']).nullable().optional(),
    nte: z.coerce.number().nonnegative().nullable().optional(),
    date_received: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    fields: z.record(z.string(), z.string().nullable()).optional(),
  })
  .strict();

const bulkBodySchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(BULK_ID_CAP),
  patch: bulkPatchSchema,
});

const bulkDeleteSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(BULK_ID_CAP),
});

const importBodySchema = z.object({
  rows: z.array(z.record(z.string(), z.string().nullable())).min(1).max(IMPORT_CAP),
  mode: z.enum(['create', 'upsert']).default('upsert'),
  dry_run: z.boolean().default(false),
  /** 2026-11-30 · false = make no SharePoint folder for the rows it creates. */
  sharepoint_folders: z.boolean().optional(),
});

// 0041 · "Add work order". The bag is whatever the configured form offered;
// the service drops any key that is not on it, so a stale tab cannot write a
// field an admin has since switched off.
const createBodySchema = z
  .object({
    wo_number: z.string().trim().min(1).max(60),
    fields: z.record(z.string(), z.unknown()).default({}),
    // 0063 · the site record and one of its assets.
    site_id: z.string().uuid().nullable().optional(),
    asset_id: z.string().uuid().nullable().optional(),
    // 2026-12-30 · who filled in each field, for the Logs.
    origins: z.record(z.string().max(120), z.enum(CREATE_ORIGINS)).optional(),
  })
  .strict();

const zipQuerySchema = z.object({ zip: z.string().trim().min(5).max(10) }).strict();

const checkQuerySchema = z.object({
  wo_number: z.string().max(60).default(''),
  store: z.string().max(200).optional(),
  trade: z.string().max(200).optional(),
  site_id: z.string().max(40).optional(),
  asset_id: z.string().max(40).optional(),
});

const templateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(400).nullable().optional(),
    fields: z.record(z.string(), z.unknown()).default({}),
    site_id: z.string().uuid().nullable().optional(),
    shared: z.boolean().optional(),
  })
  .strict();

// 2026-12-01 · a browser upload goes straight to storage (no size limit):
// upload-start issues the path and token, then this POST registers the stored
// file by `storage_key` + `ticket`. `data` (base64) is the old route, kept for
// a tab opened before the change.
const attachmentStartSchema = z
  .object({
    file_name: z.string().trim().min(1).max(200),
    content_type: z.string().trim().min(1).max(120),
    byte_size: z.number().int().positive(),
  })
  .strict();

const attachmentSchema = z
  .object({
    file_name: z.string().trim().min(1).max(200),
    content_type: z.string().trim().min(1).max(120),
    data: z.string().min(1).optional(),
    storage_key: z.string().min(1).max(500).optional(),
    ticket: z.string().min(1).max(200).optional(),
    client_visible: z.boolean().optional(),
    visit_id: z.string().uuid().nullable().optional(),
    from_client: z.boolean().optional(),
    // 2026-11-19 · dropped on a Drive column: the group the review opens on.
    kind: z.enum(['before', 'after', 'signoff', 'client', 'other']).optional(),
  })
  .strict()
  .refine((b) => (b.data ? !b.storage_key : !!b.storage_key && !!b.ticket), {
    message: 'Send the file (data) or the stored file (storage_key and ticket)',
  });

const attachmentReviewSchema = z
  .object({
    decision: z.enum(['approve', 'decline']),
    kind: z.enum(['before', 'after', 'signoff', 'client', 'other']).optional(),
    file_name: z.string().trim().min(1).max(200).optional(),
    // M14 (Wave D): the full-size viewer says the file was looked at.
    viewed: z.boolean().optional(),
  })
  .strict();

const attachmentParamsSchema = z.object({
  id: z.string().min(1),
  attachmentId: z.string().uuid(),
});

const idParamsSchema = z.object({ id: z.string().min(1) });

const statusBodySchema = z.object({
  status_id: z.string().uuid(),
  // 2026-11-04: a move to Approved says how the client approved and, with
  // several options, which one or ones (planApprovedMove).
  note: z.string().max(2000).nullish(),
  section_id: z.string().uuid().nullish(),
  section_ids: z.array(z.string().uuid()).max(26).nullish(),
  // 2026-12-17: a move to Assessment Sched / Job Sched says when.
  scheduled_date: z.string().max(40).nullish(),
});

// S7 · inline field edit: values keyed by CATALOGUE key (`fields.<json key>`).
const fieldValuesSchema = z.object({
  values: z.record(z.string().min(1).max(200), z.unknown()).refine(
    (v) => Object.keys(v).length > 0 && Object.keys(v).length <= 50,
    'Send between 1 and 50 field values',
  ),
});

const fieldHistoryQuerySchema = z.object({
  field: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Every gate below reads the ACTING principal — the same choice the quote
    gates make: viewing as a read-only role behaves as one. */
function acting(req: FastifyRequest) {
  const p = actingPrincipalFromRequest(req);
  return { p, allow: allowFor(p) };
}

function requireView(req: FastifyRequest) {
  const a = acting(req);
  requirePerm(a.p, 'work_orders', 'view', 'You cannot view work orders');
  return a;
}

/** 403 helper for field writes: the section-level grant, then every key. */
function requireFieldEdit(req: FastifyRequest, catalogueKeys: string[]): string {
  const { p, allow } = acting(req);
  // 2026-11-03 (0120): the header's Emergency / Escalation flags are
  // everyone's — a save of only those needs view; the field grants still apply.
  if (onlyHeaderFlags(catalogueKeys)) requirePerm(p, 'work_orders', 'view', 'You cannot view work orders');
  // 0133: QC Date likewise — the QC role has view only; the field grant decides.
  else if (onlyViewLevelFields(catalogueKeys)) requirePerm(p, 'work_orders', 'view', 'You cannot view work orders');
  else requirePerm(p, 'work_orders', 'edit', 'You cannot edit work orders');
  assertFieldWrites(allow, catalogueKeys);
  return p.id;
}

// The bulk patch names promoted columns directly (client, nte, …) and custom
// keys under `fields`; both become catalogue keys for the per-field gate.
/** 0220: "Date received" is the day of Date-Time Received, which the database
    keeps; a bulk edit of the day writes the field (a bare date), so the two
    never part and the audit row names the field people see. */
const RECEIVED_FIELD_KEY = 'Date-Time Received';
function receivedDayAsField(patch: z.output<typeof bulkPatchSchema>): z.output<typeof bulkPatchSchema> {
  if (patch.date_received === undefined) return patch;
  const { date_received, ...rest } = patch;
  if (rest.fields && RECEIVED_FIELD_KEY in rest.fields) return rest;
  return { ...rest, fields: { ...(rest.fields ?? {}), [RECEIVED_FIELD_KEY]: date_received } };
}

function patchKeys(patch: z.output<typeof bulkPatchSchema>): string[] {
  const { status_id: _s, home_list_id: _h, fields, ...cols } = patch;
  return [
    ...Object.keys(cols),
    ...Object.keys(fields ?? {}).map((k) => `fields.${k}`),
  ];
}

// 0052: a message is 1..4000 chars of real text (whitespace-only is empty).
// 0089: `mentions` = the people picked from the @ list (ids).
const mentionIdsSchema = z.array(z.string().uuid()).max(MENTION_MAX);

// 0205: an internal message may be photos, videos or files alone.
const messageBodySchema = z
  .object({
    body: z.string().trim().max(WO_MESSAGE_MAX),
    client_visible: z.boolean(),
    mentions: mentionIdsSchema.optional(),
    files: z
      .array(
        z.object({
          file_name: z.string().trim().min(1).max(200),
          storage_key: z.string().min(1).max(500),
          ticket: z.string().min(1).max(200),
        }),
      )
      .max(MESSAGE_FILES_MAX)
      .optional(),
  })
  .refine((v) => v.body !== '' || (v.files ?? []).length > 0, { message: 'Write a message', path: ['body'] })
  .refine((v) => !v.client_visible || (v.files ?? []).length === 0, {
    message: 'Photos and files go on internal messages only',
    path: ['files'],
  });

// 0138 · Improve message: the draft, how to change it, and which tab it is for.
const improveBodySchema = z
  .object({
    body: z.string().trim().min(1).max(WO_MESSAGE_MAX),
    mode: z.enum(AI_IMPROVE_MODES),
    instruction: z.string().trim().max(AI_IMPROVE_INSTRUCTION_MAX).optional(),
    client_visible: z.boolean(),
  })
  .strict();

// An edit may change the text, the visibility, or both — never nothing.
const messageEditSchema = z
  .object({
    body: z.string().trim().min(1).max(WO_MESSAGE_MAX).optional(),
    client_visible: z.boolean().optional(),
    mentions: mentionIdsSchema.optional(),
  })
  .refine((v) => v.body !== undefined || v.client_visible !== undefined || v.mentions !== undefined, {
    message: 'Nothing to change',
  });

const messageParamsSchema = z.object({
  id: z.string().min(1),
  messageId: z.string().uuid(),
});

// S3: one SMS is 1..1600 chars of real text (1600 = the 10-segment concatenated
// SMS ceiling carriers accept; whitespace-only is empty).
const quoTextSchema = z.object({
  body: z.string().trim().min(1).max(1600),
});


export default async function workOrdersRoutes(app: FastifyInstance): Promise<void> {
  app.get('/work-orders', async (req) => {
    const { p, allow } = requireView(req);
    const q = parse(listQuerySchema, req.query);
    const page = await listWorkOrders(
      {
        ...criteriaOf(q),
        // Their own dragged order is for their own list.
        row_order: q.all || q.shared ? null : await rowOrderFor(req, q),
        breach: q.breach,
        columns: visibleColumns(allow, q.columns),
        limit: q.limit,
        offset: q.offset,
        open_groups: q.open_groups ?? null,
      },
      q.shared ? sharedWith(p) : q.all ? readingAll(p, q.all) : p,
    );
    // A row does not say its group when the person may not see that field.
    const hideGroup = !!q.group_by && !canViewField(allow, q.group_by);
    for (const item of page.items) {
      redactWorkOrder(allow, item);
      if (hideGroup) delete item.group_key;
    }
    return page;
  });

  // ── S6 · list-wide operations ──────────────────────────────────────────────
  // These three sit BEFORE /work-orders/:id in source order for readability
  // only — Fastify's radix router prefers a static segment over a parameter, so
  // 'export' can never be mistaken for a work-order id.

  // 0050 · a count and nothing else, for the dashboard's count cards. With
  // ?board= it is counted as that dashboard page counts (its own "Which work
  // orders it counts"), which is why it returns no rows: a dashboard may be
  // set to count more than the person may open.
  app.get('/work-orders/count', async (req) => {
    const { p } = requireView(req);
    const q = parse(listCriteriaSchema.merge(boardQuery), req.query);
    let viewer = p;
    if (q.board) {
      requireBoardView(p, q.board);
      viewer = boardViewer(p, q.board);
    }
    const page = await listWorkOrders({ ...criteriaOf(q), columns: [], limit: 1, offset: 0 }, viewer);
    return { total: page.total };
  });

  // Every id the current filters match, so "select all 1,240" acts on the whole
  // result set and not just the page the browser happens to be holding.
  app.get('/work-orders/ids', async (req) => {
    const { p } = requireView(req);
    // `in_group` = only that group of the grouping (Select group, 2026-12-24).
    const q = parse(
      listCriteriaSchema.extend({ in_group: jsonParam(z.object({ key: z.string().max(4000) })).optional() }),
      req.query,
    );
    const ids = await listMatchingIds(
      { ...criteriaOf(q), row_order: await rowOrderFor(req, q), in_group: q.in_group ?? null },
      p,
    );
    return { ids, total: ids.length };
  });

  // A file download, so it answers with text/csv rather than the §5 envelope.
  // The browser reaches it as a same-origin link and the session cookie rides
  // along — no token in the URL to leak into a history entry.
  app.get('/work-orders/export', async (req, reply) => {
    const { p, allow } = requireView(req);
    requirePerm(p, 'work_orders/export', 'view', 'You cannot export work orders');
    const q = parse(listCriteriaSchema, req.query);
    const criteria = { ...criteriaOf(q), row_order: await rowOrderFor(req, q) };
    const { csv, rows, columns } = await exportCsv(criteria, visibleColumns(allow, q.columns) ?? [], p);
    const stamp = easternDay();
    // Rule 1.2.1: a download is a button. Logged before the bytes leave so a
    // failed log cannot follow a file that already went out.
    await logExport(p.id, 'work_orders_exported', {
      name: `work-orders-${stamp}.csv`,
      rows,
      columns,
      criteria: criteria as unknown as Record<string, unknown>,
    });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="work-orders-${stamp}.csv"`)
      .send(csv);
  });

  app.post('/work-orders/bulk', async (req) => {
    const { ids, patch: asSent } = parse(bulkBodySchema, req.body);
    const patch = receivedDayAsField(asSent);
    const { p } = acting(req);
    // A status move is its own grant; routing (home list) rides with it.
    // Writing field VALUES takes the edit grant, then every key named.
    if (patch.status_id !== undefined || patch.home_list_id !== undefined) {
      requirePerm(p, 'work_orders/status', 'edit', 'You cannot change work-order status');
    }
    // 2026-12-17: a bulk move to Assessment Sched / Job Sched says when, and
    // that date comes with the move: it asks no edit on the Dates of its own.
    const dateKey = `fields.${SCHEDULED_DATE_KEY}`;
    let dateWithMove = false;
    if (patch.status_id) {
      const target = await query<{ name: string }>(`SELECT name FROM status WHERE id = $1 LIMIT 1`, [patch.status_id]);
      dateWithMove = statusMoveNeedsScheduledDate(target.rows[0]?.name);
      await scheduledDateForMove(target.rows[0]?.name, patch.fields?.[dateKey]);
    }
    const bulkTarget = patch.status_id
      ? (await query<{ name: string }>(`SELECT name FROM status WHERE id = $1 LIMIT 1`, [patch.status_id])).rows[0]?.name
      : null;
    const keys = patchKeys(patch).filter((k) => !(dateWithMove && k === dateKey));
    if (keys.length > 0) requireFieldEdit(req, keys);
    await assertIdsInScope(p, ids);
    if (bulkTarget) await assertHandMove({ query }, ids, bulkTarget, p);
    return bulkUpdate(ids, patch, actorIdFromRequest(req));
  });

  // Share (0284, Elise 2026-12-30): one or several work orders with one or
  // several people. Only work orders the person sharing has themselves.
  const requireShare = (p: ReturnType<typeof acting>['p']) => requirePerm(p, WO_SHARE_PERM_KEY, 'edit', 'You cannot share work orders');
  app.get('/work-orders/share-people', async (req) => {
    const { p } = requireView(req);
    requireShare(p);
    return { items: await sharePeople(p) };
  });
  app.post('/work-orders/shares', async (req) => {
    const { p } = requireView(req);
    requireShare(p);
    const body = parse(
      z.object({
        ids: z.array(z.string().uuid()).min(1).max(WO_SHARE_MAX_ORDERS),
        people: z.array(z.string().uuid()).min(1).max(WO_SHARE_MAX_PEOPLE),
        access: z.enum(WO_SHARE_ACCESS),
      }).strict(),
      req.body,
    );
    await assertIdsInScope(p, body.ids);
    return shareWorkOrders(body.ids, body.people, body.access, p);
  });
  app.get('/work-orders/:id/shares', async (req) => {
    const { p } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return { items: await listShares(taskId) };
  });
  app.delete('/work-orders/:id/shares/:principalId', async (req, reply) => {
    const { p } = requireView(req);
    requireShare(p);
    const { id, principalId } = parse(z.object({ id: z.string().min(1), principalId: z.string().uuid() }), req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    await unshareWorkOrder(taskId, principalId, p);
    return reply.status(204).send();
  });

  app.post('/work-orders/bulk/delete', async (req) => {
    const { p } = acting(req);
    const { ids } = parse(bulkDeleteSchema, req.body);
    // 2026-12-03 · OP Admin and up clear Incoming without the delete grant.
    const canDelete = permAllows(p.perms, 'work_orders', 'delete', p.isSuperAdmin);
    if (!canDelete && mayTrashIncoming(p.role, p.isSuperAdmin)) await assertAllIncoming(ids);
    else requirePerm(p, 'work_orders', 'delete', 'You cannot delete work orders');
    await assertIdsInScope(p, ids);
    return bulkDelete(ids, actorIdFromRequest(req));
  });

  // The CSV is parsed in the browser and arrives here as rows keyed by FIELD
  // KEY — the header→field mapping is a decision the person importing makes,
  // and it belongs next to the preview where they can see its effect.
  // A ClickUp export of a few hundred rows (long descriptions, quote texts)
  // passes Fastify's 1 MB default; allow what Vercel lets through (4.5 MB),
  // as the vendor import does. The dialog warns before sending more.
  // Import from ClickUp (Elise, 2026-12-02): the work order's number as
  // ClickUp has it -> the task, its mapped fields, linked. The role check
  // (OP Admin, ATL, TL, AM, Admin, super admins) is the service's.
  app.post('/work-orders/import-clickup', async (req, reply) => {
    const { p } = requireView(req);
    const body = parse(
      z.object({
        name: z.string().trim().max(120).nullable().optional(),
        clickup_task_id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).nullable().optional(),
      }).strict().refine((b) => Boolean(b.name || b.clickup_task_id), { message: 'Type the work order number' }),
      req.body,
    );
    const { importFromClickUp } = await import('../services/clickupImport.js');
    const out = await importFromClickUp(body, p);
    return reply.status('candidates' in out ? 200 : 201).send(out);
  });

  // Sync from ClickUp (Elise, 2026-12-03): the same typed number, for a work
  // order already in OBI. Same role check, in the service.
  app.post('/work-orders/sync-clickup', async (req) => {
    const { p } = requireView(req);
    const body = parse(
      z.object({
        name: z.string().trim().max(120).nullable().optional(),
        clickup_task_id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).nullable().optional(),
      }).strict().refine((b) => Boolean(b.name || b.clickup_task_id), { message: 'Type the work order number' }),
      req.body,
    );
    const { syncFromClickUp } = await import('../services/clickupSync.js');
    return syncFromClickUp(body, p);
  });

  app.post('/work-orders/import', { bodyLimit: Math.floor(4.4 * 1024 * 1024) }, async (req) => {
    const { p, allow } = acting(req);
    requirePerm(p, 'work_orders', 'create', 'You cannot import work orders');
    const { rows, mode, dry_run, sharepoint_folders } = parse(importBodySchema, req.body);
    // Upserting rewrites fields on existing rows: gate every column the file
    // carries, exactly as the bulk editor would.
    const keys = new Set<string>();
    for (const row of rows) for (const k of Object.keys(row)) keys.add(k);
    assertFieldWrites(allow, [...keys].filter((k) => k !== 'wo_number' && k !== 'title' && k !== 'status'));
    // The principal goes down whole (D7): the service refuses a file that
    // touches work orders outside their scope, or carries a status cell
    // without `work_orders/status` edit — the same two gates bulk edit runs.
    return importWorkOrders(rows, { mode, dry_run, sharepoint_folders }, p);
  });

  // ── Raising one by hand (0041) ─────────────────────────────────────────────
  //
  // Static paths, registered before `/:id` so they are never read as an id.
  // The form itself is configuration (field_def.create_mode), so the browser
  // asks for it rather than carrying a hard-coded list of fields.

  app.get('/work-orders/new/form', async (req) => {
    const { p } = acting(req);
    requireWoCreate(p);
    return getCreateForm(p);
  });

  // Runs on every keystroke of the WO # box. `taken` blocks Create; `near`
  // only warns.
  app.get('/work-orders/new/check', async (req) => {
    const { p } = acting(req);
    requireWoCreate(p);
    const q = parse(checkQuerySchema, req.query);
    return checkWoNumber(q.wo_number, { store: q.store ?? null, trade: q.trade ?? null, site_id: q.site_id ?? null, asset_id: q.asset_id ?? null }, actingPrincipalFromRequest(req));
  });

  // The forms complete City and State from a ZIP the address carries alone
  // ("123 Main St, 77002"), from our own ZIP table — the same completion the
  // save runs (services/addressFill.ts), shown before the save.
  app.get('/work-orders/new/zip', async (req) => {
    const { p } = acting(req);
    requireWoCreate(p);
    const { zip } = parse(zipQuerySchema, req.query);
    return { place: await zipPlace(zip) };
  });

  // 0063 · saved sets of values that pre-fill the form.
  app.get('/work-orders/new/templates', async (req) => {
    const { p } = acting(req);
    return { templates: await listCreateTemplates(p) };
  });
  app.post('/work-orders/new/templates', async (req, reply) => {
    const { p } = acting(req);
    const templates = await saveCreateTemplate(parse(templateBodySchema, req.body), p);
    return reply.status(201).send({ templates });
  });
  app.delete('/work-orders/new/templates/:templateId', async (req) => {
    const { p } = acting(req);
    const { templateId } = parse(z.object({ templateId: z.string().min(1).max(64) }), req.params);
    return { templates: await deleteCreateTemplate(templateId, p) };
  });

  // 2026-12-21 · the active sub-categories of every trade, for the Sub
  // Category dropdown of the field editor (anyone who sees work orders).
  app.get('/wo-subcategories', async (req) => {
    requirePerm(acting(req).p, 'work_orders', 'view', 'You cannot view work orders');
    const groups = await activeSubcategoryGroups();
    return { subcategories: await activeSubcategoryMap(), groups };
  });

  // 0063 · the sub-categories each trade offers (Admin › Settings).
  app.get('/admin/wo-subcategories', async (req) => listSubcategories(acting(req).p));
  app.post('/admin/wo-subcategories', async (req) => {
    const body = parse(z.object({ trade: z.string().max(80), name: z.string().max(80) }).strict(), req.body);
    return addSubcategory(body, acting(req).p);
  });
  app.patch('/admin/wo-subcategories/:subId', async (req) => {
    const { subId } = parse(z.object({ subId: z.string().min(1).max(64) }), req.params);
    const body = parse(z.object({ name: z.string().max(80).optional(), is_active: z.boolean().optional() }).strict(), req.body);
    return updateSubcategory(subId, body, acting(req).p);
  });

  app.post('/work-orders', async (req, reply) => {
    const { p, allow } = acting(req);
    requireWoCreate(p);
    const body = parse(createBodySchema, req.body);
    // The same per-field gate the import and the bulk editor run: a field
    // this role may not edit cannot be filled in on the way in either —
    // except the Client and the FM (0097): the dispatchers may not CHANGE
    // them, but raising a work order sets them for the first time, so seeing
    // them is enough here.
    assertFieldWrites(
      allow,
      Object.keys(body.fields ?? {})
        .map((k) => `fields.${k}`)
        .filter((k) => !(fillableOnCreate(k) && canViewField(allow, k))),
    );
    const created = await createWorkOrder(body, p);
    return reply.status(201).send(created);
  });

  // ── Attachments (0043) ─────────────────────────────────────────────────────
  //
  // Files live in a private blob store; nothing is served from a storage URL.
  // Every read comes back through here so the work order's scope is checked
  // first — a photo is exactly as visible as the work order it is on.

  // 0071 � the work order's SharePoint folder: where it is (or why not),
  // and a button to make it now whatever the Settings switch says.
  app.get('/work-orders/:id/sharepoint-folder', async (req) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const s = await getSharePointSettings();
    return { folder: await workOrderFolder(taskId), enabled: s.wo_folders, ready: connectionOf(s).ready };
  });

  app.post('/work-orders/:id/sharepoint-folder', async (req) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return { folder: await fileWorkOrderNow(taskId, p) };
  });

  app.get('/work-orders/:id/attachments', async (req) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return {
      items: await listAttachments(taskId, p),
      storage_ready: storageReady(),
      can_review: await canReviewAttachments(p, taskId),
    };
  });

  // 0061 · rules 1.3.3 / 1.3.4: approve or decline one upload.
  app.post('/work-orders/:id/attachments/:attachmentId/review', async (req) => {
    const { p } = acting(req);
    const { id, attachmentId } = parse(attachmentParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const body = parse(attachmentReviewSchema, req.body);
    return { item: await reviewAttachment(taskId, attachmentId, body, p) };
  });

  app.post('/work-orders/:id/attachments/upload-start', async (req) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const body = parse(attachmentStartSchema, req.body);
    const wo = await query<{ wo_number: string }>('SELECT wo_number FROM task WHERE id = $1', [taskId]);
    return startAttachmentUpload(taskId, wo.rows[0]?.wo_number ?? id, body, p);
  });

  app.post('/work-orders/:id/attachments', async (req, reply) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const body = parse(attachmentSchema, req.body);
    // The number leads the storage path, so the store stays browsable.
    const wo = await query<{ wo_number: string }>('SELECT wo_number FROM task WHERE id = $1', [
      taskId,
    ]);
    const item = await addAttachment(taskId, wo.rows[0]?.wo_number ?? id, body, p);
    return reply.status(201).send({ item });
  });

  // The bytes. An <img src> hits this, so it answers with the file itself
  // rather than a redirect to storage.
  app.get('/work-orders/:id/attachments/:attachmentId', async (req, reply) => {
    const { p } = acting(req);
    const { id, attachmentId } = parse(attachmentParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const file = await readAttachment(taskId, attachmentId, p);
    return reply
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `inline; filename="${file.fileName.replace(/"/g, '')}"`)
      // Private, and only to the browser that asked: never a shared cache.
      .header('Cache-Control', 'private, max-age=300')
      .send(file.stream);
  });

  app.delete('/work-orders/:id/attachments/:attachmentId', async (req, reply) => {
    const { p } = acting(req);
    const { id, attachmentId } = parse(attachmentParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    await removeAttachment(taskId, attachmentId, p);
    return reply.status(204).send();
  });

  app.get('/work-orders/:id', async (req) => {
    const { p, allow } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    // 0026: the row scope answers before the detail loads — a 403 for a work
    // order that is not theirs, never a redacted peek at it.
    if (!(await resolveTaskId(id, p))) throw notFound('Work order not found');
    const detail = await getWorkOrderDetail(id);
    if (!detail) throw notFound('Work order not found');
    // 2026-11-19 · an OP Admin's interim rights on this work order.
    const { oaInterimFor } = await import('../services/oaInterim.js');
    detail.oa_interim = await oaInterimFor(p, detail.id);
    // 2026-12-29 · the approvals they decide here because they are assigned.
    const { assignedSectionsOn } = await import('../services/assignedApprovals.js');
    detail.assigned_approvals = await assignedSectionsOn(p, detail.id);
    // 2026-12-27 · someone else's job, read through Site history.
    if (p.viewOnlyTaskId) {
      const assignee = detail.fields['Assignee'];
      detail.view_only = { dispatcher: typeof assignee === 'string' && assignee.trim() && allow(fieldPermKey('fields.Assignee'), 'view') ? assignee.trim() : null, all: mayReadAnyWorkOrder(p), shared: p.viewOnlyShared === true };
    }
    return redactWorkOrder(allow, detail);
  });

  // 2026-12-27 · every other job at the same address (services/siteHistory.ts).
  app.get('/work-orders/:id/site-history', async (req) => {
    const { p } = requireView(req);
    requirePerm(p, tabPermKey(SITE_HISTORY_TAB), 'view', 'You cannot view the Site history tab');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return getSiteHistory(taskId, p);
  });

  app.patch('/work-orders/:id/status', async (req) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const { status_id, note, section_id, section_ids, scheduled_date } = parse(statusBodySchema, req.body);
    // A request-mode person (status create without edit, rule 2.4.1) may
    // still move DIRECTLY to a status that needs no approval — Quote Ready,
    // internal, nothing changes for the client (Elise, 2026-10-22). OA moves
    // straight to Approved too (2026-11-04: "all OA+ positions can edit the
    // status to approved"). Assessment Sched → On Site (Job) is the path most
    // jobs take, so it is direct too (2026-11-15), and On Site (Assessment)
    // → On Site (Job) is free for everyone (2026-12-15). Anyone else without edit is
    // refused as before.
    if (!permAllows(p.perms, STATUS_PERM_KEY, 'edit', p.isSuperAdmin)) {
      const target = await query<{ name: string }>(`SELECT name FROM status WHERE id = $1 LIMIT 1`, [status_id]);
      const name = target.rows[0]?.name;
      const scoped = await resolveTaskId(id, p);
      const from = scoped
        ? (await query<{ name: string }>(
            `SELECT s.name FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
            [scoped],
          )).rows[0]?.name
        : null;
      const { oaInterimFor } = await import('../services/oaInterim.js');
      const direct =
        (permAllows(p.perms, STATUS_PERM_KEY, 'create', p.isSuperAdmin) && statusMoveNeedsNoApproval(name, from)) ||
        (statusApprovalNeedsNote(name) && mayMoveToApprovedDirectly(p.role)) ||
        // 2026-11-19 · an OP Admin on the job, while OBI → Ecotrak is off.
        (await oaInterimFor(p, scoped));
      if (!direct) {
        requirePerm(p, STATUS_PERM_KEY, 'edit', 'You cannot change work-order status');
      }
    }
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    // 2026-10-29 (Elise): a cancelled work order comes back only through
    // Reopen, which asks why and moves it to Open — not by a plain pick.
    const names = await query<{ cur: string; target: string | null }>(
      `SELECT cs.name AS cur, (SELECT name FROM status WHERE id = $2) AS target
         FROM task t JOIN status cs ON cs.id = t.status_id
        WHERE t.id = $1`,
      [taskId, status_id],
    );
    const row = names.rows[0];
    if (row && isCancelStatusName(row.cur) && !isCancelStatusName(row.target)) {
      throw new ApiError('CONFLICT', REOPEN_REQUIRED_MESSAGE, { code: REOPEN_REQUIRED_CODE });
    }
    // 2026-12-24 (Elise): a completed work order's status is locked, and the
    // completed statuses are reached automatically only.
    if (row) await assertHandMove({ query }, [taskId], row.target, p);
    // 2026-11-04 (Elise): moving to Approved records the client's approval on
    // a sent quote (the option becomes incurred work). Everything is asked
    // before the move; the quote is decided right after it.
    const recordApproval =
      row && row.cur !== row.target && statusApprovalNeedsNote(row.target)
        ? await planApprovedMove(taskId, { note, section_id, section_ids }, p)
        : null;
    // 2026-12-17 (Elise): a move to Assessment Sched / Job Sched says when.
    // Checked before the move, written once the status has moved.
    const scheduled = row && row.cur !== row.target ? await scheduledDateForMove(row.target, scheduled_date) : null;
    const detail = await changeStatus(id, status_id, actorIdFromRequest(req));
    if (scheduled) {
      await writeScheduledDate(taskId, scheduled, actorIdFromRequest(req));
      return (await getWorkOrderDetail(id)) ?? detail;
    }
    if (!recordApproval) return detail;
    await recordApproval();
    return (await getWorkOrderDetail(id)) ?? detail;
  });

  // Rule 2.4.1 (0025): a Dispatcher — work_orders/status:create without
  // :edit — asks for the move instead; a manager decides it under Approvals.
  // 201 when a request was raised, 200 when an open one was re-targeted.
  app.post('/work-orders/:id/status-request', async (req, reply) => {
    const { p } = acting(req);
    const { id } = parse(idParamsSchema, req.params);
    const { status_id, scheduled_date } = parse(statusBodySchema, req.body);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const { requestStatusChange } = await import('../services/approvals.js');
    const { item, created } = await requestStatusChange(taskId, status_id, p, scheduled_date);
    reply.code(created ? 201 : 200);
    return { item, created };
  });

  // S7 · the inline editor on the All-fields tab. One or many values, typed
  // coercion + mirror sync in the service, fresh detail back.
  app.patch('/work-orders/:id/fields', async (req) => {
    const { id } = parse(idParamsSchema, req.params);
    const { values } = parse(fieldValuesSchema, req.body);
    const actorId = requireFieldEdit(req, Object.keys(values));
    const { p, allow } = acting(req);
    if (!(await resolveTaskId(id, p))) throw notFound('Work order not found');
    const res = await updateWorkOrderFields(id, values, actorId);
    if (res.detail) redactWorkOrder(allow, res.detail);
    return res;
  });

  // 2026-12-15 · the pencil beside the work order's name (Client WO #): OP
  // Admin and above, asked in the service. Our own WO # is never edited.
  app.patch('/work-orders/:id/name', async (req) => {
    const { p, allow } = acting(req);
    requirePerm(p, 'work_orders', 'view', 'You cannot view work orders');
    const { id } = parse(idParamsSchema, req.params);
    const { name } = parse(z.object({ name: z.string().max(500) }).strict(), req.body);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const res = await renameWorkOrder(taskId, name, p);
    if (res.detail) redactWorkOrder(allow, res.detail);
    return res;
  });

  // S7 · one field's change history, permission-gated twice: the history
  // grant, and the field itself must be one the caller may see.
  app.get('/work-orders/:id/field-history', async (req) => {
    const { id } = parse(idParamsSchema, req.params);
    const { field, limit } = parse(fieldHistoryQuerySchema, req.query);
    const { p, allow } = requireView(req);
    requirePerm(p, 'work_orders/history', 'view', 'You cannot view field history');
    assertFieldVisible(allow, field);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return { items: await getFieldHistory(taskId, field, limit) };
  });

  // Per-field change timestamps — the audit trail as data. Unlike
  // /field-history this carries no before/after trail: just when each field
  // first/last changed and what it became, for any page that needs the
  // timestamps without displaying the history. Hidden fields are left out.
  app.get('/work-orders/:id/field-times', async (req) => {
    const { p, allow } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const items = await getFieldTimes(taskId);
    return { items: items.filter((t) => allow(fieldPermKey(t.field), 'view')) };
  });

  // S2 · the merged updates+activity stream, newest-first.
  app.get('/work-orders/:id/feed', async (req) => {
    const { p, allow } = requireView(req);
    requirePerm(p, tabPermKey('overview'), 'view', 'You cannot view the Overview tab');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return getFeed(taskId, mayViewClientMessages(allow));
  });

  // 0052 · the Messages tab: the work order's own thread (internal and
  // client-visible), the client system it is linked to, and the Quo technician
  // thread when one is correlated. Oldest-first.
  app.get('/work-orders/:id/messages', async (req) => {
    const { p, allow } = requireView(req);
    requirePerm(p, tabPermKey('messages'), 'view', 'You cannot view messages');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return listMessages(taskId, p, allow);
  });

  // 2026-11-02 · the Notifications tab: every notice and Pulse ping raised
  // about this work order, to whoever got it. A notice that points at a tab
  // the viewer may not open (Payables, Messages…) is left out.
  app.get('/work-orders/:id/notifications', async (req) => {
    const { p, allow } = requireView(req);
    requirePerm(p, tabPermKey('notifications'), 'view', 'You cannot view the Notifications tab');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const wo = await query<{ wo_number: string }>(`SELECT wo_number FROM task WHERE id = $1`, [taskId]);
    const canOpenLink = (link: string | null): boolean => {
      const tab = link ? new URLSearchParams(link.split('?')[1]?.split('#')[0] ?? '').get('tab') : null;
      return !tab || allow(tabPermKey(tab), 'view');
    };
    return listWorkOrderNotices(taskId, wo.rows[0]?.wo_number ?? '', canOpenLink);
  });

  // 0089 · the people the composer's @ list offers: active people who can
  // open this work order and its Messages tab (each by their own scope).
  // UAT #48 (Elise, 2026-11-16) · reminders to managers: what is waiting for
  // a manager on this work order, and Send reminder (the dispatchers and the
  // OP Admin; one per approval per hour; services/approvalReminders.ts).
  // 2026-12-03 · what stands between this work order and Ops Completed.
  app.get('/work-orders/:id/ops-pending', async (req) => {
    const { p } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return opsPendingFor({ query }, taskId);
  });

  app.get('/work-orders/:id/pending-approvals', async (req) => {
    const { p } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return listPendingApprovals(taskId, p);
  });

  app.post('/work-orders/:id/approval-reminders', async (req) => {
    const { p } = requireView(req);
    const { id } = parse(idParamsSchema, req.params);
    const body = parse(
      z.object({
        kind: z.enum(['task', 'quote', 'payment', 'nte_request', 'purchase']),
        id: z.string().uuid(),
        note: z.string().max(APPROVAL_REMINDER_NOTE_MAX).nullable().optional(),
      }).strict(),
      req.body,
    );
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return sendApprovalReminder(taskId, body, p);
  });

  app.get('/work-orders/:id/mention-candidates', async (req) => {
    const { p } = acting(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot post messages');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    // 0142 · ?client=1: the @ list of a client-visible message offers only
    // the people who read the client conversation.
    const clientVisible = (req.query as Record<string, unknown> | undefined)?.client === '1';
    return { items: await mentionCandidates(taskId, undefined, clientVisible) };
  });

  // 0052 · post a message. Internal needs `work_orders/comments` create;
  // client-visible also needs `work_orders/comments/client` create — the
  // one the Roles screen calls "Message the client".
  app.post('/work-orders/:id/messages', async (req, reply) => {
    const { p, allow } = acting(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot post messages');
    const { id } = parse(idParamsSchema, req.params);
    const input = parse(messageBodySchema, req.body);
    if (input.client_visible) {
      // 0142 · posting to the client needs reading it too.
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'view', 'You cannot see the client messages');
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'create', 'You cannot message the client');
    }
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');

    const item = await postMessage(taskId, input, p, allow);

    // S5 · a message is EVIDENCE. Any message acknowledges an emergency; a
    // client-visible one is the chase that silences approval_followup.
    await evaluateForTask(taskId);
    return reply.status(201).send({ item });
  });

  // 0138 · Improve: Claude rewrites the draft in the composer (Polish, More
  // formal, Shorter, Friendlier, or the person's own instruction). Posts
  // nothing — the composer shows the suggestion and the person decides.
  // Needs what posting would need; the model, the daily limit and the
  // monthly budget are Dashboard › AI usage's, the allowance the signed-in user's.
  app.post('/work-orders/:id/messages/improve', async (req) => {
    const { p } = acting(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot post messages');
    const { id } = parse(idParamsSchema, req.params);
    const input = parse(improveBodySchema, req.body);
    if (input.client_visible) {
      // 0142 · posting to the client needs reading it too.
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'view', 'You cannot see the client messages');
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'create', 'You cannot message the client');
    }
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return improveMessage(taskId, input, req.auth!.user.id);
  });

  // 0205 · files of an internal message: where to put one, then its bytes.
  app.post('/work-orders/:id/messages/upload-start', async (req) => {
    const { p } = acting(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot post messages');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const body = parse(attachmentStartSchema, req.body);
    const wo = await query<{ wo_number: string }>('SELECT wo_number FROM task WHERE id = $1', [taskId]);
    return startMessageFileUpload(taskId, wo.rows[0]?.wo_number ?? id, body, p.id);
  });

  app.get('/work-orders/:id/messages/:messageId/files/:fileId', async (req, reply) => {
    const { p, allow } = requireView(req);
    requirePerm(p, tabPermKey('messages'), 'view', 'You cannot view messages');
    const { id, messageId, fileId } = parse(messageParamsSchema.extend({ fileId: z.string().uuid() }), req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    const file = await readMessageFile(taskId, messageId, fileId, allow);
    return reply
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `inline; filename="${file.fileName.replace(/"/g, '')}"`)
      .header('Cache-Control', 'private, max-age=300')
      .send(file.stream);
  });

  // 0205 · delete one's own internal message; react to one.
  app.delete('/work-orders/:id/messages/:messageId', async (req) => {
    const { p, allow } = requireView(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot delete messages');
    const { id, messageId } = parse(messageParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return { item: await deleteMessage(taskId, messageId, p, allow) };
  });

  app.post('/work-orders/:id/messages/:messageId/reaction', async (req) => {
    const { p, allow } = requireView(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'create', 'You cannot react to messages');
    const { id, messageId } = parse(messageParamsSchema, req.params);
    const { emoji } = parse(z.object({ emoji: z.enum(MESSAGE_REACTIONS) }), req.body);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return { item: await reactToMessage(taskId, messageId, emoji, p, allow) };
  });

  // 0052 · edit one's own message while no client system has accepted it
  // (409 MESSAGE_SENT afterwards, 403 for anyone but the author).
  app.patch('/work-orders/:id/messages/:messageId', async (req) => {
    const { p, allow } = acting(req);
    requirePerm(p, MESSAGE_PERM_KEY, 'edit', 'You cannot edit messages');
    const { id, messageId } = parse(messageParamsSchema, req.params);
    const input = parse(messageEditSchema, req.body);
    if (input.client_visible === true) {
      // 0142 · posting to the client needs reading it too.
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'view', 'You cannot see the client messages');
      requirePerm(p, CLIENT_MESSAGE_PERM_KEY, 'create', 'You cannot message the client');
    }
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');

    const item = await editMessage(taskId, messageId, input, p, allow);
    await evaluateForTask(taskId);
    return { item };
  });

  // S3 · the Quo conversation mirror — oldest-first thread + its channel header.
  // A WO with no linked Quo line is NOT an error: it returns conversation:null
  // and the web renders the empty state. (Also carried by GET /messages.)
  // 0095 · the technician texts are drawn on Tech Hub, so its tab decides.
  app.get('/work-orders/:id/messages/quo', async (req) => {
    const { p } = requireView(req);
    requirePerm(p, tabPermKey(TECH_HUB_TAB), 'view', 'You cannot view the technician texts');
    const { id } = parse(idParamsSchema, req.params);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');
    return getQuoMessages(taskId);
  });

  // S3 · send a text to the technician. Local-only until the real Quo pipe
  // lands, hence pending_sync=true on the stored row.
  app.post('/work-orders/:id/messages/quo', async (req, reply) => {
    const { p } = acting(req);
    requirePerm(p, tabPermKey(TECH_HUB_TAB), 'view', 'You cannot text the technician');
    const { id } = parse(idParamsSchema, req.params);
    const { body } = parse(quoTextSchema, req.body);
    const taskId = await resolveTaskId(id, p);
    if (!taskId) throw notFound('Work order not found');

    const conversationId = await resolveConversationId(taskId);
    if (!conversationId) throw notFound('No Quo conversation linked to this work order');

    // Reads that need no lock run on the pool first; sendMessage opens its own transaction.
    const actor = actorFromRequest(req);
    const item = await sendMessage(taskId, conversationId, body, actor);

    // S5 · texting the technician is activity on the work order, which is what
    // acknowledging an emergency looks like in practice.
    await evaluateForTask(taskId);
    return reply.status(201).send({ item });
  });
}

// History and field-times address fields by CATALOGUE key ('fields.<key>' or a
// promoted column) — the same address the permission path is built from.
function assertFieldVisible(allow: ReturnType<typeof allowFor>, key: string): void {
  if (!allow(fieldPermKey(key), 'view')) {
    throw new ApiError('FORBIDDEN', `You cannot view "${key.replace(/^fields\./, '')}"`, {
      required_permission: `${fieldPermKey(key)}:view`,
    });
  }
}
