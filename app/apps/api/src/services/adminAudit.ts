// Admin-side audit rows — the counterpart of woAudit.ts for everything that is
// NOT a work order: custom-field definitions, statuses and phase groups,
// roles, users and automation rules. Same activity_log table, same reader
// (auditLog.ts), so Admin › Audit log lists them next to the work-order edits
// and the CSV export carries them too.
//
// Row shape, for the readers:
//   entity_type  'field_def' | 'status' | 'status_group' | 'role'
//                | 'principal' | 'automation'
//   entity_id    the row's id — a uuid, or the phase group's text code (0023)
//   action       '<entity>_<verb>', e.g. 'field_def_created', 'status_renamed'
//   field        'fields.<key>' on field_def rows, so filtering the log by a
//                field key shows its definition changes beside its value edits
//   before/after SNAPSHOTS of the row (never a {value} wrapper): every snapshot
//                carries a `name` so the log can print what was touched even
//                after it is renamed or deleted. Deletes leave `after` null;
//                creates leave `before` null.
//
// Called AFTER the write, outside any transaction, like restoreTask — a failed
// log row must not undo an admin change, and the admin services are not
// transactional either.

import { query } from '../db.js';

export type AdminEntity =
  | 'field_def'
  | 'status'
  | 'status_group'
  | 'role'
  | 'principal'
  | 'automation'
  | 'fm_cico_method'
  // The holiday table (0024) — the days the quote clock skips.
  | 'holiday'
  // Saved views of the work-order list (views.ts) — user-owned, not admin, but
  // a "system button" all the same (rule 1.2.1).
  | 'saved_view'
  // A CSV download: one row per file, keyed to the person who pulled it.
  | 'export'
  // A work-order draft in the OP Admin intake (0040, section 14).
  | 'intake_draft'
  // A client rate card (0046).
  | 'contract'
  // An approval band by amount (0047, rule 6.2.3).
  | 'approval_tier'
  // A planned-maintenance schedule (0051).
  | 'pm_schedule'
  // A client-update tracker (0055): its settings, its link, its sends.
  | 'client_update'
  // A vendor or technician record (0057): edits, notes, the blacklist.
  | 'vendor'
  // Admin › Vendors & map (0057): settings, lists, preferred vendors.
  | 'vendor_setting'
  // 0083: the purchasing settings (the PO limit).
  | 'purchasing_setting'
  | 'preferred_vendor'
  // A site (with its buildings, floors and spaces) or an asset (0060).
  | 'site'
  | 'asset'
  // 0062: a client record, an asset management request, a value on the
  // site-type / asset-category lists.
  | 'client'
  | 'asset_request'
  | 'portfolio_list'
  // 0063: a saved create-form template, a sub-category of a trade.
  | 'wo_template'
  | 'wo_subcategory'
  // 0064: a fault / action code, a create-form layout.
  | 'wo_code'
  | 'wo_form_layout'
  // 0065: a service in the catalogue, a job plan.
  | 'service_item'
  | 'job_plan'
  // 0067: tax rates, document templates, cost centers (and their budgets), AFEs.
  | 'tax_rate'
  | 'doc_template'
  | 'cost_center'
  | 'afe'
  // 0068: a question put to the assistant (keyed to its conversation), and a
  // note the assistant has been taught.
  | 'assistant'
  | 'assistant_note'
  // 0071: the SharePoint folder settings (Admin : Settings).
  | 'sharepoint_setting'
  // 0073: the field list of a work-order PDF (Admin › Settings), keyed by kind.
  | 'wo_pdf_layout'
  // 0074: a connector's on / off switch (Admin › Integrations), keyed by its key.
  | 'integration'
  // Audit gaps closed 2026-10-20 (every button, rule 1.2.1): a labor rate
  // (Yoda /QuoteRate), purchasing documents with or without a work order,
  // dashboards and their cards, vendor tasks, daily targets and saved lists.
  | 'labor_rate'
  | 'purchase_request'
  | 'rfq'
  | 'purchase_order'
  | 'dashboard'
  | 'vendor_task'
  | 'vendor_target'
  | 'vendor_saved_view'
  // 0101: a card of the price list (entity, client: trip, markup, rates, fees).
  | 'price_card'
  // 0138: an AI feature's model, daily limit and monthly budget (Dashboard › AI usage), keyed by feature.
  | 'ai_setting'
  // Elise 2026-11-16 · a press of After hours (in the header since 2026-11-17).
  | 'after_hours'
  // 0155: the on-call sheet's settings and each read of it (entity_id 'config' / 'sync').
  | 'on_call'
  // 0276 · a day off added on Client Alerts (entity_id = the day). What is
  // decided about a client there is logged on the client itself.
  | 'client_alert_day_off'
  // 0172 · Admin › Settings › Guided tour (the switch).
  | 'tour'
  // 0209 · an OBI update (Admin › Settings › OBI updates).
  | 'app_update'
  // 0261 · a request sent with Komobi, and Komobi's settings (entity_id 'config').
  | 'holo_ticket'
  | 'holo_setting'
  // 0145: a saved quote template (private, or shared with everyone).
  | 'quote_template';

export type Snapshot = Record<string, unknown> & { name: string };

/**
 * Rule 1.2.1 counts a download as a button. The row names the file, how many
 * rows it held and the criteria it was pulled with — the file itself is not
 * kept. entity_id is the actor: an export belongs to nobody else.
 */
export async function logExport(
  actorId: string,
  action: 'work_orders_exported' | 'audit_log_exported' | 'clickup_changes_exported',
  after: Snapshot,
): Promise<void> {
  await logAdminEvent({ actorId, entity: 'export', entityId: actorId, action, after });
}

export interface AdminEvent {
  actorId: string;
  entity: AdminEntity;
  entityId: string;
  action: string;
  field?: string | null;
  before?: Snapshot | null;
  after?: Snapshot | null;
}

export async function logAdminEvent(e: AdminEvent): Promise<void> {
  await query(
    `INSERT INTO activity_log
       (actor_principal_id, entity_type, entity_id, action, field, before, after)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      e.actorId,
      e.entity,
      e.entityId,
      e.action,
      e.field ?? null,
      e.before ? JSON.stringify(e.before) : null,
      e.after ? JSON.stringify(e.after) : null,
    ],
  );
}

/** True when two snapshots differ anywhere — so a no-op PATCH logs nothing. */
export function snapshotsDiffer(a: Snapshot | null, b: Snapshot | null): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}
