// Typed fetch wrappers over same-origin /api/* (Vite proxies to :5174).
// TYPE-ONLY imports from @theone/shared — no runtime value ever crosses this
// boundary (SPRINT1-SPEC §8 Card C). Web never imports @theone/db.
import type { ClientReportResponse, ClientReportWoDetail } from '@theone/shared';
import type { PermDashboardInfo, PermFieldInfo, PermMap, PermissionSet } from '@theone/shared';
// 0070: sign-off sheets.
import type { SignoffFormSubmit, SignoffFormView, SignoffShareInput, SignoffShareResult, WoSignoffResponse } from '@theone/shared';
// 0073: a work order saved as a PDF.
import type { WoNotificationsResponse } from '@theone/shared';
import type { QuoteDeclineKind } from '@theone/shared';
import type { ClientUpdateSchedule as DashEmailSchedule, DashboardEmail } from '@theone/shared';
import type { QuoteHistoryResponse } from '@theone/shared';
// UAT #48: reminders to managers.
import type { OpsPending, ApprovalReminderResult, PendingApprovalKind, PendingApprovalsResponse } from '@theone/shared';
// 2026-12-02: import a work order from ClickUp.
import type { ClickUpImportCandidate, ClickUpImportResult, ClickUpSyncResult } from '@theone/shared';
// 0140: address suggestions from Google Maps.
import type { AddressPlaceResponse, AddressSuggestResponse, GoogleUsageOverview } from '@theone/shared';
import type { QuoteTemplateInput, QuoteTemplatePatch, QuoteTemplatesResponse } from '@theone/shared';
// 0074: Admin › Integrations.
import type { TeamsEvent, TeamsOverview, TeamsPaymentRequest, TeamsPaymentsOverview } from '@theone/shared';
import type { ClickUpChangesResponse, ClickUpMonitorOverview, ClickUpOverview, EcotrakOverview, EmailIntakeMailbox, EmailIntakeOverview, EmailIntakeSource, IntegrationsResponse } from '@theone/shared';
// 0138: AI usage — models, limits, cost; Improve message.
import type {
  TeamsTiming,
  TeamsTimingKind,
  AiFeature,
  AiFeatureSettingView,
  AiImproveInput,
  AiImproveResponse,
  AiSettingInput,
  AiAccessDetail,
  AiAccessMine,
  AiAccessSummary,
  AiArea,
  AiConnectRequest,
  AiStatusResponse,
  AiUsagePeriod,
  AiUsageResponse,
} from '@theone/shared';
// 0075: Admin › Documentation.
import type { DocsContent, DocsMarkdownKind, DocsSnapshot } from '@theone/shared';
import type { SharePointFolderRef, SharePointOverview, SharePointSettings, SharePointTestResult } from '@theone/shared';
// Who is free to take a work order (the Assignee pickers' availability view).
import type { AppLatestChange, AssigneeAvailabilityResponse, WoLatestChange } from '@theone/shared';
import type {
  AssistantAskInput,
  AssistantAskResponse,
  AssistantConversation,
  AssistantConversationSummary,
  AssistantFeedbackResponse,
  AssistantMessage,
  AssistantNote,
  AssistantNoteInput,
  AssistantStatus,
} from '@theone/shared';
import type { PmOccurrence, PmSchedule, PmScheduleInput, PmSchedulesResponse } from '@theone/shared';
import type { BillingProposal, BillingProposalsResponse } from '@theone/shared';
import type {
  ClientUpdate,
  ClientUpdateChart,
  ClientUpdateDelivery,
  ClientUpdateInput,
  ClientUpdateInsights,
  ClientUpdatePublicView,
  ClientUpdateRecipient,
  ClientUpdatesResponse,
  MailStatus,
} from '@theone/shared';
import type {
  HoloChoices,
  HoloInbox,
  HoloMine,
  HoloMineDetail,
  HoloSendInput,
  HoloSendResult,
  HoloSettings,
  HoloShownTo,
  ClientAlertDetail,
  ClientAlertOutcome,
  ClientAlertsResponse,
  ClientAlertSummary,
  HoloState,
  HoloTicketDetail,
  HoloTicketPatch,
} from '@theone/shared';
import { noteLastMessage } from '../lib/lastMessage';
import type {
  ApprovalCounts,
  ApprovalListResponse,
  ApprovalTask,
  ApprovalTaskResponse,
  ApprovalTasksResponse,
  FmCicoMethod,
  Holiday,
  VisitInput,
  WoVisit,
  WoVisitResponse,
  WoVisitsResponse,
  // 0041 · "Add work order": the form is configuration, so its shape is shared.
  WoCreateForm,
  WoCreateInput,
  WoCreateMode,
  WoNumberCheck,
  // 0042 · dashboards as records, shared to roles (0073: and to people).
  Dashboard,
  DashboardShareOptions,
  DashboardsResponse,
  WidgetConfig,
  WidgetKind,
  WidgetResult,
  WidgetWidth,
  // 0043 · the photos and files a work order carries.
  Attachment,
  AttachmentReview,
  AttachmentUpload,
  AttachmentUploadStart,
  AttachmentUploadTicket,
  AttachmentsResponse,
  // 0045 · the bill to the client.
  Invoice,
  InvoiceCreateInput,
  InvoiceUpdateInput,
  InvoicesResponse,
  // 0046 · contracts and labor rates.
  Contract,
  ContractInput,
  ContractsResponse,
  PriceCard,
  PriceCardInput,
  PricesResponse,
  ResolvedRates,
  // 0047 · vendor bills and approval tiers.
  VendorBill,
  VendorBillCreateInput,
  VendorBillUpdateInput,
  VendorBillsResponse,
  ApprovalTier,
  ApprovalTierInput,
  // 0048 · the quote as a document.
  QuoteDocumentType,
} from '@theone/shared';
import type {
  Kpis,
  Status,
  WorkOrderDetail,
  WorkOrderListItem,
  WorkOrderListResponse,
  ActivityEntry,
  ApiError,
  CommentCreatedResponse,
  FeedResponse,
  // S4 — aliased so the local envelope/input types below can reference the
  // shared shapes without shadowing the re-exports they sit beside.
  Quote as SharedQuote,
  QuoteLineType as SharedQuoteLineType,
  QuotePermissions as SharedQuotePermissions,
  QuotePath,
  QuoteStatus as SharedQuoteStatus,
  QuoteTotalRule as SharedQuoteTotalRule,
  PaymentRequest as SharedPaymentRequest,
  PaymentRequestsResponse as SharedPaymentRequestsResponse,
  PaymentHistoryResponse,
  PaymentListResponse,
  PaymentRequestResponse,
  PaymentDeleteResponse,
  PaymentMethod as SharedPaymentMethod,
  PaymentAddress as SharedPaymentAddress,
  PaymentRequestStatus as SharedPaymentRequestStatus,
  VendorsResponse as SharedVendorsResponse,
  Vendor as SharedVendor,
  VendorYtd as SharedVendorYtd,
  SalesTaxLookup as SharedSalesTaxLookup,
  // S4.1 — the "Viewing as" list.
  PrincipalsResponse as SharedPrincipalsResponse,
  // S6 — the list's field catalogue, filter vocabulary and saved views.
  WoFieldCatalogue,
  WoFilterSet,
  WoFilterOp,
  WoFieldType,
  WoSort,
  SavedView,
  BulkUpdateResult,
  ImportResult,
  // Automations — the admin rules engine.
  AutomationItem,
  AutomationRunItem,
  AutomationTrigger,
  AutomationAction,
  AutomationEntity,
  AutomationEnrollResult,
  // Metrics — dashboard cards over any field, durations between two events.
  MetricEvent,
  MetricBreakdown,
  MetricDuration,
  WoFieldTime,
} from '@theone/shared';
// 0052 — used by the Messages tab's own response shape below.
import type { ClientSystem, MentionCandidatesResponse, WoMessage, WoMessageResponse } from '@theone/shared';

// ── S2 contract types ────────────────────────────────────────────────────────
// The Sprint-2 shapes are authored in @theone/shared alongside the S1 ones.
// Re-exported here so page/component modules keep importing from one place.
export type {
  // S6 — the work-order list's own contract.
  WoFieldCatalogue,
  WoFieldDescriptor,
  WoFieldOption,
  WoFieldType,
  WoFilterOp,
  WoFilterRule,
  WoFilterSet,
  WoSort,
  WorkOrderGroupCount,
  SavedView,
  BulkUpdateResult,
  ImportResult,
  ImportRowResult,
  Phase,
  Money,
  FeedActor,
  FeedComment,
  FeedStatusChanged,
  FeedCreated,
  FeedItem,
  FeedResponse,
  CommentCreatedResponse,
  // 0052 — messages on the work order.
  WoMessage,
  WoMessageResponse,
  MessageDelivery,
  MessageSource,
  ClientSystem,
  ClientMessageTarget,
  // 0089 — @mentions in messages.
  MentionCandidate,
  MentionCandidatesResponse,
  MessageMention,
  AutomationItem,
  AutomationRunItem,
  AutomationTrigger,
  AutomationTriggerKind,
  AutomationAction,
  AutomationEntity,
  AutomationEnrollResult,
  MetricEvent,
  MetricBreakdown,
  MetricBreakdownBucket,
  MetricDuration,
  MetricDurationSample,
  WoFieldTime,
} from '@theone/shared';

/** GET /api/statuses items — `phase` is part of Status as of S2. */
export type StatusWithPhase = Status;

/** Attachment rows the detail response may carry. The S1 DDL ships the table
    but no route populates it yet, so the field is optional on the client. */
export interface WorkOrderAttachment {
  id: string;
  file_name: string;
  storage_key?: string | null;
  content_type?: string | null;
  client_visible?: boolean;
  created_at?: string | null;
}

/** GET /api/work-orders/:id, plus the not-yet-served attachment list. */
export interface WorkOrderDetailV2 extends WorkOrderDetail {
  attachments?: WorkOrderAttachment[] | null;
}

// ── S3 contract types — Messages / Quo mirror ────────────────────────────────
// These describe the Sprint-3 endpoints below. They are NOT in @theone/shared
// (packages/** is Agent A's; web never edits it), so they are declared here —
// the single place the web app describes an API payload. Shapes are the S3
// contract verbatim.

/** The vendor the conversation is correlated to (WO → payable/seed link). */
export interface QuoVendor {
  id: string;
  name: string;
  phone: string | null;
  trades: string[] | null;
}

export interface QuoConversation {
  id: string;
  vendor: QuoVendor;
  quo_line_label: string | null;
  claimed_by: string | null;
  counts: { calls: number; texts: number; photos: number };
  first_contact: string | null;
  last_activity: string | null;
  /** Optional: when the channel was linked. Not part of the required contract,
      so the channel header falls back to `first_contact` when it is absent. */
  created_at?: string | null;
}

/** One line of a call transcript (quo_call.transcript JSONB). */
export interface QuoTranscriptLine { speaker: string; line: string }

/** One MMS attachment (quo_message.media JSONB). */
export interface QuoMedia { name: string; label: string }

export interface ThreadCall {
  type: 'call';
  id: string;
  conversation_id?: string;
  direction: 'in' | 'out';
  duration_seconds: number | null;
  ai_summary: string | null;
  transcript: QuoTranscriptLine[] | null;
  occurred_at: string;
}

export interface ThreadMessage {
  type: 'message';
  id: string;
  conversation_id?: string;
  direction: 'in' | 'out';
  body: string;
  media: QuoMedia[] | null;
  delivered: boolean;
  pending_sync: boolean;
  occurred_at: string;
}

export interface ThreadSegment {
  type: 'segment';
  id: string;
  conversation_id?: string;
  label: string;
  started_at: string;
}

export type ThreadItem = ThreadCall | ThreadMessage | ThreadSegment;

/** GET /api/work-orders/:id/messages — items are OLDEST-FIRST. */
export interface MessagesResponse {
  conversation: QuoConversation | null;
  items: ThreadItem[];
}

/** UAT #48 · what is waiting for a manager on the work order, and a
    reminder about one of them (the dispatchers and the OP Admin). */
/** 2026-12-03 · what is still to fill before Ops Completed. */
export function getOpsPending(idOrNumber: string): Promise<OpsPending> {
  return request<OpsPending>(`/work-orders/${encodeURIComponent(idOrNumber)}/ops-pending`);
}

export function getPendingApprovals(idOrNumber: string): Promise<PendingApprovalsResponse> {
  return request<PendingApprovalsResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/pending-approvals`);
}

export function sendApprovalReminder(
  idOrNumber: string,
  body: { kind: PendingApprovalKind; id: string; note?: string | null },
): Promise<ApprovalReminderResult> {
  return request<ApprovalReminderResult>(`/work-orders/${encodeURIComponent(idOrNumber)}/approval-reminders`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Sync from ClickUp (2026-12-03): a work order already in OBI takes its task's values. */
export function syncFromClickUp(body: { name?: string; clickup_task_id?: string }): Promise<ClickUpSyncResult | { candidates: ClickUpImportCandidate[] }> {
  return request(`/work-orders/sync-clickup`, { method: 'POST', body: JSON.stringify(body) });
}

/** Import from ClickUp (2026-12-02): 201 the work order, or 200 the tasks to pick from. */
export function importFromClickUp(body: { name?: string; clickup_task_id?: string }): Promise<ClickUpImportResult | { candidates: ClickUpImportCandidate[] }> {
  return request(`/work-orders/import-clickup`, { method: 'POST', body: JSON.stringify(body) });
}

/** POST /api/work-orders/:id/messages/quo — 201 { item }. */
export interface MessageCreatedResponse { item: ThreadMessage }

/** The API's Zod bound on the outbound text body. */
export const MESSAGE_MAX = 1600;

/** GET /api/work-orders/:id/notifications (2026-11-02) — every notice and
    Pulse ping raised about the work order, to whoever got it. */
export function getWorkOrderNotifications(idOrNumber: string): Promise<WoNotificationsResponse> {
  return request<WoNotificationsResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/notifications`);
}

/** GET /api/work-orders/:id/messages (0052) — the work order's own thread
    (oldest-first), the client system it is linked to, and the Quo technician
    thread above. Declared here rather than re-exported so `quo` carries the
    browser-side Quo types the Messages tab already renders from. */
export interface WoMessagesResponse {
  items: WoMessage[];
  client_system: ClientSystem | null;
  quo: MessagesResponse;
  storage_ready: boolean;
}

export interface ListWorkOrdersParams {
  /** A status_group_def code (admins can add groups beyond the built-in five). */
  status_group?: string;
  status_id?: string;
  search?: string;
  /** S6 — serialised as JSON in the query string (see `toQuery`). */
  filters?: WoFilterSet;
  sort?: WoSort | null;
  group_by?: string | null;
  /** The person's own group order (shared groupOrder.ts); sent as JSON, since
      a group's name may hold a comma. */
  group_order?: string[] | null;
  /** Elise, 2026-12-20 · read the rows in the person's own dragged order
      (user_pref `wo.row_order`, which the API reads). Ignored under a sort. */
  manual_order?: boolean;
  /** Elise, 2026-12-24 · grouped: the open groups ('' = the empty one) and how
      many rows of each. The reply then holds only those rows, every group's
      count, and each row's `group_key`. */
  open_groups?: Record<string, number>;
  /** Only this group of `group_by` (the id sweep behind Select group). */
  in_group?: { key: string };
  /** Which columns to project. Custom fields arrive on `item.custom`. */
  columns?: string[];
  limit?: number;
  offset?: number;
  /** 0279 · everybody's work orders: the All work orders tab, or the search box. */
  all?: 'tab' | 'search';
  /** 0284 · only the work orders shared with me. */
  shared?: true;
  /** S5 — orders worst-obligation first (tier desc, then most overdue), ahead of `sort`. */
  breach?: boolean;
}

// ── S4 contract types — Quotes & payment requests ────────────────────────────
// UNLIKE the S3 block above, these are NOT re-declared here: @theone/shared
// carries the whole Sprint-4 contract (it is "the single source of truth for
// cross-boundary types") and apps/api implements exactly those shapes against
// migration 0003. They are re-exported so page modules keep importing from one
// place, and the web never diverges from what the server actually sends.
//
// Money crosses the wire as a NUMBER on these payloads. The builder still
// validates the RAW STRING the operator typed (lib/quoteTotals.ts — "-75" must
// stay invalid, not silently become 75) and converts exactly once, on save.
// Amounts/subtotals/totals are NEVER stored: computeQuoteTotals() owns the
// arithmetic on both sides (RULE B).
export type {
  Role,
  QuoteStatus,
  QuoteSectionKind,
  QuoteLineType,
  QuoteTotalRule,
  QuoteLine,
  QuoteSection,
  QuoteOptionTotal,
  QuoteTotals,
  QuoteSummary,
  QuotePermissions,
  Quote,
  LaborRate,
  SalesTaxLookup,
  WoAction,
  WoActionState,
  WoActionMap,
  PaymentRequestStatus,
  PaymentRequestPayee,
  PaymentRequest,
  PaymentRequestsResponse,
  PaymentAddress,
  Vendor,
  VendorsResponse,
  VendorYtd,
  // S4.1 — principals ("Viewing as").
  PrincipalListItem,
  PrincipalsResponse,
} from '@theone/shared';

/**
 * GET /api/work-orders/:id/quote.
 *
 * `quote: null` = no quote has been built yet. `permissions` is optional at the
 * envelope level: the gates normally ride on `quote.permissions`, but when
 * there is no quote there is nothing to hang them off, so the route may lift
 * them onto the envelope. Absent both, the create CTA stays live and a 403
 * from the POST is surfaced inline (see QuoteBuilderPage).
 */
export interface QuoteEnvelope {
  quote: SharedQuote | null;
  permissions?: SharedQuotePermissions;
}

/** POST/PUT /api/work-orders/:id/quote and every lifecycle POST — 200 { quote }. */
export interface QuoteResponse {
  quote: SharedQuote;
}

/** One line of the PUT body. `amount` is not sent — the server computes it. */
export interface QuoteLineInput {
  line_type: SharedQuoteLineType;
  description: string;
  qty: number;
  rate: number;
  /** Yoda Day (1-based). null = single-day job. */
  day: number | null;
  ot: boolean;
  /** 0048 · unit of measure and the line's own tax / markup percentages. */
  uom: string | null;
  tax_pct: number;
  markup_pct: number;
}

/** One section of the PUT body. The CURRENT round's unlocked sections are
    replaced whole, in array order: the incurred section first (round 1 only),
    then the options (whose A/B/C labels are derived from that position
    server-side and never stored). */
export interface QuoteSectionInput {
  kind: 'incurred' | 'option';
  name: string | null;
  narrative_reported: string | null;
  scope_lines: string[];
  /** 0146 · the section's own specs (internal) and note to the customer. */
  specs: string | null;
  note_to_customer: string | null;
  /** 0246 · a multi-day job's note per day (item 0 = Day 1). */
  day_notes: string[];
  include_in_summary: boolean;
  lines: QuoteLineInput[];
}

/** PUT /api/work-orders/:id/quote — everything an editor can change. */
export interface QuoteUpdateInput {
  /** D2 — a PERCENT; the $ amount is computed server-side. */
  sales_tax_pct: number;
  /** 0255 · false while the Sales tax box is empty. */
  sales_tax_set: boolean;
  total_rule: SharedQuoteTotalRule;
  bill_to: string | null;
  is_cost_tbd: boolean;
  no_incurred_charges: boolean;
  /** Our cost typed in the Money rail; omitted = unchanged. */
  total_cost?: number | null;
  /** Legacy quote-wide fields (0146 moved them onto the sections); the
      builder no longer sends them. */
  specs?: string | null;
  note_to_customer?: string | null;
  /** Non-null once someone used "Edit text": a PINNED manual summary that stops
      the auto-sync. Null = the summary tracks the generated `summary.auto`. */
  summary_pinned: string | null;
  sections: QuoteSectionInput[];
  /** 0048 · the document fields. */
  document_type?: QuoteDocumentType;
  currency?: string;
  ship_to?: string | null;
}

/** GET /api/quotes — the sidebar "Quotes" list page. Not part of the shared
    contract (no other consumer), so it is declared here. */
export interface QuoteListItem {
  /** 2026-12-29 · this viewer decides it because they are assigned to the work order. */
  can_decide?: boolean;
  id: string;
  task_id: string;
  wo_number: string;
  /** The client's own WO number, the one the lists show. */
  wo_ext_name?: string | null;
  /** 0048 · the document number (Q-SFM-2026-0001). */
  number: string | null;
  title: string | null;
  client: string | null;
  status: SharedQuoteStatus;
  rev: number;
  current_round: number;
  grand_total: number | null;
  updated_at: string | null;
  /** The work order's own numbers as they stand now (Approvals inbox columns). */
  wo_due: string | null;
  wo_nte: number | null;
  wo_cost: number | null;
  /** UAT #31: paid payment requests + paid vendor bills on the work order. */
  wo_paid: number | null;
  /** Rule 2.5.1: the work order is flagged Emergency. */
  wo_emergency: boolean;
  /** Rules 7.3.x: the work order is flagged Escalated. */
  wo_escalated: boolean;
  /** Elise, 2026-12-16: who holds the OP Admin field (comma-joined names), so
      an Operations Admin's For me lane lists their own work orders. */
  wo_op_admin: string | null;
  /** UAT T5b (D2): who submitted it (else who created it) — their Approve is
      drawn locked (quoteSelfApprovalLock). */
  submitted_by: string | null;
  /** Their display name (Approvals › Requested by). */
  submitted_by_name?: string | null;
  /** 0109: which kind of decline (null unless client_declined) — a BFI
      decline is ready to invoice like a client-approved quote. */
  client_decline_kind: QuoteDeclineKind | null;
  /** 2026-12-03 · how the quote is corrected (quotePath.ts). */
  correction_path: QuotePath;
  /** Corrected, above the NTE, not sent to the client yet. */
  ready_to_send: boolean;
  /** Elise, 2026-12-14 · a BFI job: corrected by a manager, never sent. */
  bfi_job: boolean;
}

export interface QuoteListResponse {
  items: QuoteListItem[];
  total: number;
}

// ── Payment requests (payables) ──────────────────────────────────────────────

/** Yoda method CODES (D7) with their display labels. The wire carries the code.
 *  Listed alphabetically by label (Elise, 2026-11-15); the form's default is
 *  still Credit card (RequestPaymentPage's initial state). */
export const PAYMENT_METHODS: readonly { value: SharedPaymentMethod; label: string; hint: string }[] = [
  { value: 'ach', label: 'ACH', hint: 'Routing + account number — 1 extra AP day' },
  { value: 'cashapp', label: 'Cash App', hint: '$cashtag' },
  { value: 'check', label: 'Check', hint: 'Mailed — allow 3–5 business days' },
  { value: 'credit', label: 'Credit card', hint: '' },
  { value: 'zelle', label: 'Zelle', hint: 'Email or phone enrolled with Zelle' },
];
export type PaymentMethod = SharedPaymentMethod;
export function methodLabel(m: string): string {
  return PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m;
}

/**
 * POST /api/work-orders/:id/payment-requests.
 *
 * FLAT, not nested under `payee` the way the RESPONSE is: the route's Zod schema
 * is `.strict()`, so an unrecognised key is a 400. The payee is EITHER a vendor
 * record (`vendor_id`) OR a manual name + phone — and the manual branch needs
 * BOTH halves, which is why the free-entry fallback makes the phone required.
 */
export interface PaymentRequestInput {
  vendor_id: string | null;
  payee_name: string | null;
  payee_phone: string | null;
  purpose: string;
  amount: number;
  method: SharedPaymentMethod;
  payment_address: SharedPaymentAddress | null;
  note: string | null;
  recipient_name: string | null;
  recipient_phone: string | null;
  recipient_is_store: boolean;
  override_blacklist?: boolean;
  /** Elise, 2026-10-28: the reason, when the API asked for one
      (409 PAYMENT_OVERAGE_REASON — Cost past the NTE or the approved quote). */
  overage_reason?: string | null;
  /** 0122: one per Submit; the API answers a repeat with the request already filed. */
  submit_key?: string;
}

export interface PaymentRequestCreatedResponse {
  item: SharedPaymentRequest;
}

export interface PaymentItemResponse {
  item: SharedPaymentRequest;
}

export type { PaymentDeleteResponse } from '@theone/shared';

/** GET /api/payments query — every filter is optional. */
export interface PaymentQueueParams {
  status?: SharedPaymentRequestStatus;
  billing_entity?: string;
  vendor_id?: string;
  q?: string;
  pending_delete?: 'true';
  needs_w9?: 'true';
  page?: number;
  page_size?: number;
  /** Elise 2026-11-16 · the Approvals page: only the work orders the person is on. */
  assigned?: '1';
}

/** Thrown for any non-2xx response, carrying the API's { error } envelope. */
export class ApiRequestError extends Error {
  code: string;
  status: number;
  details: unknown;
  constructor(status: number, body: ApiError | null, fallback: string) {
    const err = body?.error;
    super(err?.message ?? fallback);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = err?.code ?? 'INTERNAL';
    this.details = err?.details ?? null;
  }
}

/** S5 — the acting principal now comes from the SESSION, not from the client.
    Until S5 this module read a pinned uuid out of localStorage and sent it as an
    `X-Actor-Id` header, which meant the browser chose its own identity and
    therefore its own permissions. The API ignores that header entirely now.

    `credentials: 'same-origin'` is what carries the httpOnly session cookie.
    Vite proxies /api to :5174 so every call here is same-origin by construction.

    A 401 anywhere means the session is gone — expired, signed out in another
    tab, or the account was disabled. Rather than let each caller invent its own
    recovery, one listener bounces to the sign-in screen. */

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(fn: UnauthorizedHandler | null): void {
  onUnauthorized = fn;
}

/** This page load's id (0126 live sync): every request carries it, so the API
    can tell the other screens a write happened and this one that it was its
    own. Random, not secret; a new one per page load. */
export const TAB_ID: string = (() => {
  try {
    return crypto.randomUUID().replace(/-/g, '');
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  }
})();

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'x-obi-tab': TAB_ID,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let body: ApiError | null = null;
    try {
      body = (await res.json()) as ApiError;
    } catch {
      /* non-JSON error body */
    }
    // /auth/me answers "not signed in" with a 200, so a 401 here is always a
    // session that died mid-flight — never the initial unauthenticated load.
    if (res.status === 401 && onUnauthorized) onUnauthorized();
    const failure = new ApiRequestError(res.status, body, `Request failed: ${res.status}`);
    // 0261 · Komobi sends the last refusal with a bug report.
    if (res.status !== 401 && init?.method && init.method !== 'GET') noteLastMessage(failure.message);
    throw failure;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function toQuery(params: object): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    // S6 — `filters`/`sort` travel as JSON and `columns` as a comma list, so
    // the browser and the API exchange exactly the object a saved view stores
    // rather than a flattened encoding each side has to reassemble.
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      // A group's name may hold a comma: the group order goes as JSON.
      q.set(k, k === 'group_order' ? JSON.stringify(v) : v.join(','));
    } else if (typeof v === 'object') {
      q.set(k, JSON.stringify(v));
    } else {
      q.set(k, String(v));
    }
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** S5: the list rows may carry `worst_obligation` (the Clock column). The type
    is a SUPERSET of the shared one — every S1–S4 caller keeps type-checking. */
export function listWorkOrders(
  params: ListWorkOrdersParams = {},
): Promise<WorkOrderListResponseV2> {
  return request<WorkOrderListResponseV2>(`/work-orders${toQuery(params)}`);
}

export function getWorkOrder(idOrNumber: string): Promise<WorkOrderDetailV2> {
  return request<WorkOrderDetailV2>(`/work-orders/${encodeURIComponent(idOrNumber)}`);
}

/** 0284 · who a work order is shared with, and sharing it. */
export function getWoShares(woId: string): Promise<import('@theone/shared').WoSharesResponse> {
  return request(`/work-orders/${encodeURIComponent(woId)}/shares`);
}
export function getWoSharePeople(): Promise<{ items: import('@theone/shared').WoSharePerson[] }> {
  return request('/work-orders/share-people');
}
export function shareWorkOrders(body: { ids: string[]; people: string[]; access: import('@theone/shared').WoShareAccess }): Promise<import('@theone/shared').WoShareResult> {
  return request('/work-orders/shares', { method: 'POST', body: JSON.stringify(body) });
}
export function unshareWorkOrder(woId: string, principalId: string): Promise<void> {
  return request(`/work-orders/${encodeURIComponent(woId)}/shares/${encodeURIComponent(principalId)}`, { method: 'DELETE' });
}

/** 2026-12-27 · every other job at the same address. */
export function getWoSiteHistory(idOrNumber: string): Promise<import('@theone/shared').SiteHistoryResponse> {
  return request<import('@theone/shared').SiteHistoryResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/site-history`);
}

/** GET /api/work-orders/:id/feed — comments + status changes + creation, newest-first. */
export function getWorkOrderFeed(idOrNumber: string): Promise<FeedResponse> {
  return request<FeedResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/feed`);
}

/** GET /api/work-orders/:id/messages (0052) — the work order's own thread plus
    the Quo mirror (`quo.conversation: null` = no Quo line correlated). */
export function getWorkOrderMessages(idOrNumber: string): Promise<WoMessagesResponse> {
  return request<WoMessagesResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/messages`);
}

/** POST /api/work-orders/:id/messages — 201 { item }. Internal or
    client-visible; the latter needs the "Message the client" grant. */
export function postWorkOrderMessage(
  idOrNumber: string,
  input: { body: string; client_visible: boolean; mentions?: string[]; files?: MessageFileRef[] },
): Promise<WoMessageResponse> {
  return request<WoMessageResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/messages`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** 0205 · a file already put in the store, on its way into a message. */
export interface MessageFileRef {
  file_name: string;
  storage_key: string;
  ticket: string;
}

export function startMessageFileUpload(idOrNumber: string, input: AttachmentUploadStart): Promise<AttachmentUploadTicket> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/messages/upload-start`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function messageFileUrl(idOrNumber: string, messageId: string, fileId: string): string {
  return `/api/work-orders/${encodeURIComponent(idOrNumber)}/messages/${messageId}/files/${fileId}`;
}

/** 0205 · delete one's own internal message; react to one. */
export function deleteWorkOrderMessage(idOrNumber: string, messageId: string): Promise<WoMessageResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/messages/${messageId}`, { method: 'DELETE' });
}

export function reactToWorkOrderMessage(idOrNumber: string, messageId: string, emoji: string): Promise<WoMessageResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/messages/${messageId}/reaction`, {
    method: 'POST',
    body: JSON.stringify({ emoji }),
  });
}

/** PATCH /api/work-orders/:id/messages/:messageId — edit one's own unsent
    message (409 MESSAGE_SENT once a client system accepted it). */
export function patchWorkOrderMessage(
  idOrNumber: string,
  messageId: string,
  input: { body?: string; client_visible?: boolean; mentions?: string[] },
): Promise<WoMessageResponse> {
  return request<WoMessageResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/messages/${encodeURIComponent(messageId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

/** GET /api/work-orders/:id/mention-candidates (0089) — the people the
    composer's @ list offers: active, and able to open this work order. */
export function getMentionCandidates(idOrNumber: string, clientVisible = false): Promise<MentionCandidatesResponse> {
  // 0142 · a client-visible message offers only people who read the client conversation.
  return request<MentionCandidatesResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/mention-candidates${clientVisible ? '?client=1' : ''}`,
  );
}

/** GET /api/work-orders/:id/messages/quo — the Quo technician thread on its
    own (0095: Tech Hub draws it; gated on that tab, not on Messages). */
export function getWorkOrderQuoMessages(idOrNumber: string): Promise<MessagesResponse> {
  return request<MessagesResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/messages/quo`);
}

/** POST /api/work-orders/:id/messages/quo — queues an outbound text to the
    technician (direction 'out', pending_sync=true) and writes a
    `tech_message_sent` activity row. */
export function postWorkOrderQuoText(
  idOrNumber: string,
  input: { body: string },
): Promise<MessageCreatedResponse> {
  return request<MessageCreatedResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/messages/quo`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function patchStatus(
  idOrNumber: string,
  status_id: string,
  /** 2026-11-04: a move to Approved records the client's approval on a sent
      quote — how they approved (required then) and, with several options,
      which one or ones. */
  approval?: { note: string; section_ids: string[] },
  /** 2026-12-17: required for Assessment Sched / Job Sched. */
  scheduled_date?: string,
): Promise<WorkOrderDetail> {
  return request<WorkOrderDetail>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/status`,
    { method: 'PATCH', body: JSON.stringify({ status_id, ...(approval ?? {}), scheduled_date }) },
  );
}

export function getStatuses(): Promise<StatusWithPhase[]> {
  return request<StatusWithPhase[]>(`/statuses`);
}

/** One phase group (status_group_def row) — tabs, menus and admin read these. */
export interface StatusGroupItem {
  code: string;
  label: string;
  position: number;
  is_builtin: boolean;
  status_count?: number;
}

export function getStatusGroups(): Promise<{ items: StatusGroupItem[] }> {
  return request(`/status-groups`);
}

/** 0050 · the built-in dashboard page a read is counted for — the server
    applies that page's "Which work orders it counts" choice. */
export type DashBoardRef = 'attention' | 'main';

export function getKpis(board?: DashBoardRef): Promise<Kpis> {
  return request<Kpis>(`/kpis${toQuery({ board })}`);
}

/** GET /api/work-orders/count — just the total, for count cards (0050). */
export function countWorkOrders(filters?: WoFilterSet, board?: DashBoardRef): Promise<{ total: number }> {
  return request(`/work-orders/count${toQuery({ filters, board })}`);
}

// ── Metrics — the dashboard's card engine ────────────────────────────────────

/** GET /api/metrics/breakdown — the filtered set bucketed by any field. */
export function getMetricBreakdown(
  field: string,
  filters?: WoFilterSet,
  limit?: number,
  board?: DashBoardRef,
): Promise<MetricBreakdown> {
  return request<MetricBreakdown>(`/metrics/breakdown${toQuery({ field, filters, limit, board })}`);
}

/** GET /api/metrics/duration — per work order, first `from` event → next `to`
    event after it, aggregated. Events are field changes the audit trail
    recorded, so only in-app edits are measured. */
export function getMetricDuration(
  from: MetricEvent,
  to: MetricEvent,
  filters?: WoFilterSet,
  board?: DashBoardRef,
): Promise<MetricDuration> {
  return request<MetricDuration>(`/metrics/duration${toQuery({ from, to, filters, board })}`);
}

/** GET /api/work-orders/:id/field-times — when each field first/last changed
    on one work order, whether or not any page displays it. */
export function getWorkOrderFieldTimes(idOrNumber: string): Promise<{ items: WoFieldTime[] }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/field-times`);
}

/** GET /api/activity/latest — the newest change on a work order this person may
    see; the live-updates poll (useWoLiveUpdates). */
export function getLatestChange(wo: string): Promise<WoLatestChange> {
  return request<WoLatestChange>(`/activity/latest${toQuery({ wo })}`);
}

/** GET /api/activity/since — has anything changed since `after` (the cursor
    the last answer gave) that this tab did not do; the app-wide live-sync
    poll (useAppLiveUpdates). */
export function getAppLatestChange(after: string | null): Promise<AppLatestChange> {
  return request<AppLatestChange>(`/activity/since${toQuery({ after: after ?? undefined })}`);
}

export function getActivity(wo: string): Promise<ActivityEntry[]> {
  return request<ActivityEntry[]>(`/activity${toQuery({ wo, limit: 500 })}`);
}

/** GET /api/principals — every human principal, name-ordered. Read-only and
    ungated: it is the source list for the "Viewing as" switcher, so it has to
    answer before any actor is pinned. */
export function getPrincipals(): Promise<SharedPrincipalsResponse> {
  return request<SharedPrincipalsResponse>(`/principals`);
}

/** GET /api/principals/availability?client= — who is free to take a work
    order: everyone with ALL their active work orders split by status, flagged
    when Admin › Users lists them on the named client. Needs work_orders view. */
export function getAssigneeAvailability(client: string | null | undefined): Promise<AssigneeAvailabilityResponse> {
  return request<AssigneeAvailabilityResponse>(`/principals/availability${toQuery({ client: client ?? '' })}`);
}

// ── S4 — quotes ──────────────────────────────────────────────────────────────
// Every route is addressed by the WORK ORDER (`task_id` is UNIQUE on `quote` —
// one quote per WO, revisions tracked by `quote.rev`), which is why no path
// below carries a quote id.

const quotePath = (idOrNumber: string, suffix = '') =>
  `/work-orders/${encodeURIComponent(idOrNumber)}/quote${suffix}`;

/** GET /api/work-orders/:id/quote — the quote plus this actor's role gates.
    A work order with no quote yet answers `{ quote: null }`; a route that
    prefers 404 for the same condition is normalised to the same envelope. */
export async function getWorkOrderQuote(idOrNumber: string): Promise<QuoteEnvelope> {
  try {
    return await request<QuoteEnvelope>(quotePath(idOrNumber));
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return { quote: null };
    throw err;
  }
}

/** GET /api/work-orders/:id/payment-requests/preview — would a request of
    this amount / method land approved by the person raising it (2026-11-19)? */
export const paymentApprovalPreview = (idOrNumber: string, amount: number, method: string) =>
  request<{ self_approves: boolean }>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/payment-requests/preview?amount=${encodeURIComponent(String(amount))}&method=${encodeURIComponent(method)}`,
  );

/** POST /api/work-orders/:id/quote/rate-change — ask a manager for another
    rate on price-list lines (2026-11-19); 201 new, 200 replaced. */
export const requestRateChange = (
  idOrNumber: string,
  body: { lines: Array<{ line_id: string; requested_rate: number }>; reason: string },
) =>
  request<{ approval_task_id: string; created: boolean }>(quotePath(idOrNumber, '/rate-change'), {
    method: 'POST',
    body: JSON.stringify(body),
  });

/** GET /api/work-orders/:id/quote/history — every saved version, newest first (2026-11-19). */
export const getQuoteHistory = (idOrNumber: string) => request<QuoteHistoryResponse>(quotePath(idOrNumber, '/history'));

/** POST /api/work-orders/:id/quote — opens a Draft. 403 when the actor is below
    Senior OM (the UI renders the control locked whenever it knows in advance). */
export function createWorkOrderQuote(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** PUT /api/work-orders/:id/quote — the autosave path (debounced while editable). */
export function putWorkOrderQuote(
  idOrNumber: string,
  input: QuoteUpdateInput,
): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber), {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

/** POST …/quote/submit — Draft → Pending approval (senior_om+). */
export function submitQuote(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/submit'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST …/quote/approve — Pending approval → Approved; fills money.quote (atl+). */
export function approveQuote(idOrNumber: string, optionIndex: number | null = null, note: string | null = null): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/approve'), {
    method: 'POST',
    // Elise, 2026-12-09 · under the NTE with several options: the one being done.
    // Its place in the round (0 = the first option), not its id.
    body: JSON.stringify({ ...(optionIndex !== null ? { option_index: optionIndex } : {}), ...(note ? { note } : {}) }),
  });
}

/** POST …/quote/send — Approved → Sent; pushes the summary to the client CMMS
    and posts the client-visible feed update (atl+). The comp's single
    "Approve & Send to CMMS" CTA runs approve then send. */
export function sendQuote(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/send'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST …/quote/unlock — a TL, ATL or above takes a locked quote (pending
    approval, corrected, sent) back to draft (Elise, 2026-12-10). */
export function unlockQuote(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/unlock'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST …/quote/reject — back to Draft with the reviewer's note attached (atl+). */
export function rejectQuote(idOrNumber: string, note: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/reject'), {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
}

/** GET /api/quotes — every quote, newest-updated first. */
export function listQuotes(): Promise<QuoteListResponse> {
  return request<QuoteListResponse>(`/quotes`);
}

/** The Approvals page's quote lane: the work orders the person is on, or
    every one while After hours is on. */
export function listQuotesForInbox(allWorkOrders: boolean): Promise<QuoteListResponse> {
  return request<QuoteListResponse>(allWorkOrders ? `/quotes?inbox=1` : `/quotes?inbox=1&assigned=1`);
}

// ── S4 — payment requests ────────────────────────────────────────────────────

/** GET /api/work-orders/:id/payment-requests — newest first, with the two
    rolled-up totals the screen's footer and money rail render. */
export function getPaymentRequests(idOrNumber: string): Promise<SharedPaymentRequestsResponse> {
  return request<SharedPaymentRequestsResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/payment-requests`,
  );
}

/** 0275 · AP: the Cost already counts this request read from Teams, or not. */
export function setTeamsPaymentInCost(id: string, in_cost: boolean): Promise<{ item: TeamsPaymentRequest }> {
  return request(`/teams-payments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ in_cost }) });
}

/** 0275 · Admin › Integrations › Payment requests from Teams. */
export function getTeamsPaymentsOverview(): Promise<TeamsPaymentsOverview> {
  return request('/admin/integrations/teams-payments');
}

/** GET /api/work-orders/:id/payment-history — every step of every request
    on the work order (deleted ones too), newest first. */
export function getPaymentHistory(idOrNumber: string): Promise<PaymentHistoryResponse> {
  return request<PaymentHistoryResponse>(`/work-orders/${encodeURIComponent(idOrNumber)}/payment-history`);
}

/** POST /api/work-orders/:id/payment-requests — submits into the AP queue. */
export function postPaymentRequest(
  idOrNumber: string,
  input: PaymentRequestInput,
): Promise<PaymentRequestCreatedResponse> {
  return request<PaymentRequestCreatedResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/payment-requests`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

// ── S5 contract types — obligations, notifications, the Pulse ────────────────
// An OBLIGATION is who owes what, on which work order, by when — and what
// evidence silences it. Notifications are VIEWS of obligations, never a second
// source of truth. Declared here (not in @theone/shared) for the same reason the
// S3 block is: packages/** belongs to another agent, and the web must keep
// type-checking whether or not the S5 routes have landed yet.
//
// Every optional member below is optional ON PURPOSE. The engine is being built
// in parallel, so the reader treats anything beyond {id, rule_key, tier, due_at}
// as a bonus and degrades to a muted chip rather than throwing.

/** 0 ambient · 1 due-soon (>=80% of clock) · 2 breached · 3 critical (>200%). */
export type ObligationTier = 0 | 1 | 2 | 3;

/** Resolution is EVIDENCE-ONLY — the engine resolves, nobody dismisses. */
export type ObligationState = 'open' | 'snoozed' | 'resolved';

/** The seven V1 rules. Rules are CONFIG rows, so an unknown key is legal: the
    UI humanises anything it does not recognise instead of dropping the row. */
export type ObligationRuleKey =
  | 'emergency_ack'
  | 'quote_owed'
  | 'schedule_owed'
  | 'approval_followup'
  | 'quote_review_owed'
  | 'payment_processing'
  | 'sla_blown';

/** Who owes it: a principal when the home list resolves to one, else a role. */
export interface ObligationOwner {
  id?: string | null;
  principal_id?: string | null;
  name?: string | null;
  display_name?: string | null;
  role?: string | null;
}

/** The minimum a clock chip needs. `worst_obligation` on a list row is this. */
export interface ObligationSummary {
  id: string;
  rule_key: ObligationRuleKey | string;
  /** Server-supplied display label; absent → derived from `rule_key`. */
  label?: string | null;
  tier: ObligationTier;
  state?: ObligationState;
  /** The deadline the countdown counts to. Null = no clock (fires-once rules). */
  due_at: string | null;
  started_at?: string | null;
  wo_id?: string | null;
  wo_number?: string | null;
}

/** A full row as the Pulse and the WO rail render it. */
export interface Obligation extends ObligationSummary {
  state: ObligationState;
  wo_title?: string | null;
  client?: string | null;
  /** The subject when it is not the WO itself (quote id, payment request id). */
  subject_id?: string | null;
  owed_by?: ObligationOwner | null;
  /** Set instead of `owed_by` when the obligation is owed by a ROLE, not a person. */
  owed_role?: string | null;
  snooze_reason?: string | null;
  snoozed_until?: string | null;
  /** An open snooze request on this clock (Elise, 2026-10-22), or null. */
  snooze_request?: {
    approval_task_id: string;
    hours: number;
    reason: string;
    requested_by: string | null;
    requested_at: string;
  } | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/** A work-order row with its worst open obligation (S5 Clock column). */
export interface WorkOrderListItemV2 extends WorkOrderListItem {
  worst_obligation?: ObligationSummary | null;
  /** 2026-12-08 · the open status change request, a chip beside the Status pill. */
  status_request?: import('@theone/shared').ListStatusRequest | null;
  /** 2026-12-24 · the group the row was read for, on a grouped list. */
  group_key?: string;
  /** 2026-12-27 · with `search`: the technician the search found on it. */
  tech_match?: { name: string | null; phone: string | null } | null;
}

export interface WorkOrderListResponseV2 extends Omit<WorkOrderListResponse, 'items'> {
  items: WorkOrderListItemV2[];
  /** UAT T4 · on a Margin % sort: 'record' = sorted on the figure shown;
      'sql' = the list was too long and the sort used Total Invoiced − Cost. */
  margin_sort?: 'record' | 'sql';
}

/** One bell entry. A notification is a TIER TRANSITION that was pinged once. */
export interface PulseNotification {
  id: string;
  obligation_id?: string | null;
  rule_key?: ObligationRuleKey | string | null;
  tier: ObligationTier;
  title: string;
  body?: string | null;
  wo_id?: string | null;
  wo_number?: string | null;
  due_at?: string | null;
  read_at?: string | null;
  created_at: string;
}

export interface NotificationsResult {
  items: PulseNotification[];
  unread: number;
}

/** The three columns of /pulse. Grouped server-side when the route exists, and
    client-side from the obligation list when it does not. */
export interface PulseBoard {
  /** Tier 2–3 — the danger cards. */
  needs_me_now: Obligation[];
  /** Tier 1 — the storm-front strip. */
  due_soon: Obligation[];
  /** Tier 0 — the compact watch list. */
  watching: Obligation[];
  /** True when NO obligation route answered (404) — the difference between
      "nothing is owed" and "nobody is watching". The Pulse says which. */
  unavailable?: boolean;
}

export interface SnoozeInput {
  /** <= 72, enforced server-side. */
  hours: number;
  /** MANDATORY — a snooze with no reason is just a dismissal. */
  reason: string;
}

// ── S5 readers ───────────────────────────────────────────────────────────────
// Every reader below tolerates three shapes: a bare array, `{ items }`, or a
// named envelope. A 404 is read as "this route has not shipped yet" and answers
// empty; anything else propagates so react-query can render its error state.

function pluckArray(raw: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[];
    }
  }
  return [];
}

async function getSoft<T>(path: string, empty: T): Promise<T> {
  try {
    return await request<T>(path);
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return empty;
    throw err;
  }
}

/** A list read that also reports whether the ROUTE answered at all. */
async function getListSoft(
  path: string,
): Promise<{ items: unknown[]; available: boolean }> {
  try {
    const raw = await request<unknown>(path);
    return { items: pluckArray(raw, 'items', 'obligations', 'notifications'), available: true };
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) return { items: [], available: false };
    throw err;
  }
}

export interface ObligationQuery {
  /** WO id or WO number — scopes the list to one work order. */
  wo?: string;
  state?: ObligationState;
  limit?: number;
}

/** GET /api/obligations — open obligations (this read also nudges the lazy
    evaluator server-side, which is why the Pulse never needs a cron). */
export async function getObligations(params: ObligationQuery = {}): Promise<Obligation[]> {
  const { items } = await getListSoft(`/obligations${toQuery(params)}`);
  return items as Obligation[];
}

/** Tier → column. The ONE place the three-column split is defined, so the
    server-grouped and client-grouped paths can never drift. */
export function groupObligations(items: Obligation[]): PulseBoard {
  const board: PulseBoard = { needs_me_now: [], due_soon: [], watching: [] };
  for (const ob of items) {
    if (ob.state === 'resolved') continue;
    const tier = Number(ob.tier ?? 0);
    if (tier >= 2) board.needs_me_now.push(ob);
    else if (tier === 1) board.due_soon.push(ob);
    else board.watching.push(ob);
  }
  return board;
}

/** GET /api/pulse — the three columns. Falls back to grouping /api/obligations
    client-side when the route is absent or answers a flat list. */
export async function getPulse(): Promise<PulseBoard> {
  const raw = await getSoft<unknown>(`/pulse`, null);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (
      Array.isArray(obj.needs_me_now) ||
      Array.isArray(obj.due_soon) ||
      Array.isArray(obj.watching)
    ) {
      return {
        needs_me_now: (obj.needs_me_now ?? []) as Obligation[],
        due_soon: (obj.due_soon ?? []) as Obligation[],
        watching: (obj.watching ?? []) as Obligation[],
      };
    }
  }
  const flat = pluckArray(raw, 'items', 'obligations') as Obligation[];
  if (flat.length > 0) return groupObligations(flat);

  const fallback = await getListSoft(`/obligations${toQuery({ state: 'open', limit: 200 })}`);
  const board = groupObligations(fallback.items as Obligation[]);
  // Neither route exists yet → say so rather than claiming an all-clear.
  if (!fallback.available && raw == null) board.unavailable = true;
  return board;
}

/** GET /api/notifications — the bell. `unread` is taken from the envelope when
    the server counts it, else derived from `read_at`. */
export async function getNotifications(): Promise<NotificationsResult> {
  const raw = await getSoft<unknown>(`/notifications`, { items: [] });
  const items = pluckArray(raw, 'items', 'notifications') as PulseNotification[];
  const envelope = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const counted = envelope.unread ?? envelope.unread_count;
  const unread =
    typeof counted === 'number' ? counted : items.filter((n) => !n.read_at).length;
  return { items, unread };
}

/** POST /api/notifications/:id/read — one entry, on click. */
export function markNotificationRead(id: string): Promise<void> {
  return request<void>(`/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST /api/notifications/read-all — the dropdown's footer action. */
export function markAllNotificationsRead(): Promise<void> {
  return request<void>(`/notifications/read-all`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST /api/obligations/:id/snooze — moves due_at and logs the reason.
    403 when a tier-3 obligation is snoozed by someone below ATL. */
/** `requested` (Elise, 2026-10-22): the person may not snooze directly, so a
    snooze_request task was raised instead and the clock has not moved. */
export function snoozeObligation(
  id: string,
  input: SnoozeInput,
): Promise<{ obligation?: Obligation; requested?: boolean; approval_task_id?: string }> {
  return request<{ obligation?: Obligation; requested?: boolean; approval_task_id?: string }>(
    `/obligations/${encodeURIComponent(id)}/snooze`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

// ── Payments tab / AP queue — the Yoda lifecycle (0022 → 0076) ───────────────

export type { PaymentListItem, PaymentListResponse, PaymentRequestResponse } from '@theone/shared';

/** GET /api/payments — every request across work orders the viewer may see,
    pending deletes first, then the ones waiting on somebody, then newest. */
export function listPayments(params: PaymentQueueParams = {}): Promise<PaymentListResponse> {
  return request<PaymentListResponse>(`/payments${toQuery(params)}`);
}

const payPath = (id: string, suffix = '') => `/payment-requests/${encodeURIComponent(id)}${suffix}`;

function decidePayment(id: string, verb: string, body: Record<string, unknown> = {}) {
  return request<PaymentRequestResponse>(payPath(id, `/${verb}`), {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** GET …/payment-requests/:id — one row; a processor sees the full payout address. */
export function getPaymentRequest(id: string): Promise<PaymentItemResponse> {
  return request<PaymentItemResponse>(payPath(id));
}

/** POST …/approve — requested → approved (payments:approve). Above the
    client NTE an Account Manager sends `nteReason` (2026-11-03). */
export function approvePaymentRequest(id: string, nteReason?: string | null): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'approve', nteReason ? { nte_reason: nteReason } : {});
}

/** POST …/pay — requested | approved → paid; rolls the amount into the WO's
    Cost (payments/process:edit). Yoda "Verify". */
export function payPaymentRequest(id: string): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'pay');
}

/** POST …/reject — requested | approved → rejected; the reason is posted as an
    internal update on the work order (payments:approve). */
export function rejectPaymentRequest(id: string, reason: string): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'reject', { reason });
}

/** POST …/hold — 0159: a waiting request stays waiting, on hold; the people
    who may reject it put it there. The note is optional. */
export function holdPaymentRequest(id: string, note: string | null): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'hold', { note });
}

/** POST …/release — 0159: lifts the hold. */
export function releasePaymentRequest(id: string): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'release');
}

/** POST …/convert-method — a processor changes the method; payout details are cleared. */
export function convertPaymentMethod(id: string, method: SharedPaymentMethod): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'convert-method', { method });
}

/** Soft delete with reason. A processed row answers `{ deleted: false, item }`
    with `pending_delete = true` — an admin has to confirm. */
export function deletePaymentRequest(id: string, reason: string): Promise<PaymentDeleteResponse> {
  return request<PaymentDeleteResponse>(payPath(id, '/delete'), {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function confirmDeletePaymentRequest(id: string): Promise<PaymentDeleteResponse> {
  return request<PaymentDeleteResponse>(payPath(id, '/confirm-delete'), { method: 'POST', body: '{}' });
}

export function rejectDeletePaymentRequest(id: string): Promise<PaymentRequestResponse> {
  return decidePayment(id, 'reject-delete');
}

// 0016 names, kept so nothing that imported them breaks mid-merge.
export const approvePayment = approvePaymentRequest;
export const rejectPayment = rejectPaymentRequest;
export const markPaymentPaid = payPaymentRequest;

// ── Vendors (technicians) ────────────────────────────────────────────────────

export function searchVendors(q: string, trade?: string | null): Promise<SharedVendorsResponse> {
  return request<SharedVendorsResponse>(`/payment-vendors${toQuery({ q, trade: trade ?? undefined, limit: 8 })}`);
}

export function getPaymentVendor(id: string): Promise<{ item: SharedVendor }> {
  return request<{ item: SharedVendor }>(`/payment-vendors/${encodeURIComponent(id)}`);
}

/** Yoda GetReciepientTotal — this year's non-credit payments to a technician. */
export function getVendorYtd(id: string, billingEntity?: string | null): Promise<SharedVendorYtd> {
  return request<SharedVendorYtd>(
    `/payment-vendors/${encodeURIComponent(id)}/ytd${toQuery({ billing_entity: billingEntity ?? undefined })}`,
  );
}

// ── Quote lifecycle additions (Yoda parity) ──────────────────────────────────

/** POST …/quote/cancel-submission — Sent → Approved (Yoda CancelSubmission). */
export function cancelQuoteSubmission(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/cancel-submission'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST …/quote/retract — the submitter takes a quote waiting for correction
    or approval back to draft to edit it (2026-11-10). */
export function retractQuote(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/retract'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** POST …/quote/client-approve — the client chose an option, or several. */
export function clientApproveQuote(
  idOrNumber: string,
  input: { section_ids: string[]; note: string | null; on_site: boolean; attachment_id?: string | null },
): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/client-approve'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** POST …/quote/client-decline — the client declined (one option or the round). */
export function clientDeclineQuote(
  idOrNumber: string,
  input: { note: string; section_id: string | null; kind: QuoteDeclineKind },
): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/client-decline'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** POST …/quote/restore-options — bring back the options a bill-for-incurred decline removed (0109). */
export function restoreQuoteOptions(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/restore-options'), { method: 'POST' });
}

/** POST …/quote/new-round — open the next quote round after a client decision. */
export function startQuoteRound(idOrNumber: string): Promise<QuoteResponse> {
  return request<QuoteResponse>(quotePath(idOrNumber, '/new-round'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

/** GET …/quote/sales-tax — the derived rate for this WO's (Comp, FM, Trade). */
export function getQuoteSalesTax(idOrNumber: string): Promise<SharedSalesTaxLookup> {
  return request<SharedSalesTaxLookup>(quotePath(idOrNumber, '/sales-tax'));
}

// ── Quote templates (0145) ───────────────────────────────────────────────────

export function listQuoteTemplates(): Promise<QuoteTemplatesResponse> {
  return request<QuoteTemplatesResponse>('/quote-templates');
}
export function saveQuoteTemplate(input: QuoteTemplateInput): Promise<QuoteTemplatesResponse> {
  return request<QuoteTemplatesResponse>('/quote-templates', { method: 'POST', body: JSON.stringify(input) });
}
export function updateQuoteTemplate(id: string, patch: QuoteTemplatePatch): Promise<QuoteTemplatesResponse> {
  return request<QuoteTemplatesResponse>(`/quote-templates/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
}
export function deleteQuoteTemplate(id: string): Promise<QuoteTemplatesResponse> {
  return request<QuoteTemplatesResponse>(`/quote-templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ── Approvals — the manager's inbox (0026) ───────────────────────────────────

export type {
  ApprovalCounts,
  ApprovalListItem,
  ApprovalListResponse,
  ApprovalTask,
  ApprovalTaskResponse,
  ApprovalTasksResponse,
  ApprovalTaskStatus,
  ApprovalTaskType,
  StatusChangeDetail,
  StatusChangeState,
} from '@theone/shared';

/** GET /api/approvals — every task across work orders, open ones first. */
export function listApprovals(): Promise<ApprovalListResponse> {
  return request<ApprovalListResponse>('/approvals');
}


/** GET /api/work-orders/:id/approval-tasks — the tasks on one work order. */
export function listWorkOrderApprovals(idOrNumber: string): Promise<ApprovalTasksResponse> {
  return request<ApprovalTasksResponse>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/approval-tasks`,
  );
}

function decideApproval(id: string, verb: string, body: Record<string, unknown> = {}) {
  return request<ApprovalTaskResponse>(`/approval-tasks/${encodeURIComponent(id)}/${verb}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** POST …/approve — open → approved, optional note (approvals:approve).
    `assignee` is the person a new work order goes to when accepting a
    wo_acceptance task (0036, rule 7.1.3) — required there, ignored elsewhere. */
export function approveApprovalTask(
  id: string,
  note: string | null,
  assignee: string | null = null,
): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'approve', { note, assignee });
}

/** POST …/reject — open → rejected; the note is posted as an internal update
    on the work order (approvals:approve). */
export function rejectApprovalTask(id: string, note: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'reject', { note });
}

/** POST …/claim — take an open task into your own lane (approvals:approve). */
export function claimApprovalTask(id: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'claim');
}

/** POST …/hold — 0123: a status change request stays open, on hold; the
    note is optional (approvals/status approve). */
export function holdApprovalTask(id: string, note: string | null): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'hold', { note });
}

/** POST …/visit-note — the note of a waiting check-in / check-out request. */
export function editVisitRequestNote(id: string, note: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'visit-note', { note });
}

/** POST …/release — 0123: lift the hold; the request is waiting again. */
export function releaseApprovalTask(id: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'release');
}

/** POST …/acknowledge — 0025: the requester saw the decision; the row leaves
    their My requests. */
export function acknowledgeApprovalTask(id: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'acknowledge');
}

/** POST …/withdraw — 0025: the requester takes an open request back. */
export function withdrawApprovalTask(id: string): Promise<ApprovalTaskResponse> {
  return decideApproval(id, 'withdraw');
}

/** GET /api/approvals/counts — the sidebar badge for the acting principal. */
export function getApprovalCounts(): Promise<ApprovalCounts> {
  return request<ApprovalCounts>('/approvals/counts');
}

/** POST /api/work-orders/:id/status-request — rule 2.4.1: ask a manager to
    move the status (work_orders/status:create). */
export function requestStatusChange(
  idOrNumber: string,
  status_id: string,
  scheduled_date?: string,
): Promise<{ item: ApprovalTask; created: boolean }> {
  return request<{ item: ApprovalTask; created: boolean }>(
    `/work-orders/${encodeURIComponent(idOrNumber)}/status-request`,
    { method: 'POST', body: JSON.stringify({ status_id, scheduled_date }) },
  );
}

// ── S5 · authentication ──────────────────────────────────────────────────────

export type AuthMode = 'entra' | 'bypass';
export type UserStatus = 'invited' | 'active' | 'disabled';

/** The resolved capability set (/auth/me `can`, S7). Mirrors what the server
    enforces — the UI gates on these instead of guessing from the role code. */
export interface SessionCapabilities {
  edit_quote: boolean;
  approve_quote: boolean;
  manage_users: boolean;
  edit_wo_fields: boolean;
  view_field_history: boolean;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
  is_super_admin: boolean;
  status: UserStatus;
  /** UAT T1 · a test sign-in account (the header's "Test account" chip). */
  is_test_account?: boolean;
  /** Optional so the dev-candidates list (which has no session) still types. */
  can?: SessionCapabilities;
  /** The permission tree (0015): the role's grants + this person's overrides.
      Resolved in the browser with the same `permAllows` the server uses. */
  perms?: PermissionSet;
  /** 0072 · the clients assigned to them in Admin › Users, by name. Their
      work orders count as theirs when "Which work orders" is Only theirs. */
  clients?: string[];
  /** 0284 · somebody shared a work order with them. */
  has_shared?: boolean;
}

export interface MeResponse {
  authenticated: boolean;
  auth_mode: AuthMode;
  /** UAT T1 · the test-account form is switched on (TEST_ACCOUNTS_ENABLED + a password). */
  test_accounts?: boolean;
  /** 0167 · somebody signs in with their own password → draw the password form. */
  password_sign_in?: boolean;
  /** Sign in with Google is set up (GOOGLE_AUTH_CLIENT_ID/_SECRET). */
  google_sign_in?: boolean;
  /** 0167 · the signed-in person has a password (Change password in their menu). */
  has_password?: boolean;
  user: SessionUser | null;
  acting_as: SessionUser | null;
  is_impersonating?: boolean;
  /** 0256 · the client dashboards this person may open. */
  reports?: string[];
}

// ── Admin › Audit log ────────────────────────────────────────────────────────

export interface AuditLogEntry extends ActivityEntry {
  /** 'task' for work-order rows; 'field_def' | 'status' | 'status_group' |
      'role' | 'principal' | 'automation' for admin changes and sign-ins. */
  entity_type: string;
  entity_id: string;
  /** Non-work-order rows: what was touched, as named at the time. */
  entity_name: string | null;
  wo_number: string | null;
  ext_name: string | null;
  /** 0088 · whom the actor was viewing as when they made the change. */
  viewing_as?: { id: string; display_name: string } | null;
}

export interface AuditLogFilters {
  from?: string;
  to?: string;
  actor_id?: string;
  action?: string;
  field?: string;
  q?: string;
  /** 0173 · include the rows before the fresh start (super admins only). */
  all_history?: boolean;
}

export interface AuditLogPage {
  items: AuditLogEntry[];
  total: number;
  facets: { actors: { id: string; name: string }[]; actions: string[] };
  /** 0173 · ISO moment the screens start from; null = no fresh start. */
  history_start: string | null;
}

export function listAuditLog(
  params: AuditLogFilters & { limit?: number; offset?: number },
): Promise<AuditLogPage> {
  return request<AuditLogPage>(`/admin/audit${toQuery(params)}`);
}

/** A real link, so the browser handles the download (same pattern as the
    work-order export). */
export function auditLogExportUrl(params: AuditLogFilters): string {
  return `/api/admin/audit/export${toQuery(params)}`;
}

export interface AdminUserItem extends Omit<SessionUser, 'clients'> {
  role_label: string | null;
  initials: string | null;
  last_login_at: string | null;
  has_signed_in: boolean;
  /** A super admin has adjusted this person beyond their role (0015). */
  has_overrides: boolean;
  /** 0167 · signs in with a password set in Admin › Users. */
  has_password: boolean;
  /** 0072 · the clients assigned to this person (`principal_client`). */
  clients: UserClient[];
  /** 0143 · their own quote sending limit; null = the role's default. */
  quote_send_limit: number | null;
}

/** 0072 · one client on a person's list. */
export interface UserClient {
  id: string;
  name: string;
}

export interface RoleRecord {
  id: string;
  code: string;
  label: string;
  description: string | null;
  is_system: boolean;
  can_edit_quote: boolean;
  can_approve_quote: boolean;
  can_manage_users: boolean;
  can_edit_wo_fields: boolean;
  can_view_field_history: boolean;
  /** The tree (0015) — what the role actually grants. */
  permissions: PermMap;
  position: number;
  user_count: number;
  /** A role this person may not see in Admin › Roles: its name only, for the
      Role select in Admin › Users. */
  hidden?: boolean;
  /** With `hidden`: it grants more than they hold. */
  grants_more?: boolean;
}

/** Who am I. Answers `authenticated: false` with a 200 — never throws on a
    signed-out visitor, because that is the normal first load, not an error. */
export function getMe(): Promise<MeResponse> {
  return request<MeResponse>('/auth/me');
}

/** Full-page navigation, not fetch: the Entra round trip is a browser redirect.
    `remember` = "Keep me signed in" (0088), carried through the round trip. */
export function startMicrosoftSignIn(redirectTo = '/', remember = false): void {
  window.location.href = `/api/auth/login?redirect_to=${encodeURIComponent(redirectTo)}${remember ? '&remember=1' : ''}`;
}

/** Sign in with Google (2026-11-30): a full-page round trip, like Microsoft's. */
export function startGoogleSignIn(redirectTo = '/', remember = false): void {
  window.location.href = `/api/auth/google/login?redirect_to=${encodeURIComponent(redirectTo)}${remember ? '&remember=1' : ''}`;
}

export function listDevCandidates(): Promise<{ items: SessionUser[] }> {
  return request<{ items: SessionUser[] }>('/auth/dev-candidates');
}

export function devSignIn(principalId: string, remember = false): Promise<{ user: SessionUser }> {
  return request<{ user: SessionUser }>('/auth/dev-login', {
    method: 'POST',
    body: JSON.stringify({ principal_id: principalId, remember }),
  });
}

/** UAT T1 · sign in as a role's test account (404 while the feature is off). */
export function testSignIn(username: string, password: string, remember = false): Promise<{ user: SessionUser }> {
  return request<{ user: SessionUser }>('/auth/test-login', {
    method: 'POST',
    body: JSON.stringify({ username, password, remember }),
  });
}

/** 0167 · the sign-in page's password form: a test account (role code) or a
    person's own password (their name or email). */
export function passwordSignIn(username: string, password: string, remember = false): Promise<{ user: SessionUser }> {
  return request<{ user: SessionUser }>('/auth/password-login', {
    method: 'POST',
    body: JSON.stringify({ username, password, remember }),
  });
}

/** 0167 · change one's own password (current one required). */
export function changeOwnPassword(current: string, next: string): Promise<{ ok: true }> {
  return request('/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) });
}

/** 0167 · Admin › Users · set (or, with null, remove) a person's password. Super admins only. */
export function setUserPassword(
  id: string,
  password: string | null,
  email?: string | null,
): Promise<{ has_password: boolean; email: string | null }> {
  return request(`/admin/users/${encodeURIComponent(id)}/password`, {
    method: 'PUT',
    body: JSON.stringify(email === undefined ? { password } : { password, email }),
  });
}

export function signOut(): Promise<{ ok: true; microsoft_logout_url: string | null }> {
  return request('/auth/logout', { method: 'POST' });
}

export function startImpersonating(principalId: string): Promise<{ impersonating: string | null }> {
  return request('/auth/impersonate', {
    method: 'POST',
    body: JSON.stringify({ principal_id: principalId }),
  });
}

export function stopImpersonating(): Promise<{ impersonating: null }> {
  return request('/auth/impersonate', { method: 'DELETE' });
}

// ── S5 · admin › users ───────────────────────────────────────────────────────

export function listAdminUsers(): Promise<{ items: AdminUserItem[] }> {
  return request('/admin/users');
}

export function listRoles(): Promise<{ items: RoleRecord[] }> {
  return request('/admin/roles');
}

export interface RoleInput {
  code?: string;
  label: string;
  description?: string | null;
  /** The whole tree, replaced as a unit. */
  permissions?: PermMap;
}

/** Every field the permission editor can list — unfiltered, unlike /wo-fields. */
export function listPermissionFields(): Promise<{
  items: PermFieldInfo[];
  entities: string[];
  /** 0050 · every dashboard record, for Dashboard › Which dashboards. */
  dashboards?: PermDashboardInfo[];
  roles?: { code: string; label: string }[];
}> {
  return request('/admin/permission-fields');
}

export interface UserPermissions {
  user: AdminUserItem;
  role_permissions: PermMap;
  overrides: PermMap;
}

/** Super admins only: one person's overrides on top of their role. */
export function getUserPermissions(id: string): Promise<UserPermissions> {
  return request(`/admin/users/${id}/permissions`);
}

export function setUserPermissions(id: string, overrides: PermMap): Promise<UserPermissions> {
  return request(`/admin/users/${id}/permissions`, {
    method: 'PUT',
    body: JSON.stringify({ overrides }),
  });
}

/** 0072 · the clients assigned to one person. Admin › Users edit is enough:
    it is an assignment, not a permission override. */
export interface UserClientsResponse {
  user: AdminUserItem;
  clients: UserClient[];
}

export function getUserClients(id: string): Promise<UserClientsResponse> {
  return request(`/admin/users/${id}/clients`);
}

export function setUserClients(id: string, clientIds: string[]): Promise<UserClientsResponse> {
  return request(`/admin/users/${id}/clients`, {
    method: 'PUT',
    body: JSON.stringify({ client_ids: clientIds }),
  });
}

/** 0143 · PUT /api/admin/users/:id/quote-send-limit — a figure, or null for
    the role's default. */
export function setUserQuoteSendLimit(id: string, limit: number | null): Promise<{ user: AdminUserItem }> {
  return request(`/admin/users/${id}/quote-send-limit`, {
    method: 'PUT',
    body: JSON.stringify({ limit }),
  });
}

export function createRole(input: RoleInput): Promise<{ role: RoleRecord }> {
  return request('/admin/roles', { method: 'POST', body: JSON.stringify(input) });
}

export function updateRole(id: string, input: Partial<RoleInput>): Promise<{ role: RoleRecord }> {
  return request(`/admin/roles/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteRole(id: string): Promise<{ ok: true }> {
  return request(`/admin/roles/${id}`, { method: 'DELETE' });
}

export interface InviteUserInput {
  email: string;
  name: string;
  role: string;
  is_super_admin?: boolean;
}

export function inviteUser(input: InviteUserInput): Promise<{ user: AdminUserItem }> {
  return request('/admin/users', { method: 'POST', body: JSON.stringify(input) });
}

export interface UpdateUserInput {
  name?: string;
  role?: string;
  is_super_admin?: boolean;
  status?: UserStatus;
}

export function updateUser(id: string, input: UpdateUserInput): Promise<{ user: AdminUserItem }> {
  return request(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

// ── S5 · admin studio — settings, workflow, fields, trash ────────────────────

export interface AdminSettings {
  auth: {
    mode: AuthMode;
    tenant_id: string | null;
    redirect_uri: string | null;
    session_ttl_hours: number;
    remember_me_days?: number;
    invite_only: true;
    /** M16 (UAT Wave D): the real sign-in policy. */
    allowed_domains?: string[];
    auto_enrol_role?: string;
    auto_enrol_role_label?: string;
  };
  server: { node_env: string; web_origin: string; api_port: number; cookie_secure: boolean };
  database: { engine: string; migrations_applied: number; latest_migration: string | null };
  counts: { users: number; roles: number; work_orders: number; statuses: number; fields: number };
}

export function getAdminSettings(): Promise<AdminSettings> {
  return request('/admin/settings');
}

// The holiday table (0024) — the days the quote clock skips (rule 2.3.2).
export function listHolidays(): Promise<{ items: Holiday[] }> {
  return request('/admin/holidays');
}

export function setHoliday(day: string, name: string): Promise<{ item: Holiday }> {
  return request(`/admin/holidays/${encodeURIComponent(day)}`, {
    method: 'PUT',
    body: JSON.stringify({ name }),
  });
}

export function deleteHoliday(day: string): Promise<{ ok: true }> {
  return request(`/admin/holidays/${encodeURIComponent(day)}`, { method: 'DELETE' });
}

export interface AdminWorkflowItem {
  id: string;
  name: string;
  /** A status_group_def code — built-ins plus admin-added groups. */
  status_group: string;
  color: string;
  position: number;
  is_archive: boolean;
  /** 0091: "Managers only" — a request-mode person is never offered it. */
  request_hidden: boolean;
  wo_count: number;
}

export function listAdminWorkflow(): Promise<{
  items: AdminWorkflowItem[];
  groups: StatusGroupItem[];
}> {
  return request('/admin/workflow');
}

// ── Admin › workflows — the status engine's writes ───────────────────────────

export function createAdminStatus(input: {
  name: string;
  group: string;
  color?: string;
}): Promise<{ item: AdminWorkflowItem }> {
  return request('/admin/workflow/statuses', { method: 'POST', body: JSON.stringify(input) });
}

export function updateAdminStatus(
  id: string,
  input: { name?: string; color?: string; request_hidden?: boolean },
): Promise<{ item: AdminWorkflowItem }> {
  return request(`/admin/workflow/statuses/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteAdminStatus(id: string): Promise<{ ok: true }> {
  return request(`/admin/workflow/statuses/${id}`, { method: 'DELETE' });
}

export function createAdminGroup(label: string): Promise<{ item: StatusGroupItem }> {
  return request('/admin/workflow/groups', { method: 'POST', body: JSON.stringify({ label }) });
}

export function updateAdminGroup(code: string, label: string): Promise<{ item: StatusGroupItem }> {
  return request(`/admin/workflow/groups/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    body: JSON.stringify({ label }),
  });
}

export function deleteAdminGroup(code: string): Promise<{ ok: true }> {
  return request(`/admin/workflow/groups/${encodeURIComponent(code)}`, { method: 'DELETE' });
}

// ── Admin › automations — the rules engine ───────────────────────────────────

export interface AutomationInput {
  name: string;
  enabled?: boolean;
  entity?: AutomationEntity;
  trigger: AutomationTrigger;
  conditions?: WoFilterSet;
  actions: AutomationAction[];
}

export function listAutomations(): Promise<{ items: AutomationItem[] }> {
  return request('/admin/automations');
}

export function createAutomation(input: AutomationInput): Promise<{ item: AutomationItem }> {
  return request('/admin/automations', { method: 'POST', body: JSON.stringify(input) });
}

export function updateAutomation(
  id: string,
  input: Partial<AutomationInput>,
): Promise<{ item: AutomationItem }> {
  return request(`/admin/automations/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteAutomation(id: string): Promise<{ ok: true }> {
  return request(`/admin/automations/${id}`, { method: 'DELETE' });
}

export function listAutomationRuns(id: string): Promise<{ items: AutomationRunItem[] }> {
  return request(`/admin/automations/${id}/runs`);
}

// The operator-facing side: the Enroll menu on the work-orders bulk bar.

/** An enabled work-order rule, as the Enroll menu needs it. */
export interface EnrollableAutomation {
  id: string;
  name: string;
  entity: AutomationEntity;
  trigger: AutomationTrigger;
}

export function listEnrollableAutomations(): Promise<{ items: EnrollableAutomation[] }> {
  return request('/automations');
}

/** Run one rule over the selected work orders (a rule with a wait arms its
    timers instead of acting now). Needs can_edit_wo_fields. */
export function enrollWorkOrders(
  automationId: string,
  ids: string[],
): Promise<AutomationEnrollResult> {
  return request(`/automations/${automationId}/enroll`, {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

export interface AdminFieldItem {
  id: string;
  key: string;
  label: string;
  type: string;
  container: string | null;
  position: number | null;
  option_count: number;
  /** The dropdown vocabulary, for the options editor (S7). */
  options: string[];
  used_by: number;
  /** 0041 · what "Add work order" does with this field: 'off' (not on the
      form), 'optional' (on it) or 'required'. Set in Admin › Custom fields. */
  create_mode: WoCreateMode;
  /** 0084 (#17) · may go out on a shared Client Update. */
  client_safe: boolean;
}

export function listAdminFields(): Promise<{ items: AdminFieldItem[] }> {
  return request('/admin/fields');
}

// ── S7 · admin › custom fields — the field engine's writes ───────────────────

export interface AdminFieldInput {
  label?: string;
  type?: string;
  options?: string[];
  /** 0041 · move the field on or off the create form. */
  create_mode?: WoCreateMode;
  /** 0084 (#17) · the "Client-safe" switch. */
  client_safe?: boolean;
}

export function createAdminField(
  input: AdminFieldInput & { label: string; type: string },
): Promise<{ field: AdminFieldItem }> {
  return request('/admin/fields', { method: 'POST', body: JSON.stringify(input) });
}

export function updateAdminField(
  id: string,
  input: AdminFieldInput,
): Promise<{ field: AdminFieldItem }> {
  return request(`/admin/fields/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function reorderAdminFields(ids: string[]): Promise<{ items: AdminFieldItem[] }> {
  return request('/admin/fields/order', { method: 'PUT', body: JSON.stringify({ ids }) });
}

export interface TrashItem {
  id: string;
  wo_number: string;
  ext_name: string | null;
  title: string;
  client: string | null;
  status: string;
  deleted_at: string;
}

export function listTrash(): Promise<{ items: TrashItem[] }> {
  return request('/admin/trash');
}

export function restoreFromTrash(id: string): Promise<{ item: { wo_number: string } }> {
  return request(`/admin/trash/${id}/restore`, { method: 'POST' });
}

/** 2026-11-30 · Trash: restore several at once. */
export function restoreManyFromTrash(ids: string[]): Promise<{ restored: string[]; failed: { id: string; error: string }[] }> {
  return request('/admin/trash/restore', { method: 'POST', body: JSON.stringify({ ids }) });
}

/** 2026-11-30 · Trash: delete for good, with everything on them (super admins only). */
export function purgeFromTrash(
  ids: string[],
): Promise<{ deleted: string[]; failed: { id: string; wo_number: string | null; error: string }[]; files_removed: number }> {
  return request('/admin/trash/delete', { method: 'POST', body: JSON.stringify({ ids }) });
}

// ── S6 — the work-order list: fields, saved views, bulk, import/export ───────
// The list stopped being a fixed table. Which columns it shows, what it filters
// on, how it groups and sorts are now the user's choices, so the FIELD
// CATALOGUE has to come from the server: roughly a hundred of the addressable
// fields are custom-field definitions an administrator can add to at any time.

/** GET /api/wo-fields — every filterable/sortable/displayable field, plus the
    operator table (which tests apply to which field type). */
export function getWoFields(): Promise<WoFieldCatalogue & {
  ops_by_type: Record<WoFieldType, WoFilterOp[]>;
}> {
  return request('/wo-fields');
}

/** GET /api/work-orders/ids — every id the current filters match, so that
    "select all" acts on the whole result set rather than the loaded page. */
export function listMatchingWorkOrderIds(
  params: Omit<ListWorkOrdersParams, 'limit' | 'offset'>,
): Promise<{ ids: string[]; total: number }> {
  return request(`/work-orders/ids${toQuery(params)}`);
}

/** The CSV export is a plain same-origin link, not a fetch: letting the browser
    handle the download is what gives the user a real Save dialog and a filename
    from Content-Disposition. The session cookie rides along automatically. */
export function workOrdersExportUrl(
  params: Omit<ListWorkOrdersParams, 'limit' | 'offset'>,
): string {
  return `/api/work-orders/export${toQuery(params)}`;
}

/** One patch applied to many work orders. Every field it changes writes its own
    activity row, exactly as a single-row edit does. */
export function bulkUpdateWorkOrders(
  ids: string[],
  patch: Record<string, unknown>,
): Promise<BulkUpdateResult> {
  return request('/work-orders/bulk', {
    method: 'POST',
    body: JSON.stringify({ ids, patch }),
  });
}

/** Soft delete — the rows land in Admin → Trash, which can restore them. */
export function bulkDeleteWorkOrders(ids: string[]): Promise<BulkUpdateResult> {
  return request('/work-orders/bulk/delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

/** POST /api/work-orders/import — rows keyed by FIELD KEY, already mapped from
    the CSV headers in the browser. `dry_run` reports what would happen and
    writes nothing; the dialog always runs it before the real thing. */
export function importWorkOrders(input: {
  rows: Record<string, string | null>[];
  mode: 'create' | 'upsert';
  dry_run: boolean;
  /** 2026-11-30 · false = no SharePoint folder for the rows it creates. */
  sharepoint_folders?: boolean;
}): Promise<ImportResult> {
  return request('/work-orders/import', { method: 'POST', body: JSON.stringify(input) });
}

// ── 0041 · Add work order ────────────────────────────────────────────────────

/** Which fields the form offers, and which of them are required. Configured
    per field in Admin › Custom fields, so this is read, never hard-coded. */
export function getWoCreateForm(): Promise<WoCreateForm> {
  return request('/work-orders/new/form');
}

/** 0140 · GET /api/address/suggest — Google Maps addresses matching what is
    typed. `available: false` = the box is plain typing (switched off, not
    set up, or today's cap reached). */
export function suggestAddresses(q: string, session: string, signal?: AbortSignal): Promise<AddressSuggestResponse> {
  return request(`/address/suggest?q=${encodeURIComponent(q)}&session=${encodeURIComponent(session)}`, { signal });
}

/** 0140 · GET /api/address/place — the full address of a picked suggestion. */
export function fetchAddressPlace(placeId: string, session: string): Promise<AddressPlaceResponse> {
  return request(`/address/place?place_id=${encodeURIComponent(placeId)}&session=${encodeURIComponent(session)}`);
}

/** 0140 · GET /api/admin/integrations/google-maps — what we asked Google. */
export function fetchGoogleUsage(): Promise<GoogleUsageOverview> {
  return request('/admin/integrations/google-maps');
}

/** 0141 · PUT /api/admin/integrations/google-maps/limit — the daily limit on
    suggestion requests (0 = no limit). */
export function setGoogleDailyCap(daily_cap: number): Promise<GoogleUsageOverview> {
  return request('/admin/integrations/google-maps/limit', { method: 'PUT', body: JSON.stringify({ daily_cap }) });
}

/** GET /api/work-orders/new/zip?zip= — the city and state our ZIP table
    names, to complete an address typed with the ZIP alone. */
export function lookupZip(zip: string): Promise<{ place: { city: string; state: string } | null }> {
  return request(`/work-orders/new/zip?zip=${encodeURIComponent(zip)}`);
}

/** Is this WO # free, and is something like it already open? `taken` blocks
    Create; `near` is only a warning. */
export function checkWoNumber(input: {
  wo_number: string;
  store?: string | null;
  trade?: string | null;
  /** 0063 · open work at the same site / on the same asset is a near match too. */
  site_id?: string | null;
  asset_id?: string | null;
}): Promise<WoNumberCheck> {
  const q = new URLSearchParams({ wo_number: input.wo_number });
  if (input.store) q.set('store', input.store);
  if (input.trade) q.set('trade', input.trade);
  if (input.site_id) q.set('site_id', input.site_id);
  if (input.asset_id) q.set('asset_id', input.asset_id);
  return request(`/work-orders/new/check?${q.toString()}`);
}

export function createWorkOrder(input: WoCreateInput): Promise<{ task_id: string; wo_number: string }> {
  return request('/work-orders', { method: 'POST', body: JSON.stringify(input) });
}

// ── 0042 · dashboards ────────────────────────────────────────────────────────

/** Every dashboard this person may OPEN. What its cards count is scoped to
    them separately, by the same rule the list uses. */
export function listDashboards(): Promise<DashboardsResponse> {
  return request('/dashboards');
}

/** Each card's answer, worked out for the person asking. */
export function getDashboardData(
  id: string,
  /** 0044 · the board's period. Worked out in the browser from the preset, so
      the two sides never disagree about which month "September" is. */
  period?: { from?: string | null; to?: string | null },
  /** 0049 · the board's filter bar, ANDed into every work-order card. */
  filters?: WoFilterSet | null,
  /** The shared cards as they are, without this person's own view. */
  shared = false,
  /** 2026-12-10 · a click on one card's chart narrows every other card. */
  cross?: { widget_id: string; filters: WoFilterSet } | null,
  /** 2026-12-10 · the period before, for the cards that compare. */
  previous?: { from: string; to: string } | null,
): Promise<{ results: WidgetResult[] }> {
  const q = new URLSearchParams();
  if (period?.from) q.set('from', period.from);
  if (period?.to) q.set('to', period.to);
  if (filters && filters.rules.length > 0) q.set('filters', JSON.stringify(filters));
  if (shared) q.set('shared', '1');
  if (cross && cross.filters.rules.length > 0) q.set('cross', JSON.stringify(cross));
  if (previous) {
    q.set('prev_from', previous.from);
    q.set('prev_to', previous.to);
  }
  const qs = q.toString();
  return request(`/dashboards/${id}/data${qs ? `?${qs}` : ''}`);
}

/** The card editor's live preview: an unsaved config, answered. */
export function previewWidget(
  config: WidgetConfig,
  period?: { from?: string | null; to?: string | null },
  filters?: WoFilterSet | null,
  /** 0050 · the dashboard being edited, so the preview counts with its scope. */
  dashboardId?: string | null,
): Promise<WidgetResult> {
  return request('/dashboards/preview', {
    method: 'POST',
    body: JSON.stringify({
      config,
      from: period?.from ?? null,
      to: period?.to ?? null,
      filters: filters ?? null,
      dashboard_id: dashboardId ?? null,
    }),
  });
}

export function createDashboard(input: {
  name: string;
  description?: string | null;
  shared_roles?: string[];
  shared_all?: boolean;
}): Promise<{ dashboard: Dashboard }> {
  return request('/dashboards', { method: 'POST', body: JSON.stringify(input) });
}

export function updateDashboard(
  id: string,
  input: {
    name?: string;
    description?: string | null;
    shared_roles?: string[];
    shared_all?: boolean;
    /** 0073 · principal ids it is shared with one by one. */
    shared_people?: string[];
  },
): Promise<{ dashboard: Dashboard }> {
  return request(`/dashboards/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

/** 0073 · the roles and people the Share dialog may pick from. */
export function getDashboardShareOptions(): Promise<DashboardShareOptions> {
  return request('/dashboards/share-options');
}

export function deleteDashboard(id: string): Promise<void> {
  return request(`/dashboards/${id}`, { method: 'DELETE' });
}

export function addDashboardWidget(
  dashboardId: string,
  input: { kind: WidgetKind; label: string; config: WidgetConfig; width?: WidgetWidth },
): Promise<{ dashboard: Dashboard }> {
  return request(`/dashboards/${dashboardId}/widgets`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateDashboardWidget(
  widgetId: string,
  input: { kind?: WidgetKind; label?: string; config?: WidgetConfig; width?: WidgetWidth },
): Promise<{ dashboard: Dashboard }> {
  return request(`/dashboards/widgets/${widgetId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function reorderDashboardWidgets(dashboardId: string, ids: string[]): Promise<{ dashboard: Dashboard }> {
  return request(`/dashboards/${dashboardId}/order`, { method: 'PUT', body: JSON.stringify({ ids }) });
}

export function deleteDashboardWidget(widgetId: string): Promise<void> {
  return request(`/dashboards/widgets/${widgetId}`, { method: 'DELETE' });
}

/** 2026-12-10 · a card downloaded (super admins only), for the audit log. */
export function logDashboardCardExport(
  dashboardId: string,
  body: { widget_id: string; label: string; format: 'csv' | 'png' },
): Promise<void> {
  return request(`/dashboards/${dashboardId}/exported`, { method: 'POST', body: JSON.stringify(body) });
}

// ── 0230 · a dashboard emailed on a schedule ─────────────────────────────────

export interface DashboardEmailInput {
  recipients?: string[];
  subject?: string | null;
  schedule?: DashEmailSchedule;
}

export function listDashboardEmails(dashboardId: string): Promise<{ emails: DashboardEmail[] }> {
  return request(`/dashboards/${dashboardId}/emails`);
}
export function createDashboardEmail(dashboardId: string, input: DashboardEmailInput): Promise<{ email: DashboardEmail }> {
  return request(`/dashboards/${dashboardId}/emails`, { method: 'POST', body: JSON.stringify(input) });
}
export function updateDashboardEmail(id: string, input: DashboardEmailInput): Promise<{ email: DashboardEmail }> {
  return request(`/dashboard-emails/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}
export function deleteDashboardEmail(id: string): Promise<void> {
  return request(`/dashboard-emails/${id}`, { method: 'DELETE' });
}
export function sendDashboardEmailNow(id: string): Promise<{ email: DashboardEmail }> {
  return request(`/dashboard-emails/${id}/send`, { method: 'POST', body: '{}' });
}

// ── 0045 · invoices ──────────────────────────────────────────────────────────

/** The queue, scoped to the work orders this person can see. */
export function listInvoices(): Promise<InvoicesResponse> {
  return request('/invoices');
}

export function getInvoice(id: string): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}`);
}

/** The invoice raised against one work order, or null. */
export function getWorkOrderInvoice(woId: string): Promise<{ invoice: Invoice | null }> {
  return request(`/work-orders/${woId}/invoice`);
}

/** Raise a draft. Lines are pre-filled from the approved quote. */
export function createInvoice(input: InvoiceCreateInput): Promise<{ invoice: Invoice }> {
  return request('/invoices', { method: 'POST', body: JSON.stringify(input) });
}

/** Drafts only — a sent invoice is what the client holds. */
export function updateInvoice(
  id: string,
  input: InvoiceUpdateInput,
): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function sendInvoice(id: string): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}/send`, { method: 'POST' });
}

/** 0083 (M7): the payment reference and the date it arrived are required. */
export function markInvoicePaid(id: string, reference: string, paidOn: string): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}/paid`, {
    method: 'POST',
    body: JSON.stringify({ reference, paid_on: paidOn }),
  });
}

export function voidInvoice(id: string): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}/void`, { method: 'POST' });
}

export function reopenInvoice(id: string): Promise<{ invoice: Invoice }> {
  return request(`/invoices/${id}/reopen`, { method: 'POST' });
}

// ── 0046 · contracts and labor rates ─────────────────────────────────────────

export function listContracts(): Promise<ContractsResponse> {
  return request('/contracts');
}

export function createContract(input: ContractInput): Promise<{ contract: Contract }> {
  return request('/contracts', { method: 'POST', body: JSON.stringify(input) });
}

export function updateContract(id: string, input: ContractInput): Promise<{ contract: Contract }> {
  return request(`/contracts/${id}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function deleteContract(id: string): Promise<void> {
  return request(`/contracts/${id}`, { method: 'DELETE' });
}

// ── 0101 · the price list ────────────────────────────────────────────────────

export function getPrices(): Promise<PricesResponse> {
  return request('/prices');
}

export function savePriceCard(id: string | null, input: PriceCardInput): Promise<{ card: PriceCard }> {
  return id
    ? request(`/prices/cards/${id}`, { method: 'PUT', body: JSON.stringify(input) })
    : request('/prices/cards', { method: 'POST', body: JSON.stringify(input) });
}

export function deletePriceCard(id: string): Promise<void> {
  return request(`/prices/cards/${id}`, { method: 'DELETE' });
}

// ── Planned maintenance (0051) ───────────────────────────────────────────────

export function listPmSchedules(): Promise<PmSchedulesResponse> {
  return request('/planned-maintenance');
}

export function getPmSchedule(id: string): Promise<{ schedule: PmSchedule; occurrences: PmOccurrence[] }> {
  return request(`/planned-maintenance/${id}`);
}

export function createPmSchedule(input: PmScheduleInput): Promise<{ schedule: PmSchedule }> {
  return request('/planned-maintenance', { method: 'POST', body: JSON.stringify(input) });
}

export function updatePmSchedule(id: string, input: PmScheduleInput): Promise<{ schedule: PmSchedule }> {
  return request(`/planned-maintenance/${id}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function deletePmSchedule(id: string): Promise<void> {
  return request(`/planned-maintenance/${id}`, { method: 'DELETE' });
}

/** Raise the schedule's next due date as a work order now. */
export function raisePmNext(id: string): Promise<{ schedule: PmSchedule; task_id: string | null }> {
  return request(`/planned-maintenance/${id}/raise`, { method: 'POST' });
}

/** Skip the schedule's next due date. */
export function skipPmNext(id: string): Promise<{ schedule: PmSchedule }> {
  return request(`/planned-maintenance/${id}/skip`, { method: 'POST' });
}

/** The contract in force for a work order today, its resolved rates, and the
    hours on site so far — the basis a quote or an invoice prices against. */
export function getWorkOrderContract(idOrNumber: string): Promise<{
  contract: Contract | null;
  rates: ResolvedRates | null;
  hours: { hours: number; visits: number } | null;
}> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/contract`);
}

// ── 0053 · billing proposals (BRD §6.4: bill on completion, confirm to file) ─

/** Every pending proposal this person may decide, oldest first. */
export function listBillingProposals(): Promise<BillingProposalsResponse> {
  return request('/billing-proposals');
}

/** The proposals on one work order — pending and decided. */
export function getWorkOrderBillingProposals(idOrNumber: string): Promise<BillingProposalsResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/billing-proposals`);
}

/** Yes: files the invoice or the vendor bill with the proposal's lines. */
export function confirmBillingProposal(
  id: string,
  note?: string | null,
): Promise<{ proposal: BillingProposal; result_id: string }> {
  return request(`/billing-proposals/${id}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ note: note ?? null }),
  });
}

/** No: files nothing, keeps the reason. */
export function dismissBillingProposal(id: string, note?: string | null): Promise<{ proposal: BillingProposal }> {
  return request(`/billing-proposals/${id}/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ note: note ?? null }),
  });
}

// ── 0047 · vendor bills (AP) ─────────────────────────────────────────────────

export function listVendorBills(): Promise<VendorBillsResponse> {
  return request('/vendor-bills');
}

export function getWorkOrderVendorBills(idOrNumber: string): Promise<{ items: VendorBill[] }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/vendor-bills`);
}

export function createVendorBill(input: VendorBillCreateInput): Promise<{ bill: VendorBill }> {
  return request('/vendor-bills', { method: 'POST', body: JSON.stringify(input) });
}

export function updateVendorBill(id: string, input: VendorBillUpdateInput): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function approveVendorBill(id: string): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}/approve`, { method: 'POST' });
}

export function markVendorBillPaid(
  id: string,
  reference?: string | null,
  paymentRequestId?: string | null,
): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}/paid`, {
    method: 'POST',
    body: JSON.stringify({ reference: reference ?? null, payment_request_id: paymentRequestId ?? null }),
  });
}

export function disputeVendorBill(id: string, note: string): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}/dispute`, { method: 'POST', body: JSON.stringify({ note }) });
}

export function resolveVendorBill(id: string): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}/resolve`, { method: 'POST' });
}

export function voidVendorBill(id: string): Promise<{ bill: VendorBill }> {
  return request(`/vendor-bills/${id}/void`, { method: 'POST' });
}

// ── 0047 · approval tiers (Admin › Settings) ─────────────────────────────────

export function listApprovalTiers(): Promise<{ items: ApprovalTier[] }> {
  return request('/admin/approval-tiers');
}

export function createApprovalTier(input: ApprovalTierInput): Promise<{ item: ApprovalTier }> {
  return request('/admin/approval-tiers', { method: 'POST', body: JSON.stringify(input) });
}

export function updateApprovalTier(
  id: string,
  input: Partial<ApprovalTierInput>,
): Promise<{ item: ApprovalTier }> {
  return request(`/admin/approval-tiers/${id}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function deleteApprovalTier(id: string): Promise<{ ok: true }> {
  return request(`/admin/approval-tiers/${id}`, { method: 'DELETE' });
}

// ── 0043 · attachments ───────────────────────────────────────────────────────

export function listAttachments(woId: string): Promise<AttachmentsResponse> {
  return request(`/work-orders/${woId}/attachments`);
}

/** 2026-12-01 · step 1 of a direct upload (lib/upload.ts uploadFile). */
export function startAttachmentUpload(woId: string, input: AttachmentUploadStart): Promise<AttachmentUploadTicket> {
  return request(`/work-orders/${woId}/attachments/upload-start`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function uploadAttachment(
  woId: string,
  input: AttachmentUpload,
): Promise<{ item: Attachment }> {
  return request(`/work-orders/${woId}/attachments`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** 0061 · approve or decline one upload (rules 1.3.3 / 1.3.4). */
export function reviewAttachment(
  woId: string,
  attachmentId: string,
  input: AttachmentReview,
): Promise<{ item: Attachment }> {
  return request(`/work-orders/${woId}/attachments/${attachmentId}/review`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteAttachment(woId: string, attachmentId: string): Promise<void> {
  return request(`/work-orders/${woId}/attachments/${attachmentId}`, { method: 'DELETE' });
}

/** Where the bytes are. Same-origin and cookie-authenticated, so an <img src>
    works — and the permission check runs on every read, which is exactly why
    the file is never served from a storage URL. */
export function attachmentUrl(woId: string, attachmentId: string): string {
  return `/api/work-orders/${woId}/attachments/${attachmentId}`;
}

// ── Admin › Integrations (0074) ──────────────────────────────────────────────

export function getIntegrations(): Promise<IntegrationsResponse> {
  return request('/admin/integrations');
}

export function setIntegrationEnabled(key: string, enabled: boolean): Promise<IntegrationsResponse> {
  return request(`/admin/integrations/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ enabled }) });
}

// 0138 · AI usage: per feature, may I use it now (the buttons ask first).
// 0258 · the AI connector: one's own access, the Allow page, and Admin › Users.
export function getMyAiAccess(): Promise<AiAccessMine> {
  return request('/ai-access');
}
export function disconnectMyAiApp(connectionId: string): Promise<{ ok: boolean }> {
  return request(`/ai-access/connections/${encodeURIComponent(connectionId)}`, { method: 'DELETE' });
}
export function checkAiConnect(req: Record<string, string>): Promise<AiConnectRequest> {
  return request('/ai-access/connect/check', { method: 'POST', body: JSON.stringify(req) });
}
export function answerAiConnect(req: Record<string, string>, allow: boolean): Promise<{ go_to: string }> {
  return request('/ai-access/connect', { method: 'POST', body: JSON.stringify({ allow, request: req }) });
}
export function listAiAccess(): Promise<{ items: AiAccessSummary[] }> {
  return request('/admin/ai-access');
}
export function getAiAccess(id: string): Promise<AiAccessDetail> {
  return request(`/admin/ai-access/${encodeURIComponent(id)}`);
}
export function setAiAccess(id: string, body: { enabled: boolean; areas: AiArea[] }): Promise<AiAccessDetail> {
  return request(`/admin/ai-access/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) });
}
export function disconnectAiApp(id: string, connectionId: string): Promise<AiAccessDetail> {
  return request(`/admin/ai-access/${encodeURIComponent(id)}/connections/${encodeURIComponent(connectionId)}`, { method: 'DELETE' });
}

export function getAiStatus(): Promise<AiStatusResponse> {
  return request('/ai/status');
}

// 0138 · Dashboard › AI usage (super admins): cost per feature and per person, the settings.
export function getAiUsage(period: AiUsagePeriod): Promise<AiUsageResponse> {
  return request(`/ai/usage?period=${encodeURIComponent(period)}`);
}

export function saveAiSetting(feature: AiFeature, input: AiSettingInput): Promise<{ settings: AiFeatureSettingView[] }> {
  return request(`/ai/settings/${encodeURIComponent(feature)}`, { method: 'PUT', body: JSON.stringify(input) });
}

// 0138 · Improve on the Messages composer: a rewrite to accept or dismiss.
export function improveWorkOrderMessage(woId: string, input: AiImproveInput): Promise<AiImproveResponse> {
  return request(`/work-orders/${encodeURIComponent(woId)}/messages/improve`, { method: 'POST', body: JSON.stringify(input) });
}

// 0171 · Email intake: the panel under each source's row, and the mailboxes.
export function getEmailIntake(source: EmailIntakeSource): Promise<EmailIntakeOverview> {
  return request(`/admin/integrations/email-intake/${source}`);
}

export function setEmailIntakeMailbox(source: EmailIntakeSource, mailbox: string | null): Promise<EmailIntakeOverview> {
  return request(`/admin/integrations/email-intake/${source}/mailbox`, { method: 'PUT', body: JSON.stringify({ mailbox }) });
}

export function checkEmailIntakeNow(source: EmailIntakeSource): Promise<EmailIntakeOverview> {
  return request(`/admin/integrations/email-intake/${source}/check`, { method: 'POST', body: '{}' });
}

export function retryEmailIntake(source: EmailIntakeSource, id: string): Promise<EmailIntakeOverview> {
  return request(`/admin/integrations/email-intake/${source}/retry/${encodeURIComponent(id)}`, { method: 'POST', body: '{}' });
}

// 0210 · Teams messages.
export function getTeamsOverview(): Promise<TeamsOverview> {
  return request('/admin/integrations/teams');
}

/** PUT …/teams/timing — once clicked / once approved, for one role or one person. */
export function setTeamsTiming(
  input: { role?: string; principal_id?: string; kind: TeamsTimingKind; when: TeamsTiming | null },
): Promise<TeamsOverview> {
  return request('/admin/integrations/teams/timing', { method: 'PUT', body: JSON.stringify(input) });
}

type TeamsGroupRules = { entity?: string | null; from_hour?: number | null; to_hour?: number | null; tl?: string | null; atl?: string | null };

export function addTeamsGroup(input: { name: string; chat: string } & TeamsGroupRules): Promise<TeamsOverview> {
  return request('/admin/integrations/teams/groups', { method: 'POST', body: JSON.stringify(input) });
}

export function updateTeamsGroup(id: string, input: { enabled?: boolean; events?: TeamsEvent[] } & TeamsGroupRules): Promise<TeamsOverview> {
  return request(`/admin/integrations/teams/groups/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function removeTeamsGroup(id: string): Promise<TeamsOverview> {
  return request(`/admin/integrations/teams/groups/${id}`, { method: 'DELETE' });
}

/** Google's sign-in link for Connect mailbox; the browser goes there. */
export function startGmailConnect(mailbox: string | null): Promise<{ url: string }> {
  return request('/admin/integrations/gmail/connect', { method: 'POST', body: JSON.stringify({ origin: window.location.origin, mailbox }) });
}

export function disconnectGmailMailbox(email: string): Promise<{ mailboxes: EmailIntakeMailbox[] }> {
  return request(`/admin/integrations/gmail/mailboxes/${encodeURIComponent(email)}`, { method: 'DELETE' });
}

// 0079 · Ecotrak → OBI's panel under its row (read only against Ecotrak).
export function getEcotrak(): Promise<EcotrakOverview> {
  return request('/admin/integrations/ecotrak');
}

export function syncEcotrakNow(): Promise<{ overview: EcotrakOverview }> {
  return request('/admin/integrations/ecotrak/sync', { method: 'POST', body: '{}' });
}

/** 0223 · one switch on the Ecotrak panel (a field, comments, files…). */
export function setEcotrakField(
  key: string,
  enabled: boolean,
): Promise<{ fields: import('@theone/shared').EcotrakFieldSwitchRow[] }> {
  return request(`/admin/integrations/ecotrak/fields/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

/** 0114 · the one write to Ecotrak: adds our two webhooks to our own
    integration settings there. Super admins only. */
export function getClickUpInbound(): Promise<import('@theone/shared').ClickUpInboundState> {
  return request('/admin/integrations/clickup/inbound');
}

/** 0203 · the FMs / Comps whose reopened tasks come back; `off` = the unticked ones. */
export function saveClickUpReopenFilter(filter: import('@theone/shared').ClickUpReopenFilter, off: string[]): Promise<import('@theone/shared').ClickUpInboundState> {
  return request('/admin/integrations/clickup/reopen-filter', { method: 'PUT', body: JSON.stringify({ filter, off }) });
}

/** 0169 · the one write to ClickUp this adds: OBI's webhook on the workspace. */
export function registerClickUpWebhook(): Promise<import('@theone/shared').RegisterClickUpOutcome> {
  return request('/admin/integrations/clickup/webhook', { method: 'POST', body: '{}' });
}

/** 0174 · removes OBI's workspace webhook on ClickUp (the every-change one). */
export function removeClickUpWebhook(): Promise<{ removed: boolean }> {
  return request('/admin/integrations/clickup/webhook', { method: 'DELETE' });
}

/** 0174 · makes (or replaces) the link the ClickUp automation calls; shown once. */
export function makeClickUpAutomationLink(): Promise<import('@theone/shared').ClickUpAutomationLink> {
  return request('/admin/integrations/clickup/automation-link', { method: 'POST', body: '{}' });
}

export function registerEcotrakWebhooks(): Promise<{
  outcomes: Array<{ action: string; result: 'registered' | 'already_ours' | 'already_on_ecotrak' | 'failed'; detail?: string }>;
  overview: EcotrakOverview;
}> {
  return request('/admin/integrations/ecotrak/webhooks', { method: 'POST', body: '{}' });
}

// 0078 · ClickUp's panel under its row.
export function getClickUp(): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup');
}

export function setClickUpList(list: string): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup/list', { method: 'PUT', body: JSON.stringify({ list }) });
}

export function refreshClickUp(): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup/refresh', { method: 'POST', body: '{}' });
}

export function saveClickUpMap(rows: { source: string; target: string; cu_field_id: string | null }[]): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup/map', { method: 'PUT', body: JSON.stringify({ rows }) });
}

export function setClickUpDedupe(days: number): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup/dedupe', { method: 'PUT', body: JSON.stringify({ days }) });
}

export function syncClickUpNow(): Promise<ClickUpOverview> {
  return request('/admin/integrations/clickup/sync', { method: 'POST', body: '{}' });
}

export function retryClickUpTask(taskId: string): Promise<ClickUpOverview> {
  return request(`/admin/integrations/clickup/retry/${encodeURIComponent(taskId)}`, { method: 'POST', body: '{}' });
}

// 0211 · the changes people made in ClickUp.
export interface ClickUpChangesFilter {
  from: string;
  to: string;
  user?: string;
  kind?: string;
  q?: string;
}

export function getClickUpChanges(f: ClickUpChangesFilter): Promise<ClickUpChangesResponse> {
  return request(`/admin/integrations/clickup/changes${toQuery({ ...f })}`);
}

export function clickUpChangesExportUrl(f: ClickUpChangesFilter): string {
  return `/api/admin/integrations/clickup/changes/export${toQuery({ ...f })}`;
}

// 0164 · the ClickUp sync monitor.
export interface ClickUpMonitorFilter {
  state?: string;
  q?: string;
}

const monitorQs = (f: ClickUpMonitorFilter) => {
  const q = new URLSearchParams();
  if (f.state) q.set('state', f.state);
  if (f.q?.trim()) q.set('q', f.q.trim());
  const s = q.toString();
  return s ? `?${s}` : '';
};

export function getClickUpMonitor(f: ClickUpMonitorFilter = {}): Promise<ClickUpMonitorOverview> {
  return request(`/admin/integrations/clickup/monitor${monitorQs(f)}`);
}

export function checkClickUpMonitorNow(f: ClickUpMonitorFilter = {}): Promise<ClickUpMonitorOverview> {
  return request(`/admin/integrations/clickup/monitor/check${monitorQs(f)}`, { method: 'POST', body: '{}' });
}

export function saveClickUpMonitorSettings(body: {
  teams_webhook_url?: string | null;
  alert_after_minutes?: number;
  alert_differs?: boolean;
}): Promise<ClickUpMonitorOverview> {
  return request('/admin/integrations/clickup/monitor/settings', { method: 'PUT', body: JSON.stringify(body) });
}

export function sendClickUpMonitorTest(): Promise<ClickUpMonitorOverview> {
  return request('/admin/integrations/clickup/monitor/test', { method: 'POST', body: '{}' });
}

export function resendClickUpTask(taskId: string, f: ClickUpMonitorFilter = {}): Promise<ClickUpMonitorOverview> {
  return request(`/admin/integrations/clickup/monitor/resend/${encodeURIComponent(taskId)}${monitorQs(f)}`, { method: 'POST', body: '{}' });
}

// ── Admin › Documentation (0075) ─────────────────────────────────────────────

/** L4 (UAT Wave D): the active super admins, by name, for "who to ask". */
export function getSuperAdminNames(): Promise<{ names: string[] }> {
  return request('/principals/super-admins');
}

export function getDocsSnapshot(): Promise<DocsSnapshot> {
  return request('/admin/docs/snapshot');
}

/** L5 (UAT Wave D): the BRD / SOP / lifecycle registry, served behind
    `admin/docs` view instead of riding in the bundle. */
export function getDocsContent(): Promise<DocsContent> {
  return request('/admin/docs/content');
}

export function getDocsMarkdown(doc: DocsMarkdownKind): Promise<{ markdown: string }> {
  return request(`/admin/docs/markdown?doc=${doc}`);
}

// ── Sign-off sheets (0070) ───────────────────────────────────────────────────

export function getWorkOrderSignoff(idOrNumber: string): Promise<WoSignoffResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/signoff`);
}

/** Draw a (new) blank sheet in the entity's branding. */
export function generateWorkOrderSignoff(idOrNumber: string): Promise<WoSignoffResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/signoff`, { method: 'POST' });
}

/** The blank PDF, for the dispatcher to open or download. */
export function signoffFileUrl(idOrNumber: string): string {
  return `/api/work-orders/${encodeURIComponent(idOrNumber)}/signoff/file`;
}

/** Text the sheet's link to a technician through Quo. */
export function shareWorkOrderSignoff(idOrNumber: string, input: SignoffShareInput): Promise<SignoffShareResult> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/signoff/share`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// 0156 · The sign-off form a manager signs on: no session, the token is the credential.
export const getSignoffForm = (token: string) => request<SignoffFormView>(`/public/signoff/${encodeURIComponent(token)}/form`);
export const submitSignoffForm = (token: string, body: SignoffFormSubmit) =>
  request<SignoffFormView>(`/public/signoff/${encodeURIComponent(token)}/submit`, { method: 'POST', body: JSON.stringify(body) });

export function claimSignoffReply(idOrNumber: string, replyId: string): Promise<WoSignoffResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/signoff/replies/${replyId}/claim`, { method: 'POST' });
}

export function dismissSignoffReply(idOrNumber: string, replyId: string): Promise<WoSignoffResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/signoff/replies/${replyId}/dismiss`, { method: 'POST' });
}

// ── Saved views ──────────────────────────────────────────────────────────────

export interface SavedViewInput {
  name: string;
  columns?: string[];
  filters?: WoFilterSet;
  group_by?: string | null;
  sort?: WoSort | null;
  is_shared?: boolean;
}

export function listSavedViews(): Promise<{ items: SavedView[] }> {
  return request('/views');
}

export function createSavedView(input: SavedViewInput): Promise<{ view: SavedView }> {
  return request('/views', { method: 'POST', body: JSON.stringify(input) });
}

export function updateSavedView(
  id: string,
  input: Partial<SavedViewInput>,
): Promise<{ view: SavedView }> {
  return request(`/views/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteSavedView(id: string): Promise<{ ok: true }> {
  return request(`/views/${id}`, { method: 'DELETE' });
}

// ── S7 · inline field edit, field history, per-account prefs ─────────────────

/** PATCH /api/work-orders/:id/fields — values keyed by CATALOGUE key
    (`fields.<json key>`). Needs the can_edit_wo_fields capability. */
export function patchWorkOrderFields(
  idOrNumber: string,
  values: Record<string, unknown>,
): Promise<{ changed: number; detail: WorkOrderDetailV2 }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/fields`, {
    method: 'PATCH',
    body: JSON.stringify({ values }),
  });
}

/** PATCH /api/work-orders/:id/name — the Client WO # (OP Admin and above). */
export function renameWorkOrder(
  idOrNumber: string,
  name: string,
): Promise<{ changed: number; detail: WorkOrderDetailV2 }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/name`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

// ── Visits (0021) — check-in / check-out as a log ────────────────────────────

export type { FmCicoMethod, VisitInput, WoVisit, WoVisitResponse, WoVisitsResponse };

/** GET /api/work-orders/:id/visits — the log, oldest first, plus the FM's
    default check-in method for a new visit. */
export function listVisits(idOrNumber: string): Promise<WoVisitsResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/visits`);
}

/** POST /api/work-orders/:id/visits — 201 { item, items }. `visit_type` is
    required; `method` defaults to the FM's when omitted. */
// ── Section 14 (0040) — the OP Admin's work-order intake ─────────────────────

import type {
  IntakeDraft,
  IntakeDraftFile,
  IntakeDraftFilesResponse,
  IntakeDraftInput,
  IntakeDraftsResponse,
  IntakeSubmitResponse,
} from '@theone/shared';

// 0232 · pictures and files on a draft (lib/upload.ts uploadDraftFile).
export function listIntakeDraftFiles(id: string): Promise<IntakeDraftFilesResponse> {
  return request(`/intake/drafts/${encodeURIComponent(id)}/files`);
}

export function startIntakeDraftFileUpload(id: string, input: AttachmentUploadStart): Promise<AttachmentUploadTicket> {
  return request(`/intake/drafts/${encodeURIComponent(id)}/files/upload-start`, { method: 'POST', body: JSON.stringify(input) });
}

export function addIntakeDraftFile(
  id: string,
  input: { file_name: string; storage_key: string; ticket: string },
): Promise<{ item: IntakeDraftFile }> {
  return request(`/intake/drafts/${encodeURIComponent(id)}/files`, { method: 'POST', body: JSON.stringify(input) });
}

export function removeIntakeDraftFile(id: string, fileId: string): Promise<void> {
  return request<void>(`/intake/drafts/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
}

export function intakeDraftFileUrl(id: string, fileId: string): string {
  return `/api/intake/drafts/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`;
}

/** GET /api/intake/drafts — the staging list: open drafts, newest touched first. */
export function listIntakeDrafts(): Promise<IntakeDraftsResponse> {
  return request('/intake/drafts');
}

/** POST /api/intake/drafts — start a draft (201). */
export function createIntakeDraft(input: IntakeDraftInput): Promise<{ item: IntakeDraft }> {
  return request('/intake/drafts', { method: 'POST', body: JSON.stringify(input) });
}

/** Elise 2026-11-14: the Add work order form filed as a draft while the page
    is going away (refresh, tab closed). `keepalive` lets the browser finish
    the request after the page has gone; nothing waits for the answer. */
export function createIntakeDraftOnExit(input: IntakeDraftInput): void {
  try {
    void fetch('/api/intake/drafts', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'x-obi-tab': TAB_ID },
      body: JSON.stringify(input),
    }).catch(() => undefined);
  } catch {
    /* the page is going away — nothing to tell anyone */
  }
}

export function getIntakeDraft(id: string): Promise<{ item: IntakeDraft }> {
  return request(`/intake/drafts/${encodeURIComponent(id)}`);
}

/** PATCH /api/intake/drafts/:id — `fields` merges key by key; null clears one. */
export function updateIntakeDraft(id: string, input: IntakeDraftInput): Promise<{ item: IntakeDraft }> {
  return request(`/intake/drafts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

/** POST /api/intake/drafts/:id/submit — 409 (INTAKE_SUBMIT) with `missing`
    while a field or the assignee is empty; otherwise the work order it became. */
export function submitIntakeDraft(id: string): Promise<IntakeSubmitResponse> {
  return request(`/intake/drafts/${encodeURIComponent(id)}/submit`, { method: 'POST' });
}

/** POST /api/intake/drafts/:id/discard — marked discarded, never deleted. */
export function discardIntakeDraft(id: string): Promise<{ item: IntakeDraft }> {
  return request(`/intake/drafts/${encodeURIComponent(id)}/discard`, { method: 'POST' });
}

/** POST /api/intake/drafts/discard — several drafts at once; each is logged on its own. */
export function discardIntakeDrafts(ids: string[]): Promise<{ discarded: string[]; skipped: { id: string; reason: string }[] }> {
  return request('/intake/drafts/discard', { method: 'POST', body: JSON.stringify({ ids }) });
}

export function createVisit(idOrNumber: string, input: VisitInput): Promise<WoVisitResponse> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/visits`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** PATCH /api/visits/:id — a status move stamps its time; a stamp sent
    alongside is a correction and wins. */
export function updateVisit(id: string, input: VisitInput): Promise<WoVisitResponse> {
  return request(`/visits/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteVisit(id: string): Promise<{ items: WoVisit[] }> {
  return request(`/visits/${id}`, { method: 'DELETE' });
}

/** PUT /api/visits/:id/scheduled-checkout (0253) — schedule or change the
    check-out of a checked-in visit; sent when its time comes. */
export function scheduleVisitCheckOut(
  id: string,
  input: import('@theone/shared').ScheduledCheckOutInput,
): Promise<WoVisitResponse> {
  return request(`/visits/${id}/scheduled-checkout`, { method: 'PUT', body: JSON.stringify(input) });
}

/** DELETE /api/visits/:id/scheduled-checkout — cancel it while its time has not come. */
export function cancelVisitCheckOutSchedule(id: string): Promise<WoVisitResponse> {
  return request(`/visits/${id}/scheduled-checkout`, { method: 'DELETE' });
}

/** GET /api/visits/:id/history — every recorded change of one visit. */
export function getVisitHistory(id: string): Promise<{ items: ActivityEntry[] }> {
  return request(`/visits/${id}/history`);
}

/** Admin › Custom fields: the FM → check-in method table. */
export function listCicoMethods(): Promise<{ items: FmCicoMethod[] }> {
  return request('/admin/cico-methods');
}

export function setCicoMethod(
  fm: string,
  method: string,
  detail: string | null,
  /** 0098 · which portal; kept by the API only when the method is Portal. */
  portal: string | null,
): Promise<{ item: FmCicoMethod }> {
  return request(`/admin/cico-methods/${encodeURIComponent(fm)}`, {
    method: 'PUT',
    body: JSON.stringify({ method, detail, portal }),
  });
}

export function deleteCicoMethod(fm: string): Promise<{ ok: true }> {
  return request(`/admin/cico-methods/${encodeURIComponent(fm)}`, { method: 'DELETE' });
}

/** GET /api/work-orders/:id/field-history?field= — one field's trail, newest
    first. Needs the can_view_field_history capability. */
export function getFieldHistory(
  idOrNumber: string,
  field: string,
): Promise<{ items: ActivityEntry[] }> {
  return request(
    `/work-orders/${encodeURIComponent(idOrNumber)}/field-history${toQuery({ field })}`,
  );
}

/** Per-ACCOUNT preferences (user_pref) — unlike localStorage these follow the
    signed-in person across machines. First tenant: the All-fields tab order. */
export function getUserPref<T>(key: string): Promise<{ key: string; value: T | null }> {
  return request(`/prefs/${encodeURIComponent(key)}`);
}

export function setUserPref(key: string, value: unknown): Promise<{ ok: true }> {
  return request(`/prefs/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });
}

/** 2026-12-20 · pop-up notifications (Settings › Pop-up notifications). */
export function getPopupStatus(): Promise<import('@theone/shared').PopupStatus> {
  return request('/popups');
}

export function savePopupSettings(
  settings: import('@theone/shared').PopupSettings,
): Promise<import('@theone/shared').PopupSettings> {
  return request('/popups/settings', { method: 'PUT', body: JSON.stringify({ settings }) });
}

export function savePopupSubscription(sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<{ ok: true }> {
  return request('/popups/subscriptions', { method: 'POST', body: JSON.stringify(sub) });
}

export function removePopupSubscription(endpoint: string): Promise<{ ok: true }> {
  return request('/popups/subscriptions/remove', { method: 'POST', body: JSON.stringify({ endpoint }) });
}

export function sendTestPopup(): Promise<import('@theone/shared').PopupTestResult> {
  return request('/popups/test', { method: 'POST' });
}

/** Their own pop-up sound: `data` is the file as base64. */
export function uploadPopupSound(file_name: string, data: string): Promise<import('@theone/shared').PopupStatus> {
  return request('/popups/sound', { method: 'PUT', body: JSON.stringify({ file_name, data }) });
}

export function removePopupSound(): Promise<import('@theone/shared').PopupStatus> {
  return request('/popups/sound', { method: 'DELETE' });
}

/** The file itself (its owner's session only). */
export function popupSoundUrl(): string {
  return '/api/popups/sound';
}

/** GET /api/lists — the routing lists a work order can be homed in. Reference
    data for the bulk "move to a list" action, which sends an id, not a name. */
export interface RoutingList {
  id: string;
  name: string;
  wo_count: number;
}

export function listRoutingLists(): Promise<{ items: RoutingList[] }> {
  return request('/lists');
}

// ── 0054 — calls through Quo, and the AI quote draft ─────────────────────────

import type {
  AiQuoteDraftResponse,
  ImportQuoCallInput,
  ImportTranscriptInput,
  QuoCallsLookup,
  PlaceCallResponse,
  QuoteDraftBody,
  WoCall,
  WoCallContactRole,
  WoCallPurpose,
  WoCallsResponse,
} from '@theone/shared';

const callsPath = (idOrNumber: string, suffix = '') =>
  `/work-orders/${encodeURIComponent(idOrNumber)}/calls${suffix}`;

/** GET /api/work-orders/:id/calls — the call log, newest first. */
export function listWoCalls(idOrNumber: string): Promise<WoCallsResponse> {
  return request<WoCallsResponse>(callsPath(idOrNumber));
}

/** POST /api/work-orders/:id/calls — records the call, returns the tel: link
    the browser hands to the Quo app. */
export function placeWoCall(
  idOrNumber: string,
  input: { phone: string; contact_name: string | null; contact_role: WoCallContactRole; purpose: WoCallPurpose },
): Promise<PlaceCallResponse> {
  return request<PlaceCallResponse>(callsPath(idOrNumber), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** POST …/calls/:callId/transcript — a transcript pasted by hand. */
export function pasteCallTranscript(idOrNumber: string, callId: string, text: string): Promise<{ call: WoCall }> {
  return request(callsPath(idOrNumber, `/${encodeURIComponent(callId)}/transcript`), {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

/** POST /api/work-orders/:id/transcripts (0077) — a transcript imported from
    the quote; the AI draft page opens on the returned row. */
export function importWoTranscript(idOrNumber: string, input: ImportTranscriptInput): Promise<{ call: WoCall }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/transcripts`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** GET /api/work-orders/:id/quo-calls?phone= — the person's recent Quo calls
    with that number (Import transcript › From a Quo call). */
export function lookupQuoCalls(idOrNumber: string, phone: string): Promise<QuoCallsLookup> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/quo-calls?phone=${encodeURIComponent(phone)}`);
}

/** POST /api/work-orders/:id/quo-calls/:quoCallId/import — fetch that call's
    transcript from Quo; the AI draft page opens on the returned row. */
export function importQuoCall(idOrNumber: string, quoCallId: string, input: ImportQuoCallInput): Promise<{ call: WoCall }> {
  return request(`/work-orders/${encodeURIComponent(idOrNumber)}/quo-calls/${encodeURIComponent(quoCallId)}/import`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

const draftPath = (idOrNumber: string, callId: string, suffix = '') =>
  callsPath(idOrNumber, `/${encodeURIComponent(callId)}/quote-draft${suffix}`);

export function getAiQuoteDraft(idOrNumber: string, callId: string): Promise<AiQuoteDraftResponse> {
  return request<AiQuoteDraftResponse>(draftPath(idOrNumber, callId));
}

/** POST …/quote-draft — Claude drafts (or redrafts) the quote. Takes 20–60 s. */
export function generateAiQuoteDraft(idOrNumber: string, callId: string): Promise<AiQuoteDraftResponse> {
  return request<AiQuoteDraftResponse>(draftPath(idOrNumber, callId), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function saveAiQuoteDraft(idOrNumber: string, callId: string, draft: QuoteDraftBody): Promise<{ ok: true }> {
  return request(draftPath(idOrNumber, callId), {
    method: 'PUT',
    body: JSON.stringify({ draft }),
  });
}

/** POST …/quote-draft/submit — fills the work order's quote through the
    ordinary builder save. 409 QUOTE_HAS_CONTENT until `replace` is true. */
export function submitAiQuoteDraft(
  idOrNumber: string,
  callId: string,
  draft: QuoteDraftBody,
  replace: boolean,
): Promise<QuoteResponse> {
  return request<QuoteResponse>(draftPath(idOrNumber, callId, '/submit'), {
    method: 'POST',
    body: JSON.stringify({ draft, replace }),
  });
}

export function discardAiQuoteDraft(idOrNumber: string, callId: string): Promise<{ call: WoCall }> {
  return request(draftPath(idOrNumber, callId, '/discard'), {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

// ── Client updates (0055) ────────────────────────────────────────────────────

export function listClientUpdates(): Promise<ClientUpdatesResponse> {
  return request('/client-updates');
}

export function createClientUpdate(input: ClientUpdateInput): Promise<{ item: ClientUpdate }> {
  return request('/client-updates', { method: 'POST', body: JSON.stringify(input) });
}

export function updateClientUpdate(id: string, input: ClientUpdateInput): Promise<{ item: ClientUpdate }> {
  return request(`/client-updates/${id}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function deleteClientUpdate(id: string): Promise<void> {
  return request(`/client-updates/${id}`, { method: 'DELETE' });
}

/** Tiles + charts over a filter set, scoped to the viewer (the page's own view). */
export function getClientUpdateInsights(
  filters: WoFilterSet,
  charts: ClientUpdateChart[],
): Promise<ClientUpdateInsights> {
  return request('/client-updates/insights', { method: 'POST', body: JSON.stringify({ filters, charts }) });
}

export function setClientUpdateLink(
  id: string,
  input: { enabled: boolean; regenerate?: boolean; expires_at?: string | null; origin?: string | null },
): Promise<{ item: ClientUpdate }> {
  return request(`/client-updates/${id}/link`, { method: 'PUT', body: JSON.stringify(input) });
}

export interface ClientUpdateEmailPreview {
  subject: string;
  html: string;
  from: string;
  to: ClientUpdateRecipient[];
  cc: ClientUpdateRecipient[];
  row_count: number;
  link: string | null;
  mail: MailStatus;
}

export function getClientUpdateEmailPreview(id: string): Promise<ClientUpdateEmailPreview> {
  return request(`/client-updates/${id}/email-preview`);
}

export function sendClientUpdate(
  id: string,
  input: {
    trigger: 'manual' | 'test';
    to?: ClientUpdateRecipient[];
    cc?: ClientUpdateRecipient[];
    subject?: string | null;
    intro?: string | null;
  },
): Promise<{ delivery: ClientUpdateDelivery }> {
  return request(`/client-updates/${id}/send`, { method: 'POST', body: JSON.stringify(input) });
}

export function listClientUpdateDeliveries(id: string): Promise<{ items: ClientUpdateDelivery[] }> {
  return request(`/client-updates/${id}/deliveries`);
}

export function clientUpdateCsvUrl(id: string): string {
  return `/api/client-updates/${id}/csv`;
}

/** The client's read-only view. Plain fetch: a public page must never trip
    the signed-in session handler on an error. */
export async function getPublicClientUpdate(token: string): Promise<ClientUpdatePublicView> {
  const res = await fetch(`/api/public/client-updates/${encodeURIComponent(token)}`, { credentials: 'omit' });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiRequestError(res.status, body, `Request failed: ${res.status}`);
  return body as ClientUpdatePublicView;
}

export function publicClientUpdateCsvUrl(token: string): string {
  return `/api/public/client-updates/${encodeURIComponent(token)}/csv`;
}

// ── 0057 — vendors and technicians, the technician map, hiring ───────────────

import type {
  AdminVendorsResponse,
  AvailabilityKey,
  MapVendor,
  NewTechInput,
  PreferredVendorInput,
  PreferredVendorRule,
  SuggestSettings,
  SuggestedVendorsResponse,
  TechSearchHit,
  VendorDetail,
  VendorInput,
  VendorKind,
  VendorNote,
  VendorSettings,
  VendorsListResponse,
  VendorsMetaResponse,
  WoMapResponse,
  WoTechniciansResponse,
} from '@theone/shared';

export type VendorListParams = Partial<Record<
  'search' | 'kind' | 'status' | 'trade' | 'state' | 'owner' | 'brand_source' | 'compliance' | 'flag' | 'filter' | 'sort' | 'dir' | 'ids',
  string
>> & { page?: number; page_size?: number };

function vendorQuery(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export function listVendors(params: VendorListParams): Promise<VendorsListResponse> {
  return request<VendorsListResponse>(`/vendors${vendorQuery(params)}`);
}

export function getVendorsMeta(): Promise<VendorsMetaResponse> {
  return request<VendorsMetaResponse>('/vendors/meta');
}

export function getVendor(id: string): Promise<{ vendor: VendorDetail }> {
  return request(`/vendors/${encodeURIComponent(id)}`);
}

/** 409 with details.code = 'VENDOR_DUPLICATE' (and the matches) until the
    input carries override_duplicate. */
export function createVendor(input: VendorInput): Promise<{ vendor: VendorDetail }> {
  return request('/vendors', { method: 'POST', body: JSON.stringify(input) });
}

export function updateVendor(id: string, input: VendorInput): Promise<{ vendor: VendorDetail }> {
  return request(`/vendors/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteVendor(id: string): Promise<{ ok: true }> {
  return request(`/vendors/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface VendorHistoryEntry {
  id: string;
  action: string;
  actor: { id: string; name: string; kind: 'human' | 'service' } | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  created_at: string;
}

export function getVendorHistory(id: string): Promise<{ items: VendorHistoryEntry[] }> {
  return request(`/vendors/${encodeURIComponent(id)}/history`);
}

export function getVendorNotes(id: string): Promise<{ notes: VendorNote[] }> {
  return request(`/vendors/${encodeURIComponent(id)}/notes`);
}

export function addVendorNote(id: string, body: string, workOrder?: string): Promise<{ notes: VendorNote[] }> {
  return request(`/vendors/${encodeURIComponent(id)}/notes`, {
    method: 'POST',
    body: JSON.stringify({ body, work_order: workOrder }),
  });
}

export function blacklistVendor(id: string, reason: string, workOrder?: string): Promise<{ notes: VendorNote[] }> {
  return request(`/vendors/${encodeURIComponent(id)}/blacklist`, {
    method: 'POST',
    body: JSON.stringify({ reason, work_order: workOrder }),
  });
}

export function clearVendorBlacklist(id: string, note?: string): Promise<{ notes: VendorNote[] }> {
  return request(`/vendors/${encodeURIComponent(id)}/blacklist${vendorQuery({ note })}`, { method: 'DELETE' });
}

export function addVendorExpiry(
  id: string,
  input: { entity: string | null; insurance_type: string; expires_on: string },
): Promise<{ vendor: VendorDetail }> {
  return request(`/vendors/${encodeURIComponent(id)}/expiries`, { method: 'POST', body: JSON.stringify(input) });
}

export function removeVendorExpiry(id: string, expiryId: string): Promise<{ vendor: VendorDetail }> {
  return request(`/vendors/${encodeURIComponent(id)}/expiries/${encodeURIComponent(expiryId)}`, { method: 'DELETE' });
}

export function suggestCities(q: string, state?: string): Promise<{ cities: { city: string; state: string }[] }> {
  return request(`/vendors/city-suggest${vendorQuery({ q, state })}`);
}

export interface CoveragePoint {
  id: string;
  kind: VendorKind;
  name: string;
  status: string;
  primary_trade: string | null;
  city: string | null;
  state: string | null;
  lat: number;
  lng: number;
  nationwide: boolean;
  statewide: boolean;
  blacklisted: boolean;
  compliance_status: string;
}

export function getVendorCoverage(params: { trade?: string; state?: string; kind?: string; status?: string }): Promise<{ points: CoveragePoint[] }> {
  return request(`/vendors/coverage${vendorQuery(params)}`);
}

// On a work order ─────────────────────────────────────────────────────────────

const woVendorPath = (idOrNumber: string, suffix: string) => `/work-orders/${encodeURIComponent(idOrNumber)}${suffix}`;

/** `trades` undefined = every trade; `opened` marks the first load of a map
    session (the one the map log in Admin counts). */
export function getWoTechMap(
  idOrNumber: string,
  params: { trades?: string[]; availability?: AvailabilityKey[]; opened?: boolean },
): Promise<WoMapResponse> {
  return request<WoMapResponse>(
    woVendorPath(
      idOrNumber,
      `/tech-map${vendorQuery({
        trades: params.trades === undefined ? undefined : params.trades.join('|'),
        availability: params.availability?.join(','),
        opened: params.opened ? '1' : undefined,
      })}`,
    ),
  );
}

/** 0069 · the top few vendors for the work order: trade, location, client. */
export function getWoSuggestedVendors(idOrNumber: string): Promise<SuggestedVendorsResponse> {
  return request<SuggestedVendorsResponse>(woVendorPath(idOrNumber, '/suggested-vendors'));
}

export function getWoTechnicians(idOrNumber: string): Promise<WoTechniciansResponse> {
  return request<WoTechniciansResponse>(woVendorPath(idOrNumber, '/technicians'));
}

export function hireWoTechnician(
  idOrNumber: string,
  vendorId: string,
  note?: string,
): Promise<WoTechniciansResponse & { warning: string | null }> {
  return request(woVendorPath(idOrNumber, '/technicians'), { method: 'POST', body: JSON.stringify({ vendor_id: vendorId, note }) });
}

export function releaseWoTechnician(idOrNumber: string, vendorId: string): Promise<WoTechniciansResponse> {
  return request(woVendorPath(idOrNumber, `/technicians/${encodeURIComponent(vendorId)}`), { method: 'DELETE' });
}

export function addWoTechnician(
  idOrNumber: string,
  input: NewTechInput,
): Promise<WoTechniciansResponse & { outcome: 'created' | 'linked'; vendor_id: string; on_map: boolean; warning: string | null }> {
  return request(woVendorPath(idOrNumber, '/technicians/new'), { method: 'POST', body: JSON.stringify(input) });
}

export function searchWoTechs(idOrNumber: string, q: string): Promise<{ hits: TechSearchHit[] }> {
  return request(woVendorPath(idOrNumber, `/tech-search${vendorQuery({ q })}`));
}

// Admin › Vendors & map ───────────────────────────────────────────────────────

export function getAdminVendors(): Promise<AdminVendorsResponse> {
  return request<AdminVendorsResponse>('/admin/vendors');
}

export function saveVendorSettings(input: Partial<VendorSettings>): Promise<{ settings: VendorSettings }> {
  return request('/admin/vendors/settings', { method: 'PUT', body: JSON.stringify(input) });
}

export interface VendorPickHit {
  id: string;
  name: string;
  phone: string | null;
  kind: VendorKind;
  primary_trade: string | null;
  city: string | null;
  state: string | null;
}

export function searchVendorsForRule(q: string): Promise<{ hits: VendorPickHit[] }> {
  return request(`/admin/vendors/vendor-search${vendorQuery({ q })}`);
}

/** 0069 · a partial save of how the suggested-vendors list is put together. */
export function saveSuggestSettings(input: Partial<SuggestSettings>): Promise<{ suggest: SuggestSettings }> {
  return request('/admin/vendors/suggest', { method: 'PUT', body: JSON.stringify(input) });
}

export function createPreferredVendor(input: PreferredVendorInput): Promise<{ preferred: PreferredVendorRule[] }> {
  return request('/admin/vendors/preferred', { method: 'POST', body: JSON.stringify(input) });
}

export function updatePreferredVendor(id: string, input: PreferredVendorInput): Promise<{ preferred: PreferredVendorRule[] }> {
  return request(`/admin/vendors/preferred/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deletePreferredVendor(id: string): Promise<{ preferred: PreferredVendorRule[] }> {
  return request(`/admin/vendors/preferred/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export type VendorListName = 'statuses' | 'brand-sources' | 'trades';

export function addVendorListValue(list: VendorListName, input: { label: string; color?: string }): Promise<AdminVendorsResponse> {
  return request(`/admin/vendors/lists/${list}`, { method: 'POST', body: JSON.stringify(input) });
}

export function updateVendorListValue(
  list: VendorListName,
  key: string,
  input: { label?: string; color?: string; is_active?: boolean },
): Promise<AdminVendorsResponse> {
  return request(`/admin/vendors/lists/${list}/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export type { MapVendor };

// ── 0058 — the vendor relations workflow ─────────────────────────────────────

import type {
  CoiChecklistKey,
  DailyTarget,
  DataQualityResponse,
  DuplicateBy,
  ImportAnalysis,
  ImportDuplicateStrategy,
  ImportMissingStrategy,
  ImportSummary,
  SavedViewVisibility,
  VendorAlert,
  VendorBulkPatch,
  VendorCallInput,
  VendorDocumentUpload,
  VendorImportRecord,
  VendorSavedView,
  VendorTask,
  VendorTaskAction,
  VendorTasksResponse,
  VendorWorkResponse,
} from '@theone/shared';

export function getVendorIds(params: VendorListParams): Promise<{ ids: string[] }> {
  return request(`/vendors/ids${vendorQuery(params)}`);
}

export function bulkUpdateVendors(ids: string[], patch: VendorBulkPatch): Promise<{ updated: number; skipped: number }> {
  return request('/vendors/bulk', { method: 'POST', body: JSON.stringify({ ids, patch }) });
}

export function bulkDeleteVendors(ids: string[]): Promise<{ removed: number; skipped: number }> {
  return request('/vendors/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
}

/** The CSV is a download, not JSON: the browser follows this link. */
export function vendorExportUrl(params: VendorListParams): string {
  const { page: _p, page_size: _s, ...rest } = params;
  return `/api/vendors/export${vendorQuery(rest)}`;
}

export interface BulkSearchResult {
  term: string;
  matches: { id: string; name: string; phone: string | null; email: string | null }[];
}

export function bulkSearchVendors(field: 'name' | 'phone' | 'email', terms: string[]): Promise<{ results: BulkSearchResult[] }> {
  return request('/vendors/bulk-search', { method: 'POST', body: JSON.stringify({ field, terms }) });
}

export function getVendorViews(): Promise<{ views: VendorSavedView[] }> {
  return request('/vendors/views');
}

export function saveVendorView(input: { name: string; params: Record<string, string>; visibility: SavedViewVisibility }): Promise<{ views: VendorSavedView[] }> {
  return request('/vendors/views', { method: 'POST', body: JSON.stringify(input) });
}

export function deleteVendorView(id: string): Promise<{ views: VendorSavedView[] }> {
  return request(`/vendors/views/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getVendorTasks(): Promise<VendorTasksResponse> {
  return request<VendorTasksResponse>('/vendors/tasks');
}

export function createVendorTask(input: { title: string; vendor_id?: string | null; assigned_to?: string | null }): Promise<{ task: VendorTask }> {
  return request('/vendors/tasks', { method: 'POST', body: JSON.stringify(input) });
}

export function resolveVendorTask(id: string, action: VendorTaskAction, note?: string): Promise<{ task: VendorTask }> {
  return request(`/vendors/tasks/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ action, note }) });
}

export function setVendorTarget(input: { principal_id: string; nationwide_target: number; statewide_target: number }): Promise<{ targets: DailyTarget[] }> {
  return request('/vendors/targets', { method: 'PUT', body: JSON.stringify(input) });
}

export function getVendorAlerts(): Promise<{ alerts: VendorAlert[] }> {
  return request('/vendors/alerts');
}

export function getVendorDataQuality(by: DuplicateBy): Promise<DataQualityResponse> {
  return request<DataQualityResponse>(`/vendors/data-quality?by=${by}`);
}

// Import ──────────────────────────────────────────────────────────────────────

export type ImportCsvRow = Record<string, string>;

export function analyzeVendorImport(input: { rows: ImportCsvRow[]; mapping: Record<string, string>; kind: VendorKind }): Promise<{ analysis: ImportAnalysis }> {
  return request('/vendors/imports/analyze', { method: 'POST', body: JSON.stringify(input) });
}

export function startVendorImport(input: {
  file_name: string;
  kind: VendorKind;
  total_rows: number;
  mapping: Record<string, string>;
  duplicate_strategy: ImportDuplicateStrategy;
  missing_strategy: ImportMissingStrategy;
}): Promise<{ id: string }> {
  return request('/vendors/imports', { method: 'POST', body: JSON.stringify(input) });
}

export function sendVendorImportRows(importId: string, input: { offset: number; rows: ImportCsvRow[]; brand_source?: string | null }): Promise<{ summary: ImportSummary }> {
  return request(`/vendors/imports/${encodeURIComponent(importId)}/rows`, { method: 'POST', body: JSON.stringify(input) });
}

export function getVendorImports(): Promise<{ imports: VendorImportRecord[] }> {
  return request('/vendors/imports');
}

// One record ──────────────────────────────────────────────────────────────────

const vendorPath = (id: string, suffix: string) => `/vendors/${encodeURIComponent(id)}${suffix}`;

export function getVendorWork(id: string): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, '/work'));
}

export function uploadVendorDocument(id: string, input: VendorDocumentUpload): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, '/documents'), { method: 'POST', body: JSON.stringify(input) });
}

/** The file itself, for a link or an <iframe> — streamed by the API. */
export function vendorDocumentUrl(id: string, docId: string): string {
  return `/api${vendorPath(id, `/documents/${encodeURIComponent(docId)}`)}`;
}

export function renameVendorDocument(id: string, docId: string, fileName: string): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, `/documents/${encodeURIComponent(docId)}`), { method: 'PATCH', body: JSON.stringify({ file_name: fileName }) });
}

export function deleteVendorDocument(id: string, docId: string): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, `/documents/${encodeURIComponent(docId)}`), { method: 'DELETE' });
}

export function saveVendorCoiChecklist(id: string, entity: string, checks: Partial<Record<CoiChecklistKey, boolean>>): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, `/coi/${encodeURIComponent(entity)}`), { method: 'PUT', body: JSON.stringify(checks) });
}

export function logVendorCall(id: string, input: VendorCallInput): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, '/calls'), { method: 'POST', body: JSON.stringify(input) });
}

export function editVendorCall(id: string, callId: string, input: VendorCallInput): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, `/calls/${encodeURIComponent(callId)}`), { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteVendorCall(id: string, callId: string): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, `/calls/${encodeURIComponent(callId)}`), { method: 'DELETE' });
}

export function logVendorEmail(id: string, input: { sent_at?: string | null; subject?: string | null; notes?: string | null }): Promise<VendorWorkResponse> {
  return request<VendorWorkResponse>(vendorPath(id, '/emails'), { method: 'POST', body: JSON.stringify(input) });
}

// Admin › required fields ─────────────────────────────────────────────────────

export interface RequiredFieldSetting {
  key: string;
  label: string;
  required: boolean;
  default_required: boolean;
}

export function getVendorRequiredFields(): Promise<{ fields: RequiredFieldSetting[]; storage_ready: boolean }> {
  return request('/admin/vendors/required-fields');
}

export function setVendorRequiredField(key: string, required: boolean): Promise<{ fields: RequiredFieldSetting[]; storage_ready: boolean }> {
  return request(`/admin/vendors/required-fields/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ required }) });
}

// ── 0059 — the board, and in-app notices (the "For you" half of the bell) ────

import type { AppNotificationsResponse, VendorBoardResponse } from '@theone/shared';

/** The list's rows stacked by status. Takes the list's filters, not its paging. */
export function getVendorBoard(params: VendorListParams): Promise<VendorBoardResponse> {
  const { page: _p, page_size: _s, sort: _so, dir: _d, ...rest } = params;
  return request<VendorBoardResponse>(`/vendors/board${vendorQuery(rest)}`);
}

export function getNotices(): Promise<AppNotificationsResponse> {
  return request<AppNotificationsResponse>('/notices');
}

export function getNoticeCount(): Promise<{ unread: number }> {
  return request('/notices/count');
}

export function markNoticeRead(id: string): Promise<{ unread: number }> {
  return request(`/notices/${encodeURIComponent(id)}/read`, { method: 'POST' });
}

export function markAllNoticesRead(): Promise<{ unread: number }> {
  return request('/notices/read-all', { method: 'POST' });
}

// ── The Notifications page (2026-11-04) — the inbox in the sidebar ───────────

import type { AfterHoursState, NoticeInboxResponse, NoticeReadFilter, NoticeSource, OnCallSettings } from '@theone/shared';

export interface NoticeInboxParams {
  show: NoticeReadFilter;
  kinds: string[] | null;
  q: string;
  before?: string | null;
}

// ── After hours (Elise, 2026-11-16; the header button since 2026-11-17) ──

/** The person's on-call state; the API re-reads the on-call sheet when stale. */
export const getAfterHours = (): Promise<AfterHoursState> => request<AfterHoursState>('/after-hours');
/** A press of the header button — logged as an audit row on the API. */
export const setAfterHours = (on: boolean): Promise<AfterHoursState> => post<AfterHoursState>('/after-hours', { on });
export interface AfterHoursLogRow {
  at: string;
  action: 'after_hours_opened' | 'after_hours_closed';
  page: string;
  shift: string | null;
  person: { id: string; name: string };
  by: { id: string; name: string } | null;
}
export const getAfterHoursLog = (): Promise<{ items: AfterHoursLogRow[] }> => request('/after-hours/log');

export interface OnCallOverview {
  settings: OnCallSettings;
  google_account: string | null;
  service_account: string | null;
  last_sync: { ok: boolean; at: string; error: string | null; shifts: number; unmatched: { row: number; text: string }[] } | null;
  upcoming: { day: string; people: { id: string; name: string; role: string | null }[] }[];
}
export const getOnCall = (): Promise<OnCallOverview> => request<OnCallOverview>('/admin/on-call');
export const saveOnCall = (body: { sheet: string | null; tab: string | null; start_hour: number; start_minute: number; end_hour: number }): Promise<OnCallOverview> =>
  request<OnCallOverview>('/admin/on-call', { method: 'PUT', body: JSON.stringify(body) });
/** Google's sign-in link for the on-call sheet; the browser goes there. */
export const connectOnCallGoogle = (): Promise<{ url: string }> => post('/admin/on-call/google', { origin: window.location.origin });
export const disconnectOnCallGoogle = (): Promise<OnCallOverview> => request<OnCallOverview>('/admin/on-call/google', { method: 'DELETE' });
export const syncOnCallNow = (): Promise<OnCallOverview> => post<OnCallOverview>('/admin/on-call/sync', {});

// 0172 · the guided tour: is it due for me, I finished / skipped it, and the
// switch in Admin › Settings › Guided tour.
export const getTourState = (): Promise<import('@theone/shared').TourState> => request('/tour');
export const finishTour = (outcome: 'finished' | 'skipped', step: number | null): Promise<import('@theone/shared').TourState> =>
  request('/tour/done', { method: 'POST', body: JSON.stringify({ outcome, step }) });
export const getTourOverview = (): Promise<import('@theone/shared').TourOverview> => request('/admin/tour');
export const setTourEnabled = (enabled: boolean): Promise<import('@theone/shared').TourOverview> =>
  request('/admin/tour', { method: 'PUT', body: JSON.stringify({ enabled }) });

// 0209 · OBI updates: the popup, Notifications › OBI updates, and the admin card.
type UpdateInput = import('@theone/shared').AppUpdateInput;
type AdminUpdates = { items: import('@theone/shared').AdminAppUpdate[] };
export const getAppUpdates = (): Promise<{ items: import('@theone/shared').AppUpdate[] }> => request('/updates');
export const markAppUpdatesSeen = (ids: string[]): Promise<{ ok: boolean }> =>
  request('/updates/seen', { method: 'POST', body: JSON.stringify({ ids }) });
export const getAdminUpdates = (): Promise<AdminUpdates> => request('/admin/updates');
export const saveAdminUpdate = (id: string | null, body: UpdateInput): Promise<AdminUpdates> =>
  request(id ? `/admin/updates/${id}` : '/admin/updates', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
export const removeAdminUpdate = (id: string): Promise<AdminUpdates> => request(`/admin/updates/${id}`, { method: 'DELETE' });

export function getNoticeInbox(p: NoticeInboxParams): Promise<NoticeInboxResponse> {
  const qs = new URLSearchParams({ show: p.show });
  if (p.kinds?.length) qs.set('kinds', p.kinds.join(','));
  if (p.q.trim()) qs.set('q', p.q.trim());
  if (p.before) qs.set('before', p.before);
  return request<NoticeInboxResponse>(`/notices/inbox?${qs.toString()}`);
}

/** Read or unread: these rows, or (no rows) every row of these types, or all. */
export function markNotices(input: {
  read: boolean;
  items?: { source: NoticeSource; id: string }[];
  kinds?: string[] | null;
}): Promise<{ changed: number; unread: number }> {
  return request('/notices/mark', { method: 'POST', body: JSON.stringify(input) });
}

/** Elise 2026-11-14: the Messages tab showed these messages, so the notices
    that point at them are read. */
export function markMessageNoticesSeen(woNumber: string, messageIds: string[]): Promise<{ changed: number; unread: number }> {
  return request('/notices/seen-messages', { method: 'POST', body: JSON.stringify({ wo_number: woNumber, message_ids: messageIds }) });
}

// ── 0060 — Portfolio: sites, their buildings / floors / spaces, assets ───────

import type {
  AssetCondition,
  AssetDetail,
  AssetInput,
  AssetsListResponse,
  LinkWorkOrdersResult,
  PortfolioHistoryEntry,
  SiteDetail,
  SiteInput,
  SiteLocationInput,
  SiteMapPoint,
  SitesListResponse,
  SitesMetaResponse,
  WoPlaceResponse,
} from '@theone/shared';

export type SiteListParams = Partial<Record<'search' | 'client' | 'state' | 'site_type' | 'managed_by' | 'show' | 'flag' | 'sort' | 'dir', string>> & {
  page?: number;
  page_size?: number;
};

export function listSites(params: SiteListParams): Promise<SitesListResponse> {
  return request<SitesListResponse>(`/sites${vendorQuery(params)}`);
}

export function getSitesMeta(): Promise<SitesMetaResponse> {
  return request<SitesMetaResponse>('/sites/meta');
}

export function getSitesMap(params: SiteListParams): Promise<{ points: SiteMapPoint[] }> {
  const { page: _p, page_size: _s, sort: _so, dir: _d, ...rest } = params;
  return request(`/sites/map${vendorQuery(rest)}`);
}

export function previewSitesFromWorkOrders(): Promise<LinkWorkOrdersResult> {
  return request<LinkWorkOrdersResult>('/sites/from-work-orders');
}

export function createSitesFromWorkOrders(): Promise<LinkWorkOrdersResult> {
  return request<LinkWorkOrdersResult>('/sites/from-work-orders', { method: 'POST' });
}

export function getSite(id: string): Promise<{ site: SiteDetail }> {
  return request(`/sites/${encodeURIComponent(id)}`);
}

export function createSite(input: SiteInput): Promise<{ site: SiteDetail }> {
  return request('/sites', { method: 'POST', body: JSON.stringify(input) });
}

export function updateSite(id: string, input: SiteInput): Promise<{ site: SiteDetail }> {
  return request(`/sites/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteSite(id: string): Promise<{ ok: true }> {
  return request(`/sites/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getSiteHistory(id: string): Promise<{ history: PortfolioHistoryEntry[] }> {
  return request(`/sites/${encodeURIComponent(id)}/history`);
}

export function addSiteLocation(siteId: string, input: SiteLocationInput): Promise<{ site: SiteDetail }> {
  return request(`/sites/${encodeURIComponent(siteId)}/locations`, { method: 'POST', body: JSON.stringify(input) });
}

export function updateSiteLocation(siteId: string, locId: string, input: SiteLocationInput): Promise<{ site: SiteDetail }> {
  return request(`/sites/${encodeURIComponent(siteId)}/locations/${encodeURIComponent(locId)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function removeSiteLocation(siteId: string, locId: string): Promise<{ site: SiteDetail }> {
  return request(`/sites/${encodeURIComponent(siteId)}/locations/${encodeURIComponent(locId)}`, { method: 'DELETE' });
}

export type AssetListParams = Partial<Record<'search' | 'site' | 'client' | 'category' | 'asset_type' | 'status' | 'condition' | 'warranty' | 'sort' | 'dir', string>> & {
  page?: number;
  page_size?: number;
};

export function listAssets(params: AssetListParams): Promise<AssetsListResponse> {
  return request<AssetsListResponse>(`/assets${vendorQuery(params)}`);
}

export function getAsset(id: string): Promise<{ asset: AssetDetail }> {
  return request(`/assets/${encodeURIComponent(id)}`);
}

export function createAsset(input: AssetInput): Promise<{ asset: AssetDetail }> {
  return request('/assets', { method: 'POST', body: JSON.stringify(input) });
}

export function updateAsset(id: string, input: AssetInput): Promise<{ asset: AssetDetail }> {
  return request(`/assets/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteAsset(id: string): Promise<{ ok: true }> {
  return request(`/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getAssetHistory(id: string): Promise<{ history: PortfolioHistoryEntry[] }> {
  return request(`/assets/${encodeURIComponent(id)}/history`);
}

export function recordAssetCondition(id: string, input: { condition: AssetCondition; note?: string | null; wo_number?: string | null }): Promise<{ asset: AssetDetail }> {
  return request(`/assets/${encodeURIComponent(id)}/condition`, { method: 'POST', body: JSON.stringify(input) });
}

export function getWoPlace(woRef: string): Promise<WoPlaceResponse> {
  return request<WoPlaceResponse>(`/work-orders/${encodeURIComponent(woRef)}/place`);
}

export function setWoPlace(woRef: string, input: { site_id?: string | null; asset_id?: string | null }): Promise<WoPlaceResponse> {
  return request<WoPlaceResponse>(`/work-orders/${encodeURIComponent(woRef)}/place`, { method: 'PUT', body: JSON.stringify(input) });
}

// ── 0062 — clients, asset management requests, Admin › Sites & assets ────────

import type {
  AdminPortfolioResponse,
  AssetRequest,
  AssetRequestInput,
  AssetRequestsResponse,
  ClientDetail,
  ClientInput,
  ClientsListResponse,
  ClientTeamInput,
  ClientTeamsOverview,
  ClientTeamsResponse,
  ClientCicoInput,
  ClientCicoResponse,
  PortfolioListName,
} from '@theone/shared';

export function listClients(params: Partial<Record<'search' | 'show' | 'sort' | 'dir', string>>): Promise<ClientsListResponse> {
  return request<ClientsListResponse>(`/clients${vendorQuery(params)}`);
}

export function getClient(id: string): Promise<{ client: ClientDetail }> {
  return request(`/clients/${encodeURIComponent(id)}`);
}

export function createClient(input: ClientInput): Promise<{ client: ClientDetail }> {
  return request('/clients', { method: 'POST', body: JSON.stringify(input) });
}

export function updateClient(id: string, input: ClientInput): Promise<{ client: ClientDetail }> {
  return request(`/clients/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteClient(id: string): Promise<{ ok: true }> {
  return request(`/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getClientHistory(id: string): Promise<{ history: PortfolioHistoryEntry[] }> {
  return request(`/clients/${encodeURIComponent(id)}/history`);
}

// ── 0096 · the account team per client and Comp ────────────────────────────

export function getClientTeamsOverview(): Promise<ClientTeamsOverview> {
  return request('/client-teams');
}

export function getClientTeams(id: string): Promise<ClientTeamsResponse> {
  return request(`/clients/${encodeURIComponent(id)}/teams`);
}

export function saveClientTeam(
  id: string,
  teamId: string | null,
  input: ClientTeamInput,
): Promise<ClientTeamsResponse> {
  return request(`/clients/${encodeURIComponent(id)}/teams${teamId ? `/${encodeURIComponent(teamId)}` : ''}`, {
    method: teamId ? 'PATCH' : 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteClientTeam(id: string, teamId: string): Promise<ClientTeamsResponse> {
  return request(`/clients/${encodeURIComponent(id)}/teams/${encodeURIComponent(teamId)}`, { method: 'DELETE' });
}

// ── 0100 · the check-in method per client and Comp ─────────────────────────

export function getClientCico(id: string): Promise<ClientCicoResponse> {
  return request(`/clients/${encodeURIComponent(id)}/cico`);
}

export function saveClientCico(id: string, rowId: string | null, input: ClientCicoInput): Promise<ClientCicoResponse> {
  return request(`/clients/${encodeURIComponent(id)}/cico${rowId ? `/${encodeURIComponent(rowId)}` : ''}`, {
    method: rowId ? 'PATCH' : 'POST',
    body: JSON.stringify(input),
  });
}

export function deleteClientCico(id: string, rowId: string): Promise<ClientCicoResponse> {
  return request(`/clients/${encodeURIComponent(id)}/cico/${encodeURIComponent(rowId)}`, { method: 'DELETE' });
}

// ── 0071 · SharePoint folders ───────────────────────────────────────────────

export interface SharePointFolderResponse {
  folder: SharePointFolderRef | null;
  /** The Settings switch for this kind of record is on. */
  enabled: boolean;
  /** Site + credentials are set, so a folder can be made now. */
  ready: boolean;
}

export interface SharePointRunResult {
  folders_tried: number;
  folders_created: number;
  files_tried: number;
  files_copied: number;
  files_removed: number;
  skipped: 'off' | 'not_ready' | null;
}

export function getSharePointOverview(): Promise<SharePointOverview> {
  return request('/admin/sharepoint');
}

export function saveSharePointSettings(patch: Partial<SharePointSettings>): Promise<{ settings: SharePointSettings }> {
  return request('/admin/sharepoint', { method: 'PUT', body: JSON.stringify(patch) });
}

export function testSharePoint(): Promise<SharePointTestResult> {
  return request('/admin/sharepoint/test', { method: 'POST' });
}

export function runSharePoint(): Promise<SharePointRunResult> {
  return request('/admin/sharepoint/run', { method: 'POST' });
}

export function getWoSharePointFolder(id: string): Promise<SharePointFolderResponse> {
  return request(`/work-orders/${encodeURIComponent(id)}/sharepoint-folder`);
}

export function createWoSharePointFolder(id: string): Promise<{ folder: SharePointFolderRef }> {
  return request(`/work-orders/${encodeURIComponent(id)}/sharepoint-folder`, { method: 'POST' });
}

export function getClientSharePointFolder(id: string): Promise<SharePointFolderResponse> {
  return request(`/clients/${encodeURIComponent(id)}/sharepoint-folder`);
}

export function createClientSharePointFolder(id: string): Promise<{ folder: SharePointFolderRef }> {
  return request(`/clients/${encodeURIComponent(id)}/sharepoint-folder`, { method: 'POST' });
}

export function listAssetRequests(params: { status?: string; asset?: string }): Promise<AssetRequestsResponse> {
  return request<AssetRequestsResponse>(`/asset-requests${vendorQuery(params)}`);
}

export function createAssetRequest(input: AssetRequestInput): Promise<{ request: AssetRequest }> {
  return request('/asset-requests', { method: 'POST', body: JSON.stringify(input) });
}

export function decideAssetRequest(id: string, decision: 'approve' | 'reject', note?: string | null): Promise<{ request: AssetRequest }> {
  return request(`/asset-requests/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify({ decision, note: note ?? null }) });
}

export function withdrawAssetRequest(id: string): Promise<{ request: AssetRequest }> {
  return request(`/asset-requests/${encodeURIComponent(id)}/withdraw`, { method: 'POST' });
}

export function getAdminPortfolio(): Promise<AdminPortfolioResponse> {
  return request<AdminPortfolioResponse>('/admin/portfolio');
}

export function addPortfolioListValue(list: PortfolioListName, name: string): Promise<AdminPortfolioResponse> {
  return request(`/admin/portfolio/lists/${list}`, { method: 'POST', body: JSON.stringify({ name }) });
}

export function updatePortfolioListValue(list: PortfolioListName, value: string, patch: { name?: string; is_active?: boolean }): Promise<AdminPortfolioResponse> {
  return request(`/admin/portfolio/lists/${list}`, { method: 'PATCH', body: JSON.stringify({ value, ...patch }) });
}

/** M29 (0084) · `restricted` is the switch: on with no sites = no sites at all. */
export function setSiteAccess(principalId: string, siteIds: string[], restricted: boolean): Promise<AdminPortfolioResponse> {
  return request(`/admin/portfolio/site-access/${encodeURIComponent(principalId)}`, {
    method: 'PUT',
    body: JSON.stringify({ site_ids: siteIds, restricted }),
  });
}

// ── 0063 — the create form's templates and sub-categories ────────────────────

import type { WoCreateTemplate, WoCreateTemplateInput, WoSubcategoryRow } from '@theone/shared';

export function getWoCreateTemplates(): Promise<{ templates: WoCreateTemplate[] }> {
  return request('/work-orders/new/templates');
}

export function saveWoCreateTemplate(input: WoCreateTemplateInput): Promise<{ templates: WoCreateTemplate[] }> {
  return request('/work-orders/new/templates', { method: 'POST', body: JSON.stringify(input) });
}

export function deleteWoCreateTemplate(id: string): Promise<{ templates: WoCreateTemplate[] }> {
  return request(`/work-orders/new/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** 2026-12-21 · the active sub-categories per trade (lower-case trade key), for the Sub Category dropdown. */
export function getSubcategoryMap(): Promise<{ subcategories: Record<string, string[]>; groups: { trade: string; names: string[] }[] }> {
  return request('/wo-subcategories');
}

export function getWoSubcategories(): Promise<{ items: WoSubcategoryRow[]; trades: string[] }> {
  return request('/admin/wo-subcategories');
}

export function addWoSubcategory(input: { trade: string; name: string }): Promise<{ items: WoSubcategoryRow[]; trades: string[] }> {
  return request('/admin/wo-subcategories', { method: 'POST', body: JSON.stringify(input) });
}

export function updateWoSubcategory(id: string, patch: { name?: string; is_active?: boolean }): Promise<{ items: WoSubcategoryRow[]; trades: string[] }> {
  return request(`/admin/wo-subcategories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

// ── 0064 — the work-order record, site events, the space viewer ──────────────

import type {
  SiteEvent,
  SiteEventInput,
  SpaceViewerResponse,
  WoCode,
  WoCompleteInput,
  WoFormLayout,
  WoFormLayoutInput,
  WoRecord,
} from '@theone/shared';

const recordPath = (woRef: string, suffix = '') => `/work-orders/${encodeURIComponent(woRef)}${suffix}`;
const post = <T>(path: string, body?: unknown, method = 'POST'): Promise<T> =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export function getWoRecord(woRef: string): Promise<WoRecord> {
  return request<WoRecord>(recordPath(woRef, '/record'));
}
export const setWoVendor = (woRef: string, vendorId: string | null) => post<WoRecord>(recordPath(woRef, '/vendor'), { vendor_id: vendorId }, 'PUT');
export const pauseWo = (woRef: string, reason: string) => post<WoRecord>(recordPath(woRef, '/pause'), { reason });
export const resumeWo = (woRef: string) => post<WoRecord>(recordPath(woRef, '/resume'));
export const setWoEta = (woRef: string, etaAt: string | null, note?: string | null) => post<WoRecord>(recordPath(woRef, '/eta'), { eta_at: etaAt, note: note ?? null }, 'PUT');
export const cancelWo = (woRef: string, reason: string) => post<WoRecord>(recordPath(woRef, '/cancel'), { reason });
export const reopenWo = (woRef: string, reason: string) => post<WoRecord>(recordPath(woRef, '/reopen'), { reason });
export const completeWoService = (woRef: string, input: WoCompleteInput) => post<WoRecord>(recordPath(woRef, '/complete-service'), input);
export const clearWoCompletion = (woRef: string) => post<WoRecord>(recordPath(woRef, '/complete-service'), undefined, 'DELETE');
export const addWoChecklist = (woRef: string, titles: string[]) => post<WoRecord>(recordPath(woRef, '/checklist'), { titles });
export const updateWoChecklist = (woRef: string, itemId: string, patch: { done?: boolean; title?: string; note?: string | null }) =>
  post<WoRecord>(recordPath(woRef, `/checklist/${encodeURIComponent(itemId)}`), patch, 'PATCH');
export const removeWoChecklist = (woRef: string, itemId: string) => post<WoRecord>(recordPath(woRef, `/checklist/${encodeURIComponent(itemId)}`), undefined, 'DELETE');
export const addWoTag = (woRef: string, tag: string, reason?: string | null) => post<WoRecord>(recordPath(woRef, '/tags'), { tag, reason: reason ?? null });
export const removeWoTag = (woRef: string, tagId: string) => post<WoRecord>(recordPath(woRef, `/tags/${encodeURIComponent(tagId)}`), undefined, 'DELETE');
export const requestNteIncrease = (woRef: string, requestedNte: number, estimatedCost: number, reason: string) =>
  post<WoRecord>(recordPath(woRef, '/nte-requests'), { requested_nte: requestedNte, estimated_cost: estimatedCost, reason });
/** M25 (UAT Wave D): the open manual NTE increase requests across work orders. */
export interface NteRequestRow {
  id: string;
  task_id: string;
  wo_number: string;
  ext_name: string | null;
  client: string | null;
  trade: string | null;
  current_nte: number | null;
  requested_nte: number;
  estimated_cost: number | null;
  reason: string;
  requested_by: { id: string; name: string } | null;
  created_at: string;
  can_decide: boolean;
}
export const listNteRequests = (assigned = false): Promise<{ items: NteRequestRow[] }> =>
  request(assigned ? '/nte-requests?assigned=1' : '/nte-requests');
export const decideNteIncrease = (woRef: string, requestId: string, decision: 'approve' | 'reject' | 'withdraw', note?: string | null) =>
  post<WoRecord>(recordPath(woRef, `/nte-requests/${encodeURIComponent(requestId)}`), { decision, note: note ?? null });
export const locateVisit = (woRef: string, visitId: string, at: { lat: number; lng: number } | null) =>
  post<WoRecord>(recordPath(woRef, `/visits/${encodeURIComponent(visitId)}/location`), at ?? { clear: true }, 'PUT');

export function getSiteEvents(siteId?: string): Promise<{ events: SiteEvent[] }> {
  return request(siteId ? `/sites/${encodeURIComponent(siteId)}/events` : '/site-events');
}
export const addSiteEvent = (siteId: string, input: SiteEventInput) => post<{ events: SiteEvent[] }>(`/sites/${encodeURIComponent(siteId)}/events`, input);
export const updateSiteEvent = (siteId: string, eventId: string, input: SiteEventInput) =>
  post<{ events: SiteEvent[] }>(`/sites/${encodeURIComponent(siteId)}/events/${encodeURIComponent(eventId)}`, input, 'PATCH');
export const removeSiteEvent = (siteId: string, eventId: string) =>
  post<{ events: SiteEvent[] }>(`/sites/${encodeURIComponent(siteId)}/events/${encodeURIComponent(eventId)}`, undefined, 'DELETE');
export function getSiteSpaces(siteId: string): Promise<SpaceViewerResponse> {
  return request<SpaceViewerResponse>(`/sites/${encodeURIComponent(siteId)}/spaces`);
}

export type WoCodesResponse = { fault: WoCode[]; action: WoCode[] };
export const getWoCodes = () => request<WoCodesResponse>('/admin/wo-codes');
export const addWoCode = (input: { kind: 'fault' | 'action'; code: string; label: string }) => post<WoCodesResponse>('/admin/wo-codes', input);
export const updateWoCode = (id: string, patch: { label?: string; is_active?: boolean }) => post<WoCodesResponse>(`/admin/wo-codes/${encodeURIComponent(id)}`, patch, 'PATCH');

export type WoFormLayoutsResponse = { layouts: WoFormLayout[]; form: WoCreateForm; clients: string[] };
export const getWoFormLayouts = () => request<WoFormLayoutsResponse>('/admin/wo-form-layouts');
export const saveWoFormLayout = (id: string | null, input: WoFormLayoutInput) =>
  post<WoFormLayoutsResponse>(id ? `/admin/wo-form-layouts/${encodeURIComponent(id)}` : '/admin/wo-form-layouts', input, id ? 'PATCH' : 'POST');
export const deleteWoFormLayout = (id: string) => post<WoFormLayoutsResponse>(`/admin/wo-form-layouts/${encodeURIComponent(id)}`, undefined, 'DELETE');

// ── 0065 · Maintenance modules ───────────────────────────────────────────────
import type {
  AssignmentBoard,
  JobPlanInput,
  JobPlansResponse,
  PermitAction,
  PermitsResponse,
  ServiceItemInput,
  ServicesResponse,
  TimeEntryInput,
  TimeTrackerResponse,
  WoMaintenance,
  WorkPermitInput,
} from '@theone/shared';

const qs = (params: Record<string, string | undefined | null>): string => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : '';
};
const enc = encodeURIComponent;

export const getServices = () => request<ServicesResponse>('/maintenance/services');
export const saveService = (id: string | null, input: ServiceItemInput) =>
  post<ServicesResponse>(id ? `/maintenance/services/${enc(id)}` : '/maintenance/services', input, id ? 'PATCH' : 'POST');
export const deleteService = (id: string) => post<ServicesResponse>(`/maintenance/services/${enc(id)}`, undefined, 'DELETE');

export const getJobPlans = () => request<JobPlansResponse>('/maintenance/job-plans');
export const saveJobPlan = (id: string | null, input: JobPlanInput) =>
  post<JobPlansResponse>(id ? `/maintenance/job-plans/${enc(id)}` : '/maintenance/job-plans', input, id ? 'PATCH' : 'POST');
export const deleteJobPlan = (id: string) => post<JobPlansResponse>(`/maintenance/job-plans/${enc(id)}`, undefined, 'DELETE');

export const getTimeTracker = (params: { from?: string; to?: string; tech?: string }) => request<TimeTrackerResponse>(`/maintenance/time${qs(params)}`);
export const getPermits = (params: { state?: string; search?: string }) => request<PermitsResponse>(`/maintenance/permits${qs(params)}`);
export const getAssignmentBoard = (params: { who?: string; search?: string; trade?: string }) => request<AssignmentBoard>(`/maintenance/assignment${qs(params)}`);
export const assignWorkOrders = (ids: string[], principalId: string | null) =>
  post<{ assigned: number; failed: { wo_number: string; reason: string }[] }>('/maintenance/assignment/assign', { ids, principal_id: principalId });

export const getWoMaintenance = (woRef: string) => request<WoMaintenance>(recordPath(woRef, '/maintenance'));
export const applyJobPlan = (woRef: string, planId: string) => post<WoMaintenance>(recordPath(woRef, '/job-plans'), { plan_id: planId });
export const addWoService = (woRef: string, input: { service_id?: string | null; name?: string; unit?: string; qty?: number; unit_price?: number | null; unit_cost?: number | null; note?: string | null }) =>
  post<WoMaintenance>(recordPath(woRef, '/services'), input);
export const updateWoService = (woRef: string, lineId: string, input: { qty?: number; unit_price?: number | null; unit_cost?: number | null; note?: string | null }) =>
  post<WoMaintenance>(recordPath(woRef, `/services/${enc(lineId)}`), input, 'PATCH');
export const removeWoService = (woRef: string, lineId: string) => post<WoMaintenance>(recordPath(woRef, `/services/${enc(lineId)}`), undefined, 'DELETE');
export const addTimeEntry = (woRef: string, input: TimeEntryInput) => post<WoMaintenance>(recordPath(woRef, '/time'), input);
export const updateTimeEntry = (woRef: string, entryId: string, input: TimeEntryInput & { stop?: boolean }) =>
  post<WoMaintenance>(recordPath(woRef, `/time/${enc(entryId)}`), input, 'PATCH');
export const deleteTimeEntry = (woRef: string, entryId: string) => post<WoMaintenance>(recordPath(woRef, `/time/${enc(entryId)}`), undefined, 'DELETE');
export const createPermit = (woRef: string, input: WorkPermitInput) => post<WoMaintenance>(recordPath(woRef, '/permits'), input);
export const updatePermit = (woRef: string, permitId: string, input: WorkPermitInput) => post<WoMaintenance>(recordPath(woRef, `/permits/${enc(permitId)}`), input, 'PATCH');
export const deletePermit = (woRef: string, permitId: string) => post<WoMaintenance>(recordPath(woRef, `/permits/${enc(permitId)}`), undefined, 'DELETE');
export const actOnPermit = (woRef: string, permitId: string, action: PermitAction, note?: string | null) =>
  post<WoMaintenance>(recordPath(woRef, `/permits/${enc(permitId)}/act`), { action, note: note ?? null });

// ── 0066 · Vendors, the rest ─────────────────────────────────────────────────
import type {
  BillRules,
  DispatchSettings,
  OnboardingPayload,
  PortalPurpose,
  PortalView,
  SkillLevel,
  VendorCatalogues,
  VendorPerformanceResponse,
  VendorPortalAdmin,
  VendorQualifications,
  WoConsumablesResponse,
  WoDispatch,
} from '@theone/shared';

export const getVendorPerformance = (params: { from?: string; to?: string; vendor_id?: string }) => request<VendorPerformanceResponse>(`/vendors/performance${qs(params)}`);
export const getVendorQualifications = (vendorId: string) => request<VendorQualifications>(`/vendors/${enc(vendorId)}/qualifications`);
export const saveVendorSkill = (vendorId: string, id: string | null, input: { skill?: string; level?: SkillLevel; certified_until?: string | null; note?: string | null }) =>
  post<VendorQualifications>(`/vendors/${enc(vendorId)}/skills${id ? `/${enc(id)}` : ''}`, input, id ? 'PATCH' : 'POST');
export const removeVendorSkill = (vendorId: string, id: string) => post<VendorQualifications>(`/vendors/${enc(vendorId)}/skills/${enc(id)}`, undefined, 'DELETE');
export const saveVendorInduction = (vendorId: string, id: string | null, input: { title?: string; client?: string | null; completed_on?: string | null; expires_on?: string | null; note?: string | null }) =>
  post<VendorQualifications>(`/vendors/${enc(vendorId)}/inductions${id ? `/${enc(id)}` : ''}`, input, id ? 'PATCH' : 'POST');
export const removeVendorInduction = (vendorId: string, id: string) => post<VendorQualifications>(`/vendors/${enc(vendorId)}/inductions/${enc(id)}`, undefined, 'DELETE');

export const getVendorPortalAdmin = (vendorId: string) => request<VendorPortalAdmin>(`/vendors/${enc(vendorId)}/portal`);
export const createVendorPortalLink = (vendorId: string, purpose: PortalPurpose, days?: number | null) =>
  post<VendorPortalAdmin & { url: string }>(`/vendors/${enc(vendorId)}/portal/links`, { purpose, days: days ?? null, origin: window.location.origin });
export const revokeVendorPortalLink = (vendorId: string, linkId: string) => post<VendorPortalAdmin>(`/vendors/${enc(vendorId)}/portal/links/${enc(linkId)}`, undefined, 'DELETE');
export const decideVendorOnboarding = (vendorId: string, submissionId: string, decision: 'accept' | 'reject', note?: string | null) =>
  post<VendorPortalAdmin>(`/vendors/${enc(vendorId)}/portal/onboarding/${enc(submissionId)}`, { decision, note: note ?? null });

export const addVendorCreditNote = (billId: string, input: { amount: number; reason: string; vendor_ref?: string | null }) =>
  post<{ ok: true; credit_number: string; status: string }>(`/vendor-bills/${enc(billId)}/credit-notes`, input);
export const decideVendorCreditNote = (creditId: string, decision: 'approve' | 'void', note?: string | null) =>
  post<{ ok: true }>(`/vendor-credit-notes/${enc(creditId)}`, { decision, note: note ?? null });

export const getWoDispatch = (woRef: string) => request<WoDispatch>(recordPath(woRef, '/dispatch'));
export const startWoDispatch = (woRef: string) => post<WoDispatch>(recordPath(woRef, '/dispatch/start'));
export const stopWoDispatch = (woRef: string) => post<WoDispatch>(recordPath(woRef, '/dispatch/stop'));
export const answerWoDispatch = (woRef: string, offerId: string, answer: 'accept' | 'decline', note?: string | null) =>
  post<WoDispatch>(recordPath(woRef, `/dispatch/offers/${enc(offerId)}`), { answer, note: note ?? null });
export const getWoConsumables = (woRef: string) => request<WoConsumablesResponse>(recordPath(woRef, '/consumables'));
export const addWoConsumable = (woRef: string, input: { consumable_id?: string | null; name?: string; unit?: string; qty?: number; unit_cost?: number | null; vendor_id?: string | null; note?: string | null }) =>
  post<WoConsumablesResponse>(recordPath(woRef, '/consumables'), input);
export const removeWoConsumable = (woRef: string, lineId: string) => post<WoConsumablesResponse>(recordPath(woRef, `/consumables/${enc(lineId)}`), undefined, 'DELETE');

export const getVendorCatalogues = () => request<VendorCatalogues>('/admin/vendor-catalogues');
export const saveSkillDef = (id: string | null, input: { name?: string; trade?: string | null; is_active?: boolean }) =>
  post<VendorCatalogues>(`/admin/vendor-catalogues/skills${id ? `/${enc(id)}` : ''}`, input, id ? 'PATCH' : 'POST');
export const saveConsumableDef = (id: string | null, input: { name?: string; unit?: string; unit_cost?: number | null; is_active?: boolean }) =>
  post<VendorCatalogues>(`/admin/vendor-catalogues/consumables${id ? `/${enc(id)}` : ''}`, input, id ? 'PATCH' : 'POST');
export const saveBillRules = (input: Partial<BillRules>) => post<VendorCatalogues>('/admin/vendor-catalogues/bill-rules', input, 'PUT');
export const saveDispatchSettings = (input: Partial<DispatchSettings>) => post<VendorCatalogues>('/admin/vendor-catalogues/dispatch', input, 'PUT');

// The vendor's own link: no session, the token is the credential.
const portalBase = (token: string) => `/public/vendor-portal/${enc(token)}`;
export const getVendorPortal = (token: string) => request<PortalView>(portalBase(token));
export const submitVendorOnboarding = (token: string, payload: OnboardingPayload) => post<PortalView>(`${portalBase(token)}/onboarding`, payload);
export const answerPortalOffer = (token: string, offerId: string, answer: 'accept' | 'decline', note?: string | null) =>
  post<PortalView>(`${portalBase(token)}/offers/${enc(offerId)}`, { answer, note: note ?? null });
export const setPortalEta = (token: string, ref: string, etaAt: string) => post<PortalView>(`${portalBase(token)}/jobs/${enc(ref)}/eta`, { eta_at: etaAt });
export const addPortalNote = (token: string, ref: string, body: string) => post<PortalView>(`${portalBase(token)}/jobs/${enc(ref)}/notes`, { body });

// ── 0067 · Purchasing, tax rates, templates, budgets ─────────────────────────
import type {
  BudgetsResponse,
  DocTemplateInput,
  DocTemplateKind,
  FinanceSetup,
  PoAction,
  PrAction,
  PrintTemplate,
  PurchaseOrder,
  PurchaseOrderInput,
  PurchaseRequest,
  PurchaseRequestInput,
  PurchasingList,
  PurchasingMeta,
  Rfq,
  RfqAction,
  RfqInput,
  TaxRate,
  VendorQuoteInput,
  WoPurchasing,
} from '@theone/shared';

export const getPurchasingMeta = () => request<PurchasingMeta>('/purchasing/meta');
export const getTaxRates = () => request<{ tax_rates: TaxRate[] }>('/tax-rates');
export const getPrintTemplate = (kind: DocTemplateKind) => request<{ template: PrintTemplate | null }>(`/print-templates/${kind}`);

export const listPurchaseRequests = (params: { status?: string; search?: string; assigned?: '1' }) => request<PurchasingList<PurchaseRequest>>(`/purchasing/requests${qs(params)}`);
export const savePurchaseRequest = (id: string | null, input: PurchaseRequestInput) =>
  post<{ request: PurchaseRequest }>(id ? `/purchasing/requests/${enc(id)}` : '/purchasing/requests', input, id ? 'PATCH' : 'POST');
export const actOnPurchaseRequest = (id: string, action: PrAction, note?: string | null) => post<{ request: PurchaseRequest }>(`/purchasing/requests/${enc(id)}/act`, { action, note: note ?? null });

export const listRfqs = (params: { status?: string; search?: string }) => request<PurchasingList<Rfq>>(`/purchasing/rfqs${qs(params)}`);
export const saveRfq = (id: string | null, input: RfqInput) => post<{ rfq: Rfq }>(id ? `/purchasing/rfqs/${enc(id)}` : '/purchasing/rfqs', input, id ? 'PATCH' : 'POST');
export const actOnRfq = (id: string, action: RfqAction) => post<{ rfq: Rfq }>(`/purchasing/rfqs/${enc(id)}/act`, { action });
export const saveVendorQuote = (rfqId: string, input: VendorQuoteInput) => post<{ rfq: Rfq }>(`/purchasing/rfqs/${enc(rfqId)}/quotes`, input);
export const deleteVendorQuote = (rfqId: string, quoteId: string) => post<{ rfq: Rfq }>(`/purchasing/rfqs/${enc(rfqId)}/quotes/${enc(quoteId)}`, undefined, 'DELETE');
export const awardVendorQuote = (rfqId: string, quoteId: string) => post<{ rfq: Rfq; order: PurchaseOrder }>(`/purchasing/rfqs/${enc(rfqId)}/award`, { quote_id: quoteId });

export const listPurchaseOrders = (params: { status?: string; search?: string }) => request<PurchasingList<PurchaseOrder>>(`/purchasing/orders${qs(params)}`);
export const getPurchaseOrder = (id: string) => request<{ order: PurchaseOrder }>(`/purchasing/orders/${enc(id)}`);
export const savePurchaseOrder = (id: string | null, input: PurchaseOrderInput) =>
  post<{ order: PurchaseOrder }>(id ? `/purchasing/orders/${enc(id)}` : '/purchasing/orders', input, id ? 'PATCH' : 'POST');
export const actOnPurchaseOrder = (id: string, action: PoAction) => post<{ order: PurchaseOrder }>(`/purchasing/orders/${enc(id)}/act`, { action });
export const receivePurchaseOrder = (id: string, lines: { line_id: string; received_qty: number }[]) => post<{ order: PurchaseOrder }>(`/purchasing/orders/${enc(id)}/receive`, { lines });

export const getBudgets = (year?: number) => request<BudgetsResponse>(`/purchasing/budgets${year ? `?year=${year}` : ''}`);
export const saveCostCenter = (id: string | null, input: { code?: string; name?: string; client?: string | null; description?: string | null; is_active?: boolean }) =>
  post<BudgetsResponse>(id ? `/purchasing/cost-centers/${enc(id)}` : '/purchasing/cost-centers', input, id ? 'PATCH' : 'POST');
export const saveBudget = (costCenterId: string, year: number, amount: number | null) => post<BudgetsResponse>(`/purchasing/cost-centers/${enc(costCenterId)}/budget`, { year, amount }, 'PUT');
export const saveAfe = (id: string | null, input: { afe_number?: string; title?: string; cost_center_id?: string | null; amount?: number; status?: 'open' | 'closed'; valid_from?: string | null; valid_to?: string | null; note?: string | null }) =>
  post<BudgetsResponse>(id ? `/purchasing/afes/${enc(id)}` : '/purchasing/afes', input, id ? 'PATCH' : 'POST');

export const getWoPurchasing = (woRef: string) => request<WoPurchasing>(recordPath(woRef, '/purchasing'));
export const setWoFiling = (woRef: string, input: { cost_center_id?: string | null; afe_id?: string | null }) => post<WoPurchasing>(recordPath(woRef, '/filing'), input, 'PUT');

export const getFinanceSetup = () => request<FinanceSetup>('/admin/finance-setup');
/** 0083 (#21): the PO limit (admin/settings edit). */
export const savePoLimit = (po_limit: number) => post<{ po_limit: number }>('/purchasing/settings', { po_limit }, 'PUT');
export const saveTaxRate = (id: string | null, input: { name?: string; rate?: number; state?: string | null; is_default?: boolean; is_active?: boolean }) =>
  post<FinanceSetup>(id ? `/admin/finance-setup/tax-rates/${enc(id)}` : '/admin/finance-setup/tax-rates', input, id ? 'PATCH' : 'POST');
export const saveDocTemplate = (id: string | null, input: DocTemplateInput) =>
  post<FinanceSetup>(id ? `/admin/finance-setup/templates/${enc(id)}` : '/admin/finance-setup/templates', input, id ? 'PATCH' : 'POST');
export const deleteDocTemplate = (id: string) => post<FinanceSetup>(`/admin/finance-setup/templates/${enc(id)}`, undefined, 'DELETE');
export const searchPurchasingVendors = (q: string) => request<{ hits: { id: string; name: string; primary_trade: string | null; city: string | null; state: string | null }[] }>(`/purchasing/vendor-search${qs({ q })}`);

// ── 0068 · the assistant ─────────────────────────────────────────────────────
export const getAssistantStatus = () => request<AssistantStatus>('/assistant/status');
export const listAssistantConversations = () => request<{ items: AssistantConversationSummary[] }>('/assistant/conversations');
export const getAssistantConversation = (id: string) => request<AssistantConversation>(`/assistant/conversations/${enc(id)}`);
export const deleteAssistantConversation = (id: string) => post<void>(`/assistant/conversations/${enc(id)}`, undefined, 'DELETE');
export const askAssistant = (input: AssistantAskInput) => post<AssistantAskResponse>('/assistant/ask', input);
export const rateAssistantAnswer = (messageId: string, rating: 1 | -1 | 0, note?: string | null) =>
  post<{ message: AssistantMessage }>(`/assistant/messages/${enc(messageId)}/feedback`, { rating, note: note ?? null });
export const listAssistantNotes = () => request<{ items: AssistantNote[] }>('/assistant/notes');
export const saveAssistantNote = (id: string | null, input: AssistantNoteInput) =>
  post<{ note: AssistantNote }>(id ? `/assistant/notes/${enc(id)}` : '/assistant/notes', input, id ? 'PATCH' : 'POST');
export const deleteAssistantNote = (id: string) => post<void>(`/assistant/notes/${enc(id)}`, undefined, 'DELETE');
export const getAssistantFeedback = () => request<AssistantFeedbackResponse>('/assistant/feedback');
export const markAssistantReviewed = (messageId: string, reviewed: boolean) => post<void>(`/assistant/feedback/${enc(messageId)}/reviewed`, { reviewed });

// ── 0256 · the client dashboards (/green-thumb) ──────────────────────────────
export const getClientReport = (code: string) => request<ClientReportResponse>(`/client-reports/${enc(code)}`);
export const getClientReportWorkOrder = (code: string, wo: string) => request<ClientReportWoDetail>(`/client-reports/${enc(code)}/work-orders/${enc(wo)}`);

// ── 0261 · Komobi and the Innovation Inbox ─────────────────────────────────────
export const getHoloState = () => request<HoloState>('/holo');
export const listMyHolo = () => request<{ items: HoloMine[] }>('/holo/mine');
export const getMyHolo = (id: string) => request<HoloMineDetail>(`/holo/mine/${enc(id)}`);
export const sendHolo = (input: HoloSendInput) => post<HoloSendResult>('/holo/mine', input);
/** Komobi's answer as the start of a chat, to ask more about it. */
export const holoFollowUp = (id: string) => post<AssistantConversation>(`/holo/mine/${enc(id)}/chat`, {});
export const holoSolvedIt = (id: string) => post<HoloMineDetail>(`/holo/mine/${enc(id)}/solved`, {});
export const contactInnovationTeam = (id: string, note: string) => post<HoloMineDetail>(`/holo/mine/${enc(id)}/contact`, { note });
export const holoStillHappening = (id: string, note: string) => post<HoloMineDetail>(`/holo/mine/${enc(id)}/still`, { note });
export const holoPictureUrl = (id: string) => `/api/holo/tickets/${enc(id)}/picture`;
export const getHoloInbox = () => request<HoloInbox>('/holo/inbox');
export const getHoloTicket = (id: string) => request<HoloTicketDetail>(`/holo/inbox/${enc(id)}`);
export const replyHolo = (id: string, body: string, new_date: string | null) => post<HoloTicketDetail>(`/holo/inbox/${enc(id)}/reply`, { body, new_date });
export const patchHolo = (id: string, patch: HoloTicketPatch) => post<HoloTicketDetail>(`/holo/inbox/${enc(id)}`, patch, 'PATCH');
export const mergeHolo = (id: string, into: string) => post<HoloTicketDetail>(`/holo/inbox/${enc(id)}/merge`, { into });
export const HOLO_EXPORT_URL = '/api/holo/inbox/export.csv';
export const getHoloSettings = () => request<HoloSettings>('/holo/settings');
export const saveHoloSettings = (input: { teams_link?: string | null; teams?: HoloChoices; mine?: HoloChoices }) => post<HoloSettings>('/holo/settings', input, 'PUT');
export const testHoloTeams = () => post<{ ok: true }>('/holo/settings/test', {});
export const getHoloShownTo = () => request<HoloShownTo>('/holo/shown-to');
export const setHoloShownTo = (input: { everyone: boolean; trial: string[] }) => post<HoloShownTo>('/holo/shown-to', input, 'PUT');
export const listInnovationTeam = () => request<{ ids: string[] }>('/admin/innovation-team');
export const setInnovationTeam = (id: string, on: boolean) => post<{ ids: string[] }>(`/admin/innovation-team/${enc(id)}`, { on }, 'PUT');

// ── 0276 · Client Alerts ─────────────────────────────────────────────────────
export const getClientAlerts = () => request<ClientAlertsResponse>('/client-alerts');
export const countClientAlerts = () => request<{ open: number }>('/client-alerts/count');
export const getClientAlertDetail = (id: string) => request<ClientAlertDetail>(`/client-alerts/${enc(id)}`);
export const getClientAlertSummary = (id: string) => request<ClientAlertSummary>(`/client-alerts/${enc(id)}/summary`);
export const handleClientAlert = (id: string, input: { outcome: ClientAlertOutcome; spoke_to: string; note: string; check_again_on: string }) =>
  post<ClientAlertsResponse>(`/client-alerts/${enc(id)}/handle`, input);
export const reopenClientAlert = (id: string) => post<ClientAlertsResponse>(`/client-alerts/${enc(id)}/reopen`, {});
export const decideStoppedClient = (id: string, still_client: boolean) => post<ClientAlertsResponse>(`/client-alerts/${enc(id)}/still-client`, { still_client });
export const setClientAlertDays = (items: { client_id: string; days: number | null }[]) => post<ClientAlertsResponse>('/client-alerts/days', { items }, 'PUT');
export const addClientAlertDayOff = (day: string, name: string) => post<ClientAlertsResponse>('/client-alerts/days-off', { day, name });
export const removeClientAlertDayOff = (day: string) => request<ClientAlertsResponse>(`/client-alerts/days-off/${enc(day)}`, { method: 'DELETE' });
