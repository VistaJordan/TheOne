/* /approvals — the manager's inbox (0026), in sections.

   Everything that waits on somebody with authority, across every live work
   order, in one list with one row shape (rule 7.2.1):

     NTE increases     approval tasks of type nte_override — rule 1.5.2 raises
                       one when the cost passes the client NTE
     Manager reviews   approval tasks of type manager_review (any rule can raise
                       one); the section only shows once one exists
     Quotes            quotes sitting in "pending approval"
     Payments          technician payment requests sitting in "requested"
     Visit requests    check-in / check-out requests (status_change tasks
                       carrying a visit, 0157), on the Status change grant

   The section switcher narrows the list; "All" is the unified queue. Three
   lanes cut across the sections: For me (open, and mine to decide; for an
   Operations Admin, open on the work orders they are OP Admin of), Open
   (everything waiting) and Done. Open rows sort OLDEST first (rule 7.2.2),
   with the rows of an ESCALATED work order pinned above the rest (rule
   7.3.3 — this inbox is the manager's unified to-do list; lib/inboxOrder.ts);
   decided rows newest first. Every decision is taken one row at a time
   (rule 7.2.3: no bulk actions).

   The second half of rule 1.5.2 shows here too: while an NTE override is open
   on a work order, the quote and payment rows of that work order draw their
   Approve verb locked — the API refuses the move with a 409 regardless, this
   just says so before the click. A verb the viewer may not use stays VISIBLE
   and locked with the reason — the same rule the Payments tab follows.

   The same page renders twice (`mode`): as the inbox at /approvals, and as
   Incoming Work Orders at /incoming — the intake queue of rule 7.1.1, where
   new work orders wait for a manager to accept and assign them to a
   dispatcher, or reject them. Intake is one section of the same table, so
   the row shape, lanes, filters and dialogs are shared; the inbox simply
   never shows intake rows and the intake page shows nothing else. Since
   the drafts of section 14 joined it, /incoming is one page with two
   doors: this queue is its To accept tab and IntakePage its Drafts tab —
   IncomingTabs draws the strip for whoever holds both. Rule
   11.1.1 rides on the acceptance row: `intake_missing` lists the intake
   fields still empty, the Accept verb is locked with that list, and the
   line under the title says what to fill and where. */

import { Fragment, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useTabState } from '../hooks/useTabFilters';
import {
  ACCEPTANCE_REJECT_STATUS_NAME,
  ACCEPTANCE_SOURCE_LABEL,
  APPROVALS_PERM_KEY,
  APPROVAL_TASK_LABEL,
  OA_ROLE_CODE,
  PR_STATUS_LABELS,
  PURCHASING_PERM,
  STATUS_PERM_KEY,
  approvalSectionOf,
  ASSIGNED_APPROVAL_SECTIONS,
  approvalSectionPermKey,
  approvesWhenAssigned,
  checkEcotrakTransition,
  visitRequestLabel,
  describeEcotrakRefusal,
  describeIntakeGate,
  ecotrakTransitionRefused,
  inForMeLane,
  isDispatcherRole,
  mayApproveOverNtePayment,
  overNteApproverLabel,
  SMALL_NTE_PAYMENT_UNDER,
  mayDecideOverQuote,
  needsManagerForMethod,
  PAYMENT_METHOD_LABEL,
  type PaymentMethod,
  statusApprovalNeedsNote,
  CHECK_OUT_OUTCOME_SHORT,
  OBI_TIME_ZONE,
  easternDay,
  cicoMethodLabel,
  type ApprovalVisitNow,
  type VisitRequestDetail,
  type AcceptanceDetail,
  type ApprovalSectionKey,
  type PurchaseRequest,
  type SnoozeRequestDetail,
  INCOMING_COLUMNS,
  INTAKE_REQUIRED_FIELDS,
  nearDayWord,
  type IncomingColumnId,
  quoteStatusLabel,
  maySendQuote,
  QUOTE_INCREASE_NOTE_HINT,
  QUOTE_INCREASE_NOTE_LABEL,
  QUOTE_SEND_ONLY_OA_TEXT,
} from '@theone/shared';
import { CellCopy, CellEdit } from '../components/wo/list/CellEdit';
import { useWoCatalogue } from '../components/wo/fieldEdit';
import { FIELD as WO_FIELD } from '../lib/fields';
import type {
  ApprovalListItem,
  ApprovalTask,
  ApprovalTaskStatus,
  ApprovalTaskType,
  PaymentListItem,
  QuoteListItem,
  StatusChangeDetail,
} from '../api/client';
import { AssigneeSelect } from '../components/wo/AssigneeAvailability';
import { NteRequestsPanel } from '../components/approvals/NteRequestsPanel';
import { useAfterHours } from '../components/AfterHoursToggle';
import {
  ApiRequestError,
  acknowledgeApprovalTask,
  actOnPurchaseRequest,
  listPurchaseRequests,
  approveApprovalTask,
  approvePayment,
  approveQuote,
  listNteRequests,
  sendQuote,
  claimApprovalTask,
  getPrincipals,
  holdApprovalTask,
  holdPaymentRequest,
  listApprovals,
  listPayments,
  listQuotesForInbox,
  rejectApprovalTask,
  rejectPayment,
  rejectQuote,
  releaseApprovalTask,
  releasePaymentRequest,
  withdrawApprovalTask,
} from '../api/client';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon } from '../components/Icon';
import { TrashWoButton } from '../components/wo/TrashWoButton';
import { IncomingTabs } from '../components/IncomingTabs';
import { IncomingCell, incomingColumnClass } from '../components/IncomingCell';
import { UnassignedSection } from '../components/UnassignedSection';
import { AddWorkOrderButton } from '../components/wo/list/AddWorkOrderButton';
import { ImportFromClickUpButton } from '../components/wo/list/ImportFromClickUpButton';
import { EmergencyBadge } from '../components/EmergencyBadge';
import { EscalatedBadge } from '../components/EscalatedBadge';
import { compareInboxRows } from '../lib/inboxOrder';
import { ListPagination, PAGE_SIZES } from '../components/ListPagination';
import { ColumnsMenu, type ColumnChoice } from '../components/wo/list/ColumnsMenu';
import { PAYMENT_STATUS_LABEL, payeeLabel } from '../components/payments/PaymentsTable';
import { useAuth } from '../auth/AuthProvider';
import { usd } from '../lib/quoteTotals';
import { isCostOverNte, numericDate, shortDateTime } from '../lib/fields';
import { SearchSelect } from '../components/ui/SearchSelect';
import { useLinkNav } from '../lib/linkNav';

// ── Vocabulary ───────────────────────────────────────────────────────────────

/** 'requests' (0025): the viewer's OWN status-change requests — open, and
    decided until they acknowledge. The dispatcher's side of rule 2.4.3. */
type Lane = 'mine' | 'open' | 'done' | 'requests';

const LANE_LABEL: Record<Lane, string> = {
  mine: 'For me',
  open: 'Open',
  done: 'Done',
  requests: 'My requests',
};

/** The sections. 'all' is the unified queue; the rest are one kind each —
    and, since 0025, each is a permission path under `approvals`. */
/** 2026-12-03 (Elise): quotes are three sections, by how they are corrected
    (quotePath.ts). One permission, `approvals/quotes`, opens all three. */
type QuoteSection = 'quotes_unte' | 'quotes_ios' | 'quotes_off_site';
// 2026-12-22 (Elise) · Visit requests: the check-in / check-out requests
// (0157) are status_change tasks carrying `detail.visit`. They ride the
// Status change permission (approvals/status) and the same API; the page
// files them in their own section so a manager reads them as visits.
type Kind = Exclude<ApprovalSectionKey, 'quotes'> | QuoteSection | 'visits';
type Section = 'all' | Kind;

/** The permission section a page section answers to. */
const permSection = (s: Kind): Exclude<Kind, 'visits'> => (s === 'visits' ? 'status' : s);

/** A status change that is a check-in / check-out request. */
function visitOf(item: ApprovalListItem): VisitRequestDetail | null {
  if (item.type !== 'status_change') return null;
  const v = (item.detail as Partial<StatusChangeDetail>).visit;
  return v && typeof v === 'object' ? v : null;
}
const QUOTE_SECTIONS: QuoteSection[] = ['quotes_unte', 'quotes_ios', 'quotes_off_site'];

const SECTION_LABEL: Record<Section, string> = {
  all: 'All',
  intake: 'Pending acceptance',
  // M25 (UAT Wave D): this lane is the cost-over-NTE task (rule 1.5.2); the
  // manual asks have their own, NTE increase requests (NteRequestsPanel).
  nte: 'NTE override (cost over NTE)',
  money: 'Money holds',
  status: 'Status changes',
  visits: 'Visit requests',
  snooze: 'Snooze requests',
  rates: 'Rate changes',
  reviews: 'Manager reviews',
  quotes_unte: 'Quote check',
  quotes_ios: 'NTE increase',
  quotes_off_site: 'Waiting for correction',
  payments: 'Payments',
  purchases: 'Purchases',
};

/** The chip in the task cell — what kind of thing the row is. */
const KIND_CHIP: Record<Kind, string> = {
  intake: 'New work order',
  nte: 'NTE override',
  money: 'Money hold',
  status: 'Status change',
  visits: 'Visit',
  snooze: 'Snooze',
  rates: 'Rate change',
  reviews: 'Review',
  quotes_unte: 'Quote',
  quotes_ios: 'Increase on site',
  quotes_off_site: 'Quote',
  payments: 'Payment',
  purchases: 'Purchase',
};

/** A purchase request opens on the Purchasing page. */
const PURCHASE_REQUESTS_HREF = '/purchasing?tab=requests';

export const APPROVAL_STATUS_LABEL: Record<ApprovalTaskStatus, string> = {
  open: 'Open',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

export const TYPE_LABEL: Record<ApprovalTaskType, string> = APPROVAL_TASK_LABEL;

/** Rule 1.5.2's hold, as the locked verb explains it. */
const NTE_HOLD = 'On hold — the NTE override on this work order has to be decided first';

/** Where the work order came from, as the acceptance row and dialog say it. */
function acceptanceSource(item: ApprovalListItem): string {
  const d = item.detail as Partial<AcceptanceDetail>;
  return d.source && d.source in ACCEPTANCE_SOURCE_LABEL
    ? ACCEPTANCE_SOURCE_LABEL[d.source]
    : ACCEPTANCE_SOURCE_LABEL.manual;
}

// ── Columns ──────────────────────────────────────────────────────────────────
// WO # opens the row and Decision acts on it, so those two are always there,
// first and last. Everything between is chosen from the Columns menu, in the
// order chosen, and remembered per browser like the header fold.

type ColumnKey =
  | 'client' | 'ask' | 'method' | 'nte' | 'cost' | 'due' | 'owner' | 'requester' | 'raised' | 'status'
  // UAT #31 (Elise, 2026-11-16): the columns one approval type needs.
  | 'paid' | 'amount' | 'payee' | 'move' | 'reason' | 'over'
  // 2026-12-22 · Visit requests.
  | 'visit' | 'tech' | 'stamps' | 'cnote'
  // Incoming Work Orders' own columns (Elise, 2026-12-03).
  | IncomingColumnId;

const COLUMN_CHOICES: (ColumnChoice & { key: ColumnKey })[] = [
  { key: 'requester', label: 'Requested by' },
  { key: 'client', label: 'Client' },
  { key: 'ask', label: 'Waiting for' },
  { key: 'method', label: 'Payment method' },
  { key: 'nte', label: 'NTE' },
  { key: 'cost', label: 'Cost' },
  { key: 'due', label: 'WO Due Date' },
  { key: 'owner', label: 'For' },
  { key: 'raised', label: 'Requested on' },
  { key: 'status', label: 'Status' },
  { key: 'paid', label: 'Paid so far' },
  { key: 'amount', label: 'Amount' },
  { key: 'payee', label: 'Payee' },
  { key: 'move', label: 'Status change' },
  { key: 'reason', label: 'Reason' },
  { key: 'over', label: 'Over NTE by' },
  { key: 'visit', label: 'Visit request' },
  { key: 'tech', label: 'Technician' },
  { key: 'stamps', label: 'Time on site' },
  { key: 'cnote', label: 'Check-out note' },
];

/** Incoming Work Orders: Elise's columns, then what else a new work order's row can say. */
const INTAKE_COLUMN_CHOICES: (ColumnChoice & { key: ColumnKey })[] = [
  ...INCOMING_COLUMNS.map((c) => ({ key: c.id, label: c.label })),
  ...COLUMN_CHOICES.filter((c) => ['requester', 'ask', 'raised', 'status'].includes(c.key)),
];
const ALL_COLUMN_CHOICES = [...COLUMN_CHOICES, ...INTAKE_COLUMN_CHOICES];

/** UAT #31: each approval type has its own table and its own columns. The
    WO # and the Decision stay first and last; these are the defaults, and the
    Columns menu changes them per type (remembered per browser). */
const SECTION_DEFAULT_COLUMNS: Record<Kind, ColumnKey[]> = {
  intake: INCOMING_COLUMNS.map((c) => c.id),
  nte: ['requester', 'client', 'ask', 'reason', 'nte', 'cost', 'paid', 'over', 'owner', 'raised', 'status'],
  money: ['requester', 'client', 'ask', 'reason', 'nte', 'cost', 'paid', 'owner', 'raised', 'status'],
  status: ['requester', 'client', 'move', 'nte', 'paid', 'due', 'owner', 'raised', 'status'],
  visits: ['requester', 'client', 'visit', 'tech', 'stamps', 'move', 'cnote', 'status'],
  snooze: ['requester', 'client', 'ask', 'reason', 'due', 'raised', 'status'],
  rates: ['requester', 'client', 'ask', 'reason', 'raised', 'status'],
  reviews: ['requester', 'client', 'ask', 'owner', 'raised', 'status'],
  quotes_unte: ['requester', 'client', 'amount', 'nte', 'paid', 'cost', 'due', 'raised', 'status'],
  quotes_ios: ['requester', 'client', 'amount', 'nte', 'paid', 'cost', 'due', 'raised', 'status'],
  quotes_off_site: ['requester', 'client', 'amount', 'nte', 'paid', 'cost', 'due', 'raised', 'status'],
  payments: ['requester', 'client', 'payee', 'amount', 'method', 'reason', 'nte', 'paid', 'cost', 'raised', 'status'],
  purchases: ['requester', 'ask', 'amount', 'raised', 'status'],
};

/** The order the per-type tables stand in under All. */
const SECTION_ORDER: Kind[] = ['rates', 'payments', ...QUOTE_SECTIONS, 'visits', 'status', 'nte', 'money', 'snooze', 'reviews', 'purchases', 'intake'];

const sectionColumnsKey = (s: Kind) => `theone.approvals.columns.${s}`;

function loadSectionColumns(s: Kind): ColumnKey[] {
  try {
    const raw = localStorage.getItem(sectionColumnsKey(s));
    if (!raw) return SECTION_DEFAULT_COLUMNS[s];
    const known = new Set<string>(ALL_COLUMN_CHOICES.map((c) => c.key));
    const parsed = (JSON.parse(raw) as unknown[]).filter(
      (k): k is ColumnKey => typeof k === 'string' && known.has(k),
    );
    return parsed.length > 0 ? parsed : SECTION_DEFAULT_COLUMNS[s];
  } catch {
    return SECTION_DEFAULT_COLUMNS[s];
  }
}

function saveSectionColumns(s: Kind, cols: ColumnKey[]): void {
  try {
    localStorage.setItem(sectionColumnsKey(s), JSON.stringify(cols));
  } catch {
    /* storage disabled — the choice simply does not survive the reload */
  }
}

// 2026-11-16 (Elise, #28): who asked is the first thing read after the WO #.
const DEFAULT_COLUMNS: ColumnKey[] = ['requester', 'client', 'ask', 'method', 'nte', 'cost', 'due', 'owner', 'raised', 'status'];

const COLUMNS_KEY = 'theone.approvals.columns';
/** Columns added after people had saved a choice: each is put into a saved
    choice once (after the column named), and removing it afterwards sticks. */
const ADDED_COLUMNS: { key: ColumnKey; after: ColumnKey; seen: string }[] = [
  { key: 'method', after: 'ask', seen: 'theone.approvals.columns.method' },
  { key: 'requester', after: 'owner', seen: 'theone.approvals.columns.requester' },
];

const REQUESTER_FIRST_SEEN = 'theone.approvals.columns.requester-first';

function loadColumns(): ColumnKey[] {
  try {
    const raw = localStorage.getItem(COLUMNS_KEY);
    if (!raw) return DEFAULT_COLUMNS;
    const known = new Set<string>(COLUMN_CHOICES.map((c) => c.key));
    const parsed = (JSON.parse(raw) as unknown[]).filter(
      (k): k is ColumnKey => typeof k === 'string' && known.has(k),
    );
    if (parsed.length === 0) return DEFAULT_COLUMNS;
    let changed = false;
    for (const add of ADDED_COLUMNS) {
      if (localStorage.getItem(add.seen)) continue;
      localStorage.setItem(add.seen, '1');
      if (parsed.includes(add.key)) continue;
      const at = parsed.indexOf(add.after);
      parsed.splice(at < 0 ? parsed.length : at + 1, 0, add.key);
      changed = true;
    }
    // #28: Requested by moves to the front of a saved choice once (it was
    // added after For); moving it back afterwards sticks.
    if (!localStorage.getItem(REQUESTER_FIRST_SEEN)) {
      localStorage.setItem(REQUESTER_FIRST_SEEN, '1');
      const at = parsed.indexOf('requester');
      if (at > 0) {
        parsed.splice(at, 1);
        parsed.unshift('requester');
        changed = true;
      }
    }
    if (changed) saveColumns(parsed);
    return parsed;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

function saveColumns(cols: ColumnKey[]): void {
  try {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify(cols));
  } catch {
    /* storage disabled — the choice simply does not survive the reload */
  }
}

/** Header cell class per column: money right-aligned, dates narrow. */
const COLUMN_CLASS: Partial<Record<ColumnKey, string>> = {
  client: 'col-client',
  nte: 'num',
  cost: 'num',
  paid: 'num',
  amount: 'num',
  over: 'num',
  method: 'col-method',
  requester: 'col-requester',
  due: 'col-date',
  raised: 'col-date',
  status: 'col-status',
  visit: 'col-visit',
  tech: 'col-tech',
  stamps: 'col-stamps',
  cnote: 'apq-reason',
};

// ── One row shape for three kinds of thing ───────────────────────────────────

type RowData =
  | { kind: 'task'; item: ApprovalListItem }
  | { kind: 'quote'; item: QuoteListItem }
  | { kind: 'payment'; item: PaymentListItem }
  | { kind: 'purchase'; item: PurchaseRequest };

interface Row {
  key: string;
  section: Kind;
  task_id: string;
  wo_number: string;
  wo_title: string | null;
  client: string | null;
  billing_entity: string | null;
  trade: string | null;
  /** The work order's own numbers, as they stand now. */
  due: string | null;
  nte: number | null;
  cost: number | null;
  /** UAT #31: paid payment requests + paid vendor bills on the work order. */
  paid: number | null;
  /** Rule 2.5.1: the work order is flagged Emergency — red rail + badge. */
  emergency: boolean;
  /** Rules 7.3.x: the work order is flagged Escalated — amber, and pinned
      to the top of the waiting lanes. */
  escalated: boolean;
  /** When it started waiting — ISO, for the sort and the Raised column. */
  raised_at: string;
  /** Still waiting for a decision. */
  open: boolean;
  /** Open AND in my lane: claimed by me, or unclaimed and mine to decide. */
  mine: boolean;
  /** "For" column and filter value. */
  owner: string;
  /** Status chip + the line under it. */
  status: { label: string; chip: string; trail: string | null; note: string | null };
  /** Rule 1.5.2: an open NTE override on this work order holds the money moves. */
  held: boolean;
  /** 0025: the viewer asked for this — it shows in their My requests lane
      while open, and after a decision until they acknowledge it. */
  requester: boolean;
  /** Rule 11.1.1, acceptance rows: the intake fields still empty (labels).
      Non-empty locks Accept. Always [] on every other row. */
  missing: string[];
  data: RowData;
}

const TASK_CHIP: Record<ApprovalTaskStatus, string> = {
  open: 'chip-outline',
  approved: 'chip-accent',
  rejected: 'chip-danger',
  cancelled: '',
};

/** The numbers behind an NTE override, as a second line under the title. */
function nteNumbers(item: ApprovalListItem): string | null {
  if (item.type !== 'nte_override') return null;
  const d = item.detail as { cost?: number | null; nte?: number | null };
  if (typeof d.cost !== 'number' || typeof d.nte !== 'number') return null;
  return `Cost ${usd(d.cost)} · NTE ${usd(d.nte)}`;
}

/** Elise, 2026-10-28: the requester's reason on a money hold raised by a
    payment that goes past the NTE or the approved quote. */
function holdReason(item: ApprovalListItem): string | null {
  if (item.type !== 'nte_override' && item.type !== 'over_quote' && item.type !== 'rate_change') return null;
  const r = (item.detail as { reason?: unknown }).reason;
  return typeof r === 'string' && r.trim() !== '' ? r.trim() : null;
}

/** Who asked. A money hold's requester is worked out by the API, also when the
    NTE rule raised it (2026-12-16); any other task is its raiser's, and one a
    rule raised was asked for by nobody. */
function taskRequester(item: ApprovalListItem): string | null {
  return item.requested_by_name ?? (item.source ? null : (item.created_by?.display_name ?? null));
}

function taskRow(
  item: ApprovalListItem,
  myId: string | null,
  myRole: string | null,
  held: Set<string>,
  canDecide: boolean,
): Row {
  const open = item.status === 'open';
  // "For me" = open, mine to decide (0025: the section's approve grant), and
  // in my lane — claimed by me, or unclaimed and routed to anyone / my role.
  const mine =
    open &&
    canDecide &&
    (item.assigned_to
      ? item.assigned_to.id === myId
      : item.assigned_role === null || item.assigned_role === myRole || item.can_decide === true);
  const trail = open
    ? null
    : [
        item.decided_by ? `by ${item.decided_by.display_name}` : null,
        item.decided_at ? numericDate(item.decided_at) : null,
      ]
        .filter(Boolean)
        .join(' · ') || null;
  return {
    key: `task:${item.id}`,
    // A task is never a quote row.
    section: (visitOf(item) ? 'visits' : approvalSectionOf(item.type)) as Kind,
    task_id: item.task_id,
    wo_number: item.wo_number,
    wo_title: item.wo_title,
    client: item.client,
    billing_entity: item.billing_entity,
    trade: item.trade,
    due: item.wo_due,
    nte: item.wo_nte,
    cost: item.wo_cost,
    paid: item.wo_paid ?? null,
    emergency: item.wo_emergency,
    escalated: item.wo_escalated,
    raised_at: item.created_at,
    open,
    mine,
    owner: item.assigned_to
      ? item.assigned_to.display_name
      : (item.assigned_role_label ?? item.assigned_role ?? 'Any approver'),
    // 0123: a request on hold is still open (same lane, same place in the
    // oldest-first order); the Status column says so, who held it and why.
    status: item.hold
      ? {
          label: 'On hold',
          chip: 'chip-outline',
          trail:
            [item.hold.by ? `by ${item.hold.by.display_name}` : null, numericDate(item.hold.at)]
              .filter(Boolean)
              .join(' · ') || null,
          note: item.hold.note,
        }
      : {
          label: APPROVAL_STATUS_LABEL[item.status],
          chip: TASK_CHIP[item.status],
          trail,
          note: open ? null : item.decision_note,
        },
    // The NTE task IS the hold; it is never held by itself.
    held: item.type !== 'nte_override' && held.has(item.task_id),
    requester:
      item.created_by?.id === myId &&
      (open || ((item.status === 'approved' || item.status === 'rejected') && !item.acknowledged_at)),
    missing: item.intake_missing ?? [],
    data: { kind: 'task', item },
  };
}

function quoteRow(item: QuoteListItem, canDecide: boolean): Row {
  // Waiting to be corrected, or corrected and waiting to be sent to the client.
  // Elise, 2026-12-14 · a BFI job's quote sent before the job became BFI
  // waits for the manager's correction too.
  const open = item.status === 'pending_approval' || item.status === 'pending_correction' || item.ready_to_send
    || (item.bfi_job && item.status === 'sent');
  return {
    key: `quote:${item.id}`,
    section: `quotes_${item.correction_path}`,
    task_id: item.task_id,
    wo_number: item.wo_number,
    wo_title: item.title,
    client: item.client,
    billing_entity: null,
    trade: null,
    due: item.wo_due,
    nte: item.wo_nte,
    cost: item.wo_cost,
    paid: item.wo_paid ?? null,
    emergency: item.wo_emergency,
    escalated: item.wo_escalated,
    raised_at: item.updated_at ?? '',
    open,
    mine: open && canDecide,
    owner: 'Quote approvers',
    status: {
      label: quoteStatusLabel(item.status, item.correction_path, item.bfi_job),
      chip: open ? 'chip-outline' : 'chip-accent',
      trail: open ? null : numericDate(item.updated_at),
      note: null,
    },
    // 2026-11-16 (Elise): an NTE override holds payments, never the quote —
    // the quote going to the client is how the NTE gets raised.
    held: false,
    requester: false,
    missing: [],
    data: { kind: 'quote', item },
  };
}

const PAYMENT_CHIP: Record<PaymentListItem['status'], string> = {
  requested: 'chip-outline',
  approved: '',
  sent_to_yoda: '',
  paid: 'chip-accent',
  rejected: 'chip-danger',
};

function paymentRow(item: PaymentListItem, canDecide: boolean, held: Set<string>, myRole: string | null | undefined, mySuper: boolean): Row {
  // 2026-11-14 (Elise): under $500 a TL / ATL approves one above the NTE too.
  const nteApprover = mayApproveOverNtePayment(myRole, mySuper, Number(item.amount));
  const open = item.status === 'requested';
  const by =
    item.status === 'rejected'
      ? item.rejected_by
      : item.status === 'paid'
        ? item.paid_by
        : item.status === 'sent_to_yoda'
          ? item.sent_to_yoda_by
          : item.status === 'approved'
            ? item.approved_by
            : null;
  const when =
    item.status === 'rejected'
      ? item.rejected_at
      : item.status === 'paid'
        ? item.paid_at
        : item.status === 'sent_to_yoda'
          ? item.sent_to_yoda_at
          : item.status === 'approved'
            ? item.approved_at
            : null;
  return {
    key: `payment:${item.id}`,
    section: 'payments',
    task_id: item.task_id,
    wo_number: item.wo_number,
    wo_title: item.title,
    client: item.client,
    billing_entity: null,
    trade: null,
    due: item.wo_due,
    nte: item.wo_nte,
    cost: item.wo_cost,
    paid: item.wo_paid ?? null,
    emergency: item.wo_emergency,
    escalated: item.wo_escalated,
    raised_at: item.created_at,
    open,
    // 2026-11-03: a payment above the NTE is the Account Manager's.
    mine: open && canDecide && (!item.above_nte || nteApprover),
    owner: item.above_nte
      ? (Number(item.amount) < SMALL_NTE_PAYMENT_UNDER ? 'TL / ATL / AM' : 'Account Manager')
      : needsManagerForMethod(item.method)
        ? 'TL / ATL / AM'
        : 'Payment approvers',
    // 0159: a payment on hold still waits (same lane, same place in the
    // oldest-first order); the Status column says so, who held it and why.
    status: item.hold
      ? {
          label: 'On hold',
          chip: 'chip-outline',
          trail:
            [item.hold.by ? `by ${item.hold.by.display_name}` : null, numericDate(item.hold.at)]
              .filter(Boolean)
              .join(' · ') || null,
          note: item.hold.note,
        }
      : {
      label: PAYMENT_STATUS_LABEL[item.status],
      chip: PAYMENT_CHIP[item.status],
      trail: open
        ? null
        : [by ? `by ${by.display_name}` : null, when ? numericDate(when) : null]
            .filter(Boolean)
            .join(' · ') || null,
      note: item.status === 'rejected' ? item.rejection_note : null,
    },
    // Above the NTE the AM's Approve decides the NTE override itself.
    held: !item.above_nte && (item.nte_override_open || held.has(item.task_id)),
    requester: false,
    missing: [],
    data: { kind: 'payment', item },
  };
}

/** Elise, 2026-11-09: a submitted purchase request waits here like a payment.
    One with no work order shows its PR number in the WO # column. */
function purchaseRow(item: PurchaseRequest, canDecide: boolean): Row {
  const open = item.status === 'submitted';
  return {
    key: `purchase:${item.id}`,
    section: 'purchases',
    task_id: item.task?.id ?? '',
    wo_number: item.task?.wo_number ?? item.pr_number,
    wo_title: item.title,
    client: null,
    billing_entity: null,
    trade: null,
    due: null,
    nte: null,
    cost: null,
    paid: null,
    emergency: false,
    escalated: false,
    raised_at: item.submitted_at ?? item.created_at,
    open,
    mine: open && canDecide,
    owner: 'Purchase approvers',
    status: { label: PR_STATUS_LABELS[item.status], chip: 'chip-outline', trail: null, note: null },
    held: false,
    requester: false,
    missing: [],
    data: { kind: 'purchase', item },
  };
}

// ── Decisions ────────────────────────────────────────────────────────────────

/** 0025: acknowledge (Continue / Understood) and withdraw are the requester's
    verbs on their own status-change requests. */
type DecisionKind = 'approve' | 'reject' | 'claim' | 'acknowledge' | 'withdraw' | 'hold' | 'release';

interface Pending {
  kind: DecisionKind;
  row: Row;
}

/** The four filters, '' = any. Sections replaced the old Type filter. */
interface Filters {
  entity: string;
  client: string;
  trade: string;
  owner: string;
  /** Elise, 2026-12-18 · free text matched against the WO # (ours and the
      client's), the work order's title and the client. */
  wo: string;
}

const NO_FILTERS: Filters = { entity: '', client: '', trade: '', owner: '', wo: '' };

/** The client's own WO # on a row, when its payload carries one. */
function rowExtName(row: Row): string | null {
  const item = row.data.item as { wo_ext_name?: string | null };
  return item.wo_ext_name?.trim() || null;
}

/** Elise, 2026-12-18 · the Work order search box: case, spaces and dashes ignored. */
function rowMatchesWo(row: Row, text: string): boolean {
  const fold = (v: string | null | undefined) => (v ?? '').toLowerCase().replace(/[\s-]+/g, '');
  const needle = fold(text.trim());
  if (!needle) return true;
  return [row.wo_number, rowExtName(row), row.wo_title, row.client].some((v) => fold(v).includes(needle));
}

/** 'inbox' = /approvals (every section but intake); 'intake' = /incoming
    (Incoming Work Orders — the intake section alone, rule 7.1.1). */
export type ApprovalsMode = 'inbox' | 'intake';

export function ApprovalsPage({ mode = 'inbox' }: { mode?: ApprovalsMode } = {}) {
  // A link to one work order (?q=, ?view=) shows exactly that and leaves the
  // person's own filters alone; the plain page opens as it was left.
  const [sp] = useSearchParams();
  const linked = sp.has('q') || sp.has('view');
  return <ApprovalsInbox key={linked ? 'linked' : 'own'} mode={mode} linked={linked} />;
}

function ApprovalsInbox({ mode, linked }: { mode: ApprovalsMode; linked: boolean }) {
  const intake = mode === 'intake';
  const memo = intake ? 'incoming' : 'approvals';
  const queryClient = useQueryClient();
  const { can, actingAs } = useAuth();
  const mySuper = actingAs?.is_super_admin === true;
  const perms = actingAs?.perms ?? null;
  // 0025: every section is its own path under `approvals` — view shows it,
  // approve lets the viewer decide in it. Quotes and payments keep their own
  // approve gate; the section grant only says whether they show here.
  // 2026-12-29 · a kind they decide only on the work orders they are assigned
  // to shows too; the API marks those rows `can_decide`.
  const ownOnly = (s: ApprovalSectionKey) => s !== 'intake' && !mySuper && !!perms && approvesWhenAssigned(perms, s);
  const canSeeSection = (s: ApprovalSectionKey | 'visits') =>
    can(approvalSectionPermKey(s === 'visits' ? 'status' : s), 'view') || ownOnly(s === 'visits' ? 'status' : s);
  const canDecideTask = (type: ApprovalTaskType) => can(approvalSectionPermKey(approvalSectionOf(type)), 'approve');
  const canApproveAnyTask =
    canDecideTask('wo_acceptance') ||
    canDecideTask('nte_override') ||
    canDecideTask('over_quote') ||
    canDecideTask('status_change') ||
    canDecideTask('manager_review');
  const canSeeQuotes = can('quotes', 'view') && canSeeSection('quotes');
  const canApproveQuotes = can('quotes', 'approve');
  const canSeePayments = can('payments', 'view') && canSeeSection('payments');
  const canApprovePayments = can('payments', 'approve');
  // Only the people who decide purchase requests get the section.
  const canApprovePurchases = can(PURCHASING_PERM.requests, 'approve');
  const canSeePurchases = (canApprovePurchases || ownOnly('purchases')) && canSeeSection('purchases');
  const canDecideAnything =
    canApproveAnyTask || canApproveQuotes || canApprovePayments || canApprovePurchases || ASSIGNED_APPROVAL_SECTIONS.some(ownOnly);
  // A person in request mode (rule 2.4.1) lands on their own requests.
  const requestMode = can(STATUS_PERM_KEY, 'create') && !can(STATUS_PERM_KEY, 'edit');
  const myId = actingAs?.id ?? null;
  const myRole = actingAs?.role ?? null;
  const myName = actingAs?.name ?? null;

  const [section, setSection] = useTabState<Section>(`${memo}.section`, 'all', linked);
  // UAT #6: an NTE increase notice links here with ?view=nte-requests&wo=…
  const [searchParams] = useSearchParams();
  const [nteView, setNteView] = useState(() => searchParams.get('view') === 'nte-requests');
  const nteFocusWo = searchParams.get('wo');
  // The mixed list (All with nothing per type yet) keeps the saved choice it
  // always had; each type has its own since UAT #31, Incoming included.
  const [columns, setColumns] = useState<ColumnKey[]>(loadColumns);
  const [typeColumns, setTypeColumns] = useState<Partial<Record<Kind, ColumnKey[]>>>({});
  const columnsFor = (s: Kind): ColumnKey[] => typeColumns[s] ?? loadSectionColumns(s);
  const changeColumns = (next: string[]) => {
    const known = new Set<string>(ALL_COLUMN_CHOICES.map((c) => c.key));
    const cols = next.filter((k): k is ColumnKey => known.has(k));
    const s: Section = intake ? 'intake' : section;
    if (s !== 'all') {
      setTypeColumns((m) => ({ ...m, [s]: cols }));
      saveSectionColumns(s, cols);
      return;
    }
    setColumns(cols);
    saveColumns(cols);
  };
  // The top-bar search opens /approvals?q=<WO #> (Elise, 2026-12-18): the
  // Work order box is filled and every open row is shown, not only "For me".
  const searchedWo = searchParams.get('q') ?? '';
  const landingLane: Lane = requestMode && !ASSIGNED_APPROVAL_SECTIONS.some(ownOnly) ? 'requests' : searchedWo ? 'open' : canDecideAnything ? 'mine' : 'open';
  const [lane, setLane] = useTabState<Lane>(`${memo}.lane`, landingLane, linked);
  const [filters, setFilters] = useTabState<Filters>(`${memo}.filters`, () => ({ ...NO_FILTERS, wo: searchedWo }), linked);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Elise 2026-11-16: the inbox shows the work orders the viewer is on; the
  // person on call with After hours on (the header button, 2026-11-17) sees
  // every one — the API decides. Incoming is never narrowed — a new work order
  // has nobody on it yet (the API exempts acceptances).
  const afterHours = useAfterHours() && !intake;
  const approvalsQuery = useQuery({
    queryKey: ['approvals', afterHours ? 'all' : 'mine'],
    queryFn: listApprovals,
    retry: 0,
  });
  // The two other sources are read only when the viewer may see them; a section
  // the viewer cannot see simply is not offered.
  const quotesQuery = useQuery({
    queryKey: ['quotes', 'inbox', afterHours ? 'all' : 'mine'],
    queryFn: () => listQuotesForInbox(afterHours),
    retry: 0,
    enabled: canSeeQuotes && !intake,
  });
  const paymentsQuery = useQuery({
    queryKey: ['payments', 'inbox', afterHours ? 'all' : 'mine'],
    // The inbox wants every request still waiting on a decision, not a page.
    queryFn: () => listPayments({ status: 'requested', page_size: 500, ...(afterHours ? {} : { assigned: '1' as const }) }),
    retry: 0,
    enabled: canSeePayments && !intake,
  });
  const purchasesQuery = useQuery({
    queryKey: ['purchasing', 'inbox', afterHours ? 'all' : 'mine'],
    queryFn: () => listPurchaseRequests({ status: 'submitted', ...(afterHours ? {} : { assigned: '1' as const }) }),
    retry: 0,
    enabled: canSeePurchases && !intake,
  });

  const rows = useMemo<Row[]>(() => {
    const tasks = approvalsQuery.data?.items ?? [];
    const held = new Set(
      tasks.filter((t) => t.type === 'nte_override' && t.status === 'open').map((t) => t.task_id),
    );
    // Elise, 2026-10-28: over-the-quote holds are decided by ATL and above
    // only (never OP Admin) — the API refuses anyone else the same way.
    const out: Row[] = tasks.map((t) =>
      taskRow(
        t,
        myId,
        myRole,
        held,
        (canDecideTask(t.type) || t.can_decide === true) && (t.type !== 'over_quote' || mayDecideOverQuote(myRole, mySuper)),
      ),
    );
    for (const q of quotesQuery.data?.items ?? []) {
      // A draft is nobody's to approve yet; it enters the inbox on submit.
      if (q.status === 'draft') continue;
      out.push(quoteRow(q, canApproveQuotes || q.can_decide === true));
    }
    for (const p of paymentsQuery.data?.items ?? []) out.push(paymentRow(p, canApprovePayments || p.can_decide === true, held, myRole, mySuper === true));
    for (const p of purchasesQuery.data?.items ?? []) {
      if (canApprovePurchases || p.can_decide) out.push(purchaseRow(p, true));
    }
    // Intake is its own page (Incoming Work Orders): the inbox never shows
    // it, and the intake page shows nothing else.
    const shown = out.filter((r) => (r.section === 'intake') === intake);
    if (intake) return shown;
    // Elise, 2026-12-16 · an Operations Admin's For me lane is the work orders
    // they are OP Admin of, whoever decides there.
    const me = { role: myRole, name: myName, super_admin: mySuper };
    return shown.map((r) => ({
      ...r,
      mine: inForMeLane({ open: r.open, mine: r.mine, op_admin: r.data.kind === 'purchase' ? null : r.data.item.wo_op_admin }, me),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- canDecideTask closes over `can`
  }, [approvalsQuery.data, quotesQuery.data, paymentsQuery.data, purchasesQuery.data, myId, myRole, myName, mySuper, canApproveQuotes, canApprovePayments, canApprovePurchases, can, intake]);

  const inLane = (r: Row, l: Lane) =>
    l === 'requests' ? r.requester : l === 'mine' ? r.mine : l === 'open' ? r.open : !r.open;
  const inSection = (r: Row, s: Section) => s === 'all' || r.section === s;

  const laneRows = useMemo(() => rows.filter((r) => inLane(r, lane)), [rows, lane]);
  const sectionRows = useMemo(
    () => laneRows.filter((r) => inSection(r, section)),
    [laneRows, section],
  );

  const options = useMemo(() => {
    const pick = (f: (r: Row) => string | null) =>
      [...new Set(sectionRows.map(f).filter((v): v is string => !!v))].sort((a, b) =>
        a.localeCompare(b),
      );
    return {
      entity: pick((r) => r.billing_entity),
      client: pick((r) => r.client),
      trade: pick((r) => r.trade),
      owner: pick((r) => r.owner),
    };
  }, [sectionRows]);

  const filtered = useMemo(() => {
    const hit = sectionRows.filter(
      (r) =>
        (!filters.entity || r.billing_entity === filters.entity) &&
        (!filters.client || r.client === filters.client) &&
        (!filters.trade || r.trade === filters.trade) &&
        (!filters.owner || r.owner === filters.owner) &&
        rowMatchesWo(r, filters.wo),
    );
    // Rule 7.2.2: what waits sorts oldest first; what is done, newest first.
    // Rule 7.3.3: escalated work orders pin to the top of the waiting lanes.
    // 2026-12-03 · a rate change holds up a quote being written: under All it
    // leads, so it is never left on a later page.
    const late = (r: Row) => (section === 'all' && lane !== 'done' && r.section !== 'rates' ? 1 : 0);
    return hit.sort((a, b) => late(a) - late(b) || compareInboxRows(lane, a, b));
  }, [sectionRows, filters, lane, section]);

  const [pageSize, setPageSize] = useTabState(`${memo}.pageSize`, PAGE_SIZES[0], linked);
  const [offset, setOffset] = useTabState(`${memo}.offset`, 0, linked);
  const pageRows = filtered.slice(offset, offset + pageSize);

  const loaded = approvalsQuery.data !== undefined;
  const laneCount = (l: Lane): number | undefined =>
    loaded ? rows.filter((r) => inLane(r, l) && inSection(r, section)).length : undefined;
  const sectionCount = (s: Section): number | undefined =>
    loaded ? laneRows.filter((r) => inSection(r, s)).length : undefined;

  // Which sections to offer: the ones the viewer may see (reviews only once
  // one exists), plus any section their own requests fall in.
  const sections: Section[] = [
    'all',
    ...(canSeeSection('nte') ? (['nte'] as Section[]) : []),
    ...(canSeeSection('money') && rows.some((r) => r.section === 'money') ? (['money'] as Section[]) : []),
    ...(canSeeSection('status') || rows.some((r) => r.section === 'status' && r.requester)
      ? (['status'] as Section[])
      : []),
    ...(canSeeSection('visits') || rows.some((r) => r.section === 'visits' && r.requester)
      ? (['visits'] as Section[])
      : []),
    // Elise, 2026-10-22: Pulse snoozes asked for by people who may not snooze
    // directly; shown once one exists, or when the viewer raised one.
    ...((canSeeSection('snooze') && rows.some((r) => r.section === 'snooze')) ||
    rows.some((r) => r.section === 'snooze' && r.requester)
      ? (['snooze'] as Section[])
      : []),
    ...(canSeeSection('rates') || rows.some((r) => r.section === 'rates' && r.requester) ? (['rates'] as Section[]) : []),
    ...(canSeeSection('reviews') && rows.some((r) => r.section === 'reviews') ? (['reviews'] as Section[]) : []),
    ...(canSeeQuotes ? QUOTE_SECTIONS : []),
    ...(canSeePayments ? (['payments'] as Section[]) : []),
    ...(canSeePurchases ? (['purchases'] as Section[]) : []),
  ];
  // The lanes: My requests only for someone who has (or can raise) requests.
  const lanes: Lane[] = [
    ...(requestMode || rows.some((r) => r.requester) ? (['requests'] as Lane[]) : []),
    'mine',
    'open',
    'done',
  ];

  // A remembered type or lane this person is no longer offered falls back.
  const everythingLoaded = loaded && !quotesQuery.isLoading && !paymentsQuery.isLoading && !purchasesQuery.isLoading;
  const sectionGone = everythingLoaded && !sections.includes(section);
  const laneGone = everythingLoaded && !lanes.includes(lane);
  useEffect(() => {
    if (sectionGone) setSection('all');
    if (laneGone) setLane(landingLane);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionGone, laneGone]);

  const anyFilter = Object.values(filters).some(Boolean);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    void queryClient.invalidateQueries({ queryKey: ['approval-counts'] });
    // An approved status change moved the work order.
    void queryClient.invalidateQueries({ queryKey: ['work-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['quotes'] });
    void queryClient.invalidateQueries({ queryKey: ['payments'] });
    void queryClient.invalidateQueries({ queryKey: ['purchasing'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-purchasing'] });
    // The work order's cards and audit trail show the same rows.
    void queryClient.invalidateQueries({ queryKey: ['wo-approvals'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-quote'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-activity'] });
    void queryClient.invalidateQueries({ queryKey: ['wo-feed'] });
  };

  const decide = useMutation({
    mutationFn: async ({
      kind,
      row,
      text,
      assignee = null,
    }: Pending & { text: string | null; assignee?: string | null }) => {
      const d = row.data;
      if (d.kind === 'payment' && (kind === 'hold' || kind === 'release')) {
        return kind === 'hold' ? holdPaymentRequest(d.item.id, text) : releasePaymentRequest(d.item.id);
      }
      if (kind === 'claim' || kind === 'acknowledge' || kind === 'withdraw' || kind === 'hold' || kind === 'release') {
        if (d.kind !== 'task') throw new Error('Only tasks can be claimed, held, acknowledged or withdrawn');
        return kind === 'claim'
          ? claimApprovalTask(d.item.id)
          : kind === 'hold'
            ? holdApprovalTask(d.item.id, text)
            : kind === 'release'
              ? releaseApprovalTask(d.item.id)
              : kind === 'acknowledge'
                ? acknowledgeApprovalTask(d.item.id)
                : withdrawApprovalTask(d.item.id);
      }
      switch (d.kind) {
        case 'task':
          return kind === 'approve'
            ? approveApprovalTask(d.item.id, text, assignee)
            : rejectApprovalTask(d.item.id, text ?? '');
        case 'quote':
          return kind === 'approve'
            ? d.item.ready_to_send ? sendQuote(d.item.wo_number) : approveQuote(d.item.wo_number, null, text)
            : rejectQuote(d.item.wo_number, text ?? '');
        case 'payment':
          return kind === 'approve' ? approvePayment(d.item.id, text) : rejectPayment(d.item.id, text ?? '');
        case 'purchase':
          return actOnPurchaseRequest(d.item.id, kind === 'approve' ? 'approve' : 'reject', text);
      }
    },
    onSuccess: (res) => {
      setPending(null);
      // A quote decision Teams did not take: saved, and said so.
      setError(res && 'quote' in res ? (res.quote.teams_note ?? null) : null);
      invalidate();
    },
    onError: (err) => {
      setPending(null);
      setError(err instanceof ApiRequestError ? err.message : 'The decision could not be saved.');
      // A 409 means the numbers moved under us — reload so the hold shows.
      if (err instanceof ApiRequestError && err.status === 409) invalidate();
    },
  });

  // A second search from the top bar while this page is already open.
  useEffect(() => {
    if (!searchedWo) return;
    setNteView(false);
    setSection('all');
    setLane(landingLane);
    setFilters({ ...NO_FILTERS, wo: searchedWo });
    setOffset(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchedWo]);

  const notServed =
    approvalsQuery.error instanceof ApiRequestError && approvalsQuery.error.status === 404;

  const switchLane = (l: Lane) => {
    setNteView(false);
    setLane(l);
    setFilters(NO_FILTERS);
    setOffset(0);
  };

  const switchSection = (s: Section) => {
    setNteView(false);
    setSection(s);
    setFilters(NO_FILTERS);
    setOffset(0);
  };

  const setFilter = (k: keyof Filters, v: string) => {
    setFilters((f) => ({ ...f, [k]: v }));
    setOffset(0);
  };

  const busy = decide.isPending;
  // M25: the manual NTE increase requests (0064) are their own lane.
  // 2026-12-03: an increase is asked through the quote now, so the lane shows
  // only while one of the old requests is still open (or a notice links to it).
  const oldNteRequests = useQuery({
    queryKey: ['nte-requests', afterHours ? 'all' : 'mine'],
    queryFn: () => listNteRequests(!afterHours),
    retry: 0,
    enabled: !intake && canSeeSection('nte'),
  });
  const showNteRequests = !intake && canSeeSection('nte') && (nteView || (oldNteRequests.data?.items.length ?? 0) > 0);
  const loading = approvalsQuery.isLoading || quotesQuery.isLoading || paymentsQuery.isLoading;

  const emptyText = anyFilter
    ? 'Nothing matches these filters.'
    : intake
      ? lane === 'mine'
        ? 'No new work orders are waiting on you.'
        : lane === 'open'
          ? 'No new work orders are waiting to be accepted — the queue is clear.'
          : 'No work order has been accepted or rejected yet.'
    : lane === 'requests'
      ? 'No requests of yours are waiting or undecided — you are up to date.'
    : lane === 'mine'
      ? myRole === OA_ROLE_CODE && !mySuper
        ? 'Nothing is waiting on the work orders you are OP Admin of.'
        : 'Nothing is waiting on you.'
      : lane === 'open'
        ? section === 'all'
          ? 'Nothing is waiting for a decision.'
          : `No ${SECTION_LABEL[section].toLowerCase()} are waiting for a decision.`
        : 'Nothing has been decided yet.';

  // UAT #31: one table per approval type, each with its own columns. Under
  // All the page's rows are split by type (in SECTION_ORDER); one type picked
  // or the intake page is one table. Nothing to show = one table that says so.
  const tableGroups: { key: string; title: string | null; count: number; columns: ColumnKey[]; rows: Row[] }[] = (() => {
    if (intake) return [{ key: 'intake', title: null, count: pageRows.length, columns: columnsFor('intake'), rows: pageRows }];
    if (section !== 'all') {
      return [{ key: section, title: null, count: pageRows.length, columns: columnsFor(section), rows: pageRows }];
    }
    if (loading || filtered.length === 0) {
      return [{ key: 'all', title: null, count: 0, columns, rows: [] }];
    }
    return SECTION_ORDER.map((s) => {
      const rs = pageRows.filter((r) => r.section === s);
      return { key: s, title: SECTION_LABEL[s], count: filtered.filter((r) => r.section === s).length, columns: columnsFor(s), rows: rs };
    }).filter((g) => g.rows.length > 0);
  })();

  return (
    <AppShell active={intake ? 'Incoming Work Orders' : 'Approvals'}>
      {/* The summary, the sections, the lanes and the filters stay at the top of
          the page while the list scrolls (Elise, 2026-12-07). Approvals only;
          Incoming pins through `.apq-page`, below. */}
      {/* 2026-12-15 (Elise) · The page fills the screen and only the list
          scrolls (`.apq-list`), so each type's title and column headers pin
          until the next type's arrive. */}
      <div className="apq-page">
      <div className={intake ? 'apq-top' : 'apq-top is-pinned'}>
      <div className={`page-head${intake ? ' intake-page-head' : ''}`}>
        {intake && <IncomingTabs tab="accept" />}
        <p className="page-sub">
          {loading
            ? 'Loading…'
            : intake
              ? `${filtered.length} new work order${filtered.length === 1 ? '' : 's'} · ${LANE_LABEL[lane].toLowerCase()} · accept and assign to a dispatcher, or reject`
              : `${filtered.length} item${filtered.length === 1 ? '' : 's'} · ${
                  section === 'all' ? 'all sections' : SECTION_LABEL[section].toLowerCase()
                } · ${LANE_LABEL[lane].toLowerCase()}`}
        </p>
        {/* "Add work order" lives on Incoming (both tabs) since 2026-10-22. */}
        {intake && (
          <div className="intake-head-actions">
            <AddWorkOrderButton />
            <ImportFromClickUpButton />
          </div>
        )}
      </div>

      <div className="payq-head">
        {!intake && (
        <div className="seg payq-lanes apq-sections" role="group" aria-label="Approval sections">
          {sections.map((s) => {
            const n = sectionCount(s);
            return (
              <button
                key={s}
                type="button"
                className={`seg-btn${section === s ? ' is-on' : ''}`}
                aria-pressed={section === s}
                onClick={() => switchSection(s)}
              >
                {SECTION_LABEL[s]}
                {n !== undefined && (
                  <span className={`payq-count${lane !== 'done' && n > 0 ? ' is-hot' : ''}`}>{n}</span>
                )}
              </button>
            );
          })}
          {showNteRequests && (
            <button
              type="button"
              className={`seg-btn${nteView ? ' is-on' : ''}`}
              aria-pressed={nteView}
              onClick={() => setNteView(true)}
            >
              NTE increase requests
            </button>
          )}
        </div>
        )}
        {!nteView && <div className="seg payq-lanes" role="group" aria-label="Approval lanes">
          {lanes.map((l) => {
            const n = laneCount(l);
            return (
              <button
                key={l}
                type="button"
                className={`seg-btn${lane === l ? ' is-on' : ''}`}
                aria-pressed={lane === l}
                onClick={() => switchLane(l)}
              >
                {LANE_LABEL[l]}
                {n !== undefined && (
                  <span className={`payq-count${l !== 'done' && n > 0 ? ' is-hot' : ''}`}>{n}</span>
                )}
              </button>
            );
          })}
        </div>}
      </div>

      {!nteView && !approvalsQuery.isError && (
        <div className="apq-filters" role="group" aria-label="Filter the list">
          <FilterSelect label="Entity" value={filters.entity} options={options.entity} onChange={(v) => setFilter('entity', v)} />
          <FilterSelect label="Client" value={filters.client} options={options.client} onChange={(v) => setFilter('client', v)} />
          <FilterSelect label="Trade" value={filters.trade} options={options.trade} onChange={(v) => setFilter('trade', v)} />
          <FilterSelect label="For" value={filters.owner} options={options.owner} onChange={(v) => setFilter('owner', v)} />
          <label className="apq-filter">
            <span>Work order</span>
            <input
              type="search"
              className="fld fld-sm"
              placeholder="WO #, client…"
              aria-label="Search a work order"
              autoComplete="off"
              value={filters.wo}
              onChange={(e) => setFilter('wo', e.target.value)}
            />
          </label>
          {anyFilter && (
            <button type="button" className="linkbtn" onClick={() => setFilters(NO_FILTERS)}>
              Clear filters
            </button>
          )}
          {(intake || section !== 'all') && (
            <div className="apq-columns">
              <ColumnsMenu
                fields={intake ? INTAKE_COLUMN_CHOICES : COLUMN_CHOICES}
                columns={columnsFor(intake ? 'intake' : (section as Kind))}
                defaults={SECTION_DEFAULT_COLUMNS[intake ? 'intake' : (section as Kind)]}
                onChange={changeColumns}
              />
            </div>
          )}
        </div>
      )}
      </div>

      {error && (
        <p className="payq-err" role="alert">
          <Icon name="alert-circle" size={14} />
          {error}
        </p>
      )}

      {nteView && (
        <div className="apq-list">
          <NteRequestsPanel afterHours={afterHours} focusWo={nteFocusWo} />
        </div>
      )}

      {!nteView && !intake && section === 'visits' && !loading && !approvalsQuery.isError && (
        <VisitSummary rows={filtered} lane={lane} />
      )}

      {!nteView && approvalsQuery.isError && (
        <div className="quotes-empty">
          <Icon name="inbox" size={22} />
          <b>{notServed ? (intake ? 'No new work orders to list yet' : 'No approval tasks to list yet') : intake ? 'Could not load the incoming queue' : 'Could not load approval tasks'}</b>
          <span>
            {notServed
              ? 'Tasks are raised by automations — Admin › Automations is where the rules live.'
              : 'Is the API running on :5174?'}
          </span>
        </div>
      )}

      {/* Incoming scrolls the queue, its pager and Unassigned as one list. */}
      <div className={intake ? 'apq-list' : 'apq-rest'}>
      {!nteView && !approvalsQuery.isError && (
      // Keyed by what it lists, so another tab or page starts at its top.
      <div className={intake ? undefined : 'apq-list'} key={`${section}:${lane}:${offset}`}>
      {tableGroups.map((g) => (
        <div className="table-wrap apq-type-table" key={g.key}>
          {g.title && (
            <h3 className="apq-type-title">
              <span className="apq-type-name">
                {g.title} <span className="payq-count">{g.count}</span>
              </span>
            </h3>
          )}
          <table className={intake ? 'ct in-table' : 'ct'}>
            <thead>
              <tr>
                <th className="col-wo">WO #</th>
                {g.columns.map((k) => (
                  <th key={k} className={COLUMN_CLASS[k] ?? incomingColumnClass(k)}>
                    {ALL_COLUMN_CHOICES.find((c) => c.key === k)?.label}
                  </th>
                ))}
                <th className="payq-actions">Decision</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr className="ct-empty"><td colSpan={g.columns.length + 2}>{intake ? 'Loading the incoming queue…' : 'Loading the inbox…'}</td></tr>
              )}
              {!loading && filtered.length === 0 && (
                <tr className="ct-empty"><td colSpan={g.columns.length + 2}>{emptyText}</td></tr>
              )}
              {g.rows.map((r) => (
                <InboxRow
                  key={r.key}
                  row={r}
                  columns={g.columns}
                  myId={myId}
                  mySuper={actingAs?.is_super_admin === true}
                  myRole={myRole}
                  canDecideTask={canDecideTask}
                  canApproveQuotes={canApproveQuotes}
                  canApprovePayments={canApprovePayments}
                  canApprovePurchases={canApprovePurchases}
                  busy={busy}
                  onDecide={(kind) => {
                    setError(null);
                    // Acknowledge and withdraw need no note: straight through.
                    // Approving a payment too (Elise, 2026-10-22: no confirm
                    // popup — the row already says the amount and the payee),
                    // and since 2026-10-27 approving any task: no note is
                    // asked, except a status change INTO Approved (how the
                    // client approved) and accepting a new work order (the
                    // dispatcher to assign). Rejecting always asks the reason.
                    if (
                      kind === 'acknowledge' ||
                      kind === 'withdraw' ||
                      kind === 'release' ||
                      // …unless it takes Cost past the NTE: the AM says why.
                      (kind === 'approve' && r.data.kind === 'payment' && !r.data.item.above_nte) ||
                      // A purchase request too: the row says the amount and the item.
                      (kind === 'approve' && r.data.kind === 'purchase') ||
                      (kind === 'approve' && r.data.kind === 'quote' && !r.data.item.ready_to_send && r.section !== 'quotes_ios') ||
                      (kind === 'approve' && r.data.kind === 'task' && !approveAsksNote(r) && !nteHoldForPayment(r) && r.data.item.type !== 'wo_acceptance')
                    ) {
                      decide.mutate({ kind, row: r, text: null });
                    } else setPending({ kind, row: r });
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      ))}
      </div>
      )}

      {!nteView && !approvalsQuery.isError && (
        <ListPagination
          total={loading ? undefined : filtered.length}
          offset={offset}
          limit={pageSize}
          noun="items"
          onOffsetChange={setOffset}
          onLimitChange={(n) => {
            setPageSize(n);
            setOffset(0);
          }}
        />
      )}

      {/* 2026-10-27 · Unassigned is part of this page, under the queue, not a tab. */}
      {intake && <UnassignedSection />}
      </div>
      </div>

      {pending?.kind === 'approve' &&
        pending.row.data.kind === 'task' &&
        pending.row.data.item.type === 'wo_acceptance' && (
          <AcceptDialog
            facts={facts(pending.row)}
            idKey={pending.row.key}
            woNumber={shownWo(pending.row)}
            client={pending.row.client}
            busy={busy}
            onConfirm={(assignee, text) =>
              decide.mutate({ ...pending, text: text.trim() || null, assignee })
            }
            onCancel={() => setPending(null)}
          />
        )}

      {pending?.kind === 'approve' && approveAsksNote(pending.row) && (
        <TextDialog
          title="Approve the move to Approved?"
          facts={facts(pending.row)}
          idKey={pending.row.key}
          label="How did the client approve?"
          hint={`Required — posted as an internal update on ${shownWo(pending.row)} with the decision.`}
          required
          multiline
          confirmLabel="Approve"
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text: text.trim() || null })}
          onCancel={() => setPending(null)}
        />
      )}

      {/* 2026-11-03 · an NTE hold raised for a payment is approved WITH that
          payment (the API runs the payment's approve), so the AM says why. */}
      {pending?.kind === 'approve' && nteHoldForPayment(pending.row) && (
        <TextDialog
          title="Approve this payment above the NTE?"
          facts={[
            ...facts(pending.row),
            ...(typeof (pending.row.data.item.detail as { reason?: unknown }).reason === 'string'
              ? [{ k: 'Requester’s reason', v: (pending.row.data.item.detail as { reason: string }).reason }]
              : []),
          ]}
          idKey={pending.row.key}
          label="Why are you approving it over the NTE?"
          hint={`Required — this approves the payment request and the NTE override on ${shownWo(pending.row)}, and is posted there as an internal update.`}
          required
          multiline
          confirmLabel="Approve"
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text: text.trim() || null })}
          onCancel={() => setPending(null)}
        />
      )}

      {pending?.kind === 'approve' && pending.row.data.kind === 'payment' && pending.row.data.item.above_nte && (
        <TextDialog
          title="Approve this payment above the NTE?"
          facts={[
            ...facts(pending.row),
            ...(pending.row.data.item.overage_reason
              ? [{ k: 'Requester’s reason', v: pending.row.data.item.overage_reason }]
              : []),
          ]}
          idKey={pending.row.key}
          label="Why are you approving it over the NTE?"
          required
          multiline
          confirmLabel="Approve"
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text: text.trim() || null })}
          onCancel={() => setPending(null)}
        />
      )}

      {/* 2026-12-27 · an NTE increase is marked as correct with an optional note. */}
      {pending?.kind === 'approve' && pending.row.data.kind === 'quote' && !pending.row.data.item.ready_to_send && (
        <TextDialog
          title="Mark this NTE increase as correct?"
          facts={facts(pending.row)}
          idKey={pending.row.key}
          label={QUOTE_INCREASE_NOTE_LABEL}
          hint={QUOTE_INCREASE_NOTE_HINT}
          multiline
          confirmLabel="Mark as correct"
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text: text.trim() || null })}
          onCancel={() => setPending(null)}
        />
      )}

      {pending?.kind === 'approve' && pending.row.data.kind === 'quote' && pending.row.data.item.ready_to_send && (
        <ConfirmDialog
          title="Send this quote to the client?"
          icon="check-circle"
          message={
            <>
              Quote for <b>{usd(pending.row.data.item.grand_total)}</b> on {shownWo(pending.row)}
              {pending.row.client ? ` · ${pending.row.client}` : ''}.
            </>
          }
          note="The client's approval later sets the work order's NTE to the approved amount."
          noteTone="info"
          confirmLabel="Send to client"
          busy={busy}
          busyLabel="Sending…"
          onConfirm={() => decide.mutate({ ...pending, text: null })}
          onCancel={() => setPending(null)}
        />
      )}

      {/* 0123 · Hold: the request stays open and keeps its place; the note is optional. */}
      {pending?.kind === 'hold' && (
        <TextDialog
          title={
            pending.row.data.kind === 'payment'
              ? 'Put this payment on hold'
              : pending.row.section === 'visits'
                ? 'Put this visit request on hold'
                : 'Put this status change on hold'
          }
          facts={facts(pending.row)}
          idKey={pending.row.key}
          label="Why is it on hold?"
          hint={
            pending.row.data.kind === 'payment'
              ? 'Optional. The payment stays waiting here, in its place in the list — it can still be approved or rejected later.'
              : 'Optional. The request stays open and in its place in the list — any manager can still approve or reject it.'
          }
          multiline
          confirmLabel="Put on hold"
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text: text.trim() || null })}
          onCancel={() => setPending(null)}
        />
      )}

      {pending?.kind === 'reject' && (
        <TextDialog
          title={
            pending.row.data.kind === 'quote'
              ? 'Return this quote to draft'
              : pending.row.data.kind === 'payment'
                ? 'Reject this payment'
                : pending.row.data.kind === 'purchase'
                ? 'Reject this purchase request'
                : pending.row.data.item.type === 'nte_override'
                  ? 'Reject this NTE increase'
                  : visitOf(pending.row.data.item)?.action === 'check_in'
                    ? 'Reject this check-in request'
                  : visitOf(pending.row.data.item)?.action === 'check_out'
                    ? 'Reject this check-out request'
                  : pending.row.data.item.type === 'status_change'
                    ? 'Reject this status change'
                    : pending.row.data.item.type === 'wo_acceptance'
                      ? 'Reject this work order'
                      : pending.row.data.item.type === 'snooze_request'
                        ? 'Reject this snooze request'
                      : pending.row.data.item.type === 'rate_change'
                        ? 'Reject this rate change'
                        : 'Reject this task'
          }
          facts={facts(pending.row)}
          idKey={pending.row.key}
          label="Why is it being rejected?"
          hint={
            pending.row.data.kind === 'task' && pending.row.data.item.type === 'wo_acceptance'
              ? `Moves ${shownWo(pending.row)} to ${ACCEPTANCE_REJECT_STATUS_NAME} and posts the reason as an internal update. Never shown to the client.`
              : pending.row.data.kind === 'purchase'
              ? 'Sent to whoever raised the request, with the decision.'
              : `Posted as an internal update on ${shownWo(pending.row)} — feedback for whoever is running the job, never for the client.`
          }
          required
          multiline
          confirmLabel="Reject with note"
          danger
          busy={busy}
          onConfirm={(text) => decide.mutate({ ...pending, text })}
          onCancel={() => setPending(null)}
        />
      )}
    </AppShell>
  );
}

/** 2026-10-27 (Elise): approving asks a note only for a status change into
    Approved (`statusApprovalNeedsNote`; the API refuses it without one). */
/** An open NTE hold raised for a payment request: approving it approves the
    payment too (the API's approveApprovalTask), so it asks the AM's reason. */
function nteHoldForPayment(row: Row): row is Row & { data: { kind: 'task'; item: ApprovalTask } } {
  if (row.data.kind !== 'task' || row.data.item.type !== 'nte_override' || !row.open) return false;
  return typeof (row.data.item.detail as { payment_request_id?: unknown }).payment_request_id === 'string';
}

function approveAsksNote(row: Row): boolean {
  if (row.data.kind !== 'task' || row.data.item.type !== 'status_change') return false;
  return statusApprovalNeedsNote((row.data.item.detail as Partial<StatusChangeDetail>).to_status_name);
}

/** The number a row is known by on screen: the client's own, which is the
    ClickUp task's name (Elise, 2026-12-01 for new work orders, every row since
    2026-12-03), ours when the client gave none. Links use `row.wo_number`. */
function shownWo(row: Row): string {
  const ext = row.data.kind === 'purchase' ? row.data.item.task?.ext_name : row.data.item.wo_ext_name;
  return ext?.trim() || row.wo_number;
}

/** The key/value block at the top of a decision dialog, per row kind. */
function facts(row: Row): { k: string; v: string }[] {
  const wo = `${shownWo(row)}${row.client ? ` · ${row.client}` : ''}`;
  switch (row.data.kind) {
    case 'task': {
      const numbers = nteNumbers(row.data.item);
      const move =
        row.data.item.type === 'status_change'
          ? (row.data.item.detail as Partial<StatusChangeDetail>)
          : null;
      const visit = visitOf(row.data.item);
      if (visit) {
        const now = row.data.item.visit_now ?? null;
        const st = visitStamps(visit, now);
        const stays = move?.to_status_id === move?.from_status_id;
        return [
          { k: 'Request', v: visitRequestLabel(visit) },
          ...(now?.tech_name ? [{ k: 'Technician', v: [now.tech_name, now.tech_phone].filter(Boolean).join(' · ') }] : []),
          ...(st.inAt ? [{ k: st.inAsked ? 'Check-in asked' : 'Checked in', v: stampText(st.inAt) }] : []),
          ...(st.outAt ? [{ k: 'Check-out asked', v: stampText(st.outAt) }] : []),
          {
            k: 'Status',
            v: stays
              ? `Stays in ${move?.from_status_name ?? '?'}`
              : `${move?.from_status_name ?? '?'} → ${move?.to_status_name ?? '?'}`,
          },
          ...(visit.note ? [{ k: 'Check-out note', v: visit.note }] : []),
          ...(row.data.item.created_by ? [{ k: 'Requested by', v: row.data.item.created_by.display_name }] : []),
          { k: 'Work order', v: wo },
        ];
      }
      if (row.data.item.type === 'wo_acceptance') {
        return [
          { k: 'Work order', v: wo },
          ...(row.wo_title ? [{ k: 'Title', v: row.wo_title }] : []),
          ...(row.trade ? [{ k: 'Trade', v: row.trade }] : []),
          { k: 'From', v: acceptanceSource(row.data.item) },
        ];
      }
      return [
        move
          ? { k: 'Status', v: `${move.from_status_name ?? '?'} → ${move.to_status_name ?? '?'}` }
          : { k: 'Task', v: row.data.item.title },
        ...(move?.scheduled_date ? [{ k: 'Scheduled Date', v: shortDateTime(move.scheduled_date) ?? move.scheduled_date }] : []),
        ...(move && row.data.item.created_by
          ? [{ k: 'Requested by', v: row.data.item.created_by.display_name }]
          : []),
        ...(numbers ? [{ k: 'Numbers', v: numbers }] : []),
        ...(!move && taskRequester(row.data.item)
          ? [{ k: 'Requested by', v: taskRequester(row.data.item) as string }]
          : row.data.item.wo_dispatcher
            ? [{ k: 'Dispatcher', v: row.data.item.wo_dispatcher }]
            : []),
        ...(holdReason(row.data.item) ? [{ k: 'Reason', v: holdReason(row.data.item) as string }] : []),
        { k: 'Work order', v: wo },
      ];
    }
    case 'quote':
      return [
        { k: 'Quote', v: `${usd(row.data.item.grand_total)} · ${quoteStatusLabel(row.data.item.status, row.data.item.correction_path, row.data.item.bfi_job)}` },
        { k: 'Work order', v: wo },
      ];
    case 'payment':
      return [
        { k: 'Payment', v: `${usd(row.data.item.amount)} to ${payeeLabel(row.data.item)}` },
        { k: 'Purpose', v: row.data.item.purpose },
        { k: 'Work order', v: wo },
      ];
    case 'purchase':
      return [
        { k: 'Purchase', v: `${usd(row.data.item.estimate)} · ${row.data.item.title}` },
        { k: 'Request', v: row.data.item.pr_number },
        ...(row.data.item.task ? [{ k: 'Work order', v: shownWo(row) }] : []),
      ];
  }
}

// ── One filter ───────────────────────────────────────────────────────────────

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="apq-filter">
      <span>{label}</span>
      <SearchSelect
        className="fld fld-sm"
        value={value}
        aria-label={`Filter by ${label.toLowerCase()}`}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Any</option>
        {/* The picked value stays listed when no row on show has it. */}
        {(value && !options.includes(value) ? [value, ...options] : options).map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </SearchSelect>
    </label>
  );
}

// ── One row ──────────────────────────────────────────────────────────────────

interface RowProps {
  row: Row;
  columns: ColumnKey[];
  myId: string | null;
  /** 0083 (D2): a super admin may decide their own request (logged). */
  mySuper?: boolean;
  /** 2026-11-03: who approves a payment above the NTE (an Account Manager). */
  myRole?: string | null;
  /** 0025: per section — approvals/<section>:approve for the task's type. */
  canDecideTask: (type: ApprovalTaskType) => boolean;
  canApproveQuotes: boolean;
  canApprovePayments: boolean;
  canApprovePurchases: boolean;
  busy: boolean;
  onDecide: (kind: DecisionKind) => void;
}

/** The "Waiting for" cell: what the row asks, one strong line and one small. */
/** Rule 11.1.1: what still has to be typed before Accept unlocks — each one is
    filled right here — and the way to the work order. */
function MissingLine({ row }: { row: Row }) {
  const catalogue = useWoCatalogue();
  if (!row.open || row.missing.length === 0) return null;
  return (
    <small className="apq-missing">
      <Icon name="alert-circle" size={12} />
      {/* 2026-12-01: each one is filled right here (the work order's own editor). */}
      {'Fill before assigning: '}
      {row.missing.map((label, i) => {
        const key = INTAKE_REQUIRED_FIELDS.find((f) => f.label === label)?.key;
        return (
          <Fragment key={label}>
            {i > 0 && ', '}
            {key ? (
              <CellEdit
                woId={row.task_id}
                fieldKey={`fields.${key}`}
                field={catalogue.get(`fields.${key}`)}
                raw={null}
                context={{ client: row.client, comp: row.billing_entity }}
                trigger={label}
              />
            ) : (
              label
            )}
          </Fragment>
        );
      })}{' '}
      ·{' '}
      <Link to={`/work-orders/${encodeURIComponent(row.wo_number)}`}>open the work order</Link>
    </small>
  );
}

function Ask({ row }: { row: Row }) {
  const chip = <span className="chip chip-sm chip-outline apq-type">{KIND_CHIP[row.section]}</span>;
  const d = row.data;
  switch (d.kind) {
    case 'task': {
      // NTE increase: the NTE and Cost columns carry the numbers; the cell
      // says only how far over. Other task kinds keep their title.
      // 0083: a hold raised before the money moved carries the projected
      // cost in its detail — the work order's Cost has not moved yet.
      const nd = d.item.detail as { cost?: unknown; nte?: unknown; projected?: unknown };
      const over =
        d.item.type !== 'nte_override'
          ? null
          : nd.projected === true && typeof nd.cost === 'number' && typeof nd.nte === 'number'
            ? nd.cost - nd.nte
            : row.cost != null && row.nte != null
              ? row.cost - row.nte
              : null;
      // A status change reads From → To (0025); the decision note (the
      // rejection reason) rides in the Status column.
      const move = d.item.type === 'status_change' ? (d.item.detail as Partial<StatusChangeDetail>) : null;
      // Rule 2.6.4: an open request Ecotrak would refuse (rules 2.6.3 / 2.7)
      // is tagged before the manager decides; in block mode the API refuses
      // the approval with the same sentence.
      const ecotrakVerdict =
        move && row.open ? checkEcotrakTransition(d.item.wo_ecotrak_status, move.to_status_name ?? '') : null;
      const ecotrakNote = ecotrakVerdict && ecotrakTransitionRefused(ecotrakVerdict) ? describeEcotrakRefusal(ecotrakVerdict) : null;
      // A new work order (0036) says what it is and where it came from; the
      // work-order title is the thing a manager reads before accepting.
      if (d.item.type === 'wo_acceptance') {
        return (
          <div className="site payq-who">
            <strong>
              {chip}
              {row.wo_title ?? 'Accept and assign, or reject'}
            </strong>
            <small>
              From {acceptanceSource(d.item)}
              {row.trade ? ` · ${row.trade}` : ''}
              {row.open ? ' · accept and assign, or reject' : ''}
            </small>
            <MissingLine row={row} />
          </div>
        );
      }
      return (
        <div className="site payq-who">
          <strong>
            {chip}
            {over != null ? (
              <span className="apq-over">{usd(over)} over</span>
            ) : d.item.type === 'nte_override' ? (
              'Cost is over the client NTE'
            ) : move?.visit ? (
              <span className="apq-move">
                <b>{visitRequestLabel(move.visit)}</b>
              </span>
            ) : move ? (
              <span className="apq-move">
                <span>{move.from_status_name ?? '?'}</span>
                <span className="apq-arrow" aria-hidden="true">→</span>
                <b>{move.to_status_name ?? '?'}</b>
                {move.scheduled_date && <small>for {shortDateTime(move.scheduled_date)}</small>}
                {ecotrakNote && (
                  <span className="status-menu-ecotrak" title={ecotrakNote} aria-label={ecotrakNote}>
                    Ecotrak
                  </span>
                )}
              </span>
            ) : (
              d.item.title
            )}
          </strong>
          {d.item.type === 'snooze_request' && (
            <small>
              {typeof (d.item.detail as { hours?: unknown }).hours === 'number'
                ? `${(d.item.detail as { hours: number }).hours}h`
                : 'Snooze'}
              {row.open ? ' · the clock keeps running until this is approved' : ''}
            </small>
          )}
          {holdReason(d.item) && (
            <small>
              {taskRequester(d.item) ? `${taskRequester(d.item)}: ` : 'Reason: '}“{holdReason(d.item)}”
            </small>
          )}
          {d.item.type === 'over_quote' && row.open && <small>ATL and above decide this</small>}
          {d.item.type === 'rate_change' && (
            <small>
              {((d.item.detail as { lines?: Array<{ description?: string; current_rate?: number; requested_rate?: number }> }).lines ?? [])
                .map((l) => `${l.description || 'Line'} ${usd(l.current_rate ?? 0)} → ${usd(l.requested_rate ?? 0)}`)
                .join(' · ')}
              {row.open ? ' · approving writes these rates onto the quote' : ''}
            </small>
          )}
        </div>
      );
    }
    case 'quote': {
      const href = `/work-orders/${encodeURIComponent(d.item.wo_number)}/quote`;
      return (
        <div className="site payq-who">
          <strong>
            {chip}
            {`Quote ${usd(d.item.grand_total)}`}
          </strong>
          <small>
            <Link to={href}>Open the quote</Link>
            {row.held && ` · ${NTE_HOLD}`}
          </small>
        </div>
      );
    }
    case 'payment': {
      return (
        <div className="site payq-who">
          <strong>
            {chip}
            {usd(d.item.amount)} to {payeeLabel(d.item)}
          </strong>
          <small>
            {[d.item.purpose, row.held ? NTE_HOLD : null].filter(Boolean).join(' · ')}
          </small>
        </div>
      );
    }
    case 'purchase':
      return (
        <div className="site payq-who">
          <strong>
            {chip}
            {usd(d.item.estimate)} · {d.item.title}
          </strong>
          <small>
            <Link to={PURCHASE_REQUESTS_HREF}>{d.item.pr_number}</Link>
            {d.item.vendor && ` · ${d.item.vendor.name}`}
            {d.item.needed_by && ` · needed by ${numericDate(d.item.needed_by) ?? d.item.needed_by}`}
          </small>
        </div>
      );
  }
}

/** What a click on an Approvals row leaves to the control under it. */
const ROW_OWN_CLICK =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="menu"], [role="dialog"], [contenteditable="true"], .cedit-acts, .cedit-panel';

function InboxRow(props: RowProps) {
  const { row } = props;
  const { linkTo } = useLinkNav();
  const woHref =
    row.data.kind === 'purchase' && !row.data.item.task
      ? PURCHASE_REQUESTS_HREF
      : `/work-orders/${encodeURIComponent(row.wo_number)}`;
  const when = numericDate(row.raised_at) ?? '—';
  // Who asked for it. A manager review a rule raised says nothing here: the
  // kind chip already says what it is.
  const raisedBy =
    row.data.kind === 'task'
      ? taskRequester(row.data.item)
      : row.data.kind === 'payment'
        ? (row.data.item.requested_by?.display_name ?? null)
        : row.data.kind === 'purchase'
          ? (row.data.item.requested_by?.name ?? null)
          : row.data.kind === 'quote'
            ? (row.data.item.submitted_by_name ?? null)
            : null;
  const overNte = isCostOverNte(row.cost, row.nte);
  const lane =
    row.data.kind === 'task' && row.data.item.assigned_to && row.data.item.assigned_role_label
      ? `${row.data.item.assigned_role_label} lane`
      : null;

  /** One cell per chosen column, in the chosen order. */
  // 2026-12-01 · Incoming: a new work order's values are corrected in the row.
  const catalogue = useWoCatalogue();
  const intakeOpen = row.open && row.data.kind === 'task' && row.data.item.type === 'wo_acceptance';
  const edit = (fieldKey: string, raw: unknown, shown: ReactNode) =>
    intakeOpen ? (
      <CellEdit
        woId={row.task_id}
        fieldKey={fieldKey}
        field={catalogue.get(fieldKey)}
        raw={raw}
        context={{ client: row.client, comp: row.billing_entity }}
      >
        {shown}
      </CellEdit>
    ) : (
      shown
    );
  const cell = (k: ColumnKey) => {
    const incoming = INCOMING_COLUMNS.find((c) => c.id === k);
    if (incoming) {
      return (
        <IncomingCell
          key={k}
          column={incoming}
          woId={row.task_id}
          values={(row.data.kind === 'task' && row.data.item.intake_values) || {}}
          catalogue={catalogue}
          editable={intakeOpen}
          foot={k === 'in_description' && !props.columns.includes('ask') ? <MissingLine row={row} /> : undefined}
        />
      );
    }
    switch (k) {
      case 'client':
        return (
          <td key={k} className="col-client">
            {/* The work-order title is one click away on the WO number; here it
                only pushed the money off to the right. It stays as hover text. */}
            {edit('fields.Client', row.client, <strong title={row.wo_title ?? undefined}>{row.client ?? '—'}</strong>)}
          </td>
        );
      case 'ask':
        return (
          <td key={k}>
            <Ask row={row} />
          </td>
        );
      case 'nte':
        return <td key={k} className="num">{edit(`fields.${WO_FIELD.nte}`, row.nte, <span>{row.nte == null ? '—' : usd(row.nte)}</span>)}</td>;
      case 'cost':
        return (
          <td
            key={k}
            className={`num${overNte ? ' is-over-nte' : ''}`}
            title={overNte ? 'Cost is above the client NTE' : undefined}
          >
            {row.cost == null ? '—' : usd(row.cost)}
          </td>
        );
      case 'due':
        return <td key={k} className="col-date">{edit('fields.Due Date', row.due, <span title={row.due?.slice(0, 10)}>{nearDayWord(row.due) ?? numericDate(row.due) ?? '—'}</span>)}</td>;
      case 'owner':
        return (
          <td key={k}>
            <span className="payq-status">
              <span>{row.owner}</span>
              {lane && <small>{lane}</small>}
            </span>
          </td>
        );
      case 'method': {
        // Elise, 2026-11-16: Zelle / Cash App is a TL / ATL / AM's call at any
        // amount — the column says the method, amber when it is one of those.
        if (row.data.kind !== 'payment' || !row.data.item.method) {
          return <td key={k} className="col-method">—</td>;
        }
        const m = row.data.item.method;
        const label = PAYMENT_METHOD_LABEL[m as PaymentMethod] ?? m;
        const manager = needsManagerForMethod(m);
        return (
          <td key={k} className="col-method">
            <span
              className={manager ? 'apq-method-manager' : undefined}
              title={manager ? `${label} payments are approved by a TL, ATL or AM` : undefined}
            >
              {label}
            </span>
          </td>
        );
      }
      case 'requester':
        return (
          <td key={k} className="col-requester">
            {raisedBy ? (
              <span className="apq-requester">{raisedBy}</span>
            ) : row.data.kind === 'task' && row.data.item.wo_dispatcher ? (
              // Nobody in OBI asked: the Cost came from ClickUp / Ecotrak.
              <span title="The Cost went over the NTE without a payment request in OBI, so this is the dispatcher on the work order">
                <span className="apq-requester">{row.data.item.wo_dispatcher}</span>
                <small className="apq-dispatcher">Dispatcher</small>
              </span>
            ) : (
              '—'
            )}
          </td>
        );
      case 'raised':
        return <td key={k} className="col-date">{when}</td>;
      case 'paid':
        return (
          <td key={k} className="num" title="Paid payment requests and paid vendor bills on this work order">
            {row.paid == null ? '—' : usd(row.paid)}
          </td>
        );
      case 'amount': {
        const d = row.data;
        const amount =
          d.kind === 'payment' ? d.item.amount
          : d.kind === 'quote' ? d.item.grand_total
          : d.kind === 'purchase' ? d.item.estimate
          : null;
        return <td key={k} className="num">{amount == null ? '—' : usd(Number(amount))}</td>;
      }
      case 'payee':
        return (
          <td key={k}>
            {row.data.kind === 'payment' ? (
              <span className="site payq-who">
                <strong>{payeeLabel(row.data.item)}</strong>
                {row.data.item.purpose && <small>{row.data.item.purpose}</small>}
              </span>
            ) : '—'}
          </td>
        );
      case 'move': {
        const d = row.data;
        if (d.kind !== 'task' || d.item.type !== 'status_change') return <td key={k}>—</td>;
        const mv = d.item.detail as Partial<StatusChangeDetail>;
        const verdict = row.open ? checkEcotrakTransition(d.item.wo_ecotrak_status, mv.to_status_name ?? '') : null;
        const note = verdict && ecotrakTransitionRefused(verdict) ? describeEcotrakRefusal(verdict) : null;
        // 2026-11-18 · a check-in / check-out request names its visit; one
        // that moves no status says the work order stays where it is.
        const stays = Boolean(mv.visit) && mv.to_status_id === mv.from_status_id;
        // 2026-12-22 · a visit request reads From over → To; the request
        // itself has its own column (Visit request).
        if (mv.visit) {
          return (
            <td key={k} className="col-vr-move">
              <span className="apq-vr-move">
                {stays ? (
                  <b>Stays in {mv.from_status_name ?? '?'}</b>
                ) : (
                  <>
                    <small>{mv.from_status_name ?? '?'}</small>
                    <b>
                      <span className="apq-arrow" aria-hidden="true">→ </span>
                      {mv.to_status_name ?? '?'}
                    </b>
                  </>
                )}
                {note && (
                  <span className="status-menu-ecotrak" title={note} aria-label={note}>Ecotrak</span>
                )}
              </span>
            </td>
          );
        }
        return (
          <td key={k}>
            <span className="apq-move">
              {stays ? (
                <span>Stays in {mv.from_status_name ?? '?'}</span>
              ) : (
                <>
                  <span>{mv.from_status_name ?? '?'}</span>
                  <span className="apq-arrow" aria-hidden="true">→</span>
                  <b>{mv.to_status_name ?? '?'}</b>
                </>
              )}
              {mv.scheduled_date && <small>for {shortDateTime(mv.scheduled_date)}</small>}
              {note && (
                <span className="status-menu-ecotrak" title={note} aria-label={note}>Ecotrak</span>
              )}
            </span>
          </td>
        );
      }
      case 'reason': {
        const d = row.data;
        const text =
          d.kind === 'task'
            ? (holdReason(d.item) ??
              (d.item.type === 'snooze_request' ? ((d.item.detail as Partial<SnoozeRequestDetail>).reason ?? null) : null))
            : d.kind === 'payment'
              ? (d.item.overage_reason ?? null)
              : null;
        return (
          <td key={k} className="apq-reason">
            {text ? <span title={text}>“{text}”</span> : '—'}
          </td>
        );
      }
      case 'over': {
        const over = row.cost != null && row.nte != null && row.cost > row.nte ? row.cost - row.nte : null;
        const d = row.data;
        const nd = d.kind === 'task' ? (d.item.detail as { cost?: unknown; nte?: unknown; projected?: unknown }) : null;
        const projected =
          nd && nd.projected === true && typeof nd.cost === 'number' && typeof nd.nte === 'number' ? nd.cost - nd.nte : null;
        const v = projected ?? over;
        return <td key={k} className={`num${v != null ? ' is-over-nte' : ''}`}>{v == null ? '—' : usd(v)}</td>;
      }
      case 'visit': {
        const v = row.data.kind === 'task' ? visitOf(row.data.item) : null;
        if (!v) return <td key={k} className="col-visit">—</td>;
        return (
          <td key={k} className="col-visit">
            <VisitBadge visit={v} />
            <small className="apq-vr-sub">
              Visit {v.visit_seq} · {v.visit_type}
              {row.open && <> · <span title={`Asked ${stampText(row.raised_at)}`}>waiting {ageText(row.raised_at)}</span></>}
            </small>
          </td>
        );
      }
      case 'tech': {
        const now = row.data.kind === 'task' ? (row.data.item.visit_now ?? null) : null;
        const method = now ? cicoMethodLabel(now.method, now.method_portal) : null;
        if (!now?.tech_name && !method) return <td key={k} className="col-tech">—</td>;
        return (
          <td key={k} className="col-tech">
            <span className="site payq-who">
              <strong>{now?.tech_name ?? 'No technician named'}</strong>
              <small>
                {now?.tech_phone && <a href={`tel:${now.tech_phone.replace(/[^\d+]/g, '')}`}>{now.tech_phone}</a>}
                {now?.tech_phone && method && ' · '}
                {method}
              </small>
            </span>
          </td>
        );
      }
      case 'stamps': {
        const v = row.data.kind === 'task' ? visitOf(row.data.item) : null;
        if (!v || row.data.kind !== 'task') return <td key={k} className="col-stamps">—</td>;
        return (
          <td key={k} className="col-stamps">
            <VisitStamps visit={v} now={row.data.item.visit_now ?? null} />
          </td>
        );
      }
      case 'cnote': {
        const v = row.data.kind === 'task' ? visitOf(row.data.item) : null;
        const text = v?.note?.trim() || null;
        return (
          <td key={k} className="apq-reason">
            {text ? <span title={text}>“{text}”</span> : '—'}
          </td>
        );
      }
      case 'status':
        return (
          <td key={k} className="col-status">
            <span className="payq-status">
              <span className={`chip chip-sm ${row.status.chip}`.trim()}>{row.status.label}</span>
              {row.status.trail && (
                <small title={row.status.note ?? row.status.trail}>{row.status.trail}</small>
              )}
              {row.status.note && (
                <small className="apq-note" title={row.status.note}>{row.status.note}</small>
              )}
            </span>
          </td>
        );
    }
  };

  // Elise, 2026-12-21: a click anywhere on the row opens the work order (the
  // client, the amount, the date…), not only on the WO # link. A click on a
  // button, a link, a field, the copy chip or a pencil's panel is that
  // control's own; a panel drawn in a portal (outside the row in the page)
  // and a click that ends a text selection open nothing.
  const rowLink = linkTo(woHref);
  const fromRow = (e: ReactMouseEvent<HTMLTableRowElement>): boolean => {
    const target = e.target as Element | null;
    if (!target || !e.currentTarget.contains(target)) return false;
    if (target.closest(ROW_OWN_CLICK)) return false;
    const sel = window.getSelection();
    return !(sel && !sel.isCollapsed && sel.toString().trim());
  };

  return (
    <tr
      onClick={(e) => fromRow(e) && rowLink.onClick(e)}
      onAuxClick={(e) => fromRow(e) && rowLink.onAuxClick(e)}
      onMouseDown={(e) => fromRow(e) && rowLink.onMouseDown(e)}
      className={
        [
          'is-clickable',
          row.held && row.open ? 'apq-held' : '',
          row.emergency ? 'is-emergency' : '',
          row.escalated ? 'is-escalated' : '',
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
    >
      <td className="col-wo">
        <CellCopy text={shownWo(row)} label="WO #">
          <Link className="wo-num wo-num-link" to={woHref}>
            {shownWo(row)}
          </Link>
        </CellCopy>
        {row.emergency && <EmergencyBadge compact />}
        {row.escalated && <EscalatedBadge compact />}
      </td>
      {props.columns.map(cell)}
      <td className="payq-actions">
        <Decisions {...props} />
      </td>
    </tr>
  );
}

/** The verbs a row offers at its status. A verb the viewer may not use is
    drawn locked with the reason — the rule is "visible, never hidden". */
function Decisions({ row, myId, mySuper, myRole, canDecideTask, canApproveQuotes, canApprovePayments, canApprovePurchases, busy, onDecide }: RowProps) {
  // 0083 (D2): maker ≠ checker — the person who raised a request does not
  // approve it (the API answers 403 SELF_APPROVAL); a super admin may.
  const own = (makerId: string | null | undefined) => !mySuper && !!makerId && makerId === myId;
  const OWN = 'You raised this — someone else has to approve it (maker ≠ checker)';
  const verb = (
    label: string,
    icon: 'check' | 'x' | 'user' | 'user-plus' | 'check-check' | 'refresh' | 'send' | 'clock',
    allowed: boolean,
    reason: string,
    onClick: () => void,
    tone: 'primary' | 'danger' | 'plain' = 'plain',
    id = label.toLowerCase(),
  ) =>
    allowed ? (
      <button
        type="button"
        className={`btn-sm${tone === 'danger' ? ' is-danger' : tone === 'plain' ? ' is-ghost' : ''}`}
        aria-disabled={busy ? true : undefined}
        onClick={() => !busy && onClick()}
      >
        <Icon name={icon} size={12} />
        {label}
      </button>
    ) : (
      <span className="tipwrap">
        <button
          type="button"
          className="btn-sm is-ghost btn-locked"
          tabIndex={0}
          aria-disabled="true"
          aria-describedby={`lock-${id}-${row.key}`}
        >
          <Icon name="lock" size={12} />
          {label}
        </button>
        <span className="tip" id={`lock-${id}-${row.key}`} role="tooltip">
          <Icon name="lock" size={12} />
          {reason}
        </span>
      </span>
    );

  const d = row.data;
  // 2026-12-29 · or this row, because they are assigned to the work order.
  if (d.kind !== 'task' && d.item.can_decide) canApproveQuotes = canApprovePayments = canApprovePurchases = true;

  // 0025: a decided request of the viewer's own waits for their acknowledgement
  // — "Continue" after an approval (the way is clear), "Understood" after a
  // rejection. Either clears it from My requests.
  if (!row.open) {
    if (d.kind === 'task' && row.requester && d.item.type === 'status_change') {
      // The Status column already says approved / rejected; the cell holds
      // only the verb, so the two never crowd each other.
      const approved = d.item.status === 'approved';
      return verb(
        approved ? 'Continue' : 'Understood',
        approved ? 'check-check' : 'check',
        true,
        '',
        () => onDecide('acknowledge'),
        'primary',
        'ack',
      );
    }
    return <span className="payq-done">{row.status.label}</span>;
  }

  switch (d.kind) {
    case 'task': {
      // 2026-11-19 · or an OP Admin's interim rights on this work order.
      const may = canDecideTask(d.item.type) || d.item.can_decide === true;
      const need = `Requires ${KIND_CHIP[permSection(row.section)].toLowerCase()} approval rights`;
      // Rule 7.1.3: a new work order is ACCEPTED (and assigned), not approved.
      const accept = d.item.type === 'wo_acceptance';
      // Rule 11.1.1: accepting is assigning, so it waits on the intake fields.
      // Locked with the list rather than hidden — the API refuses regardless.
      const gated = accept && row.missing.length > 0;
      return (
        <>
          {row.requester &&
            verb('Withdraw', 'refresh', true, '', () => onDecide('withdraw'), 'plain')}
          {verb('Reject', 'x', may, need, () => onDecide('reject'), 'danger')}
          {/* 0123: Hold sits between Reject and Approve on a status change
              request; on a held one it reads Release. */}
          {d.item.type === 'status_change' &&
            !row.requester &&
            (d.item.hold
              ? verb('Release', 'refresh', may, need, () => onDecide('release'), 'plain')
              : verb('Hold', 'clock', may, need, () => onDecide('hold'), 'plain'))}
          {verb(
            accept ? 'Accept' : 'Approve',
            accept ? 'user-plus' : 'check',
            may && !gated && !own(d.item.created_by?.id),
            !may ? need : gated ? describeIntakeGate(row.missing.map((label) => ({ label }))) : OWN,
            () => onDecide('approve'),
            'primary',
            'approve',
          )}
          {accept && <TrashWoButton incoming woId={row.task_id} woNumber={shownWo(row)} />}
        </>
      );
    }
    case 'quote':
      return (
        <>
          {verb('Send back', 'refresh', canApproveQuotes, 'Requires quote approval rights', () => onDecide('reject'), 'danger')}
          <Link className="btn-sm is-ghost" to={`/work-orders/${encodeURIComponent(d.item.wo_number)}/quote`}>
            <Icon name="pencil" size={12} />
            Open quote
          </Link>
          {/* 2026-12-03 (Elise): correcting it and sending it are two clicks. */}
          {verb(
            d.item.ready_to_send ? 'Send to client' : 'Mark as correct',
            d.item.ready_to_send ? 'send' : 'check',
            d.item.ready_to_send ? maySendQuote(myRole, mySuper) : canApproveQuotes,
            d.item.ready_to_send ? QUOTE_SEND_ONLY_OA_TEXT : 'Requires quote approval rights',
            () => onDecide('approve'),
            'primary',
          )}
        </>
      );
    case 'payment':
      if (d.item.above_nte) {
        // 2026-11-03 (Elise): above the NTE an Account Manager approves it
        // with a reason, whatever the amount band; the click asks the reason.
        const nteApprover = mayApproveOverNtePayment(myRole, mySuper === true, Number(d.item.amount));
        const nteWho = overNteApproverLabel(Number(d.item.amount));
        return (
          <>
            {verb(
              'Reject',
              'x',
              canApprovePayments && nteApprover,
              !canApprovePayments ? 'Requires payment approval rights' : `Above the client NTE — ${nteWho} declines it`,
              () => onDecide('reject'),
              'danger',
            )}
            {/* 0159: Hold / Release — whoever may decline it. */}
            {verb(
              d.item.hold ? 'Release' : 'Hold',
              d.item.hold ? 'refresh' : 'clock',
              canApprovePayments && nteApprover,
              !canApprovePayments ? 'Requires payment approval rights' : `Above the client NTE — ${nteWho} decides it`,
              () => onDecide(d.item.hold ? 'release' : 'hold'),
              'plain',
            )}
            {verb(
              'Approve',
              'check',
              // 2026-11-17: a manager may approve their own payment request.
              canApprovePayments && nteApprover && !d.item.approve_hold,
              !canApprovePayments
                ? 'Requires payment approval rights'
                : !nteApprover
                  ? `Above the client NTE — ${nteWho} approves it`
                  : (d.item.approve_hold ?? ''),
              () => onDecide('approve'),
              'primary',
            )}
          </>
        );
      }
      return (
        <>
          {verb(
            'Reject',
            'x',
            canApprovePayments && !(d.item.tier && !d.item.tier.allowed),
            !canApprovePayments
              ? 'Requires payment approval rights'
              : `${d.item.tier?.label}: needs a role allowed for this amount`,
            () => onDecide('reject'),
            'danger',
          )}
          {/* 0159: Hold / Release — whoever may decline it. */}
          {verb(
            d.item.hold ? 'Release' : 'Hold',
            d.item.hold ? 'refresh' : 'clock',
            canApprovePayments && !(d.item.tier && !d.item.tier.allowed),
            !canApprovePayments
              ? 'Requires payment approval rights'
              : `${d.item.tier?.label}: needs a role allowed for this amount`,
            () => onDecide(d.item.hold ? 'release' : 'hold'),
            'plain',
          )}
          {verb(
            'Approve',
            'check',
            canApprovePayments &&
              !(d.item.tier && !d.item.tier.allowed) &&
              !row.held &&
              !d.item.money_hold,
            !canApprovePayments
              ? 'Requires payment approval rights'
              : d.item.tier && !d.item.tier.allowed
                ? `${d.item.tier.label}: needs a role allowed for this amount`
                : row.held
                  ? NTE_HOLD
                  : (d.item.money_hold ?? NTE_HOLD),
            () => onDecide('approve'),
            'primary',
          )}
        </>
      );
    case 'purchase': {
      const bandLocked = Boolean(d.item.tier && !d.item.tier.allowed);
      const need = !canApprovePurchases
        ? 'Requires purchase request approval rights'
        : `${d.item.tier?.label}: needs a role allowed for this amount`;
      return (
        <>
          {verb('Reject', 'x', canApprovePurchases && !bandLocked, need, () => onDecide('reject'), 'danger')}
          {verb(
            'Approve',
            'check',
            canApprovePurchases && !bandLocked && !own(d.item.requested_by?.id),
            !canApprovePurchases || bandLocked ? need : OWN,
            () => onDecide('approve'),
            'primary',
          )}
        </>
      );
    }
  }
}

// ── Visit requests (2026-12-22) ──────────────────────────────────────────────
// A check-in / check-out request reads as a visit: what is asked (a coloured
// badge per action and outcome), who is on site, the stamps — the one asked
// for drawn dashed, as it is not on the visit until a manager approves — and
// how long the technician was there.

type VisitTone = 'in' | 'done' | 'quote' | 'warn';

function visitTone(v: VisitRequestDetail): VisitTone {
  if (v.action === 'check_in') return 'in';
  switch (v.outcome) {
    case 'completed': return 'done';
    case 'quote': return 'quote';
    default: return 'warn';
  }
}

const VISIT_TONE_ICON: Record<VisitTone, 'pin' | 'check-circle' | 'file' | 'refresh'> = {
  in: 'pin',
  done: 'check-circle',
  quote: 'file',
  warn: 'refresh',
};

function VisitBadge({ visit }: { visit: VisitRequestDetail }) {
  const tone = visitTone(visit);
  const label =
    visit.action === 'check_in'
      ? 'Check in'
      : visit.outcome
        ? `Check out · ${CHECK_OUT_OUTCOME_SHORT[visit.outcome]}`
        : 'Check out';
  return (
    <span className={`apq-vr-badge is-${tone}`}>
      <Icon name={visit.outcome === 'parts' ? 'package' : VISIT_TONE_ICON[tone]} size={12} />
      {label}
    </span>
  );
}

/** The two stamps of the visit as the request would leave it. */
function visitStamps(v: VisitRequestDetail, now: ApprovalVisitNow | null) {
  const inAsked = Boolean(v.checked_in_at);
  const inAt = v.checked_in_at ?? now?.checked_in_at ?? null;
  const outAt = v.action === 'check_out' ? (v.checked_out_at ?? null) : null;
  return { inAt, inAsked, outAt };
}

/** "9:42 AM" today, "Yesterday 9:42 AM", else "Dec 21, 9:42 AM" — Eastern time. */
function stampText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: OBI_TIME_ZONE });
  const day = easternDay(d);
  if (day === easternDay()) return time;
  if (day === easternDay(Date.now() - 86_400_000)) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: OBI_TIME_ZONE })}, ${time}`;
}

/** "12 min", "3 h 05 min", "2 d 4 h" — minutes in, whole units out. */
function spanText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, '0')} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** How long a request has waited, from when it was raised. */
function ageText(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  return spanText((Date.now() - t) / 60_000);
}

function VisitStamps({ visit, now }: { visit: VisitRequestDetail; now: ApprovalVisitNow | null }) {
  const { inAt, inAsked, outAt } = visitStamps(visit, now);
  const on =
    inAt && outAt ? (new Date(outAt).getTime() - new Date(inAt).getTime()) / 60_000 : null;
  const stamp = (label: string, at: string | null, asked: boolean) =>
    at ? (
      <span
        className={`apq-vr-stamp${asked ? ' is-asked' : ''}`}
        title={asked ? `${label} asked for — written on the visit once approved` : `${label} on the visit`}
      >
        <span className="apq-vr-stamp-k">{label}</span>
        {stampText(at)}
      </span>
    ) : null;
  return (
    <span className="apq-vr-stamps">
      <span className="apq-vr-line">
        {stamp('In', inAt, inAsked)}
        {inAt && outAt && <span className="apq-arrow" aria-hidden="true">→</span>}
        {stamp('Out', outAt, true)}
        {!inAt && !outAt && '—'}
      </span>
      {on !== null && on >= 0 && <small className="apq-vr-dur">{spanText(on)} on site</small>}
    </span>
  );
}

/** The strip over the Visit requests table: what waits, at a glance. */
function VisitSummary({ rows, lane }: { rows: Row[]; lane: Lane }) {
  if (lane === 'done' || rows.length === 0) return null;
  const visits = rows.flatMap((r) => {
    const v = r.data.kind === 'task' ? visitOf(r.data.item) : null;
    return v ? [{ r, v }] : [];
  });
  const ins = visits.filter((x) => x.v.action === 'check_in').length;
  const outs = visits.length - ins;
  const held = visits.filter((x) => x.r.data.kind === 'task' && x.r.data.item.hold).length;
  const open = visits.filter((x) => x.r.open);
  const oldest = open.reduce<string | null>(
    (o, x) => (o === null || x.r.raised_at < o ? x.r.raised_at : o),
    null,
  );
  return (
    <div className="apq-vr-summary" role="status">
      <span className="apq-vr-tile is-in">
        <b>{ins}</b> check-in{ins === 1 ? '' : 's'}
      </span>
      <span className="apq-vr-tile is-out">
        <b>{outs}</b> check-out{outs === 1 ? '' : 's'}
      </span>
      {held > 0 && (
        <span className="apq-vr-tile is-held">
          <b>{held}</b> on hold
        </span>
      )}
      {oldest && (
        <span className="apq-vr-tile">
          <Icon name="clock" size={12} />
          Oldest waiting <b>{ageText(oldest)}</b>
        </span>
      )}
      <span className="apq-vr-hint">
        Approving writes the asked time on the visit and moves the work order.
      </span>
    </div>
  );
}

// ── Accept a new work order (0036, rule 7.1.3) ───────────────────────────────
// Accepting is choosing who runs it: the assignee is picked from the people
// on file (the value lands in the Assignee seat, which the 0032 scope matches
// by name), the note is optional. "Who's available?" beside the picker opens
// the load view — the people on the work order's client, or every dispatcher,
// each with all their active work orders (components/wo/AssigneeAvailability).

function AcceptDialog({
  facts,
  idKey,
  woNumber,
  client,
  busy,
  onConfirm,
  onCancel,
}: {
  facts: { k: string; v: string }[];
  idKey: string;
  woNumber: string;
  /** The work order's client — the availability view's "for this client" list. */
  client: string | null;
  busy: boolean;
  onConfirm: (assignee: string, note: string) => void;
  onCancel: () => void;
}) {
  const [assignee, setAssignee] = useState('');
  const people = useQuery({ queryKey: ['principals'], queryFn: getPrincipals, retry: 0 });
  // Rule 7.1.4 hands the work order to a DISPATCHER (DISPATCHER_ROLE_CODES in
  // shared); since Wave D (#22 / M22, D3) nobody else can be picked — the API
  // refuses anyone else with ASSIGNEE_NOT_DISPATCHER.
  const humans = (people.data?.items ?? []).filter((p) => p.kind === 'human');
  const dispatchers = humans.filter((p) => isDispatcherRole(p.role)).map((p) => p.name);
  const ok = assignee.trim().length > 0;
  const whoId = `apq-assignee-${idKey}`;

  return (
    <div className="modal-scrim" onClick={busy ? undefined : onCancel} role="presentation">
      <div
        className="modal is-narrow confirm payq-dialog is-info"
        role="dialog"
        aria-modal="true"
        aria-labelledby="apq-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head confirm-head">
          <span className="confirm-icon" aria-hidden="true">
            <Icon name="user-plus" size={18} />
          </span>
          <h2 id="apq-dialog-title">Accept this work order?</h2>
        </div>
        <div className="modal-body">
          <dl className="kv">
            {facts.map((f) => (
              <Fragment key={f.k}>
                <dt>{f.k}</dt>
                <dd>{f.v}</dd>
              </Fragment>
            ))}
          </dl>
          <div className="field">
            <label className="lbl" htmlFor={whoId}>
              Assign to
              <span className="req" aria-hidden="true"> *</span>
            </label>
            <AssigneeSelect
              id={whoId}
              value={assignee}
              autoFocus
              disabled={people.isLoading}
              client={client}
              onChange={setAssignee}
            >
              <option value="">{people.isLoading ? 'Loading people…' : 'Pick a dispatcher'}</option>
              {dispatchers.length > 0 && (
                <optgroup label="Dispatchers">
                  {dispatchers.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </optgroup>
              )}
            </AssigneeSelect>
            <span className="hint">
              {people.isError
                ? 'The people list could not be loaded — try again.'
                : `Accepting fills the Assignee seat on ${woNumber}; the work order then shows in that person's list.`}
            </span>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => ok && onConfirm(assignee.trim(), '')}
            disabled={busy || !ok}
          >
            {busy ? 'Saving…' : 'Accept and assign'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── A one-field decision dialog (approval note, rejection reason) ────────────

interface TextDialogProps {
  title: string;
  facts: { k: string; v: string }[];
  /** Stable per row — the field id and label pairing. */
  idKey: string;
  label: string;
  hint?: string;
  required?: boolean;
  multiline?: boolean;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: (text: string) => void;
  onCancel: () => void;
}

function TextDialog({
  title,
  facts,
  idKey,
  label,
  hint,
  required,
  multiline,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: TextDialogProps) {
  const [text, setText] = useState('');
  const ok = !required || text.trim().length > 0;
  const fieldId = `apq-text-${idKey}`;

  return (
    <div className="modal-scrim" onClick={busy ? undefined : onCancel} role="presentation">
      <div
        className={`modal is-narrow confirm payq-dialog is-${danger ? 'danger' : 'info'}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="apq-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head confirm-head">
          <span className="confirm-icon" aria-hidden="true">
            <Icon name={danger ? 'x' : 'check-circle'} size={18} />
          </span>
          <h2 id="apq-dialog-title">{title}</h2>
        </div>
        <div className="modal-body">
          <dl className="kv">
            {facts.map((f) => (
              <Fragment key={f.k}>
                <dt>{f.k}</dt>
                <dd>{f.v}</dd>
              </Fragment>
            ))}
          </dl>
          <div className="field">
            <label className="lbl" htmlFor={fieldId}>
              {label}
              {required && <span className="req" aria-hidden="true"> *</span>}
            </label>
            {multiline ? (
              <textarea
                className="fld"
                id={fieldId}
                rows={3}
                value={text}
                autoFocus
                onChange={(e) => setText(e.target.value)}
              />
            ) : (
              <input
                className="fld"
                id={fieldId}
                type="text"
                value={text}
                autoFocus
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && ok && !busy) onConfirm(text);
                }}
              />
            )}
            {hint && <span className="hint">{hint}</span>}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-sm is-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn-sm${danger ? ' is-danger' : ''}`}
            onClick={() => ok && onConfirm(text)}
            disabled={busy || !ok}
          >
            {busy ? 'Saving…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
