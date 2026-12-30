import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  BFI_KEY,
  NO_CHARGE_KEY,
  NO_COST_KEY,
  ON_HOLD_KEY,
  NOT_FULLY_PAID_KEY,
  ECOTRAK_STATUS_KEY,
  CLIENT_PORTAL_TYPE_KEY,
  SCHEDULED_DATE_KEY,
  FINAL_COST_KEY,
  PARTS_REQUIRED_KEY,
  TECH_BUYS_PARTS_KEY,
  VISIT_MIRROR_KEYS,
  ecotrakStatusLabel,
  EMERGENCY_CLEAR_SENTENCE,
  ESCALATION_CLEAR_SENTENCE,
  fieldPermKey,
  mayClearEmergency,
  mayClearEscalation,
  isPreOpsStatus,
} from '@theone/shared';
import { useAuth } from '../../auth/AuthProvider';
import type { ObligationSummary, Phase, WorkOrderDetailV2 } from '../../api/client';
import { getOpsPending, listAttachments } from '../../api/client';
import { DASH, FIELD, dateVal, daysSince, field, isCostOverNte, isEmergency, isEscalated, money, numericDate, str } from '../../lib/fields';
import { EmergencyBadge } from '../EmergencyBadge';
import { EscalatedBadge } from '../EscalatedBadge';
import { useCanEditField, useWoFieldSave } from './fieldEdit';
import { deriveHeaderMeta, resolveMoney } from '../../lib/woDerive';
import { tradeIcon } from '../../lib/tradeIcon';
import { CopyButton } from '../CopyButton';
import { Icon } from '../Icon';
import { ClockChipCluster } from '../obligations/ClockChip';
import { StatusChangeMenu } from '../StatusChangeMenu';
import { StatusPill } from '../StatusPill';
import { PhaseBar } from './PhaseBar';
import { StatusChangeBanner } from './StatusChangeBanner';
import { AcceptanceChip } from './AcceptanceChip';
import { AssignDialog } from './AssignDialog';
import { SharePointFolderChip } from '../SharePointFolderChip';
import { WoName } from './WoName';
import { WoCopyButtons } from './WoCopyButtons';
import { ApprovalReminderButton } from './ApprovalReminderButton';
import { OnHoldButton, OnHoldLine } from './OnHold';
import { ShareWoButton } from './ShareWork';
import { OpsPendingLine } from './OpsPendingLine';
import { PinWoButton } from './PinWoButton';
import { TrashWoButton } from './TrashWoButton';

/** One labelled amount in the worth block. The currency sign is drawn
    separately, smaller and lighter, so label + amount read the way the comp
    has them; an unset amount shows the dash alone. */
function WorthCell({ label, value }: { label: string; value: number | null | undefined }) {
  const set = value != null && Number.isFinite(value);
  return (
    <span className="worth-cell">
      <span className="worth-k">{label}</span>
      <span className={`worth-v${set ? '' : ' is-none'}`}>
        {set && <span className="worth-cur">$</span>}
        {set ? money(value).replace(/^\$/, '') : DASH}
      </span>
    </span>
  );
}

/** Age past which the aging cluster flips to the warn ramp. */
const AGE_WARN_DAYS = 10;

interface WoHeaderProps {
  wo: WorkOrderDetailV2;
  phase: Phase | null;
  /** Days the WO has sat in its current status, from the newest status change. */
  inStatusDays: number | null;
  /** S5 — open obligations on this WO, rendered as clocks beside the aging cells. */
  obligations?: ObligationSummary[];
  /** Clicking a clock chip scrolls the rail's Obligations card into view. */
  onClockClick?: () => void;
  /** Rule 11.2.1: whether the quote carries data (false = missing or empty,
      null/undefined = not known here), so the status menu can tag Quote Ready. */
  quoteFilled?: boolean | null;
  /** 11.2.1 (2026-10-22): the quote's status — null = no quote, undefined =
      not loaded yet. */
  quoteStatus?: string | null;
  /** The record's actions (the More menu), drawn after the header's own buttons. */
  actions?: ReactNode;
  /** Elise, 2026-11-12 · the header folds on every tab but Overview and opens
      again on Overview; the fold button still works on any tab. */
  folded?: boolean;
}

export function WoHeader({ wo, phase, inStatusDays, obligations, onClockClick, quoteFilled, quoteStatus, actions, folded = false }: WoHeaderProps) {
  const meta = deriveHeaderMeta(wo);
  const f = wo.fields ?? {};
  // Rules 2.6.3 / 2.7: where the work order sits on Ecotrak (stamped by the
  // inbound sync); the status menu checks every pick against it.
  const ecotrakLabel = ecotrakStatusLabel(f[ECOTRAK_STATUS_KEY] as string | undefined);
  const age = daysSince(wo.date_received);
  const openPipeline = wo.status.group === 'open' || wo.status.group === 'active';
  const ageWarn = age != null && age >= AGE_WARN_DAYS && openPipeline;
  const sla = numericDate(dateVal(field(f, FIELD.slaDue)));
  // 'Assignee' is the field the list filters on; the older free-text
  // 'Assignee Name TXT' backstops work orders imported before it existed.
  const assignee = str(field(f, FIELD.assignee)) ?? str(field(f, FIELD.assigneeName));
  // Same money rule as the Finances card and the list column: the cost turns
  // the whole block red once it passes the NTE.
  const m = resolveMoney(wo);
  const overNte = isCostOverNte(m.cost, m.nte);
  // M21 (UAT Wave D): fewer chips, each drawn only for someone who may see
  // what it shows — the Cost beside the NTE needs the Cost field's view (the
  // money roles), the Comp chip the Comp field's, the Ecotrak chip a direct
  // status mover (request-mode dispatchers see it on their request instead),
  // the SharePoint chip someone who files to it.
  const { can, actingAs } = useAuth();
  const seesCost = can(fieldPermKey(`fields.${FINAL_COST_KEY}`), 'view');
  const seesComp = can(fieldPermKey('fields.21. Comp'), 'view');
  const movesStatus = can('work_orders/status', 'edit');
  const filesToSharePoint = can('work_orders/attachments', 'create');
  // Rule 2.5.1: the Emergency flag reads red here as in every other view.
  const emergency = isEmergency(f);
  // Rules 7.3.1 / 7.3.3: the Escalated flag reads amber here and everywhere.
  // 2026-11-03 (Elise, 0120): both header flags are everyone's — a work-order
  // viewer with the field's view + edit (0120 grants both to every role) —
  // but only a TL, ATL or AM (Admin, super admins) clears an escalation; for
  // anyone else a raised one draws locked.
  const flagEditable = (key: string) =>
    can('work_orders', 'view') && can(fieldPermKey(key), 'view') && can(fieldPermKey(key), 'edit');
  const escalated = isEscalated(f);
  const escalatedKey = `fields.${FIELD.escalated}`;
  const canEscalate = flagEditable(escalatedKey);
  const canClearEscalation = mayClearEscalation(actingAs?.role, !!actingAs?.is_super_admin);
  const escalateSave = useWoFieldSave(wo.id);
  // 2026-10-27 · the Emergency button beside it, same pattern in red (rule
  // 2.5.1, ticked by hand until the client portals decide it).
  const emergencyKey = `fields.${FIELD.emergency}`;
  const canFlagEmergency = flagEditable(emergencyKey);
  // 2026-11-12 · a dispatcher raises it but cannot clear it.
  const canClearEmergency = mayClearEmergency(actingAs?.role, !!actingAs?.is_super_admin);
  const emergencySave = useWoFieldSave(wo.id);
  // 2026-10-22 · reassign or unassign from the top: the assignee chip opens
  // the dispatcher picker for whoever may edit the Assignee field (the
  // dispatcher tiers are view-only on it, 0039). The write is the ordinary
  // field save — audited, mirrored, scoped, gated by 11.1.1 like any other.
  const assigneeKey = `fields.${FIELD.assignee}`;
  const canAssign = useCanEditField(assigneeKey);
  const [assignOpen, setAssignOpen] = useState(false);
  const assignSave = useWoFieldSave(wo.id, () => setAssignOpen(false));
  // The approved files, from the same cache entry the Photos card draws, so
  // approving a photo takes its step off the Pending line at once.
  const attachments = useQuery({
    queryKey: ['wo-attachments', wo.id],
    queryFn: () => listAttachments(wo.id),
    retry: 0,
  });
  const approvedKinds = attachments.data
    ? attachments.data.items
        .filter((a) => a.has_file && a.review_status === 'approved' && a.kind)
        .map((a) => a.kind as string)
    : null;
  // 11.2.1: Quote Ready needs an approved BEFORE picture (Elise, 2026-12-20;
  // any approved image before that).
  const approvedBeforePhotos = approvedKinds ? approvedKinds.filter((k) => k === 'before').length : null;
  // 2026-12-03 · in Done: what Ops Completed still needs. The API reads it; the
  // key carries what the page knows changes it, so each step filled re-asks.
  // 0213: BFI and Dispatcher Completed show what Ops Completed still needs too.
  const inDone = isPreOpsStatus(wo.status.name);
  const opsQuery = useQuery({
    queryKey: [
      'wo-ops-pending', wo.id, quoteFilled ?? null, quoteStatus ?? null, (approvedKinds ?? []).join(), f[BFI_KEY] ?? null,
      f[VISIT_MIRROR_KEYS.checkedOutAt] ?? null, f[NO_COST_KEY] ?? null, f[NOT_FULLY_PAID_KEY] ?? null,
      f[NO_CHARGE_KEY] ?? null, f[ON_HOLD_KEY] ?? null,
    ],
    queryFn: () => getOpsPending(wo.id),
    enabled: inDone,
    placeholderData: keepPreviousData,
    retry: 0,
  });
  const opsPending = inDone ? opsQuery.data : null;
  // Every work order opens with the full header on Overview (2026-10-20); the
  // fold follows the tab (2026-11-12: folded away from Overview, open on it),
  // and the button overrides it until the next tab change. Not remembered.
  const [collapsed, setCollapsed] = useState(folded);
  useEffect(() => setCollapsed(folded), [folded]);
  // "Request again" on a rejected request re-opens the status menu.
  const statusTriggerRef = useRef<HTMLButtonElement>(null);
  const toggleCollapsed = () => setCollapsed((v) => !v);

  // Who has it and what it is worth: the two things asked about a WO before
  // anything else. Expanded they sit with the other meta chips; folded they
  // move up beside the status so the fold never hides them.
  const whoAndWorth = (
    <>
      {canAssign ? (
        <button
          type="button"
          className={`chip chip-btn${assignee ? '' : ' chip-outline'}`}
          onClick={() => {
            assignSave.clearError();
            setAssignOpen(true);
          }}
          title={assignee ? 'Assignee — click to reassign or unassign' : 'No assignee yet — click to assign'}
        >
          <Icon name="user" size={12} />
          {assignee ?? 'Unassigned'}
          <Icon name="chev-d" size={12} />
        </button>
      ) : (
        <span
          className={`chip${assignee ? '' : ' chip-outline'}`}
          title={assignee ? 'Assignee — the dispatcher handling this work order' : 'No assignee yet'}
        >
          <Icon name="user" size={12} />
          {assignee ?? 'Unassigned'}
        </span>
      )}
      <span
        className={`worth${overNte ? ' is-over' : ''}`}
        title={
          overNte
            ? `Cost ${money(m.cost)} is over the client NTE of ${money(m.nte)}`
            : 'Client NTE (not to exceed) and the cost so far'
        }
      >
        <WorthCell label="Client NTE" value={m.nte} />
        {seesCost && <WorthCell label="Cost" value={m.cost} />}
      </span>
    </>
  );

  return (
    <section className={`card wohead${collapsed ? ' is-collapsed' : ''}${emergency ? ' is-emergency' : ''}${escalated ? ' is-escalated' : ''}`}>
      <div className="wohead-top">
        <div className="wohead-idline">
          {/* Client WO # first (the ClickUp task name), then our WO # (the ClickUp task ID). */}
          <WoName key={wo.id} wo={wo} />
          {emergency && <EmergencyBadge />}
          {escalated && <EscalatedBadge />}
          <span className="extref">
            <span className="extref-k">WO #</span>
            <span className="extref-v">{wo.wo_number}</span>
            <CopyButton value={wo.wo_number} label="Copy WO number" size={12} />
          </span>
        </div>
        <div className="wohead-actions">
          {collapsed && whoAndWorth}
          <StatusPill
            status={wo.status}
            className="pill-lg"
            leading={<span className="pill-dot" aria-hidden="true" />}
          />
          {wo.acceptance && <AcceptanceChip state={wo.acceptance} />}
          {wo.status_change && (
            <StatusChangeBanner
              state={wo.status_change}
              oaDecides={wo.oa_interim === true || wo.assigned_approvals?.includes('status') === true}
              onRequestAgain={() => statusTriggerRef.current?.click()}
            />
          )}
          <StatusChangeMenu
            woId={wo.id}
            current={wo.status}
            forceDirect={wo.oa_interim === true}
            align="right"
            ecotrakStatus={f[ECOTRAK_STATUS_KEY]}
            portalType={f[CLIENT_PORTAL_TYPE_KEY]}
            scheduledDate={f[SCHEDULED_DATE_KEY]}
            gateHints={{
              quoteFilled: quoteFilled ?? null,
              quoteStatus,
              approvedBeforePhotos,
              partsValue: f[PARTS_REQUIRED_KEY] ?? null,
              techBuys: f[TECH_BUYS_PARTS_KEY] ?? null,
              // Rule 11.3.1 from the mirrored keys (the LATEST visit): a hint,
              // the API reads every visit.
              visitComplete: Boolean(f[VISIT_MIRROR_KEYS.checkedInAt] && f[VISIT_MIRROR_KEYS.checkedOutAt]),
              opsPending,
              // The LATEST visit (mirrored keys): checked in and not out = open.
              openVisitTypes: f[VISIT_MIRROR_KEYS.checkedInAt] && !f[VISIT_MIRROR_KEYS.checkedOutAt] ? [f[VISIT_MIRROR_KEYS.visitType]] : [],
            }}
            renderTrigger={({ open, toggle, mode }) => (
              <button
                type="button"
                ref={statusTriggerRef}
                className="btn btn-primary"
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                title={
                  mode === 'request'
                    ? 'Asks a manager to move the status — it changes when they approve'
                    : undefined
                }
              >
                <Icon name={mode === 'request' ? 'send' : 'swap'} size={14} />
                {mode === 'request' ? 'Request status change' : 'Change status'}
              </button>
            )}
          />
          {canFlagEmergency && emergency && !canClearEmergency ? (
            <button
              type="button"
              className="btn is-emergency btn-locked"
              aria-disabled="true"
              aria-pressed
              title={EMERGENCY_CLEAR_SENTENCE}
            >
              <Icon name="lock" size={14} />
              Emergency
            </button>
          ) : canFlagEmergency && (
            <button
              type="button"
              className={`btn${emergency ? ' is-emergency' : ''}`}
              disabled={emergencySave.isPending}
              aria-pressed={emergency}
              onClick={() => emergencySave.mutate({ key: emergencyKey, value: !emergency })}
              title={
                emergency
                  ? 'Clear the emergency flag — the work order stops reading red'
                  : 'Flag this work order as an emergency: red in every view'
              }
            >
              <Icon name="alert" size={14} />
              {emergency ? 'Emergency · Clear' : 'Emergency'}
            </button>
          )}
          {canEscalate && escalated && !canClearEscalation ? (
            <button
              type="button"
              className="btn is-escalated btn-locked"
              aria-disabled="true"
              aria-pressed
              title={ESCALATION_CLEAR_SENTENCE}
            >
              <Icon name="lock" size={14} />
              Escalated
            </button>
          ) : canEscalate && (
            <button
              type="button"
              className={`btn${escalated ? ' is-escalated' : ''}`}
              disabled={escalateSave.isPending}
              aria-pressed={escalated}
              onClick={() => escalateSave.mutate({ key: escalatedKey, value: !escalated })}
              title={
                escalated
                  ? 'Clear the escalation — it leaves the Escalation Tracker and the top of the inbox'
                  : 'Flag this work order as escalated: amber in every view, pinned to the top of the inbox, on the Escalation Tracker'
              }
            >
              <Icon name="alert-circle" size={14} />
              {escalated ? 'Escalated · Clear' : 'Escalation'}
            </button>
          )}
          <OnHoldButton wo={wo} />
          <ApprovalReminderButton woId={wo.id} woNumber={wo.wo_number} />
          {actions}
          <ShareWoButton woId={wo.id} name={wo.ext_name?.trim() || wo.wo_number} />
          <PinWoButton woNumber={wo.wo_number} label={wo.client ?? wo.title ?? null} />
          <WoCopyButtons wo={wo} />
          <TrashWoButton woId={wo.id} woNumber={wo.wo_number} />
          <button
            type="button"
            className="icon-btn wohead-fold"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            title={collapsed ? 'Show the full header' : 'Fold the header to one row'}
            aria-label={collapsed ? 'Show the full header' : 'Fold the header to one row'}
          >
            <Icon name="chev-d" size={14} />
          </button>
        </div>
      </div>

      <OnHoldLine wo={wo} />
      {/* Work orders in Done since before Ops Completed existed owe nothing new. */}
      {opsPending && !opsPending.done_before_ops && <OpsPendingLine woNumber={wo.wo_number} pending={opsPending} />}

      {!collapsed && (
        <>
      <div className="wohead-mid">
        <div className="wohead-meta">
          <span className="wohead-client">{meta.client}</span>
          {meta.store && (
            <>
              <span className="sep-dot">·</span>
              <span>{meta.store}</span>
            </>
          )}
          {meta.location && (
            <>
              <span className="sep-dot">·</span>
              <span>{meta.location}</span>
            </>
          )}
          {meta.trade && (
            <span className="chip">
              <Icon name={tradeIcon(meta.trade)} size={12} />
              {meta.trade}
            </span>
          )}
          {meta.billingEntity && seesComp && <span className="chip chip-accent">{meta.billingEntity}</span>}
          {/* 0071 · the work order's folder in SharePoint, once it exists. */}
          {filesToSharePoint && <SharePointFolderChip kind="work_order" id={wo.id} linkOnly />}
          {ecotrakLabel && movesStatus && (
            <span
              className="chip chip-ecotrak"
              title="Where this work order sits on Ecotrak, as of the last sync (status changes are checked against it)"
            >
              Ecotrak · {ecotrakLabel}
            </span>
          )}
          {whoAndWorth}
        </div>

        <ClockChipCluster items={obligations ?? []} onSelect={onClockClick} />

        <div className="aging">
          <div className="aging-cell">
            <span className="aging-k">Age</span>
            <span className={`aging-v${ageWarn ? ' is-warn' : ''}${age == null ? ' is-none' : ''}`}>
              {ageWarn && <Icon name="alert" size={12} />}
              {age == null ? DASH : `${age}d`}
            </span>
          </div>
          <div className="aging-cell">
            <span className="aging-k">In status</span>
            <span className={`aging-v${inStatusDays == null ? ' is-none' : ''}`}>
              {inStatusDays == null ? DASH : `${inStatusDays}d`}
            </span>
          </div>
          <div className="aging-cell">
            <span className="aging-k">SLA due</span>
            <span className={`aging-v${sla ? '' : ' is-none'}`}>{sla ?? DASH}</span>
          </div>
        </div>
      </div>

      <PhaseBar current={phase} statusName={wo.status.name} visited={wo.steps_visited} />
        </>
      )}
      {assignOpen && (
        <AssignDialog
          woNumber={wo.wo_number}
          client={wo.client ?? null}
          current={assignee ?? null}
          busy={assignSave.isPending}
          error={assignSave.error}
          onAssign={(name) => assignSave.mutate({ key: assigneeKey, value: name })}
          onUnassign={() => assignSave.mutate({ key: assigneeKey, value: null })}
          onCancel={() => setAssignOpen(false)}
        />
      )}
    </section>
  );
}
