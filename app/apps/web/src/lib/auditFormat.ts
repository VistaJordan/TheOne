/* Shared rendering vocabulary for activity_log entries — used by the per-WO
   Audit trail tab and by Admin › Audit log, so the same change reads the same
   in both places. Row shapes are documented in api/services/woAudit.ts. */

import { CREATE_VIA, OBI_TIME_ZONE, easternDate } from '@theone/shared';
import type { WoFieldDescriptor } from '@theone/shared';
import { CHECK_OUT_OUTCOME_LABEL, PERM_ACTION_LABELS, PERM_SNAPSHOT_KEYS, isCheckOutOutcome, permGrantWord, permMapChanges } from '@theone/shared';
import { DASH, fieldValueToString, money, parseDay } from './fields';

/** New rows carry `{ value }`; rows written before woAudit.ts hold the bare
    scalar. Both read the same. */
export function unwrap(blob: unknown): unknown {
  if (blob && typeof blob === 'object' && !Array.isArray(blob) && 'value' in blob) {
    return (blob as { value: unknown }).value;
  }
  return blob;
}

export function nameOf(blob: unknown, key: string): string {
  const v =
    blob && typeof blob === 'object' ? (blob as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' && v.trim() ? v : DASH;
}

/** Where a change came from, when not typed by hand ('bulk' | 'import' |
    'automation'). For an automation prefer automationRef(), which also carries
    the rule's name. */
export function viaLabel(after: unknown): string | null {
  const via =
    after && typeof after === 'object' ? (after as Record<string, unknown>).via : undefined;
  if (typeof via !== 'string') return null;
  // The mirror rows the visit log writes (0021) say where they came from; a
  // status moved by a manager's approval (0025) says so in words.
  // The email escalation receiver (rule 7.3.2) raises the Escalated flag.
  if (via === 'webhook') return 'the email escalation webhook';
  // Said by createOriginText instead ("filled in automatically from the client").
  if (via === CREATE_VIA) return null;
  if (via === 'client_team') return 'the client';
  if (via === 'address') return 'the address';
  if (via === 'ecotrak') return 'Ecotrak';
  if (via === 'clickup') return 'ClickUp';
  if (via === 'sharepoint') return 'SharePoint';
  if (via === 'email') return 'the email intake';
  if (via === 'payment') return 'an accepted payment request';
  if (via === 'quote') return 'the quote, on invoicing';
  if (via === 'quote_clock') return 'the quote being submitted';
  if (via === 'reopen') return 'Reopen';
  if (via === 'ops_auto') return 'everything being filled';
  if (via === 'on_hold') return 'On hold';
  if (via === 'no_charge') return 'the No charge tick';
  return via === 'visit' ? 'the visit log' : via === 'approval_task' ? 'an approved status change request' : via;
}

// ── Approval tasks (0020 / 0025) ─────────────────────────────────────────────
// Every approval_task_* row (and the comment a decision posts) carries the
// task's type, title and detail in `after`; a comment row nests them under
// `approval`. This turns that into "the status change request from A to B"
// (or the task's title for the other kinds), for both audit views.

export interface ApprovalRef {
  type: string | null;
  title: string | null;
  from: string | null;
  to: string | null;
  note: string | null;
  status: string | null;
}

export function approvalRef(after: unknown): ApprovalRef | null {
  if (!after || typeof after !== 'object') return null;
  const a = after as Record<string, unknown>;
  const src = (a.approval && typeof a.approval === 'object' ? (a.approval as Record<string, unknown>) : a);
  const type = typeof src.type === 'string' ? src.type : null;
  const title = typeof src.title === 'string' ? src.title : null;
  if (!type && !title) return null;
  const d = src.detail && typeof src.detail === 'object' ? (src.detail as Record<string, unknown>) : {};
  let from = typeof d.from_status_name === 'string' ? d.from_status_name : null;
  let to = typeof d.to_status_name === 'string' ? d.to_status_name : null;
  // Rows written before detail was logged: the title reads "… : A → B".
  if (type === 'status_change' && (!from || !to) && title) {
    const m = /:\s*(.+?)\s*→\s*(.+)$/.exec(title);
    if (m) {
      from = from ?? m[1];
      to = to ?? m[2];
    }
  }
  return {
    type,
    title,
    from,
    to,
    note: typeof src.note === 'string' && src.note.trim() ? src.note : null,
    status: typeof src.status === 'string' ? src.status : null,
  };
}

/** "the status change request from A to B" / "the NTE override — <title>". */
export function approvalAskText(ref: ApprovalRef): string {
  if (ref.type === 'status_change') {
    return ref.from && ref.to
      ? `the status change request from ${ref.from} to ${ref.to}`
      : 'the status change request';
  }
  if (ref.type === 'nte_override') return ref.title ? `the NTE override (${ref.title})` : 'the NTE override';
  // 0036: a new work order's acceptance reads as the work order itself —
  // "accepted the work order — Assigned to X".
  if (ref.type === 'wo_acceptance') return 'the work order';
  return ref.title ? `the manager review (${ref.title})` : 'the manager review';
}

/** "approved" / "rejected" as the comment row says it — a new work order is
    ACCEPTED, not approved (rule 7.1.3). */
export function approvalDecisionVerb(ref: ApprovalRef): string {
  if (ref.status === 'rejected') return 'rejected';
  return ref.type === 'wo_acceptance' ? 'accepted' : 'approved';
}

// ── Visits (0021) ────────────────────────────────────────────────────────────
// visit_created / visit_updated / visit_deleted rows carry whole snapshots
// (see api/services/visits.ts) — this turns a pair into one sentence, used by
// the per-WO audit trail, the visit's own history drawer and Admin › Audit log.

type VisitSnap = Record<string, unknown> & { name?: string };

function snapOf(blob: unknown): VisitSnap | null {
  return blob && typeof blob === 'object' && !Array.isArray(blob) ? (blob as VisitSnap) : null;
}

/** '07:04:12 on Jul 15' — a stamp inside a sentence, in Eastern time. */
export function visitStampText(v: unknown): string {
  if (typeof v !== 'string' || !v) return DASH;
  const d = easternDate(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const time = d.toLocaleTimeString('en-US', { timeZone: OBI_TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const day = d.toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric' });
  return `${time} on ${day}`;
}

const VISIT_KEY_LABELS: Record<string, string> = {
  visit_type: 'type',
  tech_name: 'tech',
  tech_phone: 'tech phone',
  other_techs: 'other technicians',
  method: 'method',
  method_detail: 'method detail',
  method_portal: 'portal',
  checked_in_at: 'check-in time',
  checked_out_at: 'check-out time',
  return_trip_needed: 'return trip needed',
  checkout_outcome: 'how it ended',
  checkin_note: 'check-in note',
  checkout_note: 'check-out note',
  scheduled_checkout_at: 'scheduled check-out',
  scheduled_checkout_outcome: 'scheduled check-out ends as',
  scheduled_checkout_note: 'scheduled check-out note',
};

function visitValueText(key: string, v: unknown): string {
  if (key === 'checked_in_at' || key === 'checked_out_at' || key === 'scheduled_checkout_at') return visitStampText(v);
  if (key === 'return_trip_needed') return v ? 'yes' : 'no';
  return v === null || v === undefined || v === '' ? DASH : String(v);
}

/** The sentence after the actor's name: "logged Visit 2 · Job for R. Delgado",
    "checked in Visit 2 · Job at 07:04:12 on Sep 3", "updated Visit 1 ·
    Assessment: tech — → K. Okafor". */
export function describeVisitChange(before: unknown, after: unknown): string {
  const b = snapOf(before);
  const a = snapOf(after);
  const name = a?.name ?? b?.name ?? 'a visit';
  if (!b && a) {
    const who = typeof a.tech_name === 'string' && a.tech_name ? ` for ${a.tech_name}` : '';
    const state =
      a.status === 'checked_in' ? ` — checked in at ${visitStampText(a.checked_in_at)}`
      : a.status === 'checked_out' ? ` — checked out at ${visitStampText(a.checked_out_at)}`
      : '';
    return `logged ${name}${who}${state}`;
  }
  if (b && !a) return `deleted ${name}`;
  if (!b || !a) return `changed ${name}`;

  if (b.status !== a.status) {
    if (a.status === 'checked_in') return `checked in ${name} at ${visitStampText(a.checked_in_at)}`;
    if (a.status === 'checked_out') {
      // 2026-11-18 · how the visit ended (Check out - Completed / Quote / …).
      const how = isCheckOutOutcome(a.checkout_outcome)
        ? ` — ${CHECK_OUT_OUTCOME_LABEL[a.checkout_outcome]}`
        : a.return_trip_needed ? ' — return trip needed' : '';
      return `checked out ${name} at ${visitStampText(a.checked_out_at)}${how}`;
    }
    return `reset ${name} to not checked in`;
  }
  const diffs = Object.keys(VISIT_KEY_LABELS)
    .filter((k) => String(b[k] ?? '') !== String(a[k] ?? ''))
    .map((k) => `${VISIT_KEY_LABELS[k]} ${visitValueText(k, b[k])} → ${visitValueText(k, a[k])}`);
  return diffs.length ? `updated ${name}: ${diffs.join(', ')}` : `touched ${name}`;
}

/** The automation that made the change, for rows written by the engine. The id
    and name are copied into the row at write time, so a rule that was since
    renamed or deleted still reads as it did then (the link may then find
    nothing, which is honest). Rows written before this was stamped say only
    'automation' — the name comes back null and the trail falls back to that. */
export function automationRef(after: unknown): { id: string | null; name: string | null } | null {
  if (viaLabel(after) !== 'automation') return null;
  const a = after as Record<string, unknown>;
  return {
    id: typeof a.automation_id === 'string' ? a.automation_id : null,
    name: typeof a.automation_name === 'string' && a.automation_name.trim()
      ? a.automation_name
      : null,
  };
}

const CORE_LABELS: Record<string, string> = {
  status_id: 'Status',
  home_list_id: 'Home list',
  ext_name: 'Client WO #',
  date_received: 'Date received',
  billing_entity: 'Billing entity',
  nte: 'NTE',
};

export function labelOf(key: string, byKey: Map<string, WoFieldDescriptor>): string {
  const f = byKey.get(key);
  if (f) return f.label;
  if (CORE_LABELS[key]) return CORE_LABELS[key];
  const bare = key.startsWith('fields.') ? key.slice('fields.'.length) : key;
  // ClickUp-era names carry a numbering prefix ("16. Client NTE"); drop it.
  return bare.replace(/^\d+\.\s*/, '').replace(/_/g, ' ');
}

export function formatValue(v: unknown, f: WoFieldDescriptor | undefined): string {
  if (v === null || v === undefined || v === '') return DASH;
  switch (f?.type) {
    case 'money': {
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? money(n) : String(v);
    }
    case 'date': {
      const d = parseDay(String(v).slice(0, 10));
      return Number.isNaN(d.getTime())
        ? String(v)
        : d.toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' });
    }
    case 'datetime': {
      // 'Sep 7, 2026, 8:02:43 AM' — the check-in/out stamps are to the second,
      // and a history row is exactly where the second matters.
      const s = String(v).replace(' ', 'T');
      const d = easternDate(s);
      if (Number.isNaN(d.getTime())) return String(v);
      const day = d.toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' });
      if (!/T\d{2}:\d{2}/.test(s)) return day;
      const secs = /T\d{2}:\d{2}:\d{2}/.test(s);
      return `${day}, ${d.toLocaleTimeString('en-US', { timeZone: OBI_TIME_ZONE, hour: 'numeric', minute: '2-digit', ...(secs ? { second: '2-digit' } : {}) })}`;
    }
    case 'boolean':
      return v === true || v === 'true' ? 'checked' : 'unchecked';
    default:
      return fieldValueToString(v);
  }
}

/** Short human labels for the action vocabulary; fallback humanises the code. */
/** 0052 · the client system a delivery row names, as the audit trail says it. */
export function clientSystemLabel(target: unknown): string {
  switch (target) {
    case 'ecotrak': return 'Ecotrak';
    case 'corrigo': return 'Corrigo';
    case 'servicechannel': return 'ServiceChannel';
    default: return typeof target === 'string' && target ? target : 'the client CMMS';
  }
}

export const ACTION_LABELS: Record<string, string> = {
  created: 'Created',
  clickup_values_left_out: 'Left out from ClickUp',
  status_changed: 'Status changed',
  field_updated: 'Field updated',
  routed: 'Routed',
  deleted: 'Moved to Trash',
  restored: 'Restored',
  // 2026-11-30 · Trash › Delete permanently (super admins).
  deleted_permanently: 'Deleted permanently',
  comment_added: 'Message posted',
  // 0055 · the work order went out in a client update (email).
  client_update_sent: 'Client update sent',
  client_update_send_failed: 'Client update failed to send',
  client_update_test_sent: 'Client update test sent',
  client_update_created: 'Client tracker created',
  client_update_updated: 'Client tracker changed',
  client_update_deleted: 'Client tracker deleted',
  client_update_link_enabled: 'Client link turned on',
  client_update_link_disabled: 'Client link turned off',
  client_update_link_updated: 'Client link changed',
  client_update_link_regenerated: 'Client link replaced',
  client_update_exported: 'Client update downloaded',
  message_edited: 'Message edited',
  message_deleted: 'Message deleted',
  message_reaction: 'Message reaction',
  client_message_sent: 'Sent to client',
  client_message_failed: 'Send to client failed',
  client_message_received: 'Message from client',
  tech_message_sent: 'Text to technician',
  quote_created: 'Quote created',
  quote_updated: 'Quote revised',
  quote_submitted: 'Quote submitted',
  quote_submitted_for_correction: 'Quote submitted for correction',
  quote_sent: 'Quote sent',
  quote_approved: 'Quote marked as correct',
  quote_rejected: 'Quote sent back',
  quote_unlocked: 'Quote unlocked',
  work_order_shared: 'Work order shared',
  work_order_share_changed: 'Share changed',
  work_order_unshared: 'Share removed',
  quote_bfi_proposed_removed: 'Proposed part removed (bill for incurred)',
  // 0054 · calls through Quo and the AI quote draft.
  // 0066 · skills, inductions, portal links, onboarding forms.
  vendor_skill_added: 'Skill added to a vendor',
  vendor_skill_removed: 'Skill removed from a vendor',
  vendor_induction_added: 'Induction added to a vendor',
  vendor_induction_updated: 'Induction changed',
  vendor_induction_removed: 'Induction removed',
  vendor_portal_link_created: 'Vendor portal link made',
  vendor_portal_link_revoked: 'Vendor portal link revoked',
  vendor_onboarding_accepted: 'Onboarding form accepted',
  vendor_onboarding_rejected: 'Onboarding form sent back',
  vendor_setting_updated: 'Vendor setting changed',
  vendor_list_added: 'Vendor list value added',
  vendor_list_updated: 'Vendor list value changed',
  // 0057 · vendors, technicians and the map.
  vendor_created: 'Vendor added',
  vendor_updated: 'Vendor edited',
  vendor_deleted: 'Vendor removed',
  vendor_merged: 'Duplicate vendor merged',
  vendor_note_added: 'Note on a vendor',
  vendor_blacklisted: 'Vendor blacklisted',
  vendor_blacklist_cleared: 'Blacklist cleared',
  vendor_expiry_added: 'Insurance date added',
  vendor_expiry_removed: 'Insurance date removed',
  vendor_settings_updated: 'Vendor and map settings changed',
  vendor_list_value_added: 'Vendor list value added',
  vendor_list_value_updated: 'Vendor list value changed',
  // 0058 · the vendor relations workflow.
  vendor_document_added: 'Vendor document uploaded',
  vendor_document_renamed: 'Vendor document renamed',
  vendor_document_removed: 'Vendor document removed',
  vendor_coi_checklist_updated: 'COI checklist changed',
  vendor_coi_approved: 'COI approved',
  vendor_coi_sent_back: 'COI sent back',
  vendor_call_logged: 'Vendor call logged',
  vendor_call_edited: 'Vendor call edited',
  vendor_call_deleted: 'Vendor call removed',
  vendor_email_logged: 'Vendor email logged',
  vendor_duplicate_kept: 'Possible duplicate kept',
  vendor_required_field_changed: 'Required vendor field changed',
  vendors_exported: 'Vendors exported',
  // 0060 · sites, their buildings / floors / spaces, and assets.
  site_created: 'Site added',
  site_updated: 'Site edited',
  site_deleted: 'Site removed',
  site_location_added: 'Building, floor or space added',
  site_location_updated: 'Building, floor or space edited',
  site_location_removed: 'Building, floor or space removed',
  sites_created_from_work_orders: 'Sites created from work orders',
  asset_created: 'Asset added',
  asset_updated: 'Asset edited',
  asset_deleted: 'Asset removed',
  asset_condition_recorded: 'Asset condition recorded',
  // 0062 · clients, asset requests, the portfolio lists, site access.
  client_created: 'Client added',
  client_updated: 'Client edited',
  client_deleted: 'Client removed',
  client_alert_handled: 'Client alert handled',
  client_alert_reopened: 'Client alert reopened',
  client_alert_days_changed: 'Client alert days changed',
  client_alert_kept: 'Still a client',
  client_alert_ended: 'No longer a client',
  client_alert_day_off_added: 'Day off added',
  client_alert_day_off_removed: 'Day off removed',
  asset_request_created: 'Asset request raised',
  asset_request_approved: 'Asset request approved',
  asset_request_rejected: 'Asset request rejected',
  asset_request_withdrawn: 'Asset request withdrawn',
  portfolio_list_value_added: 'Site / asset list value added',
  portfolio_list_value_updated: 'Site / asset list value changed',
  user_site_access_changed: 'Site access changed',
  // 0072 · the clients assigned to a person (the sales team's book).
  user_clients_changed: 'Clients assigned',
  ai_access_changed: 'AI access changed',
  ai_app_connected: 'AI app connected',
  ai_app_disconnected: 'AI app disconnected',
  // 0063 · the create form's templates and sub-categories.
  wo_template_saved: 'Create-form template saved',
  wo_template_deleted: 'Create-form template deleted',
  // 0145 · quote templates.
  quote_template_created: 'Quote template saved',
  quote_template_updated: 'Quote template changed',
  quote_template_deleted: 'Quote template deleted',
  wo_subcategory_added: 'Sub-category added',
  wo_subcategory_updated: 'Sub-category changed',
  // 0064 · site events, codes, form layouts.
  site_event_added: 'Site event added',
  site_event_updated: 'Site event changed',
  site_event_removed: 'Site event removed',
  // 0067 · tax rates, document templates, cost centers, budgets, AFEs.
  tax_rate_added: 'Tax rate added',
  tax_rate_updated: 'Tax rate changed',
  doc_template_added: 'Document template added',
  doc_template_updated: 'Document template changed',
  doc_template_deleted: 'Document template deleted',
  cost_center_added: 'Cost center added',
  cost_center_updated: 'Cost center changed',
  budget_set: 'Budget set',
  assistant_asked: 'Asked the assistant',
  assistant_note_created: 'Assistant taught a note',
  assistant_note_updated: 'Assistant note changed',
  assistant_note_deleted: 'Assistant note removed',
  afe_added: 'AFE added',
  afe_updated: 'AFE changed',
  // 0065 · the services catalogue and job plans.
  service_item_added: 'Service added to the catalogue',
  service_item_updated: 'Service changed',
  service_item_deleted: 'Service deleted',
  job_plan_added: 'Job plan added',
  job_plan_updated: 'Job plan changed',
  job_plan_deleted: 'Job plan deleted',
  wo_code_added: 'Fault / action code added',
  wo_code_updated: 'Fault / action code changed',
  wo_form_layout_added: 'Create-form layout added',
  wo_form_layout_updated: 'Create-form layout changed',
  wo_form_layout_deleted: 'Create-form layout deleted',
  preferred_vendor_created: 'Preferred vendor added',
  preferred_vendor_updated: 'Preferred vendor changed',
  preferred_vendor_deleted: 'Preferred vendor removed',
  tech_hired: 'Technician hired',
  tech_released: 'Technician taken off',
  tech_added: 'Technician added',
  call_placed: 'Call placed through Quo',
  call_completed: 'Call ended',
  call_transcribed: 'Call transcribed',
  quote_ai_drafted: 'AI drafted a quote from a call',
  quote_ai_redrafted: 'AI redrafted the quote',
  quote_ai_submitted: 'AI quote draft submitted to the quote',
  quote_ai_discarded: 'AI quote draft discarded',
  // Yoda parity (0076) — the client's decision and rounds.
  quote_submission_cancelled: 'Quote withdrawn',
  quote_client_approved: 'Client approved the quote',
  quote_client_declined: 'Client declined the quote',
  quote_round_opened: 'New quote round opened',
  payment_requested: 'Payment requested',
  payment_updated: 'Payment request edited',
  payment_approved: 'Payment approved',
  payment_rejected: 'Payment rejected',
  payment_held: 'Payment put on hold',
  payment_released: 'Payment released from hold',
  payment_sent_to_yoda: 'Payment sent to Yoda',   // retired verb (0016) — old rows only
  payment_paid: 'Payment paid',
  payment_from_clickup: 'Payment from ClickUp (Yoda)',
  teams_payment: 'Payment request from Teams',
  teams_payment_in_cost: 'Payment counted in the cost',
  payment_method_changed: 'Payment method changed',
  payment_delete_requested: 'Payment delete requested',
  payment_delete_rejected: 'Payment delete kept',
  payment_deleted: 'Payment deleted',
  vendor_compliance_updated: 'Technician compliance updated',
  // Approval tasks (0026) — the manager's inbox.
  approval_task_created: 'Approval task raised',
  approval_task_claimed: 'Approval task claimed',
  approval_task_held: 'Request put on hold',
  visit_request_note_edited: 'Check-in / check-out note edited',
  approval_task_released: 'Hold released',
  approval_task_approved: 'Approval task approved',
  approval_task_rejected: 'Approval task rejected',
  approval_task_cancelled: 'Approval task cancelled',
  // Status change requests (0025).
  approval_task_updated: 'Request re-targeted',
  approval_task_acknowledged: 'Decision acknowledged',
  // Visits (0021) — the check-in / check-out log.
  visit_created: 'Visit logged',
  visit_updated: 'Visit updated',
  visit_deleted: 'Visit deleted',
  cico_method_created: 'Check-in method added',
  cico_method_changed: 'Check-in method changed',
  cico_method_deleted: 'Check-in method removed',
  signed_in: 'Signed in',
  signed_out: 'Signed out',
  impersonation_started: 'Viewing as started',
  impersonation_ended: 'Viewing as ended',
  // Admin changes (api/services/adminAudit.ts).
  field_def_created: 'Custom field created',
  field_def_updated: 'Custom field changed',
  field_defs_reordered: 'Custom fields reordered',
  status_created: 'Status created',
  status_updated: 'Status changed',
  status_deleted: 'Status deleted',
  status_group_created: 'Phase created',
  status_group_renamed: 'Phase renamed',
  status_group_deleted: 'Phase deleted',
  role_created: 'Role created',
  role_updated: 'Role changed',
  role_deleted: 'Role deleted',
  user_invited: 'User invited',
  user_auto_enrolled: 'User enrolled on first sign-in',
  user_updated: 'User changed',
  user_disabled: 'User disabled',
  user_permissions_set: 'User permissions adjusted',
  automation_created: 'Automation created',
  automation_updated: 'Automation changed',
  automation_deleted: 'Automation deleted',
  // Saved views and downloads (rule 1.2.1: every system button logs).
  view_created: 'View saved',
  view_updated: 'View changed',
  view_deleted: 'View deleted',
  work_orders_exported: 'Work orders exported',
  audit_log_exported: 'Audit log exported',
  after_hours_opened: 'After hours: all work orders',
  after_hours_closed: 'After hours: my jobs',
  on_call_settings_updated: 'On-call sheet settings changed',
  on_call_synced: 'On-call sheet read',
  on_call_google_connected: 'On-call Google account connected',
  on_call_google_disconnected: 'On-call Google account disconnected',
  // 0172 · the guided tour.
  tour_settings_updated: 'Guided tour switched on or off',
  tour_finished: 'Finished the guided tour',
  tour_skipped: 'Skipped the guided tour',
  app_update_posted: 'OBI update posted',
  app_update_edited: 'OBI update changed',
  app_update_removed: 'OBI update removed',
  // 0261 · Komobi and the Innovation inbox.
  holo_ticket_sent: 'Request sent with Komobi',
  holo_ticket_checked: 'Request checked by Komobi',
  holo_answer_confirmed: 'Said Komobi’s answer solved it',
  holo_contact_asked: 'Asked to talk to the Innovation Team',
  holo_ticket_reopened: 'Request reopened (still happening)',
  holo_ticket_replied: 'Request answered',
  holo_ticket_changed: 'Request changed',
  holo_ticket_merged: 'Request merged into another',
  holo_settings_updated: 'Komobi settings changed',
  holo_exported: 'Innovation inbox exported',
  innovation_team_added: 'Added to the Innovation Team',
  innovation_team_removed: 'Removed from the Innovation Team',
  // Admin › Integrations (0074): every switch flip; ClickUp's setup (0078).
  integration_turned_on: 'Integration turned on',
  integration_turned_off: 'Integration turned off',
  clickup_list_set: 'ClickUp List chosen',
  clickup_map_updated: 'ClickUp field map changed',
  clickup_dedupe_changed: 'ClickUp duplicate check changed',
  clickup_reopen_fms_changed: 'FMs synced from ClickUp changed',
  clickup_reopen_filter_changed: 'FMs / Comps synced from ClickUp changed',
  // 0141 · the daily limit on address suggestions.
  google_maps_limit_changed: 'Google Maps daily limit changed',
  // Dashboard › AI usage (0138): a feature's model, daily limit or monthly budget.
  ai_setting_updated: 'AI setting changed',
  // Rule 7.3.2: the email tool's escalations (api/services/escalations.ts).
  escalation_received: 'Escalation received by email',
  escalation_unmatched: 'Escalation email for an unknown work order',
  // Section 14 (0040): the OP Admin intake (api/services/intake.ts).
  intake_draft_created: 'Intake draft started',
  intake_draft_updated: 'Intake draft changed',
  intake_draft_submitted: 'Intake draft submitted as a work order',
  intake_draft_discarded: 'Intake draft discarded',
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/_/g, ' ');
}

/** What kind of thing a non-work-order row points at. */
export const ENTITY_LABELS: Record<string, string> = {
  task: 'Work order',
  principal: 'User',
  field_def: 'Custom field',
  status: 'Status',
  status_group: 'Phase',
  role: 'Role',
  automation: 'Automation',
  fm_cico_method: 'Check-in method',
  saved_view: 'Saved view',
  export: 'Export',
  after_hours: 'After hours',
  on_call: 'On call',
  app_update: 'OBI update',
  holo_ticket: 'Request (Komobi)',
  holo_setting: 'Komobi settings',
  webhook: 'Webhook',
  intake_draft: 'Intake draft',
  contract: 'Contract',
  approval_tier: 'Approval tier',
  pm_schedule: 'Maintenance schedule',
  quote_template: 'Quote template',
  client_update: 'Client update',
  vendor: 'Vendor',
  vendor_setting: 'Vendor settings',
  preferred_vendor: 'Preferred vendor',
  integration: 'Integration',
};

export function entityLabel(entityType: string): string {
  return ENTITY_LABELS[entityType] ?? entityType.replace(/_/g, ' ');
}

/** Human labels for the keys inside an admin snapshot. */
const SNAPSHOT_KEYS: Record<string, string> = {
  name: 'Name',
  key: 'Key',
  type: 'Type',
  options: 'Options',
  order: 'Order',
  group: 'Phase',
  color: 'Color',
  code: 'Code',
  description: 'Description',
  method: 'Method',
  detail: 'Detail',
  portal: 'Portal',
  permissions: 'Permissions',
  overrides: 'Overrides',
  email: 'Email',
  role: 'Role',
  status: 'Status',
  list_id: 'List id',
  list_name: 'List',
  map: 'Field map',
  days: 'Days',
  is_super_admin: 'Super admin',
  enabled: 'Enabled',
  entity: 'Applies to',
  trigger: 'Trigger',
  conditions: 'Conditions',
  actions: 'Actions',
  // Saved views.
  columns: 'Columns',
  filters: 'Filters',
  group_by: 'Group by',
  sort: 'Sort',
  is_shared: 'Shared',
  // Exports.
  rows: 'Rows',
  criteria: 'Criteria',
  // Quote snapshots (quotes.ts snapshotQuote).
  sales_tax: 'Sales tax',
  tax_basis: 'Taxed on',
  // Client records.
  is_active: 'Active',
  billing_entity: 'Billing entity',
  contact_name: 'Contact name',
  contact_email: 'Contact email',
  contact_phone: 'Contact phone',
  billing_email: 'Billing email',
  address: 'Address',
  portal_type: 'Client portal',
  payment_terms: 'Payment terms',
  account_manager: 'Account manager',
  sharepoint_folder: 'SharePoint folder',
  clickup_name: 'ClickUp FM name',
  am: 'AM',
  tl: 'TL',
  atl: 'ATL',
  sales: 'Sales',
  ops_admins: 'Operations Admin',
  tax_materials_only: 'Tax material and equipment only',
  no_sales_tax: 'Don’t charge sales tax',
  total_cost: 'Our cost',
  specs: 'Specs',
  note_to_customer: 'Note to customer',
  summary_pinned: 'Pinned summary',
  grand_total: 'Grand total',
  lines: 'Lines',
};

/**
 * What a quote revision changed. The snapshot's `sections` is the structured
 * record and `lines` its one-string-per-line reading, so listing both would
 * say the same thing twice — the tree is dropped here. Rows written before
 * the snapshots (after = { quote_id, fields }) list the posted keys instead.
 */
export function quoteChanges(before: unknown, after: unknown): SnapshotChange[] {
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  if (!before && Array.isArray(a.fields)) {
    return (a.fields as string[]).map((key) => ({
      key,
      label: snapshotKeyLabel(key),
      from: '',
      to: '',
    }));
  }
  return snapshotChanges(before, after).filter((c) => c.key !== 'sections' && c.key !== 'quote_id');
}

/** A snapshot key as the log prints it: its own label, else its words. */
function snapshotKeyLabel(key: string): string {
  const words = key.replace(/_/g, ' ');
  return SNAPSHOT_KEYS[key] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

export interface SnapshotChange {
  key: string;
  label: string;
  from: string;
  to: string;
}

/** One compact string for a snapshot value: scalars as-is, lists as a count
    (or the items when short), trees as "N entries". */
export function snapshotValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return DASH;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) {
    if (v.length === 0) return 'none';
    if (v.every((x) => typeof x === 'string') && v.length <= 6) return (v as string[]).join(', ');
    return `${v.length} item${v.length === 1 ? '' : 's'}`;
  }
  if (typeof v === 'object') {
    const n = Object.keys(v as object).length;
    return `${n} entr${n === 1 ? 'y' : 'ies'}`;
  }
  return String(v);
}

/** The keys that differ between two admin snapshots, in snapshot order. */
export function snapshotChanges(before: unknown, after: unknown): SnapshotChange[] {
  const b = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  const out: SnapshotChange[] = [];
  for (const key of keys) {
    if (JSON.stringify(b[key]) === JSON.stringify(a[key])) continue;
    // A role's permissions or a person's overrides: one line per action that
    // moved, named as on the Roles screen, instead of "84 entries → 84 entries".
    if (PERM_SNAPSHOT_KEYS.includes(key)) {
      for (const c of permMapChanges(b[key], a[key])) {
        out.push({
          key: `${key}:${c.path}:${c.action}`,
          label: `${c.label} · ${PERM_ACTION_LABELS[c.action]}`,
          from: permGrantWord(c.from),
          to: permGrantWord(c.to),
        });
      }
      continue;
    }
    out.push({
      key,
      label: snapshotKeyLabel(key),
      from: snapshotValue(b[key]),
      to: snapshotValue(a[key]),
    });
  }
  return out;
}

/** 2026-12-23 · what a row recorded with only one side (nothing before, or
    nothing after) holds, without the internal ids. */
export function oneSidedDetails(before: unknown, after: unknown): SnapshotChange[] {
  const row = (after ?? before) as Record<string, unknown> | null;
  // A quote submitted, approved or sent keeps the whole quote: its total and lines.
  const quote = row && typeof row === 'object' ? (row.quote as Record<string, unknown> | null | undefined) : null;
  if (row && quote && typeof quote === 'object') {
    const { quote: _whole, ...rest } = row;
    return [...oneSidedDetails(null, rest), ...snapshotSummary({ grand_total: quote.grand_total, lines: quote.lines })];
  }
  return snapshotSummary(row).filter((c) => c.key !== 'id' && !c.key.endsWith('_id'));
}

/** 2026-12-23 · the values a work order was brought in without, each with its
    reason ("FM: … is not a client on file"). */
export function leftOutOf(after: unknown): string[] {
  const l = after && typeof after === 'object' ? (after as Record<string, unknown>).left_out : null;
  return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

/** A created row has no `before`: list what it was created with, minus the
    name (that is the row's title already). */
export function snapshotSummary(snap: unknown): SnapshotChange[] {
  const s = (snap && typeof snap === 'object' ? snap : {}) as Record<string, unknown>;
  return Object.keys(s)
    .filter((k) => k !== 'name' && s[k] !== null && s[k] !== undefined && s[k] !== '')
    .map((key) => ({
      key,
      label: snapshotKeyLabel(key),
      from: '',
      to: snapshotValue(s[key]),
    }));
}

/** 2026-10-30 (Elise) · the person who requested a status change a manager
    approved. The API adds `requested_by` to such a `status_changed` row
    (AFTER_WITH_REQUESTER_SQL); the row's own actor is the approver. */
export function statusRequesterName(after: unknown): string | null {
  const rq = after && typeof after === 'object' ? (after as Record<string, unknown>).requested_by : null;
  const name = rq && typeof rq === 'object' ? (rq as Record<string, unknown>).name : null;
  return typeof name === 'string' && name.trim() !== '' ? name : null;
}
