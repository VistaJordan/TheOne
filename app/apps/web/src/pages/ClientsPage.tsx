/* /clients and /clients/:id — clients as records (0062).
 *
 * A client record is what is known about a name: who to talk to, where to
 * bill, who looks after the account. Which client a work order belongs to is
 * still the work order's own Client field; the record joins to it by name,
 * which is why a client that has work orders or sites cannot be renamed here.
 * A client named on a new work order appears in this list by itself. */

import { useSearchAsYouType } from '../hooks/useSearchAsYouType';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTabSearchParams } from '../hooks/useTabFilters';
import { useLinkNav } from '../lib/linkNav';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CLIENT_PORTAL_TYPES,
  CLIENT_TEAM_HOUSE,
  EMAIL_INTAKE_MATCH_HINT,
  EMAIL_INTAKE_MATCH_LABEL,
  intakeSourceForPortal,
  usPhoneInputValue,
  usPhoneProblem,
} from '@theone/shared';
import type { ClientDetail, ClientInput, ClientsListResponse, ClientTeamInput } from '@theone/shared';
import { ApiRequestError, createClient, deleteClient, getClient, getClientHistory, getClientTeams, getClientTeamsOverview, listClients, saveClientTeam, updateClient } from '../api/client';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon } from '../components/Icon';
import { HistoryCard, WorkOrderList, errText } from '../components/portfolio/PortfolioParts';
import { ClientCicoCard } from '../components/portfolio/ClientCicoCard';
import { ClientTeamCard } from '../components/portfolio/ClientTeamCard';
import { ClientTeamCells, ClientTeamDatalists, SalesSelect, salespeopleOf, teamListId } from '../components/portfolio/ClientTeamCells';
import { useEscape } from '../lib/useEscape';
import { PeopleMulti } from '../components/ui/PeopleMulti';
import { SearchSelect } from '../components/ui/SearchSelect';

export function ClientsPage() {
  const navigate = useNavigate();
  const [sp, setSp] = useTabSearchParams('clients');
  const params: Record<string, string> = {};
  for (const k of ['search', 'show', 'sort', 'dir']) {
    const v = sp.get(k);
    if (v) params[k] = v;
  }
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setSp(next, { replace: true });
  };
  const q = useQuery({ queryKey: ['clients', params], queryFn: () => listClients(params), placeholderData: keepPreviousData });
  const [searchText, setSearchText] = useState(sp.get('search') ?? '');
  // The list follows the box as it is typed: no Enter needed.
  useSearchAsYouType(searchText, sp.get('search') ?? '', (search) => set({ search }));
  const [adding, setAdding] = useState(false);
  const sort = sp.get('sort') ?? 'name';
  const dir = sp.get('dir') === 'desc' ? 'desc' : 'asc';
  const th = (label: string, k: string) => (
    <th aria-sort={sort === k ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => set({ sort: k, dir: sort === k && dir === 'asc' ? 'desc' : 'asc' })}>
        {label}
        {sort === k && <Icon name={dir === 'asc' ? 'chev-u' : 'chev-d'} size={12} />}
      </button>
    </th>
  );
  const rows = q.data?.items ?? [];
  // 0096 · each client's account team per Comp, drawn in the Account team column.
  const teamsQ = useQuery({ queryKey: ['client-teams-overview'], queryFn: getClientTeamsOverview, staleTime: 60_000 });
  const teamsBy = new Map<string, NonNullable<typeof teamsQ.data>['teams']>();
  for (const t of teamsQ.data?.teams ?? []) teamsBy.set(t.client_id, [...(teamsBy.get(t.client_id) ?? []), t]);
  const showTeams = teamsQ.data?.ready === true;

  // 2026-12-09 (Elise) · filter the list by anything it shows: Comp, AM, TL,
  // ATL, Sales (all on the SAME account team), Portal, open work orders and
  // what is missing. The API returns every client (2000 max), so the filters
  // run here, on the rows and teams already loaded; they ride in the URL.
  const f = (k: ClientFilterKey) => sp.get(k) ?? '';
  const activeFilters = CLIENT_FILTER_KEYS.filter((k) => f(k) !== '');
  const allTeams = teamsQ.data?.teams ?? [];
  const seatValues = (k: 'billing_entity' | 'am' | 'tl' | 'atl' | 'sales') => distinctValues(allTeams.map((t) => t[k]));
  const teamMatches = (t: (typeof allTeams)[number]) =>
    (['comp', 'am', 'tl', 'atl', 'oa', 'sales'] as const).every((k) => {
      const want = f(k);
      if (want === '') return true;
      // 0243 · a team may have several Operations Admins: any of them matches.
      if (k === 'oa') return want === NOT_SET ? !t.ops_admins?.length : (t.ops_admins ?? []).some((n) => sameText(n, want));
      const have = t[k === 'comp' ? 'billing_entity' : k];
      return want === NOT_SET ? !have?.trim() : sameText(have, want);
    });
  const teamFilterOn = (['comp', 'am', 'tl', 'atl', 'oa', 'sales'] as const).some((k) => f(k) !== '');
  const shown = rows.filter((c) => {
    if (teamFilterOn) {
      const teams = teamsBy.get(c.id) ?? [];
      // No team at all: only "Not set" picks can match it.
      const probe = teams.length > 0 ? teams : [{ billing_entity: '', am: null, tl: null, atl: null, sales: null } as unknown as (typeof allTeams)[number]];
      if (!probe.some(teamMatches)) return false;
    }
    const portal = f('portal');
    if (portal && (portal === NOT_SET ? Boolean(c.portal_type?.trim()) : !sameText(c.portal_type, portal))) return false;
    const open = f('open');
    if (open === 'yes' && c.open_work_orders === 0) return false;
    if (open === 'no' && c.open_work_orders > 0) return false;
    const missing = f('missing');
    if (missing === 'sharepoint' && c.sharepoint_folder?.trim()) return false;
    if (missing === 'clickup' && c.clickup_name?.trim()) return false;
    if (missing === 'contact' && (c.contact_name?.trim() || c.contact_email?.trim() || c.contact_phone?.trim())) return false;
    if (missing === 'team' && (teamsBy.get(c.id) ?? []).length > 0) return false;
    return true;
  });
  const seatFilter = (k: 'comp' | 'am' | 'tl' | 'atl' | 'oa' | 'sales', label: string, values: string[]) => (
    <SearchSelect className="fld" value={f(k)} onChange={(e) => set({ [k]: e.target.value || null })} aria-label={`Filter by ${label}`}>
      <option value="">{k === 'comp' ? 'Every Comp' : `Any ${label}`}</option>
      {k !== 'comp' && <option value={NOT_SET}>No {label}</option>}
      {values.map((v) => <option key={v} value={v}>{v}</option>)}
    </SearchSelect>
  );

  return (
    <AppShell active="Clients">
      <div className="canvas-inner">
        <div className="vend-head">
          {q.data?.can.create && (
            <button type="button" className="btn btn-primary" style={{ marginLeft: 'auto' }} onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              Add client
            </button>
          )}
        </div>
        <section className="card">
          <form className="vend-filters" onSubmit={(e) => { e.preventDefault(); set({ search: searchText.trim() || null }); }}>
            <input
              className="fld vend-search"
              type="search"
              placeholder="Search name, code or contact"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onBlur={() => set({ search: searchText.trim() || null })}
              aria-label="Search clients"
            />
            <SearchSelect className="fld" value={sp.get('show') ?? ''} onChange={(e) => set({ show: e.target.value || null })} aria-label="Active or inactive">
              <option value="">Active clients</option>
              <option value="inactive">Inactive clients</option>
              <option value="all">Active and inactive</option>
            </SearchSelect>
            {showTeams && (
              <>
                {seatFilter('comp', 'Comp', seatValues('billing_entity'))}
                {seatFilter('am', 'AM', seatValues('am'))}
                {seatFilter('tl', 'TL', seatValues('tl'))}
                {seatFilter('atl', 'ATL', seatValues('atl'))}
                {seatFilter('oa', 'Operations Admin', distinctValues(allTeams.flatMap((t) => t.ops_admins ?? [])))}
                {seatFilter('sales', 'Sales', seatValues('sales'))}
              </>
            )}
            <SearchSelect className="fld" value={f('portal')} onChange={(e) => set({ portal: e.target.value || null })} aria-label="Filter by portal">
              <option value="">Any portal</option>
              <option value={NOT_SET}>No portal</option>
              {distinctValues(rows.map((c) => c.portal_type)).map((v) => <option key={v} value={v}>{v}</option>)}
            </SearchSelect>
            <SearchSelect className="fld" value={f('open')} onChange={(e) => set({ open: e.target.value || null })} aria-label="Filter by open work orders">
              <option value="">Open or not</option>
              <option value="yes">With open work orders</option>
              <option value="no">No open work orders</option>
            </SearchSelect>
            <SearchSelect className="fld" value={f('missing')} onChange={(e) => set({ missing: e.target.value || null })} aria-label="Filter by what is missing">
              <option value="">Missing anything</option>
              {showTeams && <option value="team">No account team</option>}
              <option value="contact">No contact</option>
              <option value="sharepoint">No SharePoint folder</option>
              <option value="clickup">No ClickUp FM name</option>
            </SearchSelect>
            {(activeFilters.length > 0 || sp.get('search') || sp.get('show')) && (
              <button type="button" className="btn btn-sm is-ghost" onClick={() => { setSearchText(''); set(Object.fromEntries([...CLIENT_FILTER_KEYS, 'search', 'show'].map((k) => [k, null]))); }}>
                Clear filters
              </button>
            )}
          </form>
          {q.isError && <div className="empty-flat">{q.error instanceof ApiRequestError ? q.error.message : 'Could not load the clients.'}</div>}
          {!q.isError && (
            <div className="vend-wrap">
              <table className="vend-table">
                <thead>
                  <tr>
                    {th('Client', 'name')}
                    {/* 0096 · the account team, one line per Comp in each column. */}
                    {showTeams && (
                      <>
                        <th>Comp</th>
                        <th>AM</th>
                        <th>TL</th>
                        <th>ATL</th>
                        <th>Operations Admin</th>
                        <th>Sales</th>
                      </>
                    )}
                    <th>Contact</th>
                    <th>Portal</th>
                    <th>SharePoint folder</th>
                    <th>ClickUp FM name</th>
                    {th('Sites', 'sites')}
                    {th('Assets', 'assets')}
                    {th('Open', 'open')}
                    {th('Work orders', 'work_orders')}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => (
                    <tr key={c.id}>
                      <td className="vend-name">
                        <Link to={`/clients/${c.id}`}>{c.name}</Link>
                        {(c.code || !c.is_active) && (
                          <span>
                            {c.code && <span className="chip chip-sm mono">{c.code}</span>}
                            {!c.is_active && <span className="chip chip-outline chip-sm">Inactive</span>}
                          </span>
                        )}
                      </td>
                      {/* 2026-10-27 · click a name (or "+ Comp") to change it here. */}
                      {showTeams && <ClientTeamCells clientId={c.id} teams={teamsBy.get(c.id) ?? []} vocab={teamsQ.data} />}
                      <td>{[c.contact_name, c.contact_email ?? c.contact_phone].filter(Boolean).join(' · ') || '—'}</td>
                      {/* 2026-12-09 · the portal is changed right here, like the team cells. */}
                      <ClientPortalCell clientId={c.id} value={c.portal_type} canEdit={q.data?.can.edit === true} />
                      {/* 2026-12-08 · how SharePoint and ClickUp name this client. */}
                      <td>{c.sharepoint_folder ?? '—'}</td>
                      <td>{c.clickup_name ?? '—'}</td>
                      <td className="num">{c.sites}</td>
                      <td className="num">{c.assets}</td>
                      <td className="num">{c.open_work_orders > 0 ? <b>{c.open_work_orders}</b> : 0}</td>
                      <td className="num">{c.work_orders}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {q.data && shown.length === 0 && <div className="empty-flat">{sp.get('search') || sp.get('show') || activeFilters.length > 0 ? 'Nothing matches.' : 'No clients yet. They appear here as work orders name them, or add one.'}</div>}
            </div>
          )}
          <div className="vend-foot"><span>{q.isFetching ? 'Loading…' : activeFilters.length > 0 ? `${shown.length} of ${rows.length} clients` : `${rows.length} ${rows.length === 1 ? 'client' : 'clients'}`}</span></div>
        </section>
        <ClientTeamDatalists vocab={teamsQ.data} />
      </div>
      {adding && <ClientFormDialog client={null} meta={q.data} onClose={() => setAdding(false)} onSaved={(c) => navigate(`/clients/${c.id}`)} />}
    </AppShell>
  );
}

// ── The Portal cell ────────────────────────────────────────────────────────

/** The Portal column, changed from the list (Elise, 2026-12-09): a click opens
    the Client portal dropdown, a pick saves it at once (PATCH with that field
    only, so nothing else on the record moves; logged as any client edit). */
function ClientPortalCell({ clientId, value, canEdit }: { clientId: string; value: string | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (portal: string) => updateClient(clientId, { portal_type: portal || null }),
    onMutate: () => setProblem(null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['clients'] });
      void qc.invalidateQueries({ queryKey: ['client', clientId] });
      void qc.invalidateQueries({ queryKey: ['client-history', clientId] });
      void qc.invalidateQueries({ queryKey: ['wo-create-form'] });
    },
    onError: (e) => setProblem(errText(e, 'Could not save the portal.')),
  });
  const current = value?.trim() ?? '';
  const shown = save.isPending ? (save.variables || null) : (value || null);
  if (editing) {
    return (
      <td>
        <select
          className="fld fld-sm client-team-input"
          autoFocus
          value={current}
          aria-label="Client portal"
          onChange={(e) => {
            setEditing(false);
            if (e.target.value !== current) save.mutate(e.target.value);
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }}
        >
          <option value="">No portal</option>
          {current && !(CLIENT_PORTAL_TYPES as readonly string[]).includes(current) && <option value={current}>{current}</option>}
          {CLIENT_PORTAL_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </td>
    );
  }
  return (
    <td>
      {canEdit ? (
        <button
          type="button"
          className="client-team-cell-btn"
          disabled={save.isPending}
          title="Change the client portal"
          onClick={() => { setProblem(null); setEditing(true); }}
        >
          {shown ?? <span className="pf-muted">—</span>}
        </button>
      ) : (shown ?? '—')}
      {problem && <span className="client-team-err" role="alert">{problem}</span>}
    </td>
  );
}

// ── The list's filters ─────────────────────────────────────────────────────

const CLIENT_FILTER_KEYS = ['comp', 'am', 'tl', 'atl', 'oa', 'sales', 'portal', 'open', 'missing'] as const;
type ClientFilterKey = (typeof CLIENT_FILTER_KEYS)[number];
/** The "No AM" / "No portal" pick: a seat or field left empty. */
const NOT_SET = '__none';

function sameText(a: string | null | undefined, b: string): boolean {
  return (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
}

/** Every value once (case ignored, first spelling kept), sorted. */
function distinctValues(values: (string | null | undefined)[]): string[] {
  const seen = new Map<string, string>();
  for (const v of values) {
    const t = v?.trim();
    if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

// ── The form ─────────────────────────────────────────────────────────────────

/** What a NEW client still lacks (UAT #12): every field but Notes, and the
    first account team (Comp, AM, TL, ATL, Sales). */
function newClientMissing(d: Draft, team: Record<'billing_entity' | 'am' | 'tl' | 'atl' | 'sales', string>): string[] {
  const need: [string, string][] = [
    ['Name', d.name], ['Comp', team.billing_entity], ['AM', team.am], ['TL', team.tl], ['ATL', team.atl], ['Sales', team.sales],
    ['Code', d.code], ['Contact name', d.contact_name], ['Contact phone', d.contact_phone], ['Contact email', d.contact_email],
    ['Billing email', d.billing_email], ['Billing entity', d.billing_entity], ['Client portal', d.portal_type],
    ['Payment terms', d.payment_terms], ['Billing address', d.address],
    ['SharePoint folder', d.sharepoint_folder], ['ClickUp FM name', d.clickup_name],
  ];
  return need.filter(([, v]) => v.trim() === '').map(([k]) => k);
}

type Draft = Record<'name' | 'code' | 'billing_entity' | 'contact_name' | 'contact_email' | 'contact_phone' | 'billing_email' | 'address' | 'portal_type' | 'payment_terms' | 'notes' | 'sharepoint_folder' | 'clickup_name' | 'email_intake_match', string> & { is_active: boolean; tax_materials_only: boolean; no_sales_tax: boolean };

function ClientFormDialog({ client, meta, onClose, onSaved }: {
  client: ClientDetail | null;
  meta: ClientsListResponse | undefined;
  onClose: () => void;
  onSaved: (c: ClientDetail) => void;
}) {
  useEscape(onClose);
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>({
    name: client?.name ?? '', code: client?.code ?? '', billing_entity: client?.billing_entity ?? '',
    contact_name: client?.contact_name ?? '', contact_email: client?.contact_email ?? '', contact_phone: client?.contact_phone ?? '',
    billing_email: client?.billing_email ?? '', address: client?.address ?? '', portal_type: client?.portal_type ?? '',
    payment_terms: client?.payment_terms ?? '', notes: client?.notes ?? '', sharepoint_folder: client?.sharepoint_folder ?? '',
    clickup_name: client?.clickup_name ?? '',
    email_intake_match: client?.email_intake_match ?? '',
    is_active: client?.is_active ?? true,
    tax_materials_only: client?.tax_materials_only ?? false,
    no_sales_tax: client?.no_sales_tax ?? false,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const set = (k: keyof Draft, v: string | boolean) => setD((cur) => ({ ...cur, [k]: v }));
  // 2026-10-27 · a new client may name its first account team right away
  // (Comp, AM, TL, ATL, Sales); more Comps are added on the client's page or
  // from the list.
  const vocab = useQuery({ queryKey: ['client-teams-overview'], queryFn: getClientTeamsOverview, staleTime: 60_000, enabled: client === null });
  const [team, setTeam] = useState<Record<'billing_entity' | 'am' | 'tl' | 'atl' | 'sales', string>>({ billing_entity: '', am: '', tl: '', atl: '', sales: '' });
  // 0243 · its Operations Admins, one or more; not required.
  const [opsAdmins, setOpsAdmins] = useState<string[]>([]);
  const teamNamed = opsAdmins.length > 0 || team.am.trim() !== '' || team.tl.trim() !== '' || team.atl.trim() !== '' || team.sales.trim() !== '';
  // The client is saved but its team was refused: the dialog stays open to say so.
  const [created, setCreated] = useState<ClientDetail | null>(null);
  const txt = (k: keyof Draft) => (d[k] as string).trim() || null;
  // The Client portal decides; a client marked for a source without one
  // (the clients the intake knew before, Elise 2026-12-08) keeps its source.
  const intakeSource = intakeSourceForPortal(d.portal_type) ?? client?.email_intake_source ?? null;
  const inUse = Boolean(client && (client.work_orders > 0 || client.sites > 0));
  // 2026-11-17 (Elise) · Contact phone is a US number; a phone stored before
  // the rule is only checked once it is changed (the API does the same).
  const phoneChanged = d.contact_phone.trim() !== (client?.contact_phone ?? '').trim();
  const phoneProblem = d.contact_phone.trim() !== '' && phoneChanged ? usPhoneProblem(d.contact_phone) : null;
  const save = useMutation({
    mutationFn: () => {
      if (!d.name.trim()) throw new Error('The client needs a name.');
      if (!client && teamNamed && !team.billing_entity) throw new Error('Pick the Comp the account team is for.');
      if (phoneProblem) throw new Error(`Contact phone: ${phoneProblem}`);
      // 2026-11-16 (Elise, UAT #12): a NEW client is added complete — every
      // field and its first account team (Notes stay optional).
      if (!client) {
        const missing = newClientMissing(d, team);
        if (missing.length > 0) throw new Error(`Fill in every field to add the client: ${missing.join(', ')}.`);
        if (!d.contact_email.includes('@') || !d.billing_email.includes('@')) throw new Error('The contact and billing emails must be email addresses.');
      }
      const input: ClientInput = {
        name: d.name.trim(), code: txt('code'), billing_entity: txt('billing_entity'),
        contact_name: txt('contact_name'), contact_email: txt('contact_email'), contact_phone: txt('contact_phone'), billing_email: txt('billing_email'),
        address: txt('address'), portal_type: txt('portal_type'), payment_terms: txt('payment_terms'), notes: txt('notes'), is_active: d.is_active,
        sharepoint_folder: txt('sharepoint_folder'),
        clickup_name: txt('clickup_name'),
        tax_materials_only: d.tax_materials_only,
        no_sales_tax: d.no_sales_tax,
        // The source is the Client portal (the API reads it from there too).
        email_intake_match: intakeSource ? txt('email_intake_match') : null,
      };
      if (client) return updateClient(client.id, input);
      return createClient(input).then(async (res) => {
        if (!team.billing_entity) return res;
        const t = (k: 'am' | 'tl' | 'atl' | 'sales') => team[k].trim() || null;
        const teamInput: ClientTeamInput = { billing_entity: team.billing_entity, am: t('am'), tl: t('tl'), atl: t('atl'), sales: t('sales'), ops_admins: opsAdmins };
        try {
          await saveClientTeam(res.client.id, null, teamInput);
        } catch (e) {
          setCreated(res.client);
          throw new Error(`${res.client.name} was added, but its account team was not: ${errText(e, 'the team could not be saved')}. Add it on the client’s page.`);
        }
        return res;
      });
    },
    onMutate: () => setProblem(null),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['clients'] });
      void qc.invalidateQueries({ queryKey: ['client-teams-overview'] });
      void qc.invalidateQueries({ queryKey: ['wo-create-form'] });
      // The price list offers the new client at once (UAT #13).
      void qc.invalidateQueries({ queryKey: ['prices'] });
      qc.setQueryData(['client', res.client.id], res);
      onSaved(res.client);
    },
    onError: (e) => setProblem(errText(e, 'Could not save the client.')),
  });
  const req = client === null;
  const field = (label: string, node: ReactNode, wide = false, hint?: string, optional = false) => (
    <label className={`pf-field${wide ? ' is-wide' : ''}`}>
      <span className="lbl">{label}{req && !optional && <span className="req" aria-hidden="true"> *</span>}</span>
      {node}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="clientT">
      <div className="sheet vend-sheet is-wide pf-sheet">
        <h2 className="sheet-t" id="clientT"><Icon name="briefcase" size={16} />{client ? `Edit ${client.name}` : 'Add a client'}</h2>
        <div className="pf-form">
          {field('Name', <input className="fld" autoFocus={!client} value={d.name} onChange={(e) => set('name', e.target.value)} />, true,
            inUse ? 'Work orders and sites are filed under this name: only its capitals and spacing can change.' : 'Exactly as it is written on work orders.')}
          {/* 0096 · the account team, one line per Comp, read-only here: it is
              edited on the client's Account team card, the one place AM / TL /
              ATL / Sales live. The record's old Account manager (0062) is not
              drawn any more; the save does not send it, so it stays as stored. */}
          {client ? <ClientTeamSummary clientId={client.id} /> : (
            <div className="pf-field is-wide">
              <span className="lbl">Account team</span>
              <div className="client-new-team">
                <label>
                  <span className="lbl">Comp <span className="req" aria-hidden="true">*</span></span>
                  <select className="fld" value={team.billing_entity} onChange={(e) => { const v = e.target.value; setTeam({ ...team, billing_entity: v }); if (!d.billing_entity.trim()) set('billing_entity', v); }}>
                    <option value="">—</option>
                    {(vocab.data?.billing_entities ?? []).map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                {(['am', 'tl', 'atl', 'sales'] as const).map((k) => (
                  <label key={k}>
                    <span className="lbl">{k === 'am' ? 'AM' : k === 'tl' ? 'TL' : k === 'atl' ? 'ATL' : 'Sales'} <span className="req" aria-hidden="true">*</span></span>
                    {k === 'sales' ? (
                      <SalesSelect value={team.sales} options={salespeopleOf(vocab.data)} onChange={(v) => setTeam({ ...team, sales: v })} />
                    ) : (
                      <input className="fld" list={teamListId(k)} value={team[k]} onChange={(e) => setTeam({ ...team, [k]: e.target.value })} />
                    )}
                  </label>
                ))}
                <div>
                  <span className="lbl">Operations Admin</span>
                  <PeopleMulti value={opsAdmins} options={vocab.data?.people_by_seat?.oa ?? []} onChange={setOpsAdmins} label="Operations Admin" />
                </div>
              </div>
              <span className="hint">Required, except the Operations Admin (tick one or more). Another Comp’s team can be added on the client’s page or from the list.</span>
            </div>
          )}
          {field('Code', <input className="fld mono" value={d.code} onChange={(e) => set('code', e.target.value)} />)}
          {field('Contact name', <input className="fld" value={d.contact_name} onChange={(e) => set('contact_name', e.target.value)} />)}
          {field('Contact phone', (
            <>
              <input
                className={`fld${phoneProblem ? ' is-err' : ''}`}
                type="tel"
                inputMode="numeric"
                value={d.contact_phone}
                aria-invalid={phoneProblem ? true : undefined}
                onChange={(e) => set('contact_phone', usPhoneInputValue(e.target.value))}
              />
              {phoneProblem && <span className="err"><Icon name="alert" size={12} />{phoneProblem}</span>}
            </>
          ))}
          {field('Contact email', <input className="fld" type="email" value={d.contact_email} onChange={(e) => set('contact_email', e.target.value)} />)}
          {field('Billing email', <input className="fld" type="email" value={d.billing_email} onChange={(e) => set('billing_email', e.target.value)} />)}
          {field('Billing entity', (
            <>
              <input className="fld" list="cl-entities" value={d.billing_entity} onChange={(e) => set('billing_entity', e.target.value)} />
              <datalist id="cl-entities">{(meta?.billing_entities ?? []).map((x) => <option key={x} value={x} />)}</datalist>
            </>
          ))}
          {field('Client portal', (
            <select className="fld" value={d.portal_type} onChange={(e) => set('portal_type', e.target.value)}>
              <option value="">—</option>
              {d.portal_type && !(CLIENT_PORTAL_TYPES as readonly string[]).includes(d.portal_type) && <option value={d.portal_type}>{d.portal_type}</option>}
              {CLIENT_PORTAL_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          ))}
          {field('Payment terms', <input className="fld" value={d.payment_terms} onChange={(e) => set('payment_terms', e.target.value)} />)}
          {field('Billing address', <textarea className="fld" rows={2} value={d.address} onChange={(e) => set('address', e.target.value)} />, true)}
          {field(
            'SharePoint folder',
            <input className="fld" value={d.sharepoint_folder} placeholder={d.name.trim() || undefined} onChange={(e) => set('sharepoint_folder', e.target.value)} />,
            true,
            'The client’s folder name in SharePoint, under the year and Comp (e.g. “Flynn” for Flynn Group). Work orders are filed inside it; OBI makes it there when it is not there yet (a new year, a new client).',
            !req,
          )}
          {field(
            'ClickUp FM name',
            <>
              <input className="fld" list="cl-clickup-names" value={d.clickup_name} placeholder={d.name.trim() || undefined} onChange={(e) => set('clickup_name', e.target.value)} />
              <datalist id="cl-clickup-names">{(meta?.clickup_names ?? []).map((x) => <option key={x} value={x} />)}</datalist>
            </>,
            true,
            'How ClickUp names the client: its choice in ClickUp’s “22. FM” (e.g. “GreenThumbIndustries” for Green Thumb). Work orders sent to ClickUp carry it, and ClickUp’s tasks are matched back to the client by it.',
            !req,
          )}
          {/* 0217 (Elise, 2026-12-08) · a ServiceChannel, Corrigo or SeamGo
              client: how its work order email names it (the source is the
              Client portal above). */}
          {intakeSource &&
            field(
              EMAIL_INTAKE_MATCH_LABEL[intakeSource],
              <input
                className="fld"
                value={d.email_intake_match}
                placeholder={intakeSource === 'seamgo' ? 'SUN' : d.name.trim() || undefined}
                onChange={(e) => set('email_intake_match', intakeSource === 'seamgo' ? e.target.value.toUpperCase() : e.target.value)}
              />,
              true,
              EMAIL_INTAKE_MATCH_HINT[intakeSource],
              true,
            )}
          {field('Notes', <textarea className="fld" rows={3} value={d.notes} onChange={(e) => set('notes', e.target.value)} />, true, undefined, true)}
          {/* 0245 (Elise, 2026-12-16) · what the quote's tax % is charged on. */}
          <div className="pf-field is-wide">
            <span className="lbl">Sales tax on quotes</span>
            {/* 0254 (Elise, 2026-12-21) · or no sales tax at all. */}
            <label className="tmap-check">
              <input type="checkbox" checked={d.no_sales_tax} onChange={(e) => set('no_sales_tax', e.target.checked)} />
              <span>Don’t charge sales tax</span>
            </label>
            <label className="tmap-check">
              <input type="checkbox" checked={d.tax_materials_only} disabled={d.no_sales_tax} onChange={(e) => set('tax_materials_only', e.target.checked)} />
              <span>Tax material and equipment only</span>
            </label>
            <span className="hint">
              “Don’t charge sales tax” ticked, the client’s quotes carry no sales tax at all and the Sales tax bar is not shown at the top of the quote.
              Otherwise, with “Tax material and equipment only” ticked the quote’s tax % is charged on its Material lines only (enter equipment as Material); not ticked, it is charged on everything.
              Quotes already shared with the client, and jobs that are Ops Completed or later, keep the tax they have.
            </span>
          </div>
          {client && (
            <label className="tmap-check pf-field">
              <input type="checkbox" checked={d.is_active} onChange={(e) => set('is_active', e.target.checked)} />
              <span>Active — clear it for a client you no longer work for</span>
            </label>
          )}
        </div>
        {problem && <p className="snooze-err" role="alert"><Icon name="alert-circle" size={12} />{problem}</p>}
        <div className="sheet-f">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          {created ? (
            <button type="button" className="btn btn-primary" onClick={() => { void qc.invalidateQueries({ queryKey: ['clients'] }); onSaved(created); }}>Open the client</button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : client ? 'Save changes' : 'Add client'}</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The account team inside the edit dialog: Comp · AM · TL · ATL · Operations Admin · Sales. */
function ClientTeamSummary({ clientId }: { clientId: string | null }) {
  const q = useQuery({ queryKey: ['client-teams', clientId], queryFn: () => getClientTeams(clientId as string), enabled: clientId !== null });
  const teams = q.data?.teams ?? [];
  const cell = (v: string | null, sales = false) =>
    !v ? <span className="pf-muted">—</span>
      : sales && v.trim().toLowerCase() === CLIENT_TEAM_HOUSE.toLowerCase() ? <span className="pf-muted">{v}</span> : v;
  return (
    <div className="pf-field is-wide">
      <span className="lbl">Account team</span>
      {clientId === null ? (
        <span className="hint">Add the account team on the client’s page once it is saved.</span>
      ) : q.isLoading ? (
        <span className="hint">Loading…</span>
      ) : teams.length === 0 ? (
        <span className="hint">No account team yet. Add one on the client’s Account team card.</span>
      ) : (
        <>
          <div className="vend-wrap client-team-summary">
            <table className="vend-table">
              <thead><tr><th>Comp</th><th>AM</th><th>TL</th><th>ATL</th><th>Operations Admin</th><th>Sales</th></tr></thead>
              <tbody>
                {teams.map((t) => (
                  <tr key={t.id}>
                    <td><b className="mono">{t.billing_entity}</b></td>
                    <td>{cell(t.am)}</td>
                    <td>{cell(t.tl)}</td>
                    <td>{cell(t.atl)}</td>
                    <td>{cell((t.ops_admins ?? []).join(', ') || null)}</td>
                    <td>{cell(t.sales, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <span className="hint">Changed on the client’s Account team card.</span>
        </>
      )}
    </div>
  );
}

// ── One client ───────────────────────────────────────────────────────────────

export function ClientDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { linkTo } = useLinkNav();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['client', id], queryFn: () => getClient(id) });
  const meta = useQuery({ queryKey: ['clients', {}], queryFn: () => listClients({}) });
  const c = q.data?.client ?? null;
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => deleteClient(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['clients'] }); navigate('/clients'); },
    onError: (e) => setProblem(errText(e, 'Could not remove the client.')),
  });

  const crumbs = (
    <nav className="crumbs" aria-label="Breadcrumb">
      <button type="button" className="crumb-back" aria-label="Back to Clients" {...linkTo('/clients')}><Icon name="arrow-l" size={14} /></button>
      <Link className="crumb" to="/clients">Clients</Link>
      <span className="crumb-sep" aria-hidden="true">/</span>
      <span className="crumb-cur" aria-current="page">{c?.name ?? '…'}</span>
    </nav>
  );
  const shell = (children: ReactNode) => (
    <AppShell active="Clients" breadcrumb={crumbs}>
      <div className="canvas-inner">{children}</div>
    </AppShell>
  );
  if (q.isLoading) return shell(<div className="wo-state"><b>Loading the client…</b></div>);
  if (q.isError || !c) {
    return shell(
      <div className="wo-state">
        <Icon name="alert" size={22} />
        <b>Could not open this client</b>
        <span>{errText(q.error, 'It may have been removed.')}</span>
        <Link className="btn" to="/clients">Back to Clients</Link>
      </div>,
    );
  }
  // Every field of the Edit form, in its order (Elise, 2026-12-16): a field added
  // there needs its row here (tests/client-profile-fields.test.ts).
  const rows: [string, ReactNode][] = [
    ['Name', c.name],
    ['Code', c.code],
    ['Contact name', c.contact_name],
    ['Contact phone', c.contact_phone],
    ['Contact email', c.contact_email],
    ['Billing email', c.billing_email],
    ['Billing entity', c.billing_entity],
    ['Client portal', c.portal_type],
    ['Payment terms', c.payment_terms],
    ['Billing address', c.address],
    ['SharePoint folder', c.sharepoint_folder],
    ['ClickUp FM name', c.clickup_name],
    ...((s) => (s ? [[EMAIL_INTAKE_MATCH_LABEL[s], c.email_intake_match] as [string, string | null]] : []))(intakeSourceForPortal(c.portal_type) ?? c.email_intake_source),
    ['Notes', c.notes],
    ['Sales tax on quotes', c.no_sales_tax ? 'Don’t charge sales tax' : c.tax_materials_only ? 'Tax material and equipment only' : 'Tax everything'],
    ['Status', c.is_active ? 'Active' : 'Inactive'],
  ];
  return shell(
    <>
      <section className="card vrec-head">
        <div className="vrec-title">
          <h1>{c.name}</h1>
          <div className="vrec-chips">
            {!c.is_active && <span className="chip chip-outline chip-sm">Inactive</span>}
            <span className="chip chip-sm">{c.sites} {c.sites === 1 ? 'site' : 'sites'}</span>
            <span className="chip chip-sm">{c.assets} {c.assets === 1 ? 'asset' : 'assets'}</span>
            <span className="chip chip-sm">{c.open_work_orders} open · {c.work_orders} work orders</span>
            {/* 2026-12-08 (Elise) · no SharePoint chip here: the folder's name is in the details below. */}
          </div>
        </div>
        <div className="vrec-actions">
          {c.can.edit && <button type="button" className="btn btn-primary" onClick={() => setEditing(true)}><Icon name="pencil" size={14} />Edit</button>}
          {c.can.delete && <button type="button" className="btn btn-danger" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={14} />Remove</button>}
        </div>
      </section>
      {problem && <div className="callout" style={{ marginTop: 12 }}><Icon name="alert" size={14} /><span>{problem}</span></div>}

      <div className="vrec-grid">
        <div className="vrec-col">
          <section className="card">
            <div className="card-head"><h2 className="card-title">The client</h2></div>
            <div className="vrec-fields">
              {rows.map(([label, value]) => (
                <div className={`vrec-field${label === 'Notes' || label === 'Billing address' ? ' is-wide' : ''}`} key={label}>
                  <span className="lbl">{label}</span>
                  <span className={`vrec-val${value ? '' : ' is-none'}`}>{value || '—'}</span>
                </div>
              ))}
            </div>
          </section>

          {/* 0096 · who leads this client under each Comp; Add work order
              fills AM, TL and ATL from it. */}
          <ClientTeamCard clientId={c.id} />

          {/* 0100 · how a technician checks in under each Comp; a new visit
              on the client's work order starts from it. */}
          <ClientCicoCard clientId={c.id} />

          <section className="card">
            <div className="card-head">
              <h2 className="card-title grow">Sites</h2>
              <span className="card-meta">{c.sites}{c.sites > c.site_list.length ? ` · first ${c.site_list.length}` : ''}</span>
              {c.sites > 0 && <Link className="btn btn-sm is-ghost" to={`/sites?client=${encodeURIComponent(c.name)}`}>Open in Sites</Link>}
            </div>
            {c.site_list.length === 0 ? (
              <div className="empty-flat">No site on file for this client.</div>
            ) : (
              <div className="vend-wrap">
                <table className="vend-table">
                  <thead><tr><th>Site</th><th>Address</th><th>City</th><th>State</th><th>Assets</th><th>Open</th><th>Work orders</th></tr></thead>
                  <tbody>
                    {c.site_list.map((s) => (
                      <tr key={s.id}>
                        <td className="vend-name"><Link to={`/sites/${s.id}`}>{s.name ?? 'Unnamed site'}</Link></td>
                        <td>{s.address1 ?? '—'}</td>
                        <td>{s.city ?? '—'}</td>
                        <td>{s.state ?? '—'}</td>
                        <td className="num">{s.assets}</td>
                        <td className="num">{s.open_work_orders > 0 ? <b>{s.open_work_orders}</b> : 0}</td>
                        <td className="num">{s.work_orders}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2 className="card-title grow">Work orders</h2>
              <span className="card-meta">{c.work_orders}{c.work_orders > c.recent_work_orders.length ? ` · latest ${c.recent_work_orders.length}` : ''}</span>
            </div>
            <WorkOrderList items={c.recent_work_orders} empty="No work order names this client." />
          </section>
        </div>

        <aside className="vrec-col">
          <section className="card">
            <div className="card-head"><h2 className="card-title grow">Contracts</h2><span className="card-meta">{c.contracts.length}</span></div>
            <ul className="vrec-list">
              {c.contracts.length === 0 && <li>No rate card names this client.</li>}
              {c.contracts.map((k) => (
                <li key={k.id}>
                  <Link to="/contracts">{k.name}</Link>
                  <span className="push pf-muted">{k.status}</span>
                </li>
              ))}
            </ul>
          </section>
          <HistoryCard queryKey={['client-history', id, c.updated_at]} load={() => getClientHistory(id)} />
        </aside>
      </div>

      {editing && <ClientFormDialog client={c} meta={meta.data} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
      {confirmDelete && (
        <ConfirmDialog
          title={`Remove ${c.name}?`}
          message={
            c.work_orders > 0 || c.sites > 0
              ? <>This client still has work orders or sites, so it cannot be removed — it would simply reappear. Mark it inactive from Edit instead.</>
              : <>The record leaves the list. Nothing else points at it.</>
          }
          confirmLabel={c.work_orders > 0 || c.sites > 0 ? 'Understood' : 'Remove'}
          danger={!(c.work_orders > 0 || c.sites > 0)}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => { setConfirmDelete(false); if (!(c.work_orders > 0 || c.sites > 0)) remove.mutate(); }}
        />
      )}
    </>,
  );
}
