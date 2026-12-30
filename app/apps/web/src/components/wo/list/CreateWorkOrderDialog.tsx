/* "Add work order" — raising one by hand (0041, extended in 0063).
 *
 * The form is not written here. It is read from the API, which reads it from
 * field_def.create_mode, which an admin sets in Admin › Custom fields — so a
 * field added there appears here with no deploy. This file only decides how a
 * field is DRAWN (from the same catalogue the detail page edits with) and what
 * the duplicate check says.
 *
 * Two kinds of duplicate, deliberately different:
 *   the WO #      the work order's identity. Taken = Create is refused, trash
 *                 included, with a link to the one holding it. Matching
 *                 ignores case and punctuation, so "wo 12345" and "WO-12345"
 *                 are one number.
 *   a near match  something already open that looks like this job: the same
 *                 asset, the same site, or the same store and trade inside 30
 *                 days. A warning with links, never a block — a store can
 *                 break twice.
 *
 * 0063 adds three things on top of the configured fields:
 *   the site and the asset   picked from the portfolio. The site fills in
 *                 client, store, address, city, state and ZIP (each only
 *                 while it is empty or still holds what the last site put
 *                 there) and the new work order is linked to both records.
 *   sub-category  narrows the trade; its suggestions follow the trade picked.
 *   templates     a saved set of values that pre-fills the form.
 *
 * Save as draft (2026-10-27, Elise): a person who may start intake drafts
 * (`intake` create) can keep what is typed as a draft in Incoming › Drafts
 * instead of creating the work order — the WO # may still be blank and nothing
 * is required. The whole bag goes on the draft (the Assignee as the draft's
 * assignee), so the fields the draft form does not draw ride along to Submit.
 * The site and the asset are not kept: a draft has no place for them yet,
 * and the button says so. Chosen files are (0232, 2026-12-10): they go up to
 * the draft and Submit files them on the work order as From client.
 *
 * Creation stays lighter than assignment: rule 11.1.1's 13 fields are still
 * demanded before this work order can be assigned or accepted, so raising one
 * from a phone call with only the number is allowed and safe.
 */

import { easternDay, easternInput,
  mayAddFromClient,
} from '@theone/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { tell } from '../../../lib/appDialogs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  CLIENT_TEAM_FIELDS,
  OA_ROLE_CODE,
  OA_SEAT_KEY,
  assigneeNames,
  SALES_OWNER_KEY,
  fieldPermKey,
  salesOwnerFromTeam,
  WO_CREATE_MORE_SECTION,
  WO_CREATE_SECTIONS,
  WO_NEAR_DUPLICATE_DAYS,
  WO_SITE_AUTOFILL,
  WO_SUBCATEGORY_KEY,
  WO_TRADE_KEY,
  applyFormLayout,
  clientOptionsForComp,
  clientTeamValues,
  describeMissing,
  dropStaleMarks,
  originsOf,
  woCreateValueFilled,
  formatBytes,
  pickClientPortalType,
  pickClientTeam,
  PORTAL_TYPE_KEY,
  pickFormLayout,
  seatNames,
  seatRoleForField,
  subcategoriesOfTrade,
  SUBCATEGORY_ADMIN_HINT,
  woCreateMissing,
  type SiteDetail,
  type WoCreateField,
  type WoCreateTemplate,
  type WoDuplicateHit,
  isDispatcherRole,
  ADDRESS_KEY,
  INTAKE_PERM_KEY,
  addressPartValues,
  parseAddressParts,
  ADDRESS_ZIP_KEY,
  zipInputValue,
  numericInputValue,
  ORIGINAL_WO_KEY,
  RECALL_KEY,
  applyCorrigoSlaRule,
  applyProblemTypeRule,
  applyRecallRule,
  recallTicked,
} from '@theone/shared';
import {
  ApiRequestError,
  checkWoNumber,
  createIntakeDraft,
  createIntakeDraftOnExit,
  createWorkOrder,
  deleteWoCreateTemplate,
  getPrincipals,
  getSite,
  getWoCreateForm,
  getWoCreateTemplates,
  listWorkOrders,
  saveWoCreateTemplate,
  type WoFieldDescriptor,
} from '../../../api/client';
import { useAuth } from '../../../auth/AuthProvider';
import { useAddressFill } from '../../../lib/addressFill';
import { DateCreatedField } from '../../DateCreatedField';
import { AddressInput } from '../../AddressInput';
import { uploadDraftFile, uploadFile } from '../../../lib/upload';
import { Icon } from '../../Icon';
import { SearchSelect } from '../../ui/SearchSelect';
import { AssetStatusChip, ConditionChip, SitePicker, WarrantyChip } from '../../portfolio/PortfolioParts';
import { PeopleMulti } from '../../ui/PeopleMulti';
import { AssigneeSelect } from '../AssigneeAvailability';
import { useWoCatalogue } from '../fieldEdit';

interface CreateWorkOrderDialogProps {
  onClose: () => void;
}

type Values = Record<string, string>;

/** The bag key of the Assignee seat — drawn as a people picker, like intake. */
const ASSIGNEE_KEY = 'Assignee';
/** 0096 · the Comp the account team is chosen by. */
const COMP_KEY = '21. Comp';
/** The Client, whose choices follow the Comp. */
const CLIENT_KEY = 'Client';
const TEAM_KEYS = new Set(CLIENT_TEAM_FIELDS.map((f) => f.key));
/** Received on — pre-filled with now when the form opens. */
const RECEIVED_KEY = 'Date-Time Received';

/** The Eastern clock as a datetime-local value, 'YYYY-MM-DDTHH:mm', to
    the minute (Elise, 2026-11-16: 3:09 reads 3:09, never rounded to 3:00).
    The picker still offers minutes in tens and keeps the odd minute on offer. */
function localNowInput(): string {
  return easternInput(new Date());
}

const TEN_MINUTES = ['00', '10', '20', '30', '40', '50'];
const HOURS_12 = ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'];

type LooseDateTime = { date: string; h: string; mi: string; ap: 'AM' | 'PM' };

/** A local day as 'YYYY-MM-DD'. */
function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseDateTimeInput(v: string): LooseDateTime | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  const h24 = Number(m[2]);
  return { date: m[1], h: String(h24 % 12 === 0 ? 12 : h24 % 12), mi: m[3], ap: h24 < 12 ? 'AM' : 'PM' };
}

/**
 * A date and a time whose minutes go in tens (Elise, 2026-11-03). It looks
 * like the browser's datetime box ("11/03/2026, 04:40 AM") but the browser's
 * own time picker always slips the current minute into its list (04:08 among
 * 10, 20 …) and nothing switches that off, so the picker is ours: ONE button
 * (Elise, 2026-11-04 — the browser's date box beside our time button read as
 * two) opening a month calendar beside three columns — hour, minute (00, 10 …
 * 50) and AM / PM. The value is the datetime-local shape the
 * rest of the form reads, '' until a date is in; a date with no time picked
 * yet means 12:00 AM.
 */
function TenMinuteDateTime({ id, value, onChange, disabled }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const [loose, setLoose] = useState<LooseDateTime>({ date: '', h: '', mi: '', ap: 'AM' });
  const [open, setOpen] = useState(false);
  // The pop-up opens to the right of the box, or to its left when the window
  // has no room for it there (the last field of a row).
  const [toLeft, setToLeft] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cur = parseDateTimeInput(value) ?? loose;
  const emit = (next: LooseDateTime) => {
    setLoose(next);
    if (next.date === '') { onChange(''); return; }
    const h12 = Number(next.h || '12') % 12;
    const h24 = next.ap === 'PM' ? h12 + 12 : h12;
    onChange(`${next.date}T${String(h24).padStart(2, '0')}:${next.mi || '00'}`);
  };
  // Clicking anywhere else, or Escape, closes the time columns. On opening,
  // each column scrolls to its picked value (inside the column only, so the
  // dialog itself never jumps).
  useEffect(() => {
    if (!open) return;
    const pop = box.current?.querySelector<HTMLElement>('.dt10-pop');
    // Flip when it would pass the right edge of the window OR of the dialog
    // body, which scrolls and so clips whatever sticks out of it.
    if (pop && box.current) {
      const clip = box.current.closest('.modal-body')?.getBoundingClientRect().right ?? window.innerWidth;
      setToLeft(box.current.getBoundingClientRect().left + pop.offsetWidth > Math.min(clip, window.innerWidth) - 16);
    }
    box.current?.querySelectorAll<HTMLElement>('.dt10-opt.is-on').forEach((el) => {
      const col = el.parentElement;
      if (col) col.scrollTop = el.offsetTop - col.offsetTop - (col.clientHeight - el.offsetHeight) / 2;
    });
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // A value set elsewhere (an older template) may hold any minute; keep it on offer.
  const minutes = cur.mi && !TEN_MINUTES.includes(cur.mi) ? [cur.mi, ...TEN_MINUTES] : TEN_MINUTES;
  const timeLabel = cur.h === '' && cur.mi === '' ? '--:-- --' : `${(cur.h || '12').padStart(2, '0')}:${cur.mi || '00'} ${cur.ap}`;
  const dateLabel = cur.date ? `${cur.date.slice(5, 7)}/${cur.date.slice(8, 10)}/${cur.date.slice(0, 4)}` : 'mm/dd/yyyy';
  const label = `${dateLabel}, ${timeLabel}`;
  // The calendar shows the picked date's month, else this month; ‹ › page it.
  const [month, setMonth] = useState(() => (cur.date || easternDay()).slice(0, 7));
  useEffect(() => { if (open) setMonth((cur.date || easternDay()).slice(0, 7)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [my, mm] = month.split('-').map(Number);
  const stepMonth = (by: number) => setMonth(isoDay(new Date(my, mm - 1 + by, 1)).slice(0, 7));
  const first = new Date(my, mm - 1, 1);
  const days = Array.from({ length: 42 }, (_, i) => new Date(my, mm - 1, 1 - first.getDay() + i));
  const today = easternDay();
  const col = (name: string, items: string[], picked: string, show: (v: string) => string, pick: (v: string) => void) => (
    // data-oknob-own: no app-wide scrollbar rail in the time columns (Elise, 2026-11-04).
    <div className="dt10-col" role="listbox" aria-label={name} data-oknob-own="">
      {items.map((v) => (
        <button key={v} type="button" role="option" aria-selected={v === picked}
          className={`dt10-opt${v === picked ? ' is-on' : ''}`}
          onClick={() => pick(v)}>
          {show(v)}
        </button>
      ))}
    </div>
  );
  return (
    <div className={`dt10${disabled ? ' is-disabled' : ''}`} ref={box}>
      <button id={id} type="button" className={`fld dt10-btn${cur.date ? '' : ' is-empty'}`} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen((o) => !o)} disabled={disabled}>
        <span>{label}</span>
        <Icon name="calendar" size={14} />
      </button>
      {open && (
        <div className={`dt10-pop${toLeft ? ' is-right' : ''}`} role="dialog" aria-label="Pick a date and time">
          <div className="dt10-cal">
            <div className="dt10-cal-head">
              <button type="button" className="dt10-nav" aria-label="Previous month" onClick={() => stepMonth(-1)}>‹</button>
              <span>{first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
              <button type="button" className="dt10-nav" aria-label="Next month" onClick={() => stepMonth(1)}>›</button>
            </div>
            <div className="dt10-grid">
              {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => <span key={d} className="dt10-wd">{d}</span>)}
              {days.map((d) => {
                const iso = isoDay(d);
                const cls = ['dt10-day', d.getMonth() !== mm - 1 && 'is-out', iso === cur.date && 'is-on', iso === today && 'is-today']
                  .filter(Boolean).join(' ');
                return (
                  <button key={iso} type="button" className={cls} aria-pressed={iso === cur.date}
                    disabled={iso < '2000-01-01'} onClick={() => emit({ ...cur, date: iso })}>
                    {d.getDate()}
                  </button>
                );
              })}
            </div>
            <div className="dt10-cal-foot">
              <button type="button" className="dt10-link" onClick={() => { emit({ ...cur, date: '' }); setOpen(false); }}>Clear</button>
              <button type="button" className="dt10-link" onClick={() => emit({ ...cur, date: today })}>Today</button>
            </div>
          </div>
          {col('Hour', HOURS_12, cur.h, (h) => h.padStart(2, '0'), (h) => emit({ ...cur, h }))}
          {col('Minutes', minutes, cur.mi, (m) => m, (mi) => emit({ ...cur, mi }))}
          {col('AM or PM', ['AM', 'PM'], cur.ap, (a) => a, (a) => emit({ ...cur, ap: a as 'AM' | 'PM' }))}
        </div>
      )}
    </div>
  );
}

/** A datetime-local input wants 'YYYY-MM-DDTHH:mm'; a date input wants ten
    characters. Anything else goes through as typed. */
function valueForApi(raw: string, d: WoFieldDescriptor | undefined, type?: string): unknown {
  const s = raw.trim();
  if (s === '') return undefined;
  if (type === 'checkbox') return s === 'true' ? true : undefined;
  if (d?.type === 'money' || d?.type === 'number') {
    const n = Number(s.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : s;
  }
  // The Eastern clock as typed, the shape the field editor stores too.
  if (d?.type === 'datetime') return easternInput(s) || s;
  return s;
}

/**
 * The "Site and asset" step (0063). Off since 2026-11-03 (Elise): the team
 * does not pick sites on intake yet. Everything behind it — the picker, the
 * site → address fill, a template's site, `site_id` / `asset_id` on the API —
 * is kept; set this back to true to bring the step back.
 */
const SHOW_SITE_ON_CREATE = false;

export function CreateWorkOrderDialog({ onClose }: CreateWorkOrderDialogProps) {
  const navigate = useNavigate();
  /** The form left on purpose (created, saved as a draft, cancelled): no
      draft is filed on the way out. */
  const finished = useRef(false);
  const qc = useQueryClient();
  const { can, actingAs } = useAuth();
  // 2026-12-10 (Elise): a dispatcher's files are not From client — they wait
  // for a reviewer like any upload.
  const filesFromClient = mayAddFromClient(actingAs?.role, Boolean(actingAs?.is_super_admin));
  const catalogue = useWoCatalogue();
  const numberRef = useRef<HTMLInputElement>(null);
  const seesSites = SHOW_SITE_ON_CREATE && can('sites', 'view');
  const seesAssets = can('assets', 'view');

  const formQuery = useQuery({ queryKey: ['wo-create-form'], queryFn: getWoCreateForm, staleTime: 60_000 });
  const people = useQuery({ queryKey: ['principals'], queryFn: getPrincipals, staleTime: 5 * 60 * 1000 });
  const templates = useQuery({ queryKey: ['wo-create-templates'], queryFn: getWoCreateTemplates, staleTime: 60_000 });

  const [woNumber, setWoNumber] = useState('');
  const [values, setValues] = useState<Values>({});
  // 2026-12-30 (Elise) · who filled in each box, for the Logs: what a person
  // last put there and what a template did. A mark goes once the box holds
  // something else, so a value OBI brings back later is OBI's.
  const [touched, setTouched] = useState<Values>({});
  const [templated, setTemplated] = useState<Values>({});
  useEffect(() => {
    setTouched((m) => (m === touched ? dropStaleMarks(m, values) : m));
    setTemplated((m) => (m === templated ? dropStaleMarks(m, values) : m));
  }, [values, touched, templated]);
  const [error, setError] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  // 0063 · the site and the asset, and what the site last filled in.
  const [site, setSite] = useState<{ id: string; name: string } | null>(null);
  const [assetId, setAssetId] = useState('');
  const filled = useRef<Values>({});
  const [saving, setSaving] = useState<{ name: string; shared: boolean } | null>(null);
  const [templateNote, setTemplateNote] = useState<string | null>(null);

  useEffect(() => {
    numberRef.current?.focus();
  }, []);

  // 0064 · the layout for this client and trade is laid over the configured
  // form (a field it turns off is gone, one it requires is required); the API
  // picks the same layout again when it checks the work order.
  const configured = useMemo(() => formQuery.data ?? { fields: [] as WoCreateField[] }, [formQuery.data]);
  const layout = useMemo(
    () => pickFormLayout(configured.layouts ?? [], values['Client'], values[WO_TRADE_KEY]),
    [configured.layouts, values],
  );
  // 0130 · Original WO appears (and is required) only once "Is this WO a
  // recall?" is ticked.
  const recall = recallTicked(values[RECALL_KEY]);
  // 2026-11-16 · the SLA is required for a Corrigo client only (never for others).
  const form = useMemo(
    () => applyProblemTypeRule(applyCorrigoSlaRule(applyRecallRule(applyFormLayout(configured, layout), recall), values), values),
    [configured, layout, recall, values],
  );
  // 0064 · photos and files chosen here go up as soon as the work order exists.
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const onForm = useMemo(() => new Set(form.fields.map((f) => f.key)), [form.fields]);

  const set = (key: string, v: string) => {
    // The address fills City, State and Zip Code as it is typed or pasted;
    // they stay editable. A part only the ZIP table knows is completed below
    // (and again by the API on create, services/addressFill.ts).
    const parts = key === ADDRESS_KEY ? addressPartValues(parseAddressParts(v)) : {};
    setTouched((cur) => {
      const next = { ...cur, [key]: v };
      for (const k of Object.keys(parts)) delete next[k];
      return next;
    });
    setValues((cur) => {
      // 2026-11-13 (Elise): a trade picked by mistake left its sub category
      // behind, and the box then only suggested names matching it. Changing
      // the trade drops a sub category the new trade does not offer, so its
      // own list shows.
      const sub = (cur[WO_SUBCATEGORY_KEY] ?? '').trim();
      const dropSub =
        key === WO_TRADE_KEY &&
        v !== (cur[WO_TRADE_KEY] ?? '') &&
        sub !== '' &&
        !subcategoriesOfTrade(form.subcategories, v).some((s) => s.toLowerCase() === sub.toLowerCase());
      return { ...cur, ...parts, ...(dropSub ? { [WO_SUBCATEGORY_KEY]: '' } : {}), [key]: v };
    });
    setFlagged((f) => {
      if (!f.has(key)) return f;
      const next = new Set(f);
      next.delete(key);
      return next;
    });
  };
  useAddressFill(values[ADDRESS_KEY], (fill) => setValues(fill));

  // 2026-10-27 (Elise): Received on opens at the moment the form is filled
  // in, local time, and stays editable. Set once, when the form arrives, and
  // only while the box is still empty.
  const receivedSeeded = useRef(false);
  // What the form put there itself; while the box still holds it, Create
  // stamps the moment of the click instead (the form may sit open a while).
  const receivedSeedValue = useRef<string | null>(null);
  useEffect(() => {
    if (receivedSeeded.current) return;
    const f = form.fields.find((x) => x.key === RECEIVED_KEY);
    if (!f) return;
    receivedSeeded.current = true;
    const d = catalogue.get(`fields.${RECEIVED_KEY}`);
    const isDate = d?.type === 'date' || f.type === 'date';
    const now = localNowInput();
    setValues((cur) => {
      if ((cur[RECEIVED_KEY] ?? '').trim() !== '') return cur;
      const seed = isDate ? now.slice(0, 10) : now;
      receivedSeedValue.current = seed;
      return { ...cur, [RECEIVED_KEY]: seed };
    });
  }, [form.fields, catalogue]);

  // ── The site and the asset ─────────────────────────────────────────────────
  const siteQuery = useQuery({ queryKey: ['site', site?.id], queryFn: () => getSite(site!.id), enabled: Boolean(site) });
  const siteDetail: SiteDetail | null = site ? (siteQuery.data?.site ?? null) : null;
  // When a site's details arrive, it fills in what it knows — but never over
  // something a person typed: a field is touched only while it is empty or
  // still holds what the previous site put there.
  useEffect(() => {
    if (!siteDetail) return;
    setValues((cur) => {
      const next = { ...cur };
      for (const { key, from } of WO_SITE_AUTOFILL) {
        if (!onForm.has(key)) continue;
        const incoming = (siteDetail[from] ?? '').toString().trim();
        const current = (cur[key] ?? '').trim();
        if (incoming === '' || (current !== '' && current !== (filled.current[key] ?? ''))) continue;
        next[key] = incoming;
        filled.current[key] = incoming;
      }
      return next;
    });
  }, [siteDetail, onForm]);
  const pickSite = (s: { id: string; name: string } | null) => {
    setSite(s);
    setAssetId('');
    if (!s) {
      // Unpicking takes back only what the site itself had filled in.
      setValues((cur) => {
        const next = { ...cur };
        for (const [k, v] of Object.entries(filled.current)) if ((cur[k] ?? '').trim() === v) next[k] = '';
        return next;
      });
      filled.current = {};
    }
  };
  // ── 0096 · the account team ─────────────────────────────────────────────────
  // Once the Client and the Comp are picked (or the Client has only one team),
  // AM, TL and ATL fill from Clients › Account team — each only while it is
  // empty or still holds what the team last put there, like the site fill. A
  // client with a single team also fills an empty Comp. The dispatcher is
  // never filled. Each seat lists, and resolves a team name against, only the
  // people whose role is that seat's (AM → AM, TL → TL, ATL → ATL).
  const seatPeople = useMemo(() => {
    const humans = (people.data?.items ?? []).filter((p) => p.kind === 'human');
    return {
      am: seatNames(humans, 'am'), tl: seatNames(humans, 'tl'), atl: seatNames(humans, 'atl'),
      oa: humans.filter((p) => p.role === OA_ROLE_CODE).map((p) => p.name),
    };
  }, [people.data]);
  const team = useMemo(
    () => pickClientTeam(configured.client_teams ?? [], values['Client'], values[COMP_KEY]),
    [configured.client_teams, values],
  );
  const teamFill = useMemo(() => clientTeamValues(team, seatPeople), [team, seatPeople]);
  // 2026-10-27 · Sales Owner follows the team's salesperson when the dropdown
  // offers that name ("House" included).
  const salesOptions = useMemo(
    () => configured.fields.find((f) => f.key === SALES_OWNER_KEY)?.options ?? [],
    [configured.fields],
  );
  const salesFill = useMemo(() => salesOwnerFromTeam(team, salesOptions) ?? '', [team, salesOptions]);
  const teamFilled = useRef<Values>({});
  useEffect(() => {
    if (!people.isSuccess) return;
    setValues((cur) => {
      let changed = false;
      const next = { ...cur };
      const put = (key: string, incoming: string) => {
        if (!onForm.has(key)) return;
        const current = (cur[key] ?? '').trim();
        if (current !== '' && current !== (teamFilled.current[key] ?? '')) return;
        if (current === incoming) return;
        next[key] = incoming;
        changed = true;
      };
      if (team && (cur[COMP_KEY] ?? '').trim() === '') {
        put(COMP_KEY, team.billing_entity);
        teamFilled.current[COMP_KEY] = team.billing_entity;
      }
      for (const key of [...CLIENT_TEAM_FIELDS.map((s) => s.key), OA_SEAT_KEY]) {
        const incoming = teamFill.values[key] ?? '';
        put(key, incoming);
        teamFilled.current[key] = incoming;
      }
      put(SALES_OWNER_KEY, salesFill);
      teamFilled.current[SALES_OWNER_KEY] = salesFill;
      return changed ? next : cur;
    });
  }, [team, teamFill, salesFill, onForm, people.isSuccess]);

  // 2026-10-30 · Client Portal Type follows the client: its record's Portal
  // type (Clients › Edit, 0193) first, else its check-in method
  // (Clients › a client › Check-in method) for the Comp. Nobody picks it
  // (2026-12-30), so a template's or an older draft's value is replaced too.
  const portalFill = useMemo(
    () => pickClientPortalType(configured.client_portal_types ?? [], values['Client'], values[COMP_KEY]) ?? '',
    [configured.client_portal_types, values],
  );
  const portalNow = values[PORTAL_TYPE_KEY] ?? '';
  useEffect(() => {
    if (!onForm.has(PORTAL_TYPE_KEY) || portalNow === portalFill) return;
    setValues((cur) => ({ ...cur, [PORTAL_TYPE_KEY]: portalFill }));
  }, [portalFill, portalNow, onForm]);

  const assets = siteDetail?.asset_list.filter((a) => a.status !== 'retired') ?? [];
  const asset = assets.find((a) => a.id === assetId) ?? null;

  // ── The duplicate check ────────────────────────────────────────────────────
  // Debounced, and it carries the store, trade, site and asset so the
  // near-match warning appears as soon as there is something to match on.
  const [debounced, setDebounced] = useState({ wo_number: '', store: '', trade: '', site_id: '', asset_id: '' });
  const store = values['Store'] ?? '';
  const trade = values[WO_TRADE_KEY] ?? '';
  const siteId = site?.id ?? '';
  useEffect(() => {
    const t = setTimeout(() => setDebounced({ wo_number: woNumber.trim(), store, trade, site_id: siteId, asset_id: assetId }), 300);
    return () => clearTimeout(t);
  }, [woNumber, store, trade, siteId, assetId]);

  const check = useQuery({
    queryKey: ['wo-number-check', debounced],
    queryFn: () => checkWoNumber(debounced),
    enabled: debounced.wo_number.length > 0 || (debounced.store !== '' && debounced.trade !== '') || debounced.site_id !== '' || debounced.asset_id !== '',
  });

  const taken = check.data?.taken === true && debounced.wo_number === woNumber.trim();
  const near = check.data?.near ?? [];

  // ── What is still missing ──────────────────────────────────────────────────
  const bag = useMemo(() => {
    const out: Record<string, unknown> = {};
    for (const f of form.fields) {
      const v = valueForApi(values[f.key] ?? '', catalogue.get(`fields.${f.key}`), f.type);
      if (v !== undefined) out[f.key] = v;
    }
    return out;
  }, [form.fields, values, catalogue]);

  const missing = useMemo(() => woCreateMissing(form, bag, woNumber), [form, bag, woNumber]);
  // UAT #39 (Elise, 2026-11-16): a Create clicked while something is missing
  // paints every missing field red (and each one clears as it is filled), and
  // hovering a blocked Create lists what is still needed.
  const [triedCreate, setTriedCreate] = useState(false);
  const missingFields = useMemo(
    () => form.fields.filter((f) => f.mode === 'required' && !woCreateValueFilled(bag[f.key])),
    [form.fields, bag],
  );
  const missingKeys = useMemo(() => new Set(missingFields.map((f) => f.key)), [missingFields]);
  const numberMissing = woNumber.trim().length === 0;
  const missingLabels = [
    ...(numberMissing ? ['WO #'] : []),
    ...missingFields.map((f) => (f.key === ASSIGNEE_KEY ? 'Dispatcher' : f.label)),
  ];
  const isFlagged = (key: string) => flagged.has(key) || (triedCreate && missingKeys.has(key));

  const originsFor = (sent: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(originsOf(values, touched, templated)).filter(([k]) => k in sent));

  const create = useMutation({
    mutationFn: () => {
      // A refresh while the work order is being created must not file a draft too.
      finished.current = true;
      let fields = bag;
      const seeded = receivedSeedValue.current;
      if (seeded !== null && values[RECEIVED_KEY] === seeded && seeded.length > 10) {
        const f = form.fields.find((x) => x.key === RECEIVED_KEY);
        const v = valueForApi(localNowInput(), catalogue.get(`fields.${RECEIVED_KEY}`), f?.type);
        if (v !== undefined) fields = { ...bag, [RECEIVED_KEY]: v };
      }
      return createWorkOrder({ wo_number: woNumber.trim(), fields, origins: originsFor(fields), site_id: site?.id ?? null, asset_id: assetId || null });
    },
    onSuccess: async (res) => {
      void qc.invalidateQueries({ queryKey: ['work-orders'] });
      void qc.invalidateQueries({ queryKey: ['sites-meta'] });
      // The work order exists now, whatever happens to its files: each one
      // goes up in turn, and one that fails is named on the way out rather
      // than holding the others back.
      const failed: string[] = [];
      for (let i = 0; i < files.length; i++) {
        setUploading(`Uploading ${i + 1} of ${files.length}…`);
        try {
          await uploadFile(res.task_id, files[i], filesFromClient ? { from_client: true } : { client_visible: false });
        } catch {
          failed.push(files[i].name);
        }
      }
      setUploading(null);
      const to = `/work-orders/${encodeURIComponent(res.wo_number)}`;
      if (failed.length > 0) {
        void tell({
          title: `${res.wo_number} was created`,
          message: `${failed.length === 1 ? 'One file' : `${failed.length} files`} could not be uploaded: ${failed.join(', ')}. Add ${failed.length === 1 ? 'it' : 'them'} from the Drive tab.`,
        });
        navigate(`${to}?tab=drive`);
      } else {
        navigate(files.length > 0 ? `${to}?tab=drive` : to);
      }
    },
    onError: (err: unknown) => {
      finished.current = false;
      if (err instanceof ApiRequestError) {
        setError(err.message);
        const details = (err as { details?: { missing?: unknown } }).details;
        const list = Array.isArray(details?.missing) ? (details?.missing as string[]) : [];
        const keys = new Set<string>();
        for (const f of form.fields) if (list.includes(f.label)) keys.add(f.key);
        setFlagged(keys);
      } else {
        setError('Could not create the work order');
      }
    },
  });

  // ── Templates ──────────────────────────────────────────────────────────────
  const applyTemplate = (t: WoCreateTemplate) => {
    const next: Values = {};
    for (const [k, v] of Object.entries(t.fields)) {
      if (!onForm.has(k) || v === null || v === undefined) continue;
      next[k] = typeof v === 'boolean' ? (v ? 'true' : '') : String(v);
    }
    // A template lays its values over the form; what it does not name stays.
    setValues((cur) => ({ ...cur, ...next }));
    setTemplated((cur) => ({ ...cur, ...next }));
    if (t.site && seesSites) {
      setSite(t.site);
      setAssetId('');
    }
    setTemplateNote(`Filled in from “${t.name}”. The WO # is still yours to type.`);
  };
  const saveTemplate = useMutation({
    mutationFn: () => saveWoCreateTemplate({ name: saving!.name.trim(), fields: bag, site_id: site?.id ?? null, shared: saving!.shared }),
    onSuccess: (res) => {
      qc.setQueryData(['wo-create-templates'], res);
      setTemplateNote(`Saved as “${saving!.name.trim()}”.`);
      setSaving(null);
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiRequestError ? e.message : 'Could not save the template'),
  });
  const dropTemplate = useMutation({
    mutationFn: (id: string) => deleteWoCreateTemplate(id),
    onSuccess: (res) => qc.setQueryData(['wo-create-templates'], res),
  });
  const templateList = templates.data?.templates ?? [];

  // ── Save as draft ──────────────────────────────────────────────────────────
  const canDraft = can(INTAKE_PERM_KEY, 'create');
  const draftInput = () => {
    const { [ASSIGNEE_KEY]: assignee, ...fields } = bag;
    return {
      wo_number: woNumber.trim() || null,
      fields,
      origins: originsFor(fields),
      assignee: typeof assignee === 'string' && assignee.trim() ? assignee : null,
    };
  };
  const saveDraft = useMutation({
    mutationFn: async () => {
      finished.current = true;
      const res = await createIntakeDraft(draftInput());
      // 0232 · the chosen files go with the draft (a dispatcher's cannot be
      // From client, so they are left to the work order's Drive tab).
      const failed: string[] = [];
      if (filesFromClient) {
        for (let i = 0; i < files.length; i++) {
          setUploading(`Uploading ${i + 1} of ${files.length}…`);
          try {
            await uploadDraftFile(res.item.id, files[i]);
          } catch {
            failed.push(files[i].name);
          }
        }
        setUploading(null);
      }
      return { id: res.item.id, failed };
    },
    onSuccess: ({ id, failed }) => {
      void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
      onClose();
      if (failed.length > 0) {
        void tell({
          title: 'The draft was saved',
          message: `${failed.length === 1 ? 'One file' : `${failed.length} files`} could not be uploaded: ${failed.join(', ')}. Add ${failed.length === 1 ? 'it' : 'them'} on the draft.`,
        });
        navigate(`/incoming/drafts/${id}`);
        return;
      }
      navigate('/incoming/drafts');
    },
    onError: (e) => {
      finished.current = false;
      setError(e instanceof ApiRequestError ? e.message : 'Could not save the draft');
    },
  });
  // What the form opens holding (Received on, filled in by itself) is not
  // "something typed": a form closed untouched leaves no draft behind.
  const somethingTyped =
    woNumber.trim() !== '' || Object.keys(bag).some((k) => k !== RECEIVED_KEY) || site !== null || files.length > 0;
  const lostOnDraft = [site ? 'the site' : null, assetId ? 'the asset' : null, files.length > 0 && !filesFromClient ? 'the files' : null].filter(Boolean);

  const busy = create.isPending || uploading !== null || saveDraft.isPending;

  // 2026-10-27 (Elise): leaving the form by the ✕ or a click outside it keeps
  // what was typed as a draft in Incoming › Drafts — an accidental exit loses
  // nothing. Only Cancel throws it away. Someone who may not start drafts
  // (`intake` create), or a form nothing was typed into, just closes.
  const dismiss = () => {
    if (busy) return;
    if (canDraft && somethingTyped) saveDraft.mutate();
    else onClose();
  };
  const blocked = taken || busy;
  const incomplete = missing.length > 0;
  const tryCreate = () => {
    if (blocked) return;
    if (incomplete) {
      setTriedCreate(true);
      // Take the person to the first field still to fill.
      const first = numberMissing ? 'new-wo-number' : missingFields[0] ? `new-wo-${missingFields[0].key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}` : null;
      const el = first ? document.getElementById(first) : null;
      if (el) {
        el.scrollIntoView({ block: 'center' });
        el.focus({ preventScroll: true });
      }
      return;
    }
    create.mutate();
  };

  // 2026-11-14 (Elise): an exit by mistake that skips the ✕ keeps the form
  // too. A refresh or a closed tab first asks the browser's "Leave site?"; if
  // the person leaves anyway, what was typed is filed as a draft on the way
  // out (`createIntakeDraftOnExit`, a keepalive request). Leaving the form
  // inside the app (Back, a link) files it the same way. Create, Save as
  // draft and Cancel finish the form (`finished`) and file nothing extra.
  const onExit = useRef<() => void>(() => undefined);
  onExit.current = () => {
    if (finished.current || !canDraft || !somethingTyped) return;
    finished.current = true;
    createIntakeDraftOnExit(draftInput());
  };
  const unsaved = useRef(false);
  unsaved.current = somethingTyped;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!unsaved.current || finished.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const leave = () => onExit.current();
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', leave);
      // Unmounted with the form still open (Back, a link): keep it as a draft.
      onExit.current();
      void qc.invalidateQueries({ queryKey: ['intake-drafts'] });
    };
  }, [qc]);
  const cancel = () => {
    finished.current = true;
    onClose();
  };

  // ── Drawing one field ──────────────────────────────────────────────────────
  const control = (f: WoCreateField) => {
    const d = catalogue.get(`fields.${f.key}`);
    const domId = `new-wo-${f.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    const val = values[f.key] ?? '';

    if (f.key === ASSIGNEE_KEY) {
      // #22 / M22 (Wave D, D3): only dispatchers can hold the seat.
      const humans = (people.data?.items ?? []).filter((p) => p.kind === 'human' && isDispatcherRole(p.role));
      // The name is still picked from the list; "Who's available?" beside it
      // opens the load view — the people on this work order's client, or every
      // dispatcher, each with ALL their active work orders.
      return (
        <AssigneeSelect id={domId} value={val} onChange={(v) => set(f.key, v)} disabled={busy} client={values['Client'] || null}>
          <option value="">Nobody yet</option>
          {humans.map((p) => (
            <option key={p.id} value={p.name}>{p.name}</option>
          ))}
        </AssigneeSelect>
      );
    }

    // 0096 · AM, TL and ATL: a person, filled from the client's account team
    // and still changeable here — among the people holding the seat's role.
    if (TEAM_KEYS.has(f.key)) {
      const role = seatRoleForField(f.key);
      const humans = people.data?.items.filter((p) => p.kind === 'human' && p.role === role) ?? [];
      const unmatched = teamFill.unmatched[f.key];
      return (
        <>
          <select id={domId} className="fld" value={val} onChange={(e) => set(f.key, e.target.value)} disabled={busy}>
            <option value="">Nobody</option>
            {val && !humans.some((p) => p.name === val) && <option value={val}>{val}</option>}
            {humans.map((p) => (
              <option key={p.id} value={p.name}>{p.name}</option>
            ))}
          </select>
          {team && val !== '' && val === (teamFilled.current[f.key] ?? '') && (
            <span className="hint">
              From the {team.billing_entity} account team{unmatched && val === unmatched ? ' · no account with this name yet' : ''}
            </span>
          )}
        </>
      );
    }

    // 2026-12-30 · the client's portal: shown, never picked.
    if (f.key === PORTAL_TYPE_KEY) {
      return (
        <>
          <input id={domId} type="text" className="fld" value={val} readOnly placeholder="Filled in from the client" />
          {(values['Client'] ?? '').trim() !== '' && val === '' && (
            <span className="hint">This client has no portal set. A manager can set it under Clients.</span>
          )}
        </>
      );
    }

    // 0243 · the OP Admins, filled from the account team; one or more.
    if (f.key === OA_SEAT_KEY) {
      return (
        <>
          <PeopleMulti id={domId} value={assigneeNames(val)} options={seatPeople.oa} onChange={(names) => set(f.key, names.join(', '))} disabled={busy} label={f.label} />
          {team && val !== '' && val === (teamFilled.current[f.key] ?? '') && (
            <span className="hint">From the {team.billing_entity} account team</span>
          )}
        </>
      );
    }

    // 0063 · a tick. Unticked sends nothing, so "required" means "must be ticked".
    // A tick this person may not set (Escalated for the dispatchers, 0038)
    // is drawn locked: the API would refuse it on Create.
    if (f.type === 'checkbox') {
      const pk = fieldPermKey(`fields.${f.key}`);
      const locked = !(can(pk, 'view') && can(pk, 'edit'));
      return (
        <label className="tmap-check" title={locked ? 'Your role cannot set this field — a manager can, once the work order exists.' : undefined}>
          <input id={domId} type="checkbox" checked={val === 'true'} onChange={(e) => set(f.key, e.target.checked ? 'true' : '')} disabled={busy || locked} />
          <span>Yes</span>
        </label>
      );
    }

    // 0130 · the work order a recall goes back to: picked from the work
    // orders on file (the API refuses a number nobody answers to).
    if (f.key === ORIGINAL_WO_KEY) {
      return <OriginalWoPicker id={domId} value={val} onChange={(v) => set(f.key, v)} disabled={busy} />;
    }

    // 0063 · 2026-12-21 (Elise): the sub-category is one of the picked
    // trade's (Admin › Settings › Sub-categories), never typed; a trade with
    // none on file leaves it empty.
    if (f.key === WO_SUBCATEGORY_KEY) {
      const subs = subcategoriesOfTrade(form.subcategories, trade);
      const none = (trade ?? '').trim() === '' ? 'Pick the Trade first' : `${trade} has no sub-categories`;
      return (
        <select
          id={domId}
          className="fld"
          value={val}
          onChange={(e) => set(f.key, e.target.value)}
          disabled={busy || subs.length === 0}
          title={subs.length === 0 ? `${none} (${SUBCATEGORY_ADMIN_HINT})` : undefined}
        >
          <option value="">{subs.length === 0 ? `— ${none} —` : '—'}</option>
          {subs.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      );
    }

    const all = d?.options ?? f.options.map((o) => ({ value: o, label: o }));
    // 2026-10-27 (Elise): once a Comp is picked, Client offers only the
    // clients that work under it (their account team or check-in row is filed
    // under that Comp); no Comp yet = every client.
    const options = f.key === CLIENT_KEY ? clientOptionsForComp(all, values[COMP_KEY], val) : all;
    if ((d?.type === 'select' || f.type === 'dropdown') && options.length > 0) {
      const extra = val && !options.some((o) => o.value === val) ? [{ value: val, label: val }] : [];
      // 2026-12-30 (Elise): the client list is long, so it is searched by typing.
      const Pick = f.key === CLIENT_KEY ? SearchSelect : 'select';
      return (
        <Pick id={domId} className="fld" value={val} onChange={(e) => set(f.key, e.target.value)} disabled={busy}>
          <option value="">—</option>
          {[...extra, ...options].map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Pick>
      );
    }

    if (d?.subtype === 'long_text' || f.type === 'long_text') {
      return (
        <textarea
          id={domId}
          className="fld"
          rows={3}
          value={val}
          onChange={(e) => set(f.key, e.target.value)}
          disabled={busy}
        />
      );
    }

    const type =
      d?.type === 'datetime' || f.type === 'datetime' ? 'datetime-local'
      : d?.type === 'date' || f.type === 'date' ? 'date'
      : d?.subtype === 'phone' || f.type === 'phone' ? 'tel'
      : 'text';
    // Zip Code takes digits only; money and numbers digits and one point.
    const zip = f.key === ADDRESS_ZIP_KEY;
    const isMoney = d?.type === 'money' || f.type === 'currency';
    const numeric = isMoney || d?.type === 'number' || f.type === 'number';
    if (type === 'datetime-local') {
      return <TenMinuteDateTime id={domId} value={val} onChange={(v) => set(f.key, v)} disabled={busy} />;
    }
    // 0140 · the Address box offers Google Maps' addresses as it is typed;
    // anything typed is still accepted.
    if (f.key === ADDRESS_KEY) {
      return <AddressInput id={domId} className="fld" value={val} onChange={(v) => set(f.key, v)} disabled={busy} hint />;
    }

    return (
      <input
        id={domId}
        className="fld"
        type={type}
        value={val}
        onChange={(e) =>
          set(
            f.key,
            zip ? zipInputValue(e.target.value)
            : numeric ? numericInputValue(e.target.value, { money: isMoney, allowNegative: !isMoney })
            : e.target.value,
          )
        }
        inputMode={zip ? 'numeric' : numeric ? 'decimal' : undefined}
        maxLength={zip ? 10 : undefined}
        autoComplete="off"
        disabled={busy}
      />
    );
  };

  // Inside a section the fields follow the section's own list (Comp, Client,
  // Client Portal, FM; AM, TL, ATL, Dispatcher), then whatever else lands there.
  const rank = (keys: readonly string[], k: string) => {
    const i = keys.indexOf(k);
    return i === -1 ? keys.length : i;
  };
  const sections = [...WO_CREATE_SECTIONS, WO_CREATE_MORE_SECTION].map((s) => ({
    ...s,
    fields: form.fields
      .filter((f) => f.section === s.id)
      .map((f, i) => ({ f, i }))
      .sort((x, y) => rank(s.keys, x.f.key) - rank(s.keys, y.f.key) || x.i - y.i)
      .map((x) => x.f),
  }));
  // The site step sits between the number and the configured sections.
  const stepOffset = seesSites ? 3 : 2;

  return (
    <div className="modal-scrim" onClick={dismiss} role="presentation">
      <div
        className="modal is-wide is-create-wo"
        role="dialog"
        aria-modal="true"
        aria-label="Add work order"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Add work order</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={dismiss}
            aria-label={canDraft && somethingTyped ? 'Close and keep as a draft' : 'Close'}
            title={canDraft && somethingTyped ? 'Close — what is typed is kept in Incoming › Drafts' : undefined}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* 0063 · start from a saved set of values. */}
          {(templateList.length > 0 || templateNote) && (
            <div className="wo-new-templates">
              {templateList.length > 0 && (
                <select
                  className="fld"
                  value=""
                  onChange={(e) => {
                    const t = templateList.find((x) => x.id === e.target.value);
                    if (t) applyTemplate(t);
                  }}
                  disabled={busy}
                  aria-label="Start from a template"
                >
                  <option value="">Start from a template…</option>
                  {templateList.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}{t.shared ? ' · shared' : ''}
                    </option>
                  ))}
                </select>
              )}
              {templateNote && <span className="hint">{templateNote}</span>}
              {templateList.some((t) => t.mine) && (
                <details className="wo-new-mine">
                  <summary>My templates</summary>
                  <ul>
                    {templateList.filter((t) => t.mine).map((t) => (
                      <li key={t.id}>
                        {t.name}
                        <button type="button" className="link-btn" disabled={dropTemplate.isPending} onClick={() => dropTemplate.mutate(t.id)}>Delete</button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {/* WO # leads, always required, and checked as it is typed. */}
          <section className="import-step">
            <h3>
              <span className="step-n">1</span> The number
            </h3>
            <div className={`field${taken || (triedCreate && numberMissing) ? ' is-missing' : ''}`}>
              <label className="lbl" htmlFor="new-wo-number">
                WO # <span className="req" aria-hidden="true">*</span>
              </label>
              <input
                id="new-wo-number"
                ref={numberRef}
                className="fld mono"
                type="text"
                autoComplete="off"
                value={woNumber}
                onChange={(e) => {
                  setWoNumber(e.target.value);
                  setError(null);
                }}
                disabled={busy}
              />
            </div>

            {taken && check.data?.existing && <TakenNotice hit={check.data.existing} />}
          </section>

          {/* 0063 · the site and the asset, from the portfolio. */}
          {seesSites && (
            <section className="import-step">
              <h3>
                <span className="step-n">2</span> Site and asset
              </h3>
              <p className="hint">Pick the site to fill in its client, store and address. Leave it empty for a site that is not on file yet.</p>
              <div className="intake-grid">
                <div className="field intake-wide">
                  <span className="lbl">Site</span>
                  <SitePicker value={site} onPick={pickSite} />
                </div>
                {site && seesAssets && (
                  <div className="field intake-wide">
                    <label className="lbl" htmlFor="new-wo-asset">Asset</label>
                    <select id="new-wo-asset" className="fld" value={assetId} onChange={(e) => setAssetId(e.target.value)} disabled={busy || siteQuery.isLoading}>
                      <option value="">{siteQuery.isLoading ? 'Loading the assets…' : assets.length === 0 ? 'No assets on file at this site' : 'Not about one asset'}</option>
                      {assets.map((a) => (
                        <option key={a.id} value={a.id}>{[a.name, a.location].filter(Boolean).join(' — ')}</option>
                      ))}
                    </select>
                    {asset && (
                      <span className="wo-new-asset">
                        <span className="hint">{[asset.category, asset.asset_type, [asset.manufacturer, asset.model_number].filter(Boolean).join(' '), asset.serial_number ? `serial ${asset.serial_number}` : null].filter(Boolean).join(' · ')}</span>
                        <AssetStatusChip status={asset.status} />
                        <ConditionChip condition={asset.condition} />
                        <WarrantyChip state={asset.warranty} expiresOn={asset.warranty_expires_on} />
                        {asset.warranty === 'active' || asset.warranty === 'expiring' ? <span className="hint">Under warranty — check before quoting.</span> : null}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {!taken && near.length > 0 && <NearNotice hits={near} />}
          {layout && (
            <p className="wo-new-layout">
              <Icon name="layers" size={12} /> Using the <b>{layout.name}</b> layout for {[layout.client, layout.trade].filter(Boolean).join(' · ')}: some fields are hidden or required.
            </p>
          )}

          {/* Everything else, in the order the admin arranged it. */}
          {sections
            .filter((s) => s.fields.length > 0)
            .map((s, i) => (
              <section className="import-step" key={s.id}>
                <h3>
                  <span className="step-n">{i + stepOffset}</span> {s.title}
                </h3>
                {s.hint && <p className="hint">{s.hint}</p>}
                <div className="intake-grid">
                  {s.id === 'when' && !s.fields.some((f) => f.key === 'Date Created') && <DateCreatedField id="new-wo-created" />}
                  {s.fields.map((f) => (
                    <div
                      className={`field${isFlagged(f.key) ? ' is-missing' : ''}${
                        catalogue.get(`fields.${f.key}`)?.subtype === 'long_text' ? ' intake-wide' : ''
                      }`}
                      key={f.key}
                    >
                      <label className="lbl" htmlFor={`new-wo-${f.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`}>
                        {/* 2026-10-27 · the Assignee seat reads as what it is here. */}
                        {f.key === ASSIGNEE_KEY ? 'Dispatcher' : f.label}
                        {f.mode === 'required' && (
                          <span className="req" aria-hidden="true"> *</span>
                        )}
                      </label>
                      {control(f)}
                    </div>
                  ))}
                </div>
              </section>
            ))}

          {/* 0064 · photos and files, uploaded right after the work order is made. */}
          {formQuery.isSuccess && configured.storage_ready === true && can('work_orders/tabs/overview', 'view') && (
            <section className="import-step">
              <h3>
                <span className="step-n">{sections.filter((s) => s.fields.length > 0).length + stepOffset}</span> Photos and files
              </h3>
              <div className="wo-new-files">
                <label className="btn-sm is-ghost" style={{ width: 'fit-content', cursor: 'pointer' }}>
                  <Icon name="upload" size={12} /> Choose files
                  <input
                    type="file"
                    multiple
                    hidden
                    disabled={busy}
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      setFiles((cur) => [...cur, ...picked].slice(0, 10));
                    }}
                  />
                </label>
                {files.length > 0 && (
                  <ul>
                    {files.map((f, i) => (
                      <li key={`${f.name}-${i}`}>
                        <Icon name={f.type.startsWith('image/') ? 'image' : 'file'} size={12} />
                        {f.name} <span className="hint">{formatBytes(f.size)}</span>
                        <button type="button" className="link-btn" disabled={busy} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>Remove</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {formQuery.isLoading && <p className="hint">Loading the form…</p>}
          {formQuery.isSuccess && form.fields.length === 0 && (
            <p className="hint">
              No fields are on the create form yet. An admin adds them in Admin › Custom fields.
            </p>
          )}

          {saving && (
            <div className="wo-new-save">
              <label className="lbl" htmlFor="new-wo-template-name">Save what is filled in as a template</label>
              <input id="new-wo-template-name" className="fld" autoFocus value={saving.name} autoComplete="off" maxLength={120} onChange={(e) => setSaving({ ...saving, name: e.target.value })} />
              {can('admin/fields', 'edit') && (
                <label className="tmap-check">
                  <input type="checkbox" checked={saving.shared} onChange={(e) => setSaving({ ...saving, shared: e.target.checked })} />
                  <span>Share it with everyone</span>
                </label>
              )}
              <span className="hint">The WO # and the asset are not saved — they belong to one job.</span>
              <span style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn-sm" disabled={saving.name.trim() === '' || saveTemplate.isPending} onClick={() => saveTemplate.mutate()}>Save template</button>
                <button type="button" className="btn-sm is-ghost" onClick={() => setSaving(null)}>Cancel</button>
              </span>
            </div>
          )}
          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <span className="card-meta">
            {taken ? 'That number is already taken'
            : missing.length > 0 ? `Still needs ${describeMissing(missing)}`
            : 'Ready'}
          </span>
          {!saving && (Object.keys(bag).length > 0 || site) && (
            <button type="button" className="btn-sm is-ghost" onClick={() => setSaving({ name: '', shared: false })} disabled={busy}>
              Save as template
            </button>
          )}
          <button
            type="button"
            className="btn-sm is-ghost"
            onClick={cancel}
            disabled={busy}
            title={canDraft && somethingTyped ? 'Throw this work order away — nothing is kept' : undefined}
          >
            Cancel
          </button>
          {canDraft && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => saveDraft.mutate()}
              disabled={busy || !somethingTyped}
              title={
                !somethingTyped
                  ? 'Type something first'
                  : lostOnDraft.length > 0
                    ? `Keeps what is typed in Incoming › Drafts. A draft does not keep ${lostOnDraft.join(', ')} yet.`
                    : 'Keeps what is typed in Incoming › Drafts, to finish and submit later'
              }
            >
              <Icon name="pencil" size={12} />
              {saveDraft.isPending ? 'Saving…' : 'Save as draft'}
            </button>
          )}
          <span className={`cwo-create${incomplete && !blocked ? ' is-incomplete' : ''}`}>
            <button
              type="button"
              className="btn-sm is-primary"
              onClick={tryCreate}
              disabled={blocked}
              aria-disabled={incomplete || undefined}
              aria-describedby={incomplete && !blocked ? 'cwo-missing-tip' : undefined}
              title={taken ? 'Change the WO # first' : undefined}
            >
              {uploading ?? (busy ? 'Creating…' : files.length > 0 ? `Create and upload ${files.length} ${files.length === 1 ? 'file' : 'files'}` : 'Create work order')}
            </button>
            {incomplete && !blocked && (
              <span className="cwo-missing-tip" id="cwo-missing-tip" role="tooltip">
                <b>Still needed before you can create:</b>
                <ul>
                  {missingLabels.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </span>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The number is taken: say by what, and link to it. */
/** 0130 · "Original WO": type a few characters of the WO #, the client's WO #
    or the title, and pick one of the work orders on file. */
function OriginalWoPicker({ id, value, onChange, disabled }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(value.trim()), 250);
    return () => clearTimeout(t);
  }, [value]);
  const hits = useQuery({
    queryKey: ['original-wo-search', term],
    queryFn: () => listWorkOrders({ search: term, limit: 8 }),
    enabled: term.length >= 2,
    staleTime: 30_000,
  });
  const items = hits.data?.items ?? [];
  const exact = items.some((w) => w.wo_number.toLowerCase() === value.trim().toLowerCase());
  return (
    <>
      <input
        id={id}
        className="fld"
        list={`${id}-list`}
        value={value}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
      <datalist id={`${id}-list`}>
        {items.map((w) => (
          <option key={w.id} value={w.wo_number}>
            {[w.ext_name, w.client, w.title].filter(Boolean).join(' · ')}
          </option>
        ))}
      </datalist>
      {value.trim().length >= 2 && hits.isSuccess && !exact && (
        <span className="hint">
          {items.length === 0 ? 'No work order matches — check the number' : 'Pick the original work order from the list'}
        </span>
      )}
    </>
  );
}

function TakenNotice({ hit }: { hit: WoDuplicateHit }) {
  return (
    <p className="modal-error">
      <Icon name="alert" size={14} />{' '}
      <strong>{hit.wo_number}</strong> already exists{hit.deleted ? ' (in the trash)' : ''} —{' '}
      {hit.client ?? 'no client'} · {hit.status}
      {hit.deleted && <> · restoring it would clash, so the number stays taken</>}
      {!hit.deleted && (
        <>
          {' '}
          <a href={`/work-orders/${encodeURIComponent(hit.wo_number)}`}>Open it</a>
        </>
      )}
    </p>
  );
}

const WHY: Record<NonNullable<WoDuplicateHit['why']>, string> = {
  asset: 'same asset',
  site: 'same site',
  store_trade: 'same store and trade',
};

/** Not a block: something already open looks like this job. */
function NearNotice({ hits }: { hits: WoDuplicateHit[] }) {
  return (
    <div className="hint near-box">
      <Icon name="alert" size={14} /> <b>Possible duplicates.</b>{' '}
      {hits.length === 1 ? 'One open work order looks' : `${hits.length} open work orders look`} like this job
      (the same asset, the same site, or the same store and trade in the last {WO_NEAR_DUPLICATE_DAYS} days):
      <ul className="near-dupes">
        {hits.map((h) => (
          <li key={h.wo_number}>
            <a href={`/work-orders/${encodeURIComponent(h.wo_number)}`} target="_blank" rel="noreferrer">{h.wo_number}</a>
            {h.why && <span className="chip chip-sm">{WHY[h.why]}</span>} · {h.status}{h.trade ? ` · ${h.trade}` : ''} · {h.title}
          </li>
        ))}
      </ul>
      Carry on if this is a different job.
    </div>
  );
}
