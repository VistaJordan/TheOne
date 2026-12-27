/* Admin Studio — Settings, Automations, Custom fields (incl. the status
   editor), Themes, Trash. All read from real data. Where a section is
   read-only it says so and says why, rather than showing controls that would
   not take effect. */

import { OBI_TIME_ZONE, easternDate, numericInputValue } from '@theone/shared';
import { SubcategoriesCard } from './SubcategoriesCard';
import { CodesCard, FormLayoutsCard } from './WoRecordSettings';
import { FinanceSetupCards } from './FinanceSetupCards';
import { SharePointCard } from './SharePointCard';
import { OnCallCard } from './OnCallCard';
import { GuidedTourCard } from './GuidedTourCard';
import { AppUpdatesCard } from './AppUpdatesCard';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTabState } from '../../hooks/useTabFilters';
import type { KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { AdminShell, AdminEmpty } from './AdminShell';
import { Icon } from '../../components/Icon';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { StatusCircle } from '../../components/StatusCircle';
import { useTheme } from '../../theme/ThemeProvider';
import { useAuth } from '../../auth/AuthProvider';
import { useReorder } from '../../hooks/useReorder';
import { defaultOp, isComplete, isMulti, isValueless, opLabel } from '../../lib/woView';
import { withFieldSections } from '../../lib/woFieldSections';
import {
  ApiRequestError,
  createAdminField,
  createAdminGroup,
  createAdminStatus,
  createAutomation,
  deleteAdminGroup,
  deleteAdminStatus,
  deleteAutomation,
  getAdminSettings,
  getWoFields,
  listAdminFields,
  listAdminWorkflow,
  listAutomationRuns,
  listAutomations,
  listRoles,
  listTrash,
  reorderAdminFields,
  restoreFromTrash,
  restoreManyFromTrash,
  purgeFromTrash,
  updateAdminField,
  updateAdminGroup,
  updateAdminStatus,
  updateAutomation,
  type AdminFieldItem,
  type AdminWorkflowItem,
  type AutomationEntity,
  type AutomationInput,
  type AutomationItem,
  type AutomationTriggerKind,
  type StatusGroupItem,
  type WoFieldDescriptor,
  type WoFieldOption,
  type WoFilterOp,
  type WoFilterRule,
  type WoFieldType,
  deleteCicoMethod,
  listCicoMethods,
  setCicoMethod,
  deleteHoliday,
  listHolidays,
  setHoliday,
  // 0047 · approval tiers by amount (rule 6.2.3).
  createApprovalTier,
  deleteApprovalTier,
  listApprovalTiers,
  updateApprovalTier,
} from '../../api/client';
import {
  APPROVAL_TASK_ACTION_FIELD,
  APPROVAL_TASK_TYPES,
  QUOTE_DUE_HOURS,
  VISIT_METHODS,
  CICO_PORTAL_METHOD,
  CICO_PORTAL_SUGGESTIONS,
  WO_CREATE_MODES,
  WO_CREATE_MODE_LABELS,
  businessDay,
  type WoCreateMode,
  // 0047 · approval tiers by amount (rule 6.2.3).
  APPROVAL_TIER_KINDS,
  APPROVAL_TIER_KIND_LABELS,
  APPROVAL_TIER_KIND_VERBS,
  describeTierBand,
  TIER_SUPER_ADMIN_ONLY,
  enrolmentSentence,
  TRASH_RESTORE_REFUSED,
  type ApprovalTier,
  type ApprovalTierKind,
} from '@theone/shared';

// ══ SETTINGS ═════════════════════════════════════════════════════════════════

export function AdminSettingsPage() {
  const q = useQuery({ queryKey: ['admin-settings'], queryFn: getAdminSettings, retry: 0 });
  const s = q.data;

  return (
    <AdminShell
      title="Settings"
    >
      <div className="adm-settings">
      {q.isLoading && <AdminEmpty icon="sliders" title="Loading settings…" />}
      {q.isError && <AdminEmpty icon="alert" title="Could not load settings" />}

      {s && (
        <div className="setgrid">
          <SetCard title="Authentication" icon="lock">
            <Row k="Mode" v={s.auth.mode === 'entra' ? 'Microsoft Entra ID' : 'Development bypass'}
              tone={s.auth.mode === 'entra' ? 'ok' : 'warn'} />
            {/* M16 (UAT Wave D): what the sign-in code actually does. */}
            <Row k="Access" v={enrolmentSentence(s.auth.allowed_domains ?? [], s.auth.auto_enrol_role_label ?? 'OM Under Probation')} />
            <Row k="Directory" v={s.auth.tenant_id ?? 'Not configured'} mono />
            <Row k="Redirect URI" v={s.auth.redirect_uri ?? '—'} mono />
            <Row k="Session length" v={`${s.auth.session_ttl_hours} hours · ${s.auth.remember_me_days ?? 30} days with Keep me signed in`} />
            {s.auth.mode === 'bypass' && (
              <p className="set-note">
                <Icon name="alert" size={12} />
                {/* One span, not loose text: .set-note is a flex row, so every
                    <code> here would otherwise become its own flex item and
                    the prose between them would wrap a word per line. */}
                <span>
                  Anyone who can reach the API can sign in as any user. Add{' '}
                  <code>ENTRA_TENANT_ID</code>, <code>ENTRA_CLIENT_ID</code> and{' '}
                  <code>ENTRA_CLIENT_SECRET</code> to <code>app/.env</code> to switch on Microsoft
                  sign-in.
                </span>
              </p>
            )}
          </SetCard>

          <SetCard title="Server" icon="radio">
            <Row k="Environment" v={s.server.node_env} />
            <Row k="Web origin" v={s.server.web_origin} mono />
            <Row k="API port" v={String(s.server.api_port)} mono />
            <Row k="Secure cookies" v={s.server.cookie_secure ? 'Yes (HTTPS)' : 'No (plain HTTP)'}
              tone={s.server.cookie_secure ? 'ok' : undefined} />
          </SetCard>

          <SetCard title="Database" icon="package">
            <Row k="Engine" v={s.database.engine} />
            <Row k="Migrations" v={`${s.database.migrations_applied} applied`} />
            <Row k="Latest" v={s.database.latest_migration ?? '—'} mono />
          </SetCard>

          <SetCard title="Contents" icon="grid">
            <Row k="Work orders" v={s.counts.work_orders.toLocaleString()} />
            <Row k="Users" v={String(s.counts.users)} />
            <Row k="Roles" v={String(s.counts.roles)} />
            <Row k="Statuses" v={String(s.counts.statuses)} />
            <Row k="Custom fields" v={String(s.counts.fields)} />
          </SetCard>
        </div>
      )}

      <HolidaysCard />
      {/* 0155 · who is on call (a Google Sheet) and the After hours button. */}
      <OnCallCard />
      {/* 0172 · the walk-through for dispatchers, ATL, TL and AM. */}
      <GuidedTourCard />
      {/* 0209 · post what changed: the popup and Notifications › OBI updates. */}
      <AppUpdatesCard />
      {/* 0071 · folders in the team's SharePoint library per client and work order. */}
      <SharePointCard />
      {/* 0063 · what each trade can be narrowed to on "Add work order". */}
      <SubcategoriesCard />
      {/* 0064 · layouts for the create form; fault and action codes. */}
      <FormLayoutsCard />
      <CodesCard />
      {/* 0067 · tax rates and the templates of printed documents. */}
      <FinanceSetupCards />
      <ApprovalTiersCard />
      </div>
    </AdminShell>
  );
}

/** Approval tiers by amount (0047, rule 6.2.3): the bands of money and the
    roles that may say yes inside each. One table per kind of decision. */
function ApprovalTiersCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-approval-tiers'], queryFn: listApprovalTiers, retry: 0 });
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: listRoles, retry: 0 });
  const roleCodes = [...(rolesQ.data?.items ?? []).map((r) => r.code).filter((c) => c !== 'service'), TIER_SUPER_ADMIN_ONLY];
  const roleText = (code: string) => (code === TIER_SUPER_ADMIN_ONLY ? 'super admins only' : code);
  const items = q.data?.items ?? [];
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<ApprovalTierKind | null>(null);
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [roles, setRoles] = useState<string[]>([]);

  const done = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['admin-approval-tiers'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');
  const create = useMutation({
    mutationFn: (kind: ApprovalTierKind) =>
      createApprovalTier({
        kind,
        label: '',
        min_amount: Number(min) || 0,
        max_amount: max.trim() === '' ? null : Number(max),
        roles,
      }),
    onSuccess: () => {
      done();
      setAdding(null);
      setMin('');
      setMax('');
      setRoles([]);
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; roles: string[] }) => updateApprovalTier(v.id, { roles: v.roles }),
    onSuccess: done,
    onError: fail,
  });
  const del = useMutation({ mutationFn: (id: string) => deleteApprovalTier(id), onSuccess: done, onError: fail });
  const busy = create.isPending || update.isPending || del.isPending;

  const toggleRole = (t: ApprovalTier, code: string) => {
    const next = t.roles.includes(code) ? t.roles.filter((r) => r !== code) : [...t.roles, code];
    update.mutate({ id: t.id, roles: next });
  };

  return (
    <section className="card adm-cico">
      <div className="card-head">
        <Icon name="layers" size={14} />
        <h3 className="card-title">Approval tiers by amount</h3>
      </div>
      <p className="adm-cico-note is-full">
        Each band names the roles that may decide inside it; a band with no roles leaves it to anyone with the base
        permission. Super admins are never restricted. Bands are checked when the decision is made, and the queues lock
        the button with the reason first.
      </p>

      {error && (
        <div className="callout adm-cico-err" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {APPROVAL_TIER_KINDS.map((kind) => {
        const list = items.filter((t) => t.kind === kind).sort((a, b) => a.position - b.position);
        return (
          <div key={kind} className="adm-tier-kind">
            <h4 className="adm-tier-title">
              {APPROVAL_TIER_KIND_LABELS[kind]}
              <span className="card-meta"> · who may {APPROVAL_TIER_KIND_VERBS[kind]}</span>
            </h4>
            <table className="ct adm-tier-table">
              <thead>
                <tr>
                  <th>Band</th>
                  <th>Roles allowed</th>
                  <th className="num" />
                </tr>
              </thead>
              <tbody>
                {list.length === 0 && (
                  <tr className="ct-empty"><td colSpan={3}>No bands: any approver, any amount.</td></tr>
                )}
                {list.map((t) => (
                  <tr key={t.id}>
                    <td><b>{t.label || describeTierBand(t.min_amount, t.max_amount)}</b></td>
                    <td>
                      <div className="adm-tier-roles">
                        {roleCodes.map((code) => (
                          <label key={code} className="ck">
                            <input
                              type="checkbox"
                              checked={t.roles.includes(code)}
                              disabled={busy}
                              onChange={() => toggleRole(t, code)}
                            />
                            <span>{roleText(code)}</span>
                          </label>
                        ))}
                        {t.roles.length === 0 && <span className="hint">anyone with the base permission</span>}
                      </div>
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="afp-act"
                        title="Remove this band"
                        aria-label={`Remove ${t.label}`}
                        disabled={busy}
                        onClick={() => del.mutate(t.id)}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {adding === kind ? (
              <form
                className="adm-cico-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  create.mutate(kind);
                }}
              >
                <label className="field">
                  <span className="lbl">From $</span>
                  <input className="fld" inputMode="decimal" value={min} onChange={(e) => setMin(numericInputValue(e.target.value, { money: true }))} disabled={busy} />
                </label>
                <label className="field">
                  <span className="lbl">Up to $ (blank = no ceiling)</span>
                  <input className="fld" inputMode="decimal" value={max} onChange={(e) => setMax(numericInputValue(e.target.value, { money: true }))} disabled={busy} />
                </label>
                <div className="field adm-cico-detailfield">
                  <span className="lbl">Roles</span>
                  <div className="adm-tier-roles">
                    {roleCodes.map((code) => (
                      <label key={code} className="ck">
                        <input
                          type="checkbox"
                          checked={roles.includes(code)}
                          onChange={(e) => setRoles(e.target.checked ? [...roles, code] : roles.filter((r) => r !== code))}
                        />
                        <span>{roleText(code)}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>Add band</button>
                <button type="button" className="btn btn-sm" onClick={() => setAdding(null)}>Cancel</button>
              </form>
            ) : (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdding(kind)}>
                <Icon name="plus" size={12} /> Add a band
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** The System_Holiday_Table (rule 2.3.2, 0024): the days, besides weekends,
    the quote clock skips. Reuses the check-in-method card's chrome. */
/** How many upcoming holidays the card lists before See all. */
const HOLIDAYS_SHOWN = 3;

function HolidaysCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-holidays'], queryFn: listHolidays, retry: 0 });
  const items = q.data?.items ?? [];
  const today = businessDay();
  const upcoming = items.filter((h) => h.day >= today);
  const past = items.filter((h) => h.day < today);
  const [showPast, setShowPast] = useState(false);
  // The next few only; the rest behind See all, so the card is not a long scroll.
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const shownUpcoming = showAllUpcoming ? upcoming : upcoming.slice(0, HOLIDAYS_SHOWN);

  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['admin-holidays'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');
  const set = useMutation({
    mutationFn: (v: { day: string; name: string }) => setHoliday(v.day, v.name),
    onSuccess: () => { done(); setDay(''); setName(''); },
    onError: fail,
  });
  const del = useMutation({ mutationFn: (d: string) => deleteHoliday(d), onSuccess: done, onError: fail });
  const busy = set.isPending || del.isPending;
  const onFile = new Set(items.map((h) => h.day));

  const dayText = (d: string) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    });

  const rows = (list: typeof items) =>
    list.map((h) => (
      <tr key={h.day} className={h.day < today ? 'is-muted' : undefined}>
        <td><b>{dayText(h.day)}</b></td>
        <td>
          <DetailCell
            key={`${h.day}:${h.name}`}
            value={h.name}
            busy={busy}
            label={`Name of the holiday on ${h.day}`}
            onCommit={(v) => {
              if (v.trim() && v !== h.name) set.mutate({ day: h.day, name: v.trim() });
            }}
          />
        </td>
        <td className="num">
          <button
            type="button"
            className="afp-act"
            title={`Remove ${h.name}`}
            aria-label={`Remove ${h.name}`}
            disabled={busy}
            onClick={() => del.mutate(h.day)}
          >
            <Icon name="trash" size={12} />
          </button>
        </td>
      </tr>
    ));

  return (
    <section className="card adm-cico">
      <div className="card-head">
        <Icon name="clock" size={14} />
        <h3 className="card-title">Holidays</h3>
        <span className="card-meta">{upcoming.length} upcoming</span>
      </div>
      <p className="adm-cico-note is-full">
        The quote clock ({QUOTE_DUE_HOURS} hours from a check-out marked Quote) skips Saturdays,
        Sundays and every day listed here as a whole day. Add the observed weekday when a holiday
        falls on a weekend. Changing a day does not move quote due dates already stamped; they are
        worked out again the next time the visit is edited.
      </p>

      {error && (
        <div className="callout adm-cico-err" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      <form
        className="adm-cico-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (day && name.trim()) set.mutate({ day, name: name.trim() });
        }}
      >
        <label className="field">
          <span className="lbl">Day</span>
          <input className="fld" type="date" value={day} onChange={(e) => setDay(e.target.value)} disabled={busy} />
        </label>
        <label className="field adm-cico-detailfield">
          <span className="lbl">Name</span>
          <input
            className="fld"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || !day || !name.trim()}>
          <Icon name="plus" size={14} />
          {onFile.has(day) ? 'Rename' : 'Add'}
        </button>
      </form>

      {q.isLoading && <div className="empty-flat">Loading…</div>}
      {q.isError && <div className="empty-flat">Could not load the holidays.</div>}
      {!q.isLoading && !q.isError && items.length === 0 && (
        <div className="empty-flat">No holidays on file. The clock skips weekends only.</div>
      )}
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="ct adm-cico-ct">
            <thead>
              <tr>
                <th>Day</th>
                <th>Holiday</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {rows(shownUpcoming)}
              {upcoming.length > HOLIDAYS_SHOWN && (
                <tr>
                  <td colSpan={3}>
                    <button type="button" className="linkbtn" onClick={() => setShowAllUpcoming((v) => !v)}>
                      <Icon name={showAllUpcoming ? 'chev-u' : 'chev-d'} size={12} />
                      {showAllUpcoming ? 'Show fewer' : `See all ${upcoming.length} upcoming`}
                    </button>
                  </td>
                </tr>
              )}
              {past.length > 0 && (
                <tr>
                  <td colSpan={3}>
                    <button type="button" className="linkbtn" onClick={() => setShowPast((v) => !v)}>
                      <Icon name={showPast ? 'chev-u' : 'chev-d'} size={12} />
                      {showPast ? 'Hide' : 'Show'} {past.length} past holiday{past.length === 1 ? '' : 's'}
                    </button>
                  </td>
                </tr>
              )}
              {showPast && rows(past)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SetCard({ title, icon, children }: { title: string; icon: 'lock' | 'radio' | 'package' | 'grid'; children: React.ReactNode }) {
  return (
    <section className="card set-card">
      <div className="card-head">
        <Icon name={icon} size={14} />
        <h3 className="card-title">{title}</h3>
      </div>
      <dl className="set-list">{children}</dl>
    </section>
  );
}

function Row({ k, v, mono, tone }: { k: string; v: string; mono?: boolean; tone?: 'ok' | 'warn' }) {
  return (
    <div className="set-row">
      <dt>{k}</dt>
      <dd className={`${mono ? 'mono ' : ''}${tone ? `is-${tone}` : ''}`}>{v}</dd>
    </div>
  );
}

// ══ STATUS EDITOR — the status engine (rename / add / delete, plus phases) ═══
// Lived on its own "Workflows" tab until Automations took that slot; now
// embedded at the bottom of Custom fields — statuses are vocabulary, like
// fields, and Automations is where behaviour lives.

/** The two statuses the dashboard KPI tiles still match by NAME (kpis.ts). */
const KPI_STATUS_NAMES = ['Waiting for Approval', 'Ready to Invoice'];

function StatusEditor() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-workflow'], queryFn: listAdminWorkflow, retry: 0 });
  const items = q.data?.items ?? [];
  const groups = q.data?.groups ?? [];

  const [error, setError] = useState<string | null>(null);
  const [addingPhase, setAddingPhase] = useState(false);
  const [confirm, setConfirm] = useState<
    | { kind: 'status'; id: string; name: string }
    | { kind: 'group'; code: string; label: string }
    | null
  >(null);

  const done = () => {
    setError(null);
    // Every surface that renders statuses re-reads: this page, the change-status
    // menus, the list tabs, the filter catalogue, the pills, the KPI tiles.
    for (const key of ['admin-workflow', 'statuses', 'status-groups', 'wo-fields', 'work-orders', 'kpis']) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');

  const patchStatusM = useMutation({
    mutationFn: (v: { id: string; input: { name?: string; color?: string; request_hidden?: boolean } }) =>
      updateAdminStatus(v.id, v.input),
    onSuccess: done,
    onError: fail,
  });
  const createStatusM = useMutation({
    mutationFn: (v: { name: string; group: string; color: string }) => createAdminStatus(v),
    onSuccess: done,
    onError: fail,
  });
  const deleteStatusM = useMutation({
    mutationFn: (id: string) => deleteAdminStatus(id),
    onSuccess: done,
    onError: fail,
    onSettled: () => setConfirm(null),
  });
  const createGroupM = useMutation({
    mutationFn: (label: string) => createAdminGroup(label),
    onSuccess: () => { done(); setAddingPhase(false); },
    onError: fail,
  });
  const renameGroupM = useMutation({
    mutationFn: (v: { code: string; label: string }) => updateAdminGroup(v.code, v.label),
    onSuccess: done,
    onError: fail,
  });
  const deleteGroupM = useMutation({
    mutationFn: (code: string) => deleteAdminGroup(code),
    onSuccess: done,
    onError: fail,
    onSettled: () => setConfirm(null),
  });

  const busy =
    patchStatusM.isPending || createStatusM.isPending || deleteStatusM.isPending ||
    createGroupM.isPending || renameGroupM.isPending || deleteGroupM.isPending;

  return (
    <>
      <div className="adm-subsec">
        <div className="adm-subsec-text">
          <h3 className="adm-subsec-title">Statuses</h3>
          <p className="adm-sub">
            The {items.length}-status pipeline every work order moves through, in order — rename,
            recolor, add or retire statuses per phase. Changes apply everywhere immediately
            (menus, tabs, filters, pills). Two dashboard tiles still match statuses by name
            (<i>Waiting for Approval</i>, <i>Ready to Invoice</i>), so renaming those empties
            their tiles.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => setAddingPhase((v) => !v)}>
          <Icon name="plus" size={14} />
          New phase
        </button>
      </div>

      {error && (
        <div className="callout" style={{ marginBottom: 16 }} role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {addingPhase && (
        <NewPhaseForm
          busy={createGroupM.isPending}
          onCancel={() => setAddingPhase(false)}
          onSubmit={(label) => createGroupM.mutate(label)}
        />
      )}

      {q.isLoading && <AdminEmpty icon="swap" title="Loading pipeline…" />}
      {q.isError && <AdminEmpty icon="alert" title="Could not load the pipeline" />}

      {groups.map((g) => (
        <WfGroupCard
          key={g.code}
          group={g}
          rows={items.filter((s) => s.status_group === g.code)}
          busy={busy}
          onRenameGroup={(label) => renameGroupM.mutate({ code: g.code, label })}
          onDeleteGroup={() => setConfirm({ kind: 'group', code: g.code, label: g.label })}
          onRenameStatus={(id, name) => patchStatusM.mutate({ id, input: { name } })}
          onRecolorStatus={(id, color) => patchStatusM.mutate({ id, input: { color } })}
          onRequestHiddenStatus={(id, request_hidden) => patchStatusM.mutate({ id, input: { request_hidden } })}
          onDeleteStatus={(id, name) => setConfirm({ kind: 'status', id, name })}
          onAddStatus={(name, color) => createStatusM.mutate({ name, group: g.code, color })}
        />
      ))}

      {confirm?.kind === 'status' && (
        <ConfirmDialog
          title={`Delete the “${confirm.name}” status?`}
          message="It disappears from every status menu. Work orders are unaffected — a status can only be deleted while none sit at it."
          confirmLabel="Delete status"
          busyLabel="Deleting…"
          danger
          busy={deleteStatusM.isPending}
          onCancel={() => setConfirm(null)}
          onConfirm={() => deleteStatusM.mutate(confirm.id)}
        />
      )}
      {confirm?.kind === 'group' && (
        <ConfirmDialog
          title={`Delete the “${confirm.label}” phase?`}
          message="Only an empty phase can be deleted; the built-in four cannot."
          confirmLabel="Delete phase"
          busyLabel="Deleting…"
          danger
          busy={deleteGroupM.isPending}
          onCancel={() => setConfirm(null)}
          onConfirm={() => deleteGroupM.mutate(confirm.code)}
        />
      )}
    </>
  );
}

// ══ AUTOMATIONS — the rules engine (When → If → Then) ════════════════════════
// The builder writes the same vocabulary the server validates: triggers and
// actions name catalogue fields, conditions are the list's own FilterSet.

/** Fields that never fire a trigger: derived or write-once bookkeeping. */
const UNTRIGGERABLE = new Set(['age_days', 'created_at', 'updated_at', 'wo_number', 'status_group']);

/** Custom-field subtypes an action cannot write (same rule as the inline editor). */
const UNSETTABLE_SUBTYPES = new Set(['formula', 'attachment']);

function fieldLabel(key: string, fields: WoFieldDescriptor[]): string {
  return fields.find((f) => f.key === key)?.label ?? key.replace(/^fields\./, '');
}

/** "10 min" / "2 hours" / "3 days" — the largest unit that divides cleanly. */
function fmtDelay(minutes: number): string {
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return `${d} day${d === 1 ? '' : 's'}`;
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  return `${minutes} min`;
}

/** How the trigger's numeric "to" comparison reads in a sentence. */
const TO_OP_PHRASE: Record<string, string> = {
  gt: 'to more than',
  gte: 'to at least',
  lt: 'to less than',
  lte: 'to at most',
};

/** How an approval-task action reads in a sentence. */
function approvalPhrase(type: string | null, role: string | null | undefined): string {
  const label = APPROVAL_TASK_TYPES.find((x) => x.code === type)?.label ?? 'approval';
  return `raise an ${label} task${role ? ` for ${role}` : ''}`;
}

/** The card's one-line reading of a rule: when — if — then. */
function summarize(a: AutomationItem, fields: WoFieldDescriptor[]): string {
  const t = a.trigger;
  const toPhrase = t.to_field
    ? ` ${TO_OP_PHRASE[t.to_op ?? ''] ?? 'to the same as'} ${fieldLabel(t.to_field, fields)}`
    : t.to
      ? ` ${TO_OP_PHRASE[t.to_op ?? ''] ?? 'to'} “${t.to}”`
      : '';
  const base =
    t.kind === 'manual'
      ? 'When work orders are enrolled from the list'
      : t.kind === 'created'
        ? 'When a work order is created'
        : t.field
          ? `When ${fieldLabel(t.field, fields)} changes${toPhrase}`
          : 'When any field changes';
  const when = t.delay_minutes ? `${base} — wait ${fmtDelay(t.delay_minutes)}` : base;
  const n = a.conditions?.rules?.length ?? 0;
  const iff = n > 0 ? ` — if ${n === 1 ? '1 condition matches' : `${n} conditions match`}` : '';
  const then = a.actions
    .map((x) =>
      x.kind === 'approval_task' || x.field === APPROVAL_TASK_ACTION_FIELD
        ? approvalPhrase(x.value, x.assign_role)
        : x.value === null || x.value === ''
          ? `clear ${fieldLabel(x.field, fields)}`
          : `set ${fieldLabel(x.field, fields)} to “${x.value}”`,
    )
    .join(', ');
  return then ? `${when}${iff} — ${then}` : `${when}${iff}`;
}

export function AdminAutomationsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-automations'], queryFn: listAutomations, retry: 0 });
  const catQ = useQuery({ queryKey: ['wo-fields'], queryFn: getWoFields, retry: 0 });
  const items = q.data?.items ?? [];
  // Custom fields arrive from the API as one flat "Custom field" group. Regroup
  // them under the All-fields tab's own sections so a field is looked for in
  // the same place here as on the work order.
  const fields = useMemo(() => withFieldSections(catQ.data?.fields ?? []), [catQ.data]);
  const opsByType = catQ.data?.ops_by_type;

  const [editing, setEditing] = useState<AutomationItem | 'new' | null>(null);
  const [confirm, setConfirm] = useState<AutomationItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ?rule=<id> — where an audit-trail entry that names an automation lands.
  // The card is scrolled to, flashed, and opened on its run log, so arriving
  // here answers "which rule did that, and what else has it done".
  const [params, setParams] = useSearchParams();
  const focusId = params.get('rule');

  const done = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['admin-automations'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');

  const createM = useMutation({
    mutationFn: createAutomation,
    onSuccess: () => { done(); setEditing(null); },
    onError: fail,
  });
  const updateM = useMutation({
    mutationFn: (v: { id: string; input: Partial<AutomationInput> }) =>
      updateAutomation(v.id, v.input),
    onSuccess: () => { done(); setEditing(null); },
    onError: fail,
  });
  const toggleM = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) =>
      updateAutomation(v.id, { enabled: v.enabled }),
    onSuccess: done,
    onError: fail,
  });
  const deleteM = useMutation({
    mutationFn: (id: string) => deleteAutomation(id),
    onSuccess: done,
    onError: fail,
    onSettled: () => setConfirm(null),
  });

  const busy = createM.isPending || updateM.isPending;

  return (
    <AdminShell
      title="Automations"
      actions={
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setEditing(editing === 'new' ? null : 'new')}
        >
          <Icon name="plus" size={14} />
          New automation
        </button>
      }
    >
      {/* One column for every part of the page — the builder, the empty state
          and the list are the same width because they share it, rather than
          each carrying a cap of its own to keep in step. */}
      <div className="auto-col">
      {error && (
        <div className="callout" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {editing && (
        <AutomationBuilder
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          fields={fields}
          opsByType={opsByType}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(input) => {
            if (editing === 'new') createM.mutate(input);
            else updateM.mutate({ id: editing.id, input });
          }}
        />
      )}

      {q.isLoading && <AdminEmpty icon="zap" title="Loading automations…" />}
      {q.isError && <AdminEmpty icon="alert" title="Could not load automations" />}

      {!q.isLoading && !q.isError && items.length === 0 && !editing && (
        <AdminEmpty icon="zap" title="No automations yet" />
      )}

      <div className="auto-list">
        {items.map((a) => (
          <AutomationCard
            key={a.id}
            a={a}
            fields={fields}
            focused={a.id === focusId}
            onFocused={() => {
              // Consume the parameter once the card has taken it, so a reload
              // (or a later toggle) does not re-flash.
              params.delete('rule');
              setParams(params, { replace: true });
            }}
            busy={toggleM.isPending}
            onToggle={(enabled) => toggleM.mutate({ id: a.id, enabled })}
            onEdit={() => setEditing(a)}
            onDelete={() => setConfirm(a)}
          />
        ))}
      </div>
      </div>

      {confirm && (
        <ConfirmDialog
          title={`Delete the “${confirm.name}” automation?`}
          message="The rule stops firing immediately and its run history is deleted with it. Changes it already made to work orders stay."
          confirmLabel="Delete automation"
          busyLabel="Deleting…"
          danger
          busy={deleteM.isPending}
          onCancel={() => setConfirm(null)}
          onConfirm={() => deleteM.mutate(confirm.id)}
        />
      )}
    </AdminShell>
  );
}

function AutomationCard({ a, fields, busy, focused, onFocused, onToggle, onEdit, onDelete }: {
  a: AutomationItem;
  fields: WoFieldDescriptor[];
  busy: boolean;
  /** Arrived here from an audit entry naming this rule. */
  focused?: boolean;
  onFocused?: () => void;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [showRuns, setShowRuns] = useState(false);
  // The highlight outlives the ?rule= parameter — that is cleared as soon as it
  // is read, so the flash is held here instead and fades on its own.
  const [flash, setFlash] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!focused) return;
    setShowRuns(true);
    setFlash(true);
    ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    onFocused?.();
    const t = window.setTimeout(() => setFlash(false), 2400);
    return () => window.clearTimeout(t);
    // Only on arrival: onFocused clears the parameter, so this cannot loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused]);

  return (
    <section ref={ref} className={`card auto-card${a.enabled ? '' : ' is-off'}${flash ? ' is-focused' : ''}`}>
      <div className="card-head">
        <label className="sw" title={a.enabled ? 'On — click to pause' : 'Paused — click to enable'}>
          <input
            type="checkbox"
            checked={a.enabled}
            disabled={busy}
            onChange={(e) => onToggle(e.target.checked)}
            aria-label={`${a.name} is ${a.enabled ? 'on' : 'paused'}`}
          />
          <span className="sw-track" aria-hidden="true" />
        </label>
        <div className="auto-title">
          <strong>
            {a.name}
            {a.trigger.kind === 'manual' && <span className="chip chip-sm auto-chip">Manual</span>}
          </strong>
          <small>{summarize(a, fields)}</small>
        </div>
        <button
          type="button"
          className="linkbtn push"
          aria-expanded={showRuns}
          onClick={() => setShowRuns((v) => !v)}
        >
          {a.run_count} run{a.run_count === 1 ? '' : 's'} {showRuns ? '▴' : '▾'}
        </button>
        <button type="button" className="fedit" title={`Edit ${a.name}`} onClick={onEdit}>
          <Icon name="pencil" size={12} />
        </button>
        <button type="button" className="wf-x" title={`Delete ${a.name}`} onClick={onDelete}>
          <Icon name="trash" size={14} />
        </button>
      </div>
      {showRuns && <RunLog id={a.id} fields={fields} />}
    </section>
  );
}

function RunLog({ id, fields }: { id: string; fields: WoFieldDescriptor[] }) {
  const q = useQuery({
    queryKey: ['automation-runs', id],
    queryFn: () => listAutomationRuns(id),
    retry: 0,
  });
  const items = q.data?.items ?? [];

  const describe = (r: (typeof items)[number]): string => {
    const d = (r.detail ?? {}) as {
      applied?: { field: string; value: string | null }[];
      message?: string;
    };
    if (r.outcome === 'error') return d.message ?? 'Failed';
    if (r.outcome === 'skipped') return d.message ?? 'Skipped — conditions no longer matched';
    return (d.applied ?? [])
      .map((x) =>
        x.field === APPROVAL_TASK_ACTION_FIELD
          ? `raised ${approvalPhrase(x.value, null).replace(/^raise /, '')}${x.value?.includes('refreshed') ? ' (refreshed the open task)' : ''}`
          : x.value === null
            ? `cleared ${fieldLabel(x.field, fields)}`
            : `${fieldLabel(x.field, fields)} → ${x.value}`,
      )
      .join(' · ') || 'Applied';
  };

  return (
    <div className="auto-runs">
      {q.isLoading && <span className="faint">Loading runs…</span>}
      {q.isError && <span className="faint">Could not load the run log.</span>}
      {!q.isLoading && !q.isError && items.length === 0 && (
        <span className="faint">This automation has not run yet.</span>
      )}
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="ct">
            <thead>
              <tr><th>When</th><th>Work order</th><th>Result</th></tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="faint">{easternDate(r.created_at).toLocaleString('en-US', { timeZone: OBI_TIME_ZONE })}</td>
                  <td>
                    {r.wo_number
                      ? (
                        <Link
                          className="wo-num wo-num-link"
                          to={`/work-orders/${encodeURIComponent(r.wo_number)}`}
                        >
                          {r.wo_number}
                        </Link>
                      )
                      : <span className="wo-num">—</span>}
                  </td>
                  <td className={
                    r.outcome === 'error' ? 'auto-run-err'
                      : r.outcome === 'skipped' ? 'faint'
                        : undefined
                  }>
                    {describe(r)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── The builder: a step-by-step wizard (HubSpot-style) ───────────────────────
// Trigger → Applies to → Conditions → Actions. Completed steps are clickable
// in the stepper.

interface RuleDraft { field: string; op: WoFilterOp; value: string; join: 'and' | 'or' }

/** Drafts → the wire shape. Incomplete rows are dropped, so the joins that
    survive are the survivors' own; the first one is ignored either way (it has
    nothing before it). `match` is derived rather than stored: the joins are the
    truth now, but anything reading only `match` still gets a fair answer. */
function condsOf(rules: RuleDraft[]): { match: 'all' | 'any'; rules: WoFilterRule[] } {
  const kept = rules
    .filter((r) => r.field)
    .map((r): WoFilterRule => {
      const base = { field: r.field, op: r.op, join: r.join };
      if (isValueless(r.op)) return base;
      if (isMulti(r.op) || r.op === 'between') {
        return { ...base, value: r.value.split(',').map((s) => s.trim()).filter(Boolean) };
      }
      return { ...base, value: r.value };
    })
    .filter(isComplete);
  const allOr = kept.length > 1 && kept.slice(1).every((r) => r.join === 'or');
  return { match: allOr ? 'any' : 'all', rules: kept };
}

/** The connector between two condition rows, and the control that sets it. */
function JoinToggle({ value, onChange }: {
  value: 'and' | 'or';
  onChange: (v: 'and' | 'or') => void;
}) {
  return (
    <span className="auto-join" role="radiogroup" aria-label="Join with the condition above">
      {(['and', 'or'] as const).map((j) => (
        <button
          key={j}
          type="button"
          role="radio"
          aria-checked={value === j}
          className={`auto-join-btn${value === j ? ' is-on' : ''}`}
          onClick={() => onChange(j)}
        >
          {j.toUpperCase()}
        </button>
      ))}
    </span>
  );
}
/** 'set_field': field + value. 'approval_task': value = the task type, and
    assign_role = the role code whose inbox it lands in ('' = any approver). */
interface ActionDraft {
  kind: 'set_field' | 'approval_task';
  field: string;
  value: string;
  assign_role: string;
}

const NEW_ACTION: ActionDraft = { kind: 'set_field', field: '', value: '', assign_role: '' };

const BUILDER_STEPS = ['Trigger', 'Applies to', 'Conditions', 'Actions'] as const;

function AutomationBuilder({ initial, fields, opsByType, busy, onCancel, onSave }: {
  initial: AutomationItem | null;
  fields: WoFieldDescriptor[];
  opsByType?: Record<WoFieldType, WoFilterOp[]>;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: AutomationInput) => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(initial?.name ?? '');
  const [entity, setEntity] = useState<AutomationEntity>(initial?.entity ?? 'work_order');
  const [kind, setKind] = useState<AutomationTriggerKind>(initial?.trigger.kind ?? 'changed');
  const [trigField, setTrigField] = useState(initial?.trigger.field ?? '');
  const [trigTo, setTrigTo] = useState(initial?.trigger.to ?? '');
  const [trigToOp, setTrigToOp] = useState<string>(initial?.trigger.to_op ?? 'eq');
  // The numeric comparison is against a typed value or against another
  // field's current value ("Cost changed to more than NTE").
  const [trigCmp, setTrigCmp] = useState<'value' | 'field'>(initial?.trigger.to_field ? 'field' : 'value');
  const [trigToField, setTrigToField] = useState(initial?.trigger.to_field ?? '');
  // Roles, for the approval-task action's lane picker. The automations editor
  // may not have Admin › Roles; a 403 falls back to typing the code.
  const rolesQ = useQuery({ queryKey: ['admin-roles'], queryFn: listRoles, retry: 0 });
  const roles = rolesQ.data?.items ?? [];
  const [rules, setRules] = useState<RuleDraft[]>(
    (initial?.conditions?.rules ?? []).map((r) => ({
      field: r.field,
      op: r.op,
      value: Array.isArray(r.value) ? r.value.join(', ') : String(r.value ?? ''),
      // Rules saved before mixed conditions existed carry no join of their own:
      // the set-wide `match` was the connector, so it becomes every row's.
      join: r.join ?? (initial?.conditions?.match === 'any' ? 'or' : 'and'),
    })),
  );
  const [actions, setActions] = useState<ActionDraft[]>(
    initial
      ? initial.actions.map((x) => ({
          kind: x.kind === 'approval_task' || x.field === APPROVAL_TASK_ACTION_FIELD ? 'approval_task' : 'set_field',
          field: x.field,
          value: x.value ?? '',
          assign_role: x.assign_role ?? '',
        }))
      : [{ ...NEW_ACTION, field: 'status' }],
  );

  const triggerFields = fields.filter((f) => !UNTRIGGERABLE.has(f.key));
  const actionFields = fields.filter(
    (f) =>
      f.key === 'status' ||
      f.key === 'priority' ||
      (f.custom && !UNSETTABLE_SUBTYPES.has(f.subtype ?? '')),
  );
  const byKey = (key: string) => fields.find((f) => f.key === key);

  const setRule = (i: number, patch: Partial<RuleDraft>) =>
    setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  // Consecutive ANDs are one bracket; an OR starts the next. The same grouping
  // the compiler applies (woFields.ts compileFilters), so the brackets drawn
  // here are the brackets that run.
  const condGroups: number[][] = [];
  rules.forEach((r, i) => {
    if (i === 0 || r.join === 'or') condGroups.push([i]);
    else condGroups[condGroups.length - 1].push(i);
  });
  const setAction = (i: number, patch: Partial<ActionDraft>) =>
    setActions(actions.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  // The numeric "to" comparison only means something on a money/number field.
  const trigFieldType = fields.find((f) => f.key === trigField)?.type;
  const trigIsNumeric = trigFieldType === 'money' || trigFieldType === 'number';
  // The other side of a field-to-field comparison: any OTHER numeric field.
  const numericFields = triggerFields.filter(
    (f) => (f.type === 'money' || f.type === 'number') && f.key !== trigField,
  );

  const build = (): AutomationInput => {
    const hasToField =
      kind === 'changed' && !!trigField && trigIsNumeric && trigCmp === 'field' && trigToField !== '';
    const hasTo = kind === 'changed' && !!trigField && !hasToField && trigTo.trim() !== '';
    return {
      name: name.trim(),
      entity,
      trigger: {
        kind,
        field: kind === 'changed' && trigField ? trigField : null,
        to: hasTo ? trigTo.trim() : null,
        to_op: (hasTo || hasToField) && trigIsNumeric && trigToOp !== 'eq'
          ? (trigToOp as 'gt' | 'gte' | 'lt' | 'lte')
          : null,
        to_field: hasToField ? trigToField : null,
        delay_minutes: null,
      },
    conditions: condsOf(rules),
      actions: actions
        .filter((a) => (a.kind === 'approval_task' ? a.value : a.field))
        .map((a) =>
          a.kind === 'approval_task'
            ? {
                kind: 'approval_task' as const,
                field: APPROVAL_TASK_ACTION_FIELD,
                value: a.value,
                assign_role: a.assign_role.trim() || null,
              }
            : { field: a.field, value: a.value.trim() === '' ? null : a.value },
        ),
    };
  };

  const actionsValid =
    actions.some((a) => (a.kind === 'approval_task' ? a.value : a.field)) &&
    // A status action with no target status is half-written, not a "clear".
    actions.every((a) => a.kind === 'approval_task' || a.field !== 'status' || a.value.trim() !== '');
  const valid = name.trim().length > 0 && actionsValid;

  const last = step === BUILDER_STEPS.length - 1;

  return (
    <section className="card adm-form auto-builder">
      <div className="card-head">
        <h3 className="card-title">{initial ? `Edit “${initial.name}”` : 'New automation'}</h3>
        <span className="card-meta">Step {step + 1} of {BUILDER_STEPS.length} — {BUILDER_STEPS[step]}</span>
      </div>
      <div className="card-pad">
        <div className="field">
          <label className="lbl" htmlFor="au-name">Name <span className="req">*</span></label>
          <input
            className="fld" id="au-name" type="text"
            value={name} onChange={(e) => setName(e.target.value)}
          />
        </div>

        <ol className="auto-stepper">
          {BUILDER_STEPS.map((label, i) => (
            <li key={label} className={i === step ? 'is-current' : i < step ? 'is-done' : ''}>
              {/* Completed steps reopen on click; future ones wait their turn. */}
              <button type="button" disabled={i > step} onClick={() => setStep(i)}>
                <span className="auto-step-dot">{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
                {label}
              </button>
            </li>
          ))}
        </ol>
        {step === 0 && (
          <>
            <div className="auto-tiles">
              <TileBtn
                icon="zap" label="A work order is created"
                hint="Fires the moment a new record lands — created in the app or by CSV import"
                active={kind === 'created'} onClick={() => setKind('created')}
              />
              <TileBtn
                icon="swap" label="A field changes"
                hint="Any field, or one specific field — optionally only when it changes to a specific value"
                active={kind === 'changed'} onClick={() => setKind('changed')}
              />
              <TileBtn
                icon="user" label="Manually enrolled"
                hint="Never fires on its own — select work orders in the list and press Enroll"
                active={kind === 'manual'} onClick={() => setKind('manual')}
              />
            </div>

            {kind === 'changed' && (
              <div className="auto-row auto-row-when">
                <FieldSelect
                  fields={triggerFields}
                  value={trigField}
                  anyLabel="Any field"
                  ariaLabel="Which field"
                  onChange={(v) => {
                    setTrigField(v); setTrigTo(''); setTrigToOp('eq');
                    setTrigCmp('value'); setTrigToField('');
                  }}
                />
                {trigField && trigIsNumeric && (
                  <select
                    className="fld fld-sm" value={trigToOp}
                    aria-label="How the new value compares"
                    onChange={(e) => setTrigToOp(e.target.value)}
                  >
                    <option value="eq">to exactly</option>
                    <option value="gt">to more than</option>
                    <option value="gte">to at least</option>
                    <option value="lt">to less than</option>
                    <option value="lte">to at most</option>
                  </select>
                )}
                {/* A number can be tested against a typed amount or against
                    another field on the same work order — "Cost changed to
                    more than NTE" is rule 1.5.2. */}
                {trigField && trigIsNumeric && (
                  <select
                    className="fld fld-sm" value={trigCmp}
                    aria-label="Compare against a value or another field"
                    onChange={(e) => {
                      setTrigCmp(e.target.value as 'value' | 'field');
                      setTrigTo(''); setTrigToField('');
                    }}
                  >
                    <option value="value">an amount</option>
                    <option value="field">another field</option>
                  </select>
                )}
                {trigField && trigIsNumeric && trigCmp === 'field' && (
                  <FieldSelect
                    fields={numericFields}
                    value={trigToField}
                    anyLabel="Pick the field to compare with…"
                    ariaLabel="Field to compare against"
                    onChange={setTrigToField}
                  />
                )}
                {trigField && !(trigIsNumeric && trigCmp === 'field') && (
                  <ValueControl
                    desc={byKey(trigField)}
                    value={trigTo}
                    emptyLabel="to any value"
                    placeholder={trigIsNumeric ? 'any amount' : 'to any value'}
                    onChange={setTrigTo}
                  />
                )}
              </div>
            )}
          </>
        )}

        {step === 1 && (
          <div className="auto-tiles">
            <TileBtn
              icon="clipboard" label="Work orders"
              hint="The live record type — statuses, priority and every custom field"
              active={entity === 'work_order'} onClick={() => setEntity('work_order')}
            />
            <TileBtn icon="truck" label="Vendors" hint="Arrives with the Vendors module" disabled />
            <TileBtn icon="file" label="Quotes" hint="Arrives when quote automations go live" disabled />
            <TileBtn icon="dollar" label="Invoices" hint="Arrives with the Invoicing module" disabled />
          </div>
        )}

        {step === 2 && (
        <div className="auto-step">
          <span className="auto-kicker">
            If
            {condGroups.length > 1 && (
              <span className="auto-match-note">
                AND binds before OR — the brackets show what runs
              </span>
            )}
          </span>
          {condGroups.map((g, gi) => (
            <Fragment key={`g${gi}`}>
              {/* Between brackets the connector is always OR; flipping it to
                  AND merges this row back into the bracket above. */}
              {gi > 0 && <JoinToggle value="or" onChange={(v) => setRule(g[0], { join: v })} />}
              {/* A bracket is only drawn where there is something to bracket. */}
              <div className={`auto-cgroup${g.length > 1 ? ' is-multi' : ''}`}>
                {g.map((i, j) => {
                  const r = rules[i];
                  const f = byKey(r.field);
                  const allowed = f && opsByType ? opsByType[f.type] : [];
                  return (
                    <Fragment key={i}>
                      {j > 0 && (
                        <JoinToggle value="and" onChange={(v) => setRule(i, { join: v })} />
                      )}
                <div className="auto-row">
                <FieldSelect
                  fields={fields}
                  value={r.field}
                  anyLabel="Pick a field…"
                  ariaLabel={`Condition ${i + 1} field`}
                  onChange={(v) => {
                    const nf = byKey(v);
                    setRule(i, {
                      field: v,
                      op: nf && opsByType ? defaultOp(nf.type, opsByType[nf.type]) : 'eq',
                      value: '',
                    });
                  }}
                />
                {f && (
                  <select
                    className="fld fld-sm" value={r.op} aria-label={`Condition ${i + 1} test`}
                    onChange={(e) => setRule(i, { op: e.target.value as WoFilterOp, value: '' })}
                  >
                    {allowed.map((op) => (
                      <option key={op} value={op}>{opLabel(op, f.type)}</option>
                    ))}
                  </select>
                )}
                {f && !isValueless(r.op) && (
                  isMulti(r.op) || r.op === 'between' ? (
                    <input
                      className="fld fld-sm"
                      value={r.value}
                      placeholder={r.op === 'between' ? 'low, high' : 'value, value, …'}
                      aria-label={`Condition ${i + 1} values`}
                      onChange={(e) => setRule(i, { value: e.target.value })}
                    />
                  ) : (
                    <ValueControl
                      desc={f}
                      value={r.value}
                      placeholder="value"
                      ariaLabel={`Condition ${i + 1} value`}
                      onChange={(v) => setRule(i, { value: v })}
                    />
                  )
                )}
                <button
                  type="button" className="wf-x" title="Remove this condition"
                  onClick={() => setRules(rules.filter((_, j) => j !== i))}
                >
                  <Icon name="x" size={14} />
                </button>
                </div>
                    </Fragment>
                  );
                })}
              </div>
            </Fragment>
          ))}
          <button
            type="button" className="linkbtn auto-add"
            onClick={() => setRules([...rules, { field: '', op: 'eq', value: '', join: 'and' }])}
          >
            + Add a condition{rules.length === 0 ? ' (optional — no conditions means always)' : ''}
          </button>
        </div>
        )}

        {step === 3 && (
        <div className="auto-step">
          <span className="auto-kicker">Then</span>
          {actions.map((a, i) => {
            const f = byKey(a.field);
            return (
              <div className="auto-row auto-row-then" key={i}>
                {/* What the action does: write a field, or put a task in the
                    Approvals inbox for a manager to decide (0026). */}
                <select
                  className="fld fld-sm" value={a.kind}
                  aria-label={`Action ${i + 1} kind`}
                  onChange={(e) =>
                    setAction(i, {
                      kind: e.target.value as ActionDraft['kind'],
                      field: '', value: '', assign_role: '',
                    })
                  }
                >
                  <option value="set_field">Set a field</option>
                  <option value="approval_task">Raise an approval task</option>
                </select>
                {a.kind === 'approval_task' ? (
                  <>
                    <select
                      className="fld fld-sm" value={a.value}
                      aria-label={`Action ${i + 1} task type`}
                      onChange={(e) => setAction(i, { value: e.target.value })}
                    >
                      <option value="">pick a task type…</option>
                      {APPROVAL_TASK_TYPES.map((t) => (
                        <option key={t.code} value={t.code} title={t.hint}>{t.label}</option>
                      ))}
                    </select>
                    {roles.length > 0 ? (
                      <select
                        className="fld fld-sm" value={a.assign_role}
                        aria-label={`Action ${i + 1} — whose inbox`}
                        onChange={(e) => setAction(i, { assign_role: e.target.value })}
                      >
                        <option value="">for any approver</option>
                        {roles.filter((r) => r.code !== 'service').map((r) => (
                          <option key={r.code} value={r.code}>for {r.label}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="fld fld-sm" type="text" value={a.assign_role}
                        placeholder="role code (empty = any approver)"
                        aria-label={`Action ${i + 1} — role code`}
                        onChange={(e) => setAction(i, { assign_role: e.target.value })}
                      />
                    )}
                  </>
                ) : (
                  <>
                <FieldSelect
                  fields={actionFields}
                  value={a.field}
                  anyLabel="Pick a field to set…"
                  ariaLabel={`Action ${i + 1} field`}
                  onChange={(v) => setAction(i, { field: v, value: '' })}
                />
                {a.field && (
                  <ValueControl
                    desc={f}
                    value={a.value}
                    emptyLabel={a.field === 'status' ? 'pick a status…' : '— clear the field —'}
                    placeholder="new value (empty clears)"
                    ariaLabel={`Action ${i + 1} value`}
                    onChange={(v) => setAction(i, { value: v })}
                  />
                )}
                  </>
                )}
                <button
                  type="button" className="wf-x" title="Remove this action"
                  disabled={actions.length === 1}
                  onClick={() => setActions(actions.filter((_, j) => j !== i))}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            );
          })}
          <button
            type="button" className="linkbtn auto-add"
            onClick={() => setActions([...actions, { ...NEW_ACTION }])}
          >
            + Add an action
          </button>
        </div>
        )}

        <div className="sheet-f">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          {step > 0 && (
            <button type="button" className="btn" onClick={() => setStep(step - 1)}>
              <Icon name="arrow-l" size={14} />
              Back
            </button>
          )}
          {/* Editing an automation that already exists is usually a one-field
              change on one step, so Save is offered throughout rather than at
              the end of a walk back through all four. Secondary next to Next:
              the wizard is still the path for a new rule, and every step's
              state is in `build()` regardless of which one is on screen. */}
          {initial && !last && (
            <button
              type="button" className="btn" disabled={!valid || busy}
              title={!valid && actionsValid ? 'Give the automation a name first' : undefined}
              onClick={() => onSave(build())}
            >
              <Icon name="check" size={14} />
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          )}
          {!last ? (
            <button type="button" className="btn btn-primary" onClick={() => setStep(step + 1)}>
              Next
              <Icon name="arrow-r" size={14} />
            </button>
          ) : (
            <button
              type="button" className="btn btn-primary" disabled={!valid || busy}
              title={!valid && actionsValid ? 'Give the automation a name first' : undefined}
              onClick={() => onSave(build())}
            >
              <Icon name="check" size={14} />
              {busy ? 'Saving…' : initial ? 'Save changes' : 'Review and turn on'}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** One choice tile — the HubSpot-style big radio button. */
function TileBtn({ icon, label, hint, active, disabled, onClick }: {
  icon: Parameters<typeof Icon>[0]['name'];
  label: string;
  hint: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={`auto-tile${active ? ' is-active' : ''}`}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="auto-tile-head">
        <Icon name={icon} size={16} />
        <b>{label}</b>
        {disabled && <span className="chip chip-sm">Soon</span>}
      </span>
      <small>{hint}</small>
    </button>
  );
}

/** Grouped field picker (optgroups mirror the list's filter builder). */
/** Short type word shown beside each row so two same-named fields are telling apart. */
const FIELD_TYPE_WORD: Record<WoFieldType, string> = {
  text: 'text', number: 'number', money: 'money', date: 'date',
  datetime: 'date + time', select: 'choice', boolean: 'yes / no',
};

/** The empty choice, carried through the same list as the fields so the
    keyboard can reach it. */
const ANY_KEY = '';

/** Keep in step with .fpick-pop's max-height in styles/auth.css. */
const FPICK_MAX_H = 340;
/** Below this a downward panel shows barely two rows, so it flips instead. */
const FPICK_MIN_H = 176;
/** Breathing room kept between the panel and the viewport edge. */
const FPICK_GAP = 12;

/**
 * Where a picker panel opens and how tall it may be.
 *
 * Downwards by default: flipping above the control hides the card the picker
 * belongs to, which is worse than a shorter list. Height gives way first — the
 * panel shrinks to the room available and scrolls — and only a genuinely
 * cramped bottom edge flips it.
 */
function usePickerPlacement(open: boolean, ref: { current: HTMLElement | null }) {
  const [place, setPlace] = useState<{ up: boolean; maxH: number }>({
    up: false,
    maxH: FPICK_MAX_H,
  });

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom - FPICK_GAP;
      const above = r.top - FPICK_GAP;
      const up = below < FPICK_MIN_H && above > below;
      setPlace({ up, maxH: Math.min(FPICK_MAX_H, Math.max(FPICK_MIN_H, up ? above : below)) });
    };
    measure();
    // The builder scrolls inside the page, so the room below changes while the
    // panel is open. Capture phase catches the ancestor's scroll, not just the
    // window's.
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, ref]);

  return place;
}

/** A searchable field picker. The native <select> it replaces opened a list as
    tall as the screen with no way to filter; this one filters as you type,
    moves with ↑/↓ and closes on Escape. */
function FieldSelect({ fields, value, anyLabel, ariaLabel, onChange }: {
  fields: WoFieldDescriptor[];
  value: string;
  anyLabel: string;
  ariaLabel: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const place = usePickerPlacement(open, rootRef);

  const selected = fields.find((f) => f.key === value);
  const q = search.trim().toLowerCase();
  const matches = fields.filter(
    (f) => !q || f.label.toLowerCase().includes(q) || f.group.toLowerCase().includes(q),
  );
  // Searching means you want a field, so the "any" row drops out of a filtered list.
  const rows: (WoFieldDescriptor | null)[] = q ? matches : [null, ...matches];

  useEffect(() => {
    if (open) return;
    setSearch('');
    setActive(0);
  }, [open]);

  // Open on the current choice so ↑/↓ start from where the value already is.
  useEffect(() => {
    if (!open) return;
    const i = rows.findIndex((r) => (r ? r.key : ANY_KEY) === value);
    setActive(i < 0 ? 0 : i);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the panel opens
  }, [open]);

  useEffect(() => setActive(0), [search]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Keep the highlighted row in view while the arrows walk past the fold.
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (k: string) => {
    onChange(k);
    setOpen(false);
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'Tab') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(rows.length - 1, Math.max(0, i + step)));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const row = rows[active];
      if (row || !q) choose(row ? row.key : ANY_KEY);
    }
  };

  // Rows are gathered into sections so each heading sticks only while its OWN
  // rows are on screen. As flat siblings every heading pins to top: 0 and the
  // stuck ones pile up on each other, which is what garbles the text midway
  // through a scroll. Consecutive runs, not a map keyed by name: a group that
  // legitimately appears twice keeps both of its headings.
  const sections: { group: string; rows: { f: WoFieldDescriptor; i: number }[] }[] = [];
  rows.forEach((f, i) => {
    if (!f) return;
    const last = sections[sections.length - 1];
    if (last && last.group === f.group) last.rows.push({ f, i });
    else sections.push({ group: f.group, rows: [{ f, i }] });
  });

  /** One option row. Shared by the "any" row and the sectioned field rows. */
  const renderRow = (f: WoFieldDescriptor | null, i: number) => {
    const key = f ? f.key : ANY_KEY;
    const current = key === value;
    return (
      <button
        key={f ? f.key : '__any'}
        type="button"
        role="option"
        aria-selected={current}
        data-i={i}
        className={`fpick-item${i === active ? ' is-active' : ''}${current ? ' is-current' : ''}${f ? '' : ' fpick-any'}`}
        onMouseMove={() => setActive(i)}
        onClick={() => choose(key)}
      >
        <span className="fpick-item-label">{f ? f.label : anyLabel}</span>
        {f && <span className="fpick-type">{FIELD_TYPE_WORD[f.type]}</span>}
        {current && <Icon name="check" size={12} />}
      </button>
    );
  };

  return (
    <div className="fpick" ref={rootRef}>
      <button
        type="button"
        className={`fld fld-sm fpick-btn${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKey}
      >
        <span className={`fpick-val${selected ? '' : ' is-empty'}`}>
          {selected ? selected.label : anyLabel}
        </span>
        {selected && <span className="fpick-btn-group">{selected.group}</span>}
        <Icon name="chev-d" size={12} />
      </button>

      {open && (
        <div
          className={`fpick-pop${place.up ? ' is-up' : ''}`}
          style={{ maxHeight: place.maxH }}
          role="dialog"
          aria-label={ariaLabel}
        >
          <div className="fpick-search">
            <Icon name="search" size={14} />
            <input
              type="text"
              autoFocus
              value={search}
              placeholder="Search fields…"
              aria-label={`Search fields — ${ariaLabel}`}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKey}
            />
          </div>

          {/* data-oknob-own: no app-wide scrollbar rail inside a popover. */}
          <div className="fpick-list" role="listbox" ref={listRef} data-oknob-own="">
            {rows.length === 0 && (
              <p className="fpick-none">No field matches “{search.trim()}”</p>
            )}
            {rows[0] === null && renderRow(null, 0)}
            {sections.map((sec) => (
              /* The wrapper is the point: sticky is clamped to its parent, so a
                 heading releases when its own rows end instead of stacking. */
              <div className="fpick-sect" key={`${sec.group}-${sec.rows[0].i}`}>
                <div className="fpick-group">{sec.group}</div>
                {sec.rows.map(({ f, i }) => renderRow(f, i))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Below this many options a search box is noise, so the picker omits it. */
const OPTION_SEARCH_MIN = 8;

/**
 * A searchable picker for a field's own options — the value half of a condition
 * or an action.
 *
 * The native <select> it replaces has two faults at the foot of a card: the
 * browser decides where the list opens (upwards, over the form), and a
 * twenty-status list cannot be typed into. Same panel, keys and placement as
 * FieldSelect, over a flat list instead of grouped fields.
 */
function OptionSelect({ options, value, emptyLabel, ariaLabel, onChange }: {
  options: WoFieldOption[];
  value: string;
  /** The leading '' choice — "pick a status…", "— clear the field —". */
  emptyLabel: string;
  ariaLabel: string;
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const place = usePickerPlacement(open, rootRef);

  const selected = options.find((o) => o.value === value);
  const q = search.trim().toLowerCase();
  const matches = options.filter((o) => !q || o.label.toLowerCase().includes(q));
  // Searching means you want a value, so the empty row drops out of a filtered
  // list — the same rule the field picker uses for "Any field".
  const rows: (WoFieldOption | null)[] = q ? matches : [null, ...matches];
  const searchable = options.length >= OPTION_SEARCH_MIN;

  useEffect(() => {
    if (open) return;
    setSearch('');
    setActive(0);
  }, [open]);

  // Open on the current choice so ↑/↓ start from where the value already is.
  useEffect(() => {
    if (!open) return;
    const i = rows.findIndex((r) => (r ? r.value : '') === value);
    setActive(i < 0 ? 0 : i);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the panel opens
  }, [open]);

  useEffect(() => setActive(0), [search]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(rows.length - 1, Math.max(0, i + step)));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      const row = rows[active];
      if (row || !q) choose(row ? row.value : '');
    }
  };

  return (
    <div className="fpick" ref={rootRef}>
      <button
        type="button"
        className={`fld fld-sm fpick-btn${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKey}
      >
        {selected?.color && <span className="fpick-dot" style={{ background: selected.color }} />}
        <span className={`fpick-val${selected ? '' : ' is-empty'}`}>
          {selected ? selected.label : emptyLabel}
        </span>
        <Icon name="chev-d" size={12} />
      </button>

      {open && (
        <div
          className={`fpick-pop${place.up ? ' is-up' : ''}`}
          style={{ maxHeight: place.maxH }}
          role="dialog"
          aria-label={ariaLabel}
        >
          {searchable && (
            <div className="fpick-search">
              <Icon name="search" size={14} />
              <input
                type="text"
                autoFocus
                value={search}
                placeholder="Search…"
                aria-label={`Search — ${ariaLabel}`}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={onKey}
              />
            </div>
          )}

          {/* data-oknob-own: no app-wide scrollbar rail inside a popover. */}
          <div
            className={`fpick-list${searchable ? '' : ' is-bare'}`}
            role="listbox"
            ref={listRef}
            data-oknob-own=""
            onKeyDown={onKey}
            tabIndex={searchable ? -1 : 0}
          >
            {rows.length === 0 && (
              <p className="fpick-none">Nothing matches “{search.trim()}”</p>
            )}
            {rows.map((o, i) => {
              const v = o ? o.value : '';
              const current = v === value;
              return (
                <button
                  key={o ? o.value : '__empty'}
                  type="button"
                  role="option"
                  aria-selected={current}
                  data-i={i}
                  className={`fpick-item fpick-opt${i === active ? ' is-active' : ''}${current ? ' is-current' : ''}${o ? '' : ' fpick-any'}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(v)}
                >
                  {o?.color && <span className="fpick-dot" style={{ background: o.color }} />}
                  <span className="fpick-item-label">{o ? o.label : emptyLabel}</span>
                  {current && <Icon name="check" size={12} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** A value editor that matches the field's shape: its options as a menu, a
    checkbox's two states, a real date input — free text otherwise. */
function ValueControl({ desc, value, onChange, emptyLabel, placeholder, ariaLabel }: {
  desc?: WoFieldDescriptor;
  value: string;
  onChange: (v: string) => void;
  /** When present, an '' choice with this label leads the menu. */
  emptyLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  if (desc?.type === 'boolean') {
    return (
      <select
        className="fld fld-sm" value={value} aria-label={ariaLabel ?? desc.label}
        onChange={(e) => onChange(e.target.value)}
      >
        {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
        <option value="true">Checked</option>
        <option value="false">Unchecked</option>
      </select>
    );
  }
  if (desc?.type === 'select' && (desc.options?.length ?? 0) > 0) {
    return (
      <OptionSelect
        options={desc.options!}
        value={value}
        emptyLabel={emptyLabel ?? 'pick a value…'}
        ariaLabel={ariaLabel ?? desc.label}
        onChange={onChange}
      />
    );
  }
  const inputType =
    desc?.type === 'number' || desc?.type === 'money'
      ? 'number'
      : desc?.type === 'date'
        ? 'date'
        : desc?.type === 'datetime'
          ? 'datetime-local'
          : 'text';
  return (
    <input
      className="fld fld-sm" type={inputType} value={value}
      placeholder={placeholder} aria-label={ariaLabel ?? desc?.label ?? 'value'}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function WfGroupCard({
  group: g, rows, busy, onRenameGroup, onDeleteGroup,
  onRenameStatus, onRecolorStatus, onRequestHiddenStatus, onDeleteStatus, onAddStatus,
}: {
  group: StatusGroupItem;
  rows: AdminWorkflowItem[];
  busy: boolean;
  onRenameGroup: (label: string) => void;
  onDeleteGroup: () => void;
  onRenameStatus: (id: string, name: string) => void;
  onRecolorStatus: (id: string, color: string) => void;
  onRequestHiddenStatus: (id: string, hidden: boolean) => void;
  onDeleteStatus: (id: string, name: string) => void;
  onAddStatus: (name: string, color: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(g.label);
  const total = rows.reduce((n, r) => n + r.wo_count, 0);
  const badgeClass = ['open', 'active', 'done', 'closed'].includes(g.code) ? ` is-${g.code}` : '';

  const commitLabel = () => {
    const label = draft.trim();
    if (label && label !== g.label) onRenameGroup(label);
    setRenaming(false);
  };

  return (
    <section className="card wf-group">
      <div className="card-head">
        {renaming ? (
          <span className="frename">
            <input
              className="fld fld-sm"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitLabel();
                if (e.key === 'Escape') setRenaming(false);
              }}
            />
            <button type="button" className="linkbtn" disabled={busy} onClick={commitLabel}>Save</button>
            <button type="button" className="linkbtn" onClick={() => setRenaming(false)}>Cancel</button>
          </span>
        ) : (
          <>
            <span className={`sec-badge${badgeClass}`}>{g.label}</span>
            <button
              type="button"
              className="fedit wf-headedit"
              title={`Rename the ${g.label} phase`}
              onClick={() => { setDraft(g.label); setRenaming(true); }}
            >
              <Icon name="pencil" size={12} />
            </button>
          </>
        )}
        <span className="sec-sub">{rows.length} status{rows.length === 1 ? '' : 'es'}</span>
        <span className="subtotal-chip push">{total} work order{total === 1 ? '' : 's'}</span>
        {!g.is_builtin && rows.length === 0 && (
          <button
            type="button"
            className="wf-x"
            title={`Delete the ${g.label} phase`}
            disabled={busy}
            onClick={onDeleteGroup}
          >
            <Icon name="trash" size={14} />
          </button>
        )}
      </div>
      <ul className="wf-list">
        {rows.map((s, i) => (
          <WfStatusRow
            key={s.id}
            status={s}
            group={g.code}
            fraction={(i + 1) / (rows.length + 1)}
            busy={busy}
            onRename={(name) => onRenameStatus(s.id, name)}
            onRecolor={(color) => onRecolorStatus(s.id, color)}
            onRequestHidden={(hidden) => onRequestHiddenStatus(s.id, hidden)}
            onDelete={() => onDeleteStatus(s.id, s.name)}
          />
        ))}
      </ul>
      <AddStatusRow groupLabel={g.label} busy={busy} onAdd={onAddStatus} />
    </section>
  );
}

function WfStatusRow({ status: s, group, fraction, busy, onRename, onRecolor, onRequestHidden, onDelete }: {
  status: AdminWorkflowItem;
  group: string;
  fraction: number;
  busy: boolean;
  onRename: (name: string) => void;
  onRecolor: (color: string) => void;
  /** 0091: "Managers only" — a request-mode person is never offered it. */
  onRequestHidden: (hidden: boolean) => void;
  onDelete: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(s.name);
  const kpiCoupled = KPI_STATUS_NAMES.includes(s.name);

  const commit = () => {
    const name = draft.trim();
    if (name && name !== s.name) onRename(name);
    setRenaming(false);
  };

  return (
    <li className="wf-row">
      <span className="wf-pos">{s.position}</span>
      <StatusCircle group={group} color={s.color} fraction={fraction} size={16} />
      {renaming ? (
        <span className="frename">
          <input
            className="fld fld-sm"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
          <button type="button" className="linkbtn" disabled={busy} onClick={commit}>Save</button>
          <button type="button" className="linkbtn" onClick={() => setRenaming(false)}>Cancel</button>
        </span>
      ) : (
        <span className="wf-name">
          {s.name}
          <button
            type="button"
            className="fedit"
            title={
              kpiCoupled
                ? `Rename ${s.name} — careful: a dashboard tile matches this exact name`
                : `Rename ${s.name}`
            }
            onClick={() => { setDraft(s.name); setRenaming(true); }}
          >
            <Icon name="pencil" size={12} />
          </button>
        </span>
      )}
      {s.is_archive && <span className="chip chip-sm">Archive</span>}
      {/* 0091 (Elise, 2026-10-22): the "!!" statuses are a manager's call. Ticked,
          a person who must request status changes is never offered this status
          and the API refuses a request for it. */}
      <label
        className="wf-hidden"
        title="Ticked: people who must request a status change are not offered this status. Managers with direct status edit still move to it."
      >
        <input
          type="checkbox"
          checked={s.request_hidden}
          disabled={busy}
          onChange={(e) => onRequestHidden(e.target.checked)}
        />
        <span>Managers only</span>
      </label>
      {/* Keyed on the saved color so an outside refresh resets the swatch. */}
      <input
        key={`${s.id}-${s.color}`}
        type="color"
        className="wf-color"
        defaultValue={s.color}
        disabled={busy}
        aria-label={`Color of ${s.name}`}
        onBlur={(e) => {
          const v = e.target.value;
          if (v && v.toLowerCase() !== s.color.toLowerCase()) onRecolor(v);
        }}
      />
      <span className="wf-count">{s.wo_count || '—'}</span>
      <button
        type="button"
        className="wf-x"
        disabled={busy || s.wo_count > 0}
        title={
          s.wo_count > 0
            ? `${s.wo_count} work order${s.wo_count === 1 ? ' is' : 's are'} at this status — move them first`
            : `Delete ${s.name}`
        }
        onClick={onDelete}
      >
        <Icon name="trash" size={14} />
      </button>
    </li>
  );
}

function AddStatusRow({ groupLabel, busy, onAdd }: {
  groupLabel: string;
  busy: boolean;
  onAdd: (name: string, color: string) => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState('#656f7d');

  const submit = () => {
    const v = name.trim();
    if (!v) return;
    onAdd(v, color);
    setName('');
  };

  return (
    <div className="wf-add">
      <input
        type="color"
        className="wf-color"
        value={color}
        aria-label={`Color of the new ${groupLabel} status`}
        onChange={(e) => setColor(e.target.value)}
      />
      <input
        className="fld fld-sm"
        placeholder={`Add a status to ${groupLabel}…`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
      />
      <button type="button" className="btn btn-sm" disabled={busy || name.trim() === ''} onClick={submit}>
        <Icon name="plus" size={12} />
        Add
      </button>
    </div>
  );
}

function NewPhaseForm({ busy, onCancel, onSubmit }: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (label: string) => void;
}) {
  const [label, setLabel] = useState('');
  const valid = label.trim().length > 0;

  return (
    <section className="card adm-form">
      <div className="card-head">
        <h3 className="card-title">New phase</h3>
        <span className="card-meta">A new group of statuses — it becomes a tab on the work-orders list</span>
      </div>
      <div className="card-pad">
        <div className="field">
          <label className="lbl" htmlFor="np-label">Name <span className="req">*</span></label>
          <input className="fld" id="np-label" type="text" placeholder="On hold"
            value={label} onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && valid) onSubmit(label.trim()); }} />
        </div>
        <div className="sheet-f">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!valid || busy}
            onClick={() => onSubmit(label.trim())}>
            <Icon name="plus" size={14} />
            {busy ? 'Creating…' : 'Create phase'}
          </button>
        </div>
      </div>
    </section>
  );
}

// ══ CUSTOM FIELDS (S7 — the field engine) ════════════════════════════════════

/** Every type an admin can pick. Labels are the operator's vocabulary; values
    are the field_type enum. `formula` and `attachment` stay creatable but the
    detail page renders them read-only until their engines land. */
const FIELD_TYPE_CHOICES: { value: string; label: string }[] = [
  { value: 'short_text', label: 'Text' },
  { value: 'long_text', label: 'Long text' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date & time' },
  { value: 'currency', label: '$ amount' },
  { value: 'number', label: 'Number' },
  { value: 'users', label: 'People' },
  { value: 'phone', label: 'Phone number' },
  { value: 'url', label: 'Link' },
  { value: 'location', label: 'Address' },
  { value: 'attachment', label: 'Attachment' },
  { value: 'formula', label: 'Function' },
  { value: 'rating', label: 'Rating' },
];

const typeLabelOf = (v: string) =>
  FIELD_TYPE_CHOICES.find((c) => c.value === v)?.label ?? v;

export function AdminFieldsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-fields'], queryFn: listAdminFields, retry: 0 });
  const items = q.data?.items ?? [];

  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [optionsFor, setOptionsFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    setError(null);
    // The catalogue feeds the list page and the detail page too.
    void qc.invalidateQueries({ queryKey: ['admin-fields'] });
    void qc.invalidateQueries({ queryKey: ['wo-fields'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');

  // Optimistic: the row shows the new value at once. Without it the controlled
  // select snapped back to the old value until the refetch landed, and `busy`
  // greyed out every select on the page meanwhile — the "glitch".
  const update = useMutation({
    mutationFn: (v: { id: string; input: Parameters<typeof updateAdminField>[1] }) =>
      updateAdminField(v.id, v.input),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ['admin-fields'] });
      const prev = qc.getQueryData<{ items: AdminFieldItem[] }>(['admin-fields']);
      const { options: _options, ...patch } = v.input;
      if (prev) {
        qc.setQueryData(['admin-fields'], {
          ...prev,
          items: prev.items.map((f) => (f.id === v.id ? { ...f, ...patch } : f)),
        });
      }
      return { prev };
    },
    onSuccess: () => { done(); setRenaming(null); },
    onError: (err, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['admin-fields'], ctx.prev);
      fail(err);
    },
  });

  const create = useMutation({
    mutationFn: createAdminField,
    onSuccess: () => { done(); setAdding(false); },
    onError: fail,
  });

  const reorderMutation = useMutation({
    mutationFn: reorderAdminFields,
    onSuccess: done,
    onError: fail,
  });

  const reorder = useReorder((from, to) => {
    if (to < 0 || to >= items.length) return;
    const ids = items.map((f) => f.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    // Optimistic: paint the new order instantly, let the PUT confirm it.
    qc.setQueryData(['admin-fields'], {
      items: ids.map((id) => items.find((f) => f.id === id)!),
    });
    reorderMutation.mutate(ids);
  });

  // Only creating or reordering locks the whole table; a cell edit locks nothing
  // (it is optimistic above, and edits to different rows do not collide).
  const busy = create.isPending || reorderMutation.isPending;

  return (
    <AdminShell
      title="Custom fields"
      subtitle={
        'Every field a work order can carry. The "Add work order" column decides which of them the ' +
        'manual create form offers, and which it refuses to save without — WO # is always required ' +
        'and is not listed, because it is the work order\'s identity. Assignment is stricter than ' +
        'creation: a work order is still held back from a dispatcher until its 13 intake ' +
        'fields are in, whatever is set here. "Client-safe" decides whether a field may go out to a client on a shared Client Update.'
      }
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setAdding((v) => !v)}>
          <Icon name="plus" size={14} />
          New field
        </button>
      }
    >
      {error && (
        <div className="callout" style={{ marginBottom: 16 }} role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      {adding && (
        <NewFieldForm
          busy={create.isPending}
          onCancel={() => setAdding(false)}
          onSubmit={(v) => create.mutate(v)}
        />
      )}

      {q.isLoading && <AdminEmpty icon="list" title="Loading fields…" />}
      {q.isError && <AdminEmpty icon="alert" title="Could not load fields" />}

      {items.length > 0 && (
        <div className="table-wrap">
          <table className="ct fields-ct">
            <thead>
              <tr>
                <th aria-label="Reorder" />
                <th>Field</th>
                <th>Type</th>
                <th>Options</th>
                {/* 0041 · what "Add work order" does with this field. */}
                <th>Add work order</th>
                {/* 0084 (#17) · may it go out on a shared Client Update? */}
                <th>Client-safe</th>
                <th className="num">Used by</th>
              </tr>
            </thead>
            <tbody>
              {items.map((f, i) => (
                <FieldRow
                  key={f.id}
                  field={f}
                  index={i}
                  busy={busy}
                  renaming={renaming === f.id}
                  renameDraft={renameDraft}
                  onRenameDraft={setRenameDraft}
                  onStartRename={() => { setRenaming(f.id); setRenameDraft(f.label); }}
                  onCancelRename={() => setRenaming(null)}
                  onCommitRename={() => {
                    const label = renameDraft.trim();
                    if (label && label !== f.label) update.mutate({ id: f.id, input: { label } });
                    else setRenaming(null);
                  }}
                  onType={(type) => update.mutate({ id: f.id, input: { type } })}
                  optionsOpen={optionsFor === f.id}
                  onToggleOptions={() => setOptionsFor(optionsFor === f.id ? null : f.id)}
                  onOptions={(options) => update.mutate({ id: f.id, input: { options } })}
                  onCreateMode={(create_mode) => update.mutate({ id: f.id, input: { create_mode } })}
                  onClientSafe={(client_safe) => update.mutate({ id: f.id, input: { client_safe } })}
                  reorder={reorder}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Which check-in method each FM company uses (0021): a new visit on a
          work order takes its method from here by the WO's FM. Vocabulary,
          like the fields above, so it lives on the same grant. */}
      <CicoMethodsCard />

      {/* The status engine — moved here from the old Workflows tab when that
          slot became Automations: statuses are vocabulary, like fields. */}
      <StatusEditor />
    </AdminShell>
  );
}

/** One FM's instruction, edited in place: saves on blur or Enter, Escape
    puts the saved value back. */
function DetailCell({ value, busy, label, onCommit, list, placeholder = '—' }: {
  value: string;
  busy: boolean;
  label: string;
  onCommit: (v: string) => void;
  /** 0098 · a datalist id to suggest from (the Portal column). */
  list?: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <input
      className="fld adm-cico-detail"
      list={list}
      value={draft}
      disabled={busy}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onCommit(draft.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
        if (e.key === 'Escape') setDraft(value);
      }}
    />
  );
}

// ── Check-in method by FM (0021 / 0022) ──────────────────────────────────────
// The "database of the method for each client": FM company → IVR / App /
// Phone / Portal / Email / Manual. The FM names come from the '22. FM'
// dropdown so a row can only be spelled the way the work orders spell it.
// 0098 · a Portal row also names WHICH portal (Service Channel, Corrigo …),
// so a visit on that FM's work order reads "Portal: Service Channel".

const FM_FIELD_KEY = 'fields.22. FM';

function CicoMethodsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-cico-methods'], queryFn: listCicoMethods, retry: 0 });
  const catalogue = useQuery({ queryKey: ['wo-fields'], queryFn: getWoFields, staleTime: 5 * 60 * 1000 });
  const fmOptions = useMemo(
    () =>
      (catalogue.data?.fields ?? [])
        .find((f) => f.key === FM_FIELD_KEY)
        ?.options?.map((o) => o.value.trim())
        .filter(Boolean) ?? [],
    [catalogue.data],
  );
  const items = q.data?.items ?? [];
  const onFile = new Set(items.map((i) => i.fm));
  // The usual portals, plus any already typed on another row.
  const portalOptions = useMemo(
    () => [...new Set<string>([...CICO_PORTAL_SUGGESTIONS, ...items.map((i) => i.portal ?? '').filter(Boolean)])],
    [items],
  );

  const [fm, setFm] = useState('');
  const [method, setMethod] = useState<string>(VISIT_METHODS[0]);
  const [detail, setDetail] = useState('');
  const [portal, setPortal] = useState('');
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    setError(null);
    void qc.invalidateQueries({ queryKey: ['admin-cico-methods'] });
  };
  const fail = (err: unknown) =>
    setError(err instanceof ApiRequestError ? err.message : 'The change did not save');
  const set = useMutation({
    mutationFn: (v: { fm: string; method: string; detail: string | null; portal: string | null }) =>
      setCicoMethod(v.fm, v.method, v.detail, v.portal),
    onSuccess: () => { done(); setFm(''); setDetail(''); setPortal(''); },
    onError: fail,
  });
  const del = useMutation({ mutationFn: (name: string) => deleteCicoMethod(name), onSuccess: done, onError: fail });
  const busy = set.isPending || del.isPending;
  const methods = VISIT_METHODS as readonly string[];

  return (
    <section className="card adm-cico">
      <div className="card-head">
        <Icon name="check-circle" size={14} />
        <h3 className="card-title">Check-in method by FM</h3>
        <span className="card-meta">{items.length} on file</span>
      </div>
      <p className="adm-cico-note">
        A new visit on a work order takes its check-in method from the work order's FM company.
        An FM with nothing on file shows a note on the visit log; the method can still be changed
        on any visit.
      </p>

      {error && (
        <div className="callout adm-cico-err" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}

      <form
        className="adm-cico-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (fm.trim()) {
            set.mutate({
              fm: fm.trim(),
              method,
              detail: detail.trim() || null,
              portal: method === CICO_PORTAL_METHOD ? portal.trim() || null : null,
            });
          }
        }}
      >
        <label className="field">
          <span className="lbl">FM company</span>
          <input
            className="fld"
            list="adm-cico-fm-options"
            value={fm}
            onChange={(e) => setFm(e.target.value)}
            placeholder="Type or pick an FM"
            disabled={busy}
          />
          <datalist id="adm-cico-fm-options">
            {fmOptions.filter((o) => !onFile.has(o)).map((o) => <option key={o} value={o} />)}
          </datalist>
        </label>
        <label className="field">
          <span className="lbl">Method</span>
          <select className="fld" value={method} onChange={(e) => setMethod(e.target.value)} disabled={busy}>
            {methods.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        {method === CICO_PORTAL_METHOD && (
          <label className="field">
            <span className="lbl">Portal</span>
            <input
              className="fld"
              list="adm-cico-portal-options"
              value={portal}
              onChange={(e) => setPortal(e.target.value)}
              maxLength={80}
              disabled={busy}
            />
          </label>
        )}
        <datalist id="adm-cico-portal-options">
          {portalOptions.map((p) => <option key={p} value={p} />)}
        </datalist>
        <label className="field adm-cico-detailfield">
          <span className="lbl">Detail</span>
          <input
            className="fld"
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            disabled={busy}
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy || !fm.trim()}>
          <Icon name="plus" size={14} />
          {onFile.has(fm.trim()) ? 'Update' : 'Add'}
        </button>
      </form>

      {q.isLoading && <div className="empty-flat">Loading…</div>}
      {q.isError && <div className="empty-flat">Could not load the table — GET /api/admin/cico-methods did not respond.</div>}
      {!q.isLoading && !q.isError && items.length === 0 && (
        <div className="empty-flat">Nothing on file yet — add the FM companies and how their techs check in.</div>
      )}
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="ct adm-cico-ct">
            <thead>
              <tr>
                <th>FM company</th>
                <th>Method</th>
                <th>Portal</th>
                <th>Detail</th>
                <th>Updated</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.fm}>
                  <td><b>{i.fm}</b></td>
                  <td>
                    <select
                      className="fld adm-cico-sel"
                      value={i.method}
                      disabled={busy}
                      aria-label={`Check-in method for ${i.fm}`}
                      onChange={(e) => set.mutate({ fm: i.fm, method: e.target.value, detail: i.detail, portal: i.portal })}
                    >
                      {!methods.includes(i.method) && <option value={i.method}>{i.method}</option>}
                      {methods.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </td>
                  <td>
                    {i.method === CICO_PORTAL_METHOD ? (
                      <DetailCell
                        key={`${i.fm}:portal:${i.portal ?? ''}`}
                        value={i.portal ?? ''}
                        busy={busy}
                        label={`Portal for ${i.fm}`}
                        list="adm-cico-portal-options"
                        placeholder="Which portal?"
                        onCommit={(v) => {
                          if (v !== (i.portal ?? '')) set.mutate({ fm: i.fm, method: i.method, detail: i.detail, portal: v || null });
                        }}
                      />
                    ) : (
                      <span className="adm-cico-when">—</span>
                    )}
                  </td>
                  <td>
                    <DetailCell
                      key={`${i.fm}:${i.detail ?? ''}`}
                      value={i.detail ?? ''}
                      busy={busy}
                      label={`Detail for ${i.fm}`}
                      onCommit={(v) => {
                        if (v !== (i.detail ?? '')) set.mutate({ fm: i.fm, method: i.method, detail: v || null, portal: i.portal });
                      }}
                    />
                  </td>
                  <td className="adm-cico-when">
                    {easternDate(i.updated_at).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' })}
                  </td>
                  <td className="num">
                    <button
                      type="button"
                      className="afp-act"
                      title={`Remove ${i.fm}`}
                      aria-label={`Remove ${i.fm}`}
                      disabled={busy}
                      onClick={() => del.mutate(i.fm)}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FieldRow({
  field: f, index, busy, renaming, renameDraft, onRenameDraft, onStartRename,
  onCancelRename, onCommitRename, onType, optionsOpen, onToggleOptions, onOptions, onCreateMode, onClientSafe, reorder,
}: {
  field: AdminFieldItem;
  index: number;
  busy: boolean;
  renaming: boolean;
  renameDraft: string;
  onRenameDraft: (v: string) => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onCommitRename: () => void;
  onType: (type: string) => void;
  optionsOpen: boolean;
  onToggleOptions: () => void;
  onOptions: (options: string[]) => void;
  onCreateMode: (mode: WoCreateMode) => void;
  onClientSafe: (safe: boolean) => void;
  reorder: ReturnType<typeof useReorder>;
}) {
  const isDropdown = f.type === 'dropdown';
  return (
    <>
      <tr
        className={`${f.used_by === 0 ? 'is-dim ' : ''}${reorder.dragging === index ? 'is-dragging' : ''}`}
        {...reorder.rowProps(index)}
      >
        <td className="fgrip-cell">
          <button
            type="button"
            className="fgrip"
            aria-label={`Move ${f.label} (position ${index + 1})`}
            {...reorder.gripProps(index)}
          >
            <Icon name="grip" size={12} />
          </button>
        </td>
        <td>
          {renaming ? (
            <span className="frename">
              <input
                className="fld"
                value={renameDraft}
                autoFocus
                onChange={(e) => onRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onCommitRename();
                  if (e.key === 'Escape') onCancelRename();
                }}
              />
              <button type="button" className="linkbtn" disabled={busy} onClick={onCommitRename}>Save</button>
              <button type="button" className="linkbtn" onClick={onCancelRename}>Cancel</button>
            </span>
          ) : (
            <div className="site">
              <strong>
                {f.label}
                <button type="button" className="fedit" title={`Rename ${f.label}`} onClick={onStartRename}>
                  <Icon name="pencil" size={12} />
                </button>
              </strong>
              <small className="mono">{f.key}</small>
            </div>
          )}
        </td>
        <td>
          <select
            className="fld fld-sm"
            value={f.type}
            disabled={busy}
            aria-label={`Type of ${f.label}`}
            onChange={(e) => onType(e.target.value)}
          >
            {FIELD_TYPE_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </td>
        <td>
          {isDropdown ? (
            <button type="button" className="linkbtn" aria-expanded={optionsOpen} onClick={onToggleOptions}>
              {f.option_count} value{f.option_count === 1 ? '' : 's'} {optionsOpen ? '▴' : '▾'}
            </button>
          ) : (
            <span className="faint">—</span>
          )}
        </td>
        {/* 0041 · on the create form, and required there? Saves on change —
            the form is read from this, so it takes effect immediately. */}
        <td>
          <select
            className="fld fld-sm"
            value={f.create_mode}
            disabled={busy}
            aria-label={`${f.label} on the Add work order form`}
            onChange={(e) => onCreateMode(e.target.value as WoCreateMode)}
          >
            {WO_CREATE_MODES.map((m) => (
              <option key={m} value={m}>{WO_CREATE_MODE_LABELS[m]}</option>
            ))}
          </select>
        </td>
        {/* 0084 (#17) · off = a Client Update can show it to our team but never
            sends it to the client (link, email, CSV). Saved on change, audited. */}
        <td>
          <label className="ck" title="Off: never sent to a client on a shared Client Update">
            <input
              type="checkbox"
              checked={f.client_safe}
              disabled={busy}
              aria-label={`${f.label} may be shared with clients`}
              onChange={(e) => onClientSafe(e.target.checked)}
            />
            <span>{f.client_safe ? 'Yes' : 'No'}</span>
          </label>
        </td>
        <td className="num">{f.used_by || '—'}</td>
      </tr>
      {isDropdown && optionsOpen && (
        <tr className="foptions-row">
          <td />
          <td colSpan={6}>
            <OptionsEditor
              label={f.label}
              options={f.options}
              busy={busy}
              onSave={onOptions}
            />
          </td>
        </tr>
      )}
    </>
  );
}

/** The dropdown vocabulary: remove with ×, add from the input, Save commits the
    whole list. Removing a value never touches work orders that already hold it —
    they keep it, and the editors keep it selectable. */
function OptionsEditor({ label, options, busy, onSave }: {
  label: string;
  options: string[];
  busy: boolean;
  onSave: (options: string[]) => void;
}) {
  const [draft, setDraft] = useState<string[]>(options);
  const [add, setAdd] = useState('');
  const dirty = JSON.stringify(draft) !== JSON.stringify(options);

  const addValue = () => {
    const v = add.trim();
    if (!v || draft.includes(v)) return;
    setDraft([...draft, v]);
    setAdd('');
  };

  return (
    <div className="foptions">
      <div className="foptions-chips">
        {draft.map((o) => (
          <span key={o} className="chip chip-sm foption">
            {o}
            <button
              type="button"
              aria-label={`Remove ${o} from ${label}`}
              onClick={() => setDraft(draft.filter((d) => d !== o))}
            >
              <Icon name="x" size={12} />
            </button>
          </span>
        ))}
        {draft.length === 0 && <span className="faint">No values yet — add the first one below.</span>}
      </div>
      <div className="foptions-add">
        <input
          className="fld fld-sm"
          placeholder={`Add a ${label} value…`}
          value={add}
          onChange={(e) => setAdd(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addValue(); } }}
        />
        <button type="button" className="btn btn-sm" onClick={addValue} disabled={add.trim() === ''}>
          <Icon name="plus" size={12} />
          Add
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!dirty || busy}
          onClick={() => onSave(draft)}
        >
          {busy ? 'Saving…' : 'Save values'}
        </button>
        {dirty && !busy && (
          <button type="button" className="linkbtn" onClick={() => setDraft(options)}>Reset</button>
        )}
      </div>
    </div>
  );
}

function NewFieldForm({ busy, onCancel, onSubmit }: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (v: { label: string; type: string; options?: string[] }) => void;
}) {
  const [label, setLabel] = useState('');
  const [type, setType] = useState('short_text');
  const [optionsText, setOptionsText] = useState('');
  const valid = label.trim().length > 0;

  return (
    <section className="card adm-form">
      <div className="card-head">
        <h3 className="card-title">New field</h3>
        <span className="card-meta">Appears on every work order immediately</span>
      </div>
      <div className="card-pad">
        <div className="frow">
          <div className="field">
            <label className="lbl" htmlFor="nf-label">Name <span className="req">*</span></label>
            <input className="fld" id="nf-label" type="text" placeholder="Warranty Expiry"
              value={label} onChange={(e) => setLabel(e.target.value)} />
            <span className="hint">Also becomes the field's permanent storage key.</span>
          </div>
          <div className="field">
            <label className="lbl" htmlFor="nf-type">Type</label>
            <select className="fld" id="nf-type" value={type} onChange={(e) => setType(e.target.value)}>
              {FIELD_TYPE_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </div>
        </div>
        {type === 'dropdown' && (
          <div className="field">
            <label className="lbl" htmlFor="nf-options">Dropdown values <span className="opt">one per line</span></label>
            <textarea className="fld" id="nf-options" rows={4} placeholder="One value per line"
              value={optionsText} onChange={(e) => setOptionsText(e.target.value)} />
          </div>
        )}
        <div className="sheet-f">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!valid || busy}
            onClick={() => onSubmit({
              label: label.trim(),
              type,
              options: type === 'dropdown'
                ? optionsText.split('\n').map((s) => s.trim()).filter(Boolean)
                : undefined,
            })}>
            <Icon name="plus" size={14} />
            {busy ? 'Creating…' : `Create ${typeLabelOf(type).toLowerCase()} field`}
          </button>
        </div>
      </div>
    </section>
  );
}

// ══ THEMES ═══════════════════════════════════════════════════════════════════

const SWATCHES: { token: string; label: string }[] = [
  { token: '--bg', label: 'Background' },
  { token: '--surface', label: 'Surface' },
  { token: '--ink', label: 'Text' },
  { token: '--ink-2', label: 'Muted text' },
  { token: '--accent', label: 'Accent' },
  { token: '--warn-solid', label: 'Warning' },
  { token: '--danger', label: 'Danger' },
  { token: '--border', label: 'Border' },
];

export function AdminThemesPage() {
  const { theme, setTheme } = useTheme();

  return (
    <AdminShell
      title="Themes"
      subtitle="Two brand skins. Your choice is per-browser and applies immediately."
    >
      <div className="theme-picker">
        <ThemeCard
          id="night" name="Blackout" current={theme}
          note="Dark blue-grey ground, blue accent. Built for dispatch floors and long shifts."
          onPick={setTheme}
        />
        <ThemeCard
          id="day" name="Daylight Dispatch" current={theme}
          note="Light grey ground, blue accent. Built for bright offices and print."
          onPick={setTheme}
        />
      </div>

      <section className="card">
        <div className="card-head">
          <h3 className="card-title">Current palette</h3>
          <span className="card-meta">Live values from theme/tokens.css</span>
        </div>
        <div className="swatches card-pad">
          {SWATCHES.map((s) => (
            <div className="swatch" key={s.token}>
              <span className="swatch-chip" style={{ background: `var(${s.token})` }} aria-hidden="true" />
              <span className="swatch-meta">
                <b>{s.label}</b>
                <code>{s.token}</code>
              </span>
            </div>
          ))}
        </div>
        <p className="set-note">
          <Icon name="info" size={12} />
          <span>
            Every colour clears WCAG AA (4.5:1) against its own background in both skins. Adding a
            third theme means adding a token block, not new component CSS.
          </span>
        </p>
      </section>
    </AdminShell>
  );
}

function ThemeCard({ id, name, note, current, onPick }: {
  id: 'night' | 'day'; name: string; note: string;
  current: string; onPick: (t: 'night' | 'day') => void;
}) {
  const active = current === id;
  return (
    <button type="button" className={`theme-card${active ? ' is-active' : ''}`}
      aria-pressed={active} onClick={() => onPick(id)}>
      <span className={`theme-preview is-${id}`} aria-hidden="true">
        <span className="tp-side" /><span className="tp-bar" /><span className="tp-row" /><span className="tp-row short" />
      </span>
      <span className="theme-meta">
        <b>{name} {active && <Icon name="check-circle" size={14} />}</b>
        <small>{note}</small>
      </span>
    </button>
  );
}

// ══ TRASH ════════════════════════════════════════════════════════════════════

export function AdminTrashPage() {
  const qc = useQueryClient();
  // M17 (UAT Wave D): Restore needs work-order delete or Trash edit (the API asks the same).
  // 2026-11-30 (Elise): tick rows (or all) to Restore or Delete permanently;
  // deleting for good is super admins only and takes everything on the work order.
  const { can, actingAs } = useAuth();
  const canRestore = can('work_orders', 'delete') || can('admin/trash', 'edit');
  const canPurge = Boolean(actingAs?.is_super_admin);
  const q = useQuery({ queryKey: ['admin-trash'], queryFn: listTrash, retry: 0 });
  const all = q.data?.items ?? [];
  // 2026-12-03 (Elise): find one by any of its words. `items` is what is shown,
  // so a tick on a row the search hides is dropped: nothing unseen is restored or deleted.
  const [search, setSearch] = useTabState('trash.search', '');
  const items = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = q.data?.items ?? [];
    if (words.length === 0) return rows;
    return rows.filter((t) => {
      const text = [t.wo_number, t.ext_name, t.title, t.client, t.status].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [q.data, search]);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  // Forget ticks for rows that left the list (restored elsewhere, deleted).
  useEffect(() => {
    setPicked((cur) => {
      const ids = new Set(items.map((t) => t.id));
      const next = new Set([...cur].filter((id) => ids.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [items]);
  const allPicked = items.length > 0 && picked.size === items.length;
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(items.map((t) => t.id)));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin-trash'] });
    void qc.invalidateQueries({ queryKey: ['work-orders'] });
  };
  const failText = (err: unknown) => (err instanceof ApiRequestError ? err.message : 'It did not go through');

  const restore = useMutation({
    mutationFn: restoreFromTrash,
    onSuccess: refresh,
  });
  const restoreMany = useMutation({
    mutationFn: () => restoreManyFromTrash([...picked]),
    onSuccess: (r) => {
      setPicked(new Set());
      setNotice(
        r.failed.length
          ? { tone: 'err', text: `Restored ${r.restored.length}; ${r.failed.length} could not be restored (${r.failed[0].error}).` }
          : { tone: 'ok', text: `Restored ${r.restored.length} work order${r.restored.length === 1 ? '' : 's'}.` },
      );
      refresh();
    },
    onError: (err) => setNotice({ tone: 'err', text: failText(err) }),
  });
  const purge = useMutation({
    mutationFn: () => purgeFromTrash([...picked]),
    onSuccess: (r) => {
      setConfirmPurge(false);
      setPicked(new Set());
      setNotice(
        r.failed.length
          ? {
              tone: 'err',
              text: `Deleted ${r.deleted.length}; ${r.failed.length} could not be deleted (${r.failed[0].wo_number ?? 'one'}: ${r.failed[0].error}).`,
            }
          : { tone: 'ok', text: `Deleted ${r.deleted.length} work order${r.deleted.length === 1 ? '' : 's'} permanently.` },
      );
      refresh();
    },
    onError: (err) => {
      setConfirmPurge(false);
      setNotice({ tone: 'err', text: failText(err) });
    },
  });
  const busy = restore.isPending || restoreMany.isPending || purge.isPending;
  const n = picked.size;

  return (
    <AdminShell
      title="Trash"
      subtitle={
        canPurge
          ? 'Work orders that were deleted. Restore puts them straight back; Delete permanently removes them and everything on them for good.'
          : 'Work orders that were deleted. Restoring puts one straight back.'
      }
    >
      {q.isLoading && <AdminEmpty icon="trash" title="Loading…" />}
      {q.isError && <AdminEmpty icon="alert" title="Could not load the trash" />}

      {notice && (
        <div className={`callout${notice.tone === 'err' ? ' adm-cico-err' : ''}`} role={notice.tone === 'err' ? 'alert' : 'status'}>
          <Icon name={notice.tone === 'err' ? 'alert' : 'check'} size={14} />
          <span>{notice.text}</span>
        </div>
      )}

      {!q.isLoading && !q.isError && all.length === 0 && (
        <AdminEmpty icon="trash" title="Nothing in the trash">
          Work orders deleted from the Work Orders list (select them, then Delete) land here.
          Restore puts one straight back; it needs the right to delete work orders.
        </AdminEmpty>
      )}

      {all.length > 0 && (
        <>
          <div className="trash-bar">
            <input
              className="fld trash-search"
              type="search"
              placeholder="Search WO #, title, client or status"
              aria-label="Search the trash"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              disabled={busy}
            />
            <span className="trash-count">
              {n > 0
                ? `${n} of ${items.length} selected`
                : search.trim()
                  ? `${items.length} of ${all.length} found`
                  : `${items.length} work order${items.length === 1 ? '' : 's'} in the trash`}
            </span>
            <button type="button" className="linkbtn" onClick={toggleAll} disabled={busy || items.length === 0}>
              {allPicked ? 'Clear selection' : `Select all ${items.length}`}
            </button>
            <span className="trash-gap" />
            <button
              type="button"
              className="btn"
              disabled={busy || n === 0 || !canRestore}
              title={canRestore ? undefined : TRASH_RESTORE_REFUSED}
              onClick={() => restoreMany.mutate()}
            >
              <Icon name="refresh" size={12} />
              {restoreMany.isPending ? 'Restoring…' : `Restore${n ? ` ${n}` : ''}`}
            </button>
            {canPurge && (
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy || n === 0}
                onClick={() => setConfirmPurge(true)}
              >
                <Icon name="trash" size={12} />
                {`Delete permanently${n ? ` ${n}` : ''}`}
              </button>
            )}
          </div>
          <div className="table-wrap">
            <table className="ct">
              <thead>
                <tr>
                  <th className="trash-check">
                    <input type="checkbox" aria-label="Select all" checked={allPicked} onChange={toggleAll} disabled={busy} />
                  </th>
                  <th>WO #</th><th>Title</th><th>Client</th><th>Status at deletion</th><th>Deleted</th><th />
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr><td colSpan={7}>No work order in the trash matches “{search.trim()}”.</td></tr>
                )}
                {items.map((t) => (
                  <tr key={t.id} className={picked.has(t.id) ? 'is-picked' : undefined}>
                    <td className="trash-check">
                      <input type="checkbox" aria-label={`Select ${t.wo_number}`} checked={picked.has(t.id)} onChange={() => toggle(t.id)} disabled={busy} />
                    </td>
                    <td>
                      <span className="wo-num">{t.wo_number}</span>
                      {t.ext_name?.trim() && t.ext_name.trim() !== t.wo_number && <small className="trash-ext">{t.ext_name}</small>}
                    </td>
                    <td>{t.title}</td>
                    <td>{t.client ?? '—'}</td>
                    <td>{t.status}</td>
                    <td>{new Date(t.deleted_at).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE })}</td>
                    <td className="num">
                      <button type="button" className="linkbtn" disabled={busy || !canRestore}
                        title={canRestore ? undefined : TRASH_RESTORE_REFUSED}
                        onClick={() => restore.mutate(t.id)}>Restore</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {confirmPurge && (
        <ConfirmDialog
          title={`Delete ${n} work order${n === 1 ? '' : 's'} permanently?`}
          message={
            <>
              This removes {n === 1 ? 'it' : 'them'} and everything on {n === 1 ? 'it' : 'them'} for good: visits,
              messages, photos and files, quotes, payment requests, invoices and vendor bills. It cannot be undone.
            </>
          }
          note="The audit log keeps their history. The ClickUp task and the SharePoint folder are not touched."
          noteTone="danger"
          icon="trash"
          confirmLabel={`Delete ${n} permanently`}
          danger
          busy={purge.isPending}
          busyLabel="Deleting…"
          onConfirm={() => purge.mutate()}
          onCancel={() => setConfirmPurge(false)}
        />
      )}
    </AdminShell>
  );
}

