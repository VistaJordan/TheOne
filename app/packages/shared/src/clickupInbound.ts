// 0169 · ClickUp → OBI and the YODA link (Elise, 2026-11-30). Pure: shared
// by the API (the webhook, the detail payload) and the web (the Finances
// card), and tested in tests/clickup-inbound.test.ts.
//
// Payments are made in Yoda for now. Yoda keeps the ClickUp task's `34. Cost`
// and its bot posts one comment per processed payment, e.g.
//   PPR: Juan Moreno / (408) 439-3263 / ACH / ( Rout: …, Acct: … ) / 371974764-DoorDash-J / $500
//   - Thank you for your hard work and dedication. Your payment request has been processed successfully.
// OBI keeps only what Payments on this work order shows: the recipient, the
// method, the purpose and the amount (the phone and the bank numbers are
// read past, never returned).

import { isAutomatedClickUpChange } from './clickupChanges';
import { OBI_TIME_ZONE } from './easternTime';
import type { PaymentMethod } from './index';

/** The second ClickUp switch in Admin › Integrations. */
export const CLICKUP_INBOUND_KEY = 'clickup_inbound' as const;

/** Yoda's quote page for one ClickUp task, by its custom id ("WO-48863"). */
export const YODA_QUOTE_URL = 'https://alphafixers.azurewebsites.net/quote';

export function yodaLink(customTaskId: string | null | undefined): string | null {
  const id = (customTaskId ?? '').trim();
  if (!id) return null;
  return `${YODA_QUOTE_URL}?customTaskId=${encodeURIComponent(id)}`;
}

/** Yoda's payment page (the PPR link, ClickUp's `26. PPR Link`) for one
    ClickUp task, by its custom id. Elise 2026-11-30: the Finances card links
    here, not to the quote page. */
export const YODA_PAYMENT_URL = 'https://alphafixers.azurewebsites.net/payment';

export function pprLink(customTaskId: string | null | undefined): string | null {
  const id = (customTaskId ?? '').trim();
  if (!id) return null;
  return `${YODA_PAYMENT_URL}?customTaskId=${encodeURIComponent(id)}`;
}

/** 0176 (Elise, 2026-11-30) · the work order's SharePoint folder link, read
    from ClickUp's `28. Sharepoint Link` (ClickUp → OBI). OBI never types it:
    the field editor, bulk edit, rules and the create paths refuse it, and the
    outbound sync never sends it back. Shown on the Drive tab. */
export const SHAREPOINT_LINK_FIELD_KEY = '28. Sharepoint Link';

/** Bag keys ClickUp owns: written only by the ClickUp → OBI read. */
export const CLICKUP_OWNED_FIELD_KEYS: readonly string[] = [SHAREPOINT_LINK_FIELD_KEY];

export function clickUpOwnedFieldMessage(label: string): string {
  return `"${label}" comes from ClickUp — change it there`;
}

/** ClickUp's field, whatever its number prefix, case or spacing. */
export function isClickUpSharePointField(name: string | null | undefined): boolean {
  return (name ?? '').replace(/^\s*\d+\.\s*/, '').replace(/[^a-z]/gi, '').toLowerCase() === 'sharepointlink';
}

/** A ClickUp url / text value as a link OBI may draw: an http(s) address,
    else null (blank, or something that is not a link). */
export function clickUpLinkValue(value: unknown): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\/\S+$/i.test(v) ? v : null;
}

/** The ClickUp field Yoda keeps the cost in (matched without case / spacing). */
export const CLICKUP_COST_FIELD_NAME = '34. Cost';

/** The ClickUp accounts whose "PPR:" comments are payments: Yoda's bot, Ion
    (user 81917863 on the Vista workspace). Anyone else typing "PPR:" files
    nothing. */
export const CLICKUP_PAYMENT_POSTER_IDS: readonly string[] = ['81917863'];

/** The ClickUp events OBI's webhook listens to. */
export const CLICKUP_INBOUND_EVENTS = ['taskUpdated', 'taskCommentPosted'] as const;

export interface PprPayment {
  /** As written (Yoda sometimes cuts a long name short). */
  recipient: string;
  /** The technician's phone as the comment wrote it (the part after the
      name), or null. Kept on the technician's record only (0179), never on
      the payment. */
  phone: string | null;
  method: PaymentMethod;
  /** J, M, A or D — the letter at the end of the reference. */
  purpose: 'J' | 'M' | 'A' | 'D';
  amount: number;
  /** "371974764-DoorDash-J": the client's WO #, the client, the purpose. */
  reference: string;
}

const METHOD_WORDS: Array<[RegExp, PaymentMethod]> = [
  [/^ach\b/i, 'ach'],
  [/^zelle\b/i, 'zelle'],
  [/^cash\s*app\b/i, 'cashapp'],
  [/^(paper\s+)?che(ck|que)\b/i, 'check'],
  [/^credit(\s*card)?\b/i, 'credit'],
];

export function pprMethod(raw: string): PaymentMethod | null {
  const s = raw.trim();
  for (const [re, m] of METHOD_WORDS) if (re.test(s)) return m;
  return null;
}

const AMOUNT_RE = /^\$\s*([\d,]+(?:\.\d{1,2})?)$/;

/**
 * Read one PPR comment. Null when the text is not a payment line OBI can file
 * whole (no "PPR:" start, no method it knows, no purpose letter, no amount):
 * a comment that cannot be read is skipped, never guessed.
 */
export function parsePprComment(text: string | null | undefined): PprPayment | null {
  const line = (text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^PPR\s*:/i.test(l));
  if (!line) return null;
  const parts = line
    .replace(/^PPR\s*:\s*/i, '')
    .split(/\s+\/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 4) return null;

  const amountM = AMOUNT_RE.exec(parts[parts.length - 1]);
  if (!amountM) return null;
  const amount = Math.round(Number(amountM[1].replace(/,/g, '')) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const reference = parts[parts.length - 2];
  // Yoda numbers later payments on a job: J, then J1, J2, J0.5…
  const purposeM = /-\s*([JMAD])(?:\d+(?:\.\d+)?)?\s*$/i.exec(reference);
  if (!purposeM) return null;

  const recipient = parts[0];
  // The method sits between the recipient and the reference (after the phone).
  let method: PaymentMethod | null = null;
  for (const p of parts.slice(1, -2)) {
    method = pprMethod(p);
    if (method) break;
  }
  if (!recipient || !method) return null;
  // The phone is the part right after the name, when it reads as one.
  const second = parts.length > 4 ? parts[1] : '';
  const phone = /^[\d\s()+.-]+$/.test(second) && second.replace(/\D/g, '').length >= 10 ? second : null;

  return {
    recipient,
    phone,
    method,
    purpose: purposeM[1].toUpperCase() as PprPayment['purpose'],
    amount,
    reference,
  };
}

/** A ClickUp currency / number field's value as a figure, or null. */
export function clickUpMoney(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** One entry of a ClickUp delivery's history_items (the parts OBI reads). */
export interface ClickUpHistoryItem {
  field?: string;
  /** A status change carries the status before and after ({status: "open"}). */
  before?: unknown;
  after?: unknown;
  custom_field?: { id?: string; name?: string } | null;
  user?: { id?: string | number; username?: string | null; email?: string | null } | null;
  /** When it changed (epoch ms), and what made the change. */
  date?: string | number;
  source?: string | null;
  data?: Record<string, unknown> | null;
  comment?: { comment_text?: string; user?: { id?: string | number } | null } | null;
}

/** Does a taskCommentPosted delivery carry a PPR comment by Yoda's bot? Read
    off the delivery itself, so a comment by anyone else costs no ClickUp call.
    'unknown' when the delivery does not say who wrote what (then the task's
    comments are read, as before). */
export function commentDeliveryKind(items: ClickUpHistoryItem[] | undefined): 'payment' | 'other' | 'unknown' {
  const withComment = (items ?? []).filter((h) => h.field === 'comment' || h.comment);
  if (withComment.length === 0) return 'unknown';
  let known = false;
  for (const h of withComment) {
    const who = h.comment?.user?.id ?? h.user?.id;
    const text = h.comment?.comment_text;
    if (who === undefined || who === null || typeof text !== 'string') continue;
    known = true;
    if (CLICKUP_PAYMENT_POSTER_IDS.includes(String(who)) && /^\s*PPR\s*:/im.test(text)) return 'payment';
  }
  return known ? 'other' : 'unknown';
}

// ── Reopened in ClickUp (Elise, 2026-12-02) ──────────────────────────────────
//
// A task that leaves one of ClickUp's finished statuses for any other status
// (Open, Return Trip Needed…) is work coming back. While "ClickUp → OBI" is
// on, OBI follows: the work order takes the new status, or — when OBI does not
// have it — is created from the task. Only this move is watched: a status
// change between two live statuses, or into a finished one, is not ours.

/** ClickUp's finished statuses (its Done and Closed groups), as the space
    names them. Compared through `clickUpStatusKey`. */
export const CLICKUP_FINISHED_STATUS_NAMES: readonly string[] = [
  '!! ready to invoice',
  'done/incurred',
  'paid',
  'done not invoiced',
  'invoiced',
  '!! canceled/postponed',
  'canceled',
];

/** A status name without case, punctuation or spacing; British "cancelled"
    reads as "canceled". */
export function clickUpStatusKey(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/cancelled/g, 'canceled');
}

const FINISHED_KEYS = new Set(CLICKUP_FINISHED_STATUS_NAMES.map(clickUpStatusKey));

export function isClickUpFinishedStatus(name: string | null | undefined): boolean {
  const k = clickUpStatusKey(name);
  return k !== '' && FINISHED_KEYS.has(k);
}

/** The status name inside a history item's before / after. */
function historyStatusName(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() || null;
  if (v && typeof v === 'object') {
    const s = (v as { status?: unknown }).status;
    if (typeof s === 'string') return s.trim() || null;
  }
  return null;
}

/** Does this delivery say the task left a finished status for a live one?
    The last such status change wins; anything else is null. */
export function clickUpReopenMove(items: ClickUpHistoryItem[] | undefined): { from: string; to: string } | null {
  let move: { from: string; to: string } | null = null;
  for (const h of items ?? []) {
    if (h.field !== 'status') continue;
    const from = historyStatusName(h.before);
    const to = historyStatusName(h.after);
    if (!from || !to) continue;
    move = isClickUpFinishedStatus(from) && !isClickUpFinishedStatus(to) ? { from, to } : null;
  }
  return move;
}

// ── Invoicing statuses (Elise, 2026-12-15) ───────────────────────────────────
//
// A task moved INTO one of these on ClickUp moves its work order in OBI to the
// same status. One OBI does not have is created, with every field the task
// holds, only when the task is moved to Invoiced Not Paid (Elise, same day).

export const CLICKUP_BILLING_STATUS_NAMES: readonly string[] = ['!! ready to invoice', '<< invoiced not paid >>', 'invoiced'];

const BILLING_KEYS = new Set(CLICKUP_BILLING_STATUS_NAMES.map(clickUpStatusKey));

export function isClickUpBillingStatus(name: string | null | undefined): boolean {
  return BILLING_KEYS.has(clickUpStatusKey(name));
}

/** The invoicing status that creates the work order when OBI lacks it. */
export function isClickUpInvoicedNotPaid(name: string | null | undefined): boolean {
  return clickUpStatusKey(name) === clickUpStatusKey('<< invoiced not paid >>');
}

/** What a task moved to Invoiced Not Paid also brings, beyond the sync's own
    map: the money OBI otherwise writes itself, the client's INC… number (WKO#)
    as the Portal ID, and the salesperson ClickUp calls "Ro". Pure. */
export function clickUpInvoicedExtras(
  fields: readonly { name?: string; value?: unknown; type_config?: { options?: readonly { id: string; name?: string; orderindex?: number | string }[] } }[] | undefined,
): { cost: number | null; totalInvoiced: number | null; portalId: string | null; salesOwner: string | null } {
  const k = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const find = (name: string) => (fields ?? []).find((f) => k(f.name) === k(name));
  const text = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
  const sales = find('Sales Owner');
  const pick = text(sales?.value);
  const option = pick === '' ? undefined : sales?.type_config?.options?.find((o) => String(o.id) === pick || String(o.orderindex) === pick);
  return {
    cost: clickUpMoney(find(CLICKUP_COST_FIELD_NAME)?.value),
    totalInvoiced: clickUpMoney(find('Total Invoiced')?.value),
    portalId: text(find('38. WKO#')?.value) || null,
    salesOwner: k(option?.name) === 'ro' ? 'Rocio' : null,
  };
}

/** Does this delivery say the task moved into an invoicing status? The last
    status change wins; anything else is null. */
export function clickUpBillingMove(items: ClickUpHistoryItem[] | undefined): { from: string | null; to: string } | null {
  let move: { from: string | null; to: string } | null = null;
  for (const h of items ?? []) {
    if (h.field !== 'status') continue;
    const to = historyStatusName(h.after);
    if (to) move = isClickUpBillingStatus(to) ? { from: historyStatusName(h.before), to } : null;
  }
  return move;
}

// ── The flag taken off (Elise, 2026-12-30) ───────────────────────────────────

export interface ClickUpFlagRemoved {
  /** Who took it off, as ClickUp names them. */
  by: string | null;
  at: Date;
  wasGrey: boolean;
}

/** The flag inside a history item's before / after ("low" = grey); null = none. */
function historyFlag(v: unknown): string | null {
  const p = v && typeof v === 'object' ? (v as { priority?: unknown }).priority : v;
  const s = typeof p === 'string' ? p.trim().toLowerCase() : '';
  return s === '' || s === 'none' ? null : s;
}

/** Does this delivery say somebody emptied the task's flag? The last flag
    change wins; another colour, or a change an integration or a ClickUp
    automation made, is null. */
export function clickUpFlagRemoved(items: ClickUpHistoryItem[] | undefined): ClickUpFlagRemoved | null {
  let removed: ClickUpFlagRemoved | null = null;
  for (const h of items ?? []) {
    if (h.field !== 'priority') continue;
    const before = historyFlag(h.before);
    const gone = before !== null && historyFlag(h.after) === null && !isAutomatedClickUpChange(h);
    removed = gone
      ? { by: h.user?.username?.trim() || h.user?.email || null, at: new Date(Number(h.date) || Date.now()), wasGrey: before === 'low' }
      : null;
  }
  return removed;
}

/** The On hold note it leaves on the work order. */
export function clickUpFlagRemovedNote(r: ClickUpFlagRemoved): string {
  const day = r.at.toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' });
  return `${r.wasGrey ? 'Grey flag' : 'Flag'} removed in ClickUp${r.by ? ` by ${r.by}` : ''} on ${day}`;
}

/** "34. Cost" and "34.Cost" are the same field. */
export function isClickUpCostField(name: string | null | undefined): boolean {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return k(name ?? '') === k(CLICKUP_COST_FIELD_NAME);
}

/** Is this ClickUp delivery signed with our webhook's secret? `expected` is
    the hex HMAC-SHA256 of the raw body; compared by the API in constant time. */
export const CLICKUP_SIGNATURE_HEADER = 'x-signature';

/** 0203 (Elise, 2026-12-03) · which reopened tasks come back to OBI: ClickUp's
    "22. FM" and "21. Comp" dropdowns, both have to be ticked. A task with none
    is the last choice of each. */
export const CLICKUP_REOPEN_FILTERS = {
  fm: { field: '22. FM', label: 'FM', none: { id: 'none', name: 'No FM on the task' } },
  comp: { field: '21. Comp', label: 'Comp', none: { id: 'none_comp', name: 'No Comp on the task' } },
} as const;
export type ClickUpReopenFilter = keyof typeof CLICKUP_REOPEN_FILTERS;

export interface ClickUpReopenChoice {
  id: string;
  name: string;
  /** Ticked: a reopened task with this FM / Comp is followed. */
  on: boolean;
}

/** The choices as the panel lists them: ClickUp's options by name, then the
    "No …" one. Only the unticked ids are stored (both filters in one list, the
    ids are unique), so a new option starts ticked. Pure. */
export function clickUpReopenChoices(
  filter: ClickUpReopenFilter,
  fields: readonly { name: string; options?: readonly { id: string; name: string }[] }[],
  off: readonly string[],
): ClickUpReopenChoice[] {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const options = fields.find((f) => k(f.name) === k(CLICKUP_REOPEN_FILTERS[filter].field))?.options ?? [];
  if (options.length === 0) return [];
  return [...options]
    .sort((a, b) => a.name.localeCompare(b.name))
    .concat(CLICKUP_REOPEN_FILTERS[filter].none)
    .map((o) => ({ id: o.id, name: o.name, on: !off.includes(o.id) }));
}

/** The FM / Comp option a ClickUp task holds (its value is the option's id or its
    place in the list). Pure. */
export function clickUpTaskChoice(
  filter: ClickUpReopenFilter,
  fields:
    | readonly { name?: string; value?: unknown; type_config?: { options?: readonly { id: string; name?: string; label?: string; orderindex?: number | string }[] } }[]
    | undefined,
): { id: string; name: string } {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const f = (fields ?? []).find((x) => k(x.name ?? '') === k(CLICKUP_REOPEN_FILTERS[filter].field));
  const v = f?.value;
  if (v === null || v === undefined || v === '') return CLICKUP_REOPEN_FILTERS[filter].none;
  const options = f?.type_config?.options ?? [];
  const o =
    options.find((x) => String(x.id) === String(v)) ??
    options.find((x) => x.orderindex !== undefined && Number(x.orderindex) === Number(v));
  return o ? { id: String(o.id), name: (o.name ?? o.label ?? '').trim() } : CLICKUP_REOPEN_FILTERS[filter].none;
}

/** Admin › Integrations › ClickUp → OBI: the webhook and what came through it. */
export interface ClickUpInboundState {
  /** Where ClickUp would call; null off the live https site. */
  url: string | null;
  registered_at: string | null;
  /** 0174 · whether the ClickUp automation's link (with its key) was made. */
  automation_link_at: string | null;
  /** 0174 · tasks still being re-read for Yoda's PPR comment. */
  watching: number;
  last_delivery_at: string | null;
  deliveries_24h: number;
  payments_filed_30d: number;
  /** 0203 · empty until ClickUp's fields have been read. */
  reopen: Record<ClickUpReopenFilter, ClickUpReopenChoice[]>;
  recent: Array<{ at: string; event: string | null; outcome: string; detail: string | null; wo_number: string | null }>;
}

/** 0174 · the address the ClickUp automation calls, key included. Shown once. */
export interface ClickUpAutomationLink {
  url: string;
}

/** 0174 · pulling a ClickUp automation call apart: the task it is about.
    ClickUp's "Call webhook" action sends `{ auto_id, trigger_id, date,
    payload: { id: <task id>, … } }`; a hand-made call may send `task_id`. */
export function automationTaskId(body: unknown): string | null {
  const b = (body ?? {}) as { payload?: { id?: unknown } | null; task_id?: unknown; task?: { id?: unknown } | null };
  for (const v of [b.payload?.id, b.task_id, b.task?.id]) {
    if ((typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v)) || typeof v === 'number') return String(v);
  }
  return null;
}

export interface RegisterClickUpOutcome {
  result: 'registered' | 'already_registered';
  url: string;
}
