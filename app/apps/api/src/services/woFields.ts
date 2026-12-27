// The work-order FIELD CATALOGUE and the filter/sort SQL it compiles to.
//
// Until now the list endpoint knew three filters by name (status_group,
// status_id, search) and every column was hardcoded in the SELECT. Letting a
// user filter on "any field" and choose their own columns means the set of
// addressable fields is no longer something the code can enumerate at compile
// time: the custom ones live in `field_def` and an administrator can add more.
//
// So this module is the single place that answers "what is a field?" for the
// list. Every other module — the list query, the export, the saved views, the
// web's filter builder — asks HERE rather than inventing its own vocabulary.
//
// SAFETY. A field's SQL expression comes from this file's own tables and is
// never built from request text. A CUSTOM field is addressed as
// `t.fields->>$n` with the key BOUND AS A PARAMETER, so a field key containing
// a quote is data, not syntax. Filter values are always parameters.

import { escapeLike, techKindOf, techRuleSql } from './techMatch.js';
import { AGE_BANDS, RELATIVE_DATE_RE, STATUS_FILTER_GROUP, STATUS_GROUPING_ORDER } from '@theone/shared';
import { query } from '../db.js';
import { ApiError } from '../errors.js';
import { findOptionFor } from '../lib/clickupValues.js';
import { CLIENT_FIELD_KEY, DISPATCHER_ROLE_CODES, OA_SEAT_KEY, ROLE_LIMITED_PERSON_FIELDS, SCREEN_HIDDEN_FIELD_KEYS, defaultClientSafe, seatRoleForField } from '@theone/shared';

export type FieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'select' | 'boolean';

export interface FieldOption {
  value: string;
  label: string;
  color?: string;
}

export interface FieldDescriptor {
  key: string;
  label: string;
  type: FieldType;
  /** Grouping in the field picker: 'Work order', 'Status', 'Custom field', … */
  group: string;
  /** Present for `select` fields whose vocabulary is known up front. */
  options?: FieldOption[];
  /** Custom fields live in the JSONB bag, addressed by key at query time. */
  custom?: boolean;
  sortable: boolean;
  /** Right-align in the table, and format as a number. */
  numeric?: boolean;
  /** The raw field_def type for custom fields ('long_text', 'phone', 'formula',
      'attachment', …). The 6-value `type` says how to COMPARE a value; the
      subtype says how to EDIT one — textarea vs input, or not at all. */
  subtype?: string;
  /** 0055 · derived at read time (never stored, never editable). Projected into
      a list row's `custom` map only when a view asks for the column. */
  computed?: boolean;
  /** 0084 (#17) · may go out on a shared Client Update (field_def.client_safe
      for custom fields; `defaultClientSafe` for the core columns). */
  client_safe?: boolean;
}

// ── Core (promoted column) fields ────────────────────────────────────────────
// `sql` is a raw fragment referencing the aliases in WO_FROM (t / s / hl).
// It is a compile-time constant in every case — see the SAFETY note above.

interface CoreField extends FieldDescriptor {
  sql: string;
  /** Distinct values of this column are offered as filter choices. */
  distinct?: boolean;
}

const PRIORITY_OPTIONS: FieldOption[] = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' },
];

/** Fallback only — the catalogue reads the live list from status_group_def. */
const GROUP_OPTIONS: FieldOption[] = [
  { value: 'open', label: 'Open' },
  { value: 'active', label: 'Active' },
  { value: 'done', label: 'Done' },
  { value: 'closed', label: 'Closed' },
];

// ── 0055 · computed columns ──────────────────────────────────────────────────
// Constants like every other core `sql`. Dates are read in the business time
// zone so "completed on" is the day Eastern saw it happen.

const LOCATION_SQL = `NULLIF(concat_ws(', ', NULLIF(btrim(t.city), ''), NULLIF(btrim(t.state), '')), '')`;

/** The day the work order last ENTERED the done/closed groups: the first move
    into them after its last move out. NULL while it is still open, and for a
    row that was imported already closed (no status history to read). */
const COMPLETED_ON_SQL = `(CASE WHEN t.status_group IN ('done', 'closed') THEN (
    SELECT (min(a.created_at) AT TIME ZONE 'America/New_York')::date
      FROM activity_log a
      JOIN status sd ON sd.id::text = a.after->>'status_id'
     WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'status_changed'
       AND sd.status_group IN ('done', 'closed')
       AND a.created_at > COALESCE((
             SELECT max(a2.created_at)
               FROM activity_log a2
               JOIN status so ON so.id::text = a2.after->>'status_id'
              WHERE a2.entity_type = 'task' AND a2.entity_id = t.id::text AND a2.action = 'status_changed'
                AND so.status_group NOT IN ('done', 'closed')), '-infinity'::timestamptz)
  ) END)`;

const AGE_BAND_SQL = `(CASE
    WHEN t.date_received IS NULL THEN NULL
    WHEN (now()::date - t.date_received) <= 7  THEN '${AGE_BANDS[0]}'
    WHEN (now()::date - t.date_received) <= 14 THEN '${AGE_BANDS[1]}'
    WHEN (now()::date - t.date_received) <= 30 THEN '${AGE_BANDS[2]}'
    WHEN (now()::date - t.date_received) <= 60 THEN '${AGE_BANDS[3]}'
    ELSE '${AGE_BANDS[4]}' END)`;

/** M13 (0084) · Margin % = (Total Invoiced − Cost) / Total Invoiced, to one
    decimal, as computeMoney (services/money.ts) works it out: NULL with no
    invoiced figure or a zero one, Cost read as 0 when unset. A value that is
    not a plain number reads as unset, so one odd bag never fails a list. */
const NUM_RE = `'^-?[0-9]+(\\.[0-9]+)?$'`;
const bagNum = (key: string) =>
  `(CASE WHEN (t.fields->>'${key}') ~ ${NUM_RE} THEN (t.fields->>'${key}')::numeric END)`;
const MARGIN_PCT_SQL = `(CASE WHEN COALESCE(${bagNum('Total Invoiced')}, 0) <> 0
    THEN round(((${bagNum('Total Invoiced')} - COALESCE(${bagNum('34. Cost')}, 0)) / ${bagNum('Total Invoiced')}) * 100, 1) END)`;

/** The newest client-visible message on the work order (ours or theirs). */
const LAST_CLIENT_MESSAGE_SQL = `(SELECT c.body FROM comment c
    WHERE c.task_id = t.id AND c.client_visible
    ORDER BY c.created_at DESC LIMIT 1)`;

/** The last day the work order went out in a client update email (0055). */
const LAST_SENT_TO_CLIENT_SQL = `(SELECT (max(a.created_at) AT TIME ZONE 'America/New_York')::date FROM activity_log a
    WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'client_update_sent')`;

const LAST_CLIENT_MESSAGE_AT_SQL = `(SELECT (max(c.created_at) AT TIME ZONE 'America/New_York')::date FROM comment c
    WHERE c.task_id = t.id AND c.client_visible)`;

/** 2026-11-30 · who raised the work order: the signer of its `created` row,
    "(automation)" after a service principal's name (Ecotrak sync, Planned
    maintenance, a rule). NULL for a row loaded before the log existed. */
const CREATED_BY_SQL = `(SELECT CASE WHEN p.kind = 'service' THEN p.display_name || ' (automation)' ELSE p.display_name END
    FROM activity_log a JOIN principal p ON p.id = a.actor_principal_id
    WHERE a.entity_type = 'task' AND a.entity_id = t.id::text AND a.action = 'created'
    ORDER BY a.id LIMIT 1)`;

const CORE_FIELDS: CoreField[] = [
  { key: 'wo_number',      label: 'WO #',           type: 'text',   group: 'Work order', sql: 't.wo_number',      sortable: true },
  { key: 'ext_name',       label: 'Client WO #',    type: 'text',   group: 'Work order', sql: 't.ext_name',       sortable: true },
  { key: 'title',          label: 'Title',          type: 'text',   group: 'Work order', sql: 't.title',          sortable: true },
  { key: 'description',    label: 'Description',    type: 'text',   group: 'Work order', sql: 't.description',    sortable: false },
  { key: 'client',         label: 'Client',         type: 'select', group: 'Work order', sql: 't.client',         sortable: true, distinct: true },
  { key: 'city',           label: 'City',           type: 'select', group: 'Site',       sql: 't.city',           sortable: true, distinct: true },
  { key: 'state',          label: 'State',          type: 'select', group: 'Site',       sql: 't.state',          sortable: true, distinct: true },
  { key: 'trade',          label: 'Trade',          type: 'select', group: 'Work order', sql: 't.trade',          sortable: true, distinct: true },
  { key: 'billing_entity', label: 'Billing entity', type: 'select', group: 'Money',      sql: 't.billing_entity', sortable: true, distinct: true },
  { key: 'nte',            label: 'NTE',            type: 'money',  group: 'Money',      sql: 't.nte',            sortable: true, numeric: true },
  { key: 'priority',       label: 'Priority',       type: 'select', group: 'Work order', sql: 't.priority',       sortable: true, options: PRIORITY_OPTIONS },
  { key: 'date_received',  label: 'Date received',  type: 'date',   group: 'Dates',      sql: 't.date_received',  sortable: true },
  { key: 'age_days',       label: 'Age (days)',     type: 'number', group: 'Dates',      sql: '(now()::date - t.date_received)', sortable: true, numeric: true },
  { key: 'home_list',      label: 'Home list',      type: 'select', group: 'Routing',    sql: 'hl.name',          sortable: true, distinct: true },
  { key: 'status',         label: 'Status',         type: 'select', group: 'Status',     sql: 's.name',           sortable: true },
  { key: 'status_group',   label: 'Status group',   type: 'select', group: 'Status',     sql: 't.status_group::text', sortable: true, options: GROUP_OPTIONS },
  { key: 'created_at',     label: 'Created',        type: 'date',   group: 'Dates',      sql: 't.created_at',     sortable: true },
  { key: 'updated_at',     label: 'Last updated',   type: 'date',   group: 'Dates',      sql: 't.updated_at',     sortable: true },
  // 0055 · computed columns for Client Updates (and any list that wants them).
  // Read-only, derived from the row and its history at read time.
  { key: 'location',       label: 'Location',       type: 'text',   group: 'Site',       sql: LOCATION_SQL,       sortable: true, computed: true },
  { key: 'completed_on',   label: 'Completed on',   type: 'date',   group: 'Dates',      sql: COMPLETED_ON_SQL,   sortable: true, computed: true },
  { key: 'age_band',       label: 'Age band',       type: 'select', group: 'Dates',      sql: AGE_BAND_SQL,       sortable: false, computed: true, options: AGE_BANDS.map((b) => ({ value: b, label: b })) },
  { key: 'last_client_message',    label: 'Last client message',    type: 'text', group: 'Messages', sql: LAST_CLIENT_MESSAGE_SQL,    sortable: false, computed: true },
  { key: 'last_client_message_at', label: 'Last client message on', type: 'date', group: 'Messages', sql: LAST_CLIENT_MESSAGE_AT_SQL, sortable: true,  computed: true },
  { key: 'last_sent_to_client',    label: 'Last sent to client',    type: 'date', group: 'Messages', sql: LAST_SENT_TO_CLIENT_SQL,    sortable: true,  computed: true },
  // 0084 (M13) · the money figure every role sees; Cost and Profit are hidden below TL.
  { key: 'margin_pct',     label: 'Margin %',       type: 'number', group: 'Money',      sql: MARGIN_PCT_SQL,     sortable: true, numeric: true, computed: true },
  { key: 'created_by',     label: 'Created by',     type: 'text',   group: 'Work order', sql: CREATED_BY_SQL,     sortable: true, computed: true },
];

const CORE_BY_KEY = new Map(CORE_FIELDS.map((f) => [f.key, f]));

/** The columns the table shows before anybody has chosen anything. */
export const DEFAULT_COLUMNS = [
  'wo_number',
  'fields.Due Date',
  'client',
  'trade',
  'city',
  'state',
  'fields.20. Last Update',
  'nte',
  'fields.34. Cost',
  'fields.35. WO Description',
]; // DEFAULT_VIEW in apps/web/src/lib/woView.ts says the same: keep in step.

// ── Custom fields ────────────────────────────────────────────────────────────
// `field_def.type` is the 13-value ClickUp-derived enum; the list only needs to
// know how to COMPARE a value, so the 13 collapse to five behaviours.

const CUSTOM_TYPE_MAP: Record<string, FieldType> = {
  checkbox: 'boolean',
  short_text: 'text',
  long_text: 'text',
  dropdown: 'select',
  date: 'date',
  datetime: 'datetime',
  // A person field (Assignee, AM, …) is a picker like a dropdown: its choices
  // are the people in the system, not free text (see `customDistinctOptions`).
  users: 'select',
  formula: 'text',
  currency: 'money',
  attachment: 'text',
  location: 'text',
  rating: 'number',
  url: 'text',
  number: 'number',
  phone: 'text',
};

interface FieldDefRow {
  key: string;
  label: string;
  type: string;
  type_config: { options?: unknown } | null;
  client_safe: boolean | null;
  retired: boolean;
}

let customCache: { at: number; fields: FieldDescriptor[]; retired: Set<string> } | null = null;
const CUSTOM_TTL_MS = 30_000;

/** Called by the admin field-def writes: without this, a rename or a new field
    would take up to 30 s to reach the catalogue. */
export function invalidateFieldCache(): void {
  customCache = null;
}

/** Select-typed custom fields with NO declared vocabulary (the `users` ones):
    their choices are read from the data instead. Rebuilt with the cache. */
let distinctCustomKeys: string[] = [];

/** Custom fields, keyed as they appear inside `task.fields`. Cached briefly:
    the catalogue is read on every list render and changes only when an
    administrator adds a field. A RETIRED field (0121) is left out unless
    `includeRetired` — resolveField asks for it, so a saved view, tracker or
    automation that still names one keeps resolving instead of failing. */
export async function listCustomFields(opts: { includeRetired?: boolean } = {}): Promise<FieldDescriptor[]> {
  const now = Date.now();
  if (!customCache || now - customCache.at >= CUSTOM_TTL_MS) customCache = await loadCustomFields(now);
  const { fields, retired } = customCache;
  return opts.includeRetired || retired.size === 0 ? fields : fields.filter((f) => !retired.has(f.key));
}

async function loadCustomFields(now: number): Promise<{ at: number; fields: FieldDescriptor[]; retired: Set<string> }> {
  const res = await query<FieldDefRow>(
    `SELECT key, label, type::text AS type, type_config, client_safe, retired_at IS NOT NULL AS retired
       FROM field_def
      ORDER BY position NULLS LAST, key ASC`,
  );

  // A key can be defined on more than one container; the list is workspace-wide
  // so the first definition of a key wins and the duplicate is dropped.
  const seen = new Set<string>();
  const fields: FieldDescriptor[] = [];
  const retired = new Set<string>();
  distinctCustomKeys = [];
  for (const r of res.rows) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    if (r.retired) retired.add(`fields.${r.key}`);
    const type = CUSTOM_TYPE_MAP[r.type] ?? 'text';
    const raw = r.type_config?.options;
    const options = Array.isArray(raw)
      ? raw.map(optionOf).filter((o): o is FieldOption => o !== null)
      : undefined;
    fields.push({
      key: `fields.${r.key}`,
      label: r.label || r.key,
      type,
      group: 'Custom field',
      options: type === 'select' ? options : undefined,
      custom: true,
      sortable: true,
      numeric: type === 'number' || type === 'money',
      subtype: r.type,
      client_safe: r.client_safe !== false,
    });
    if (type === 'select' && !options) distinctCustomKeys.push(r.key);
  }

  return { at: now, fields, retired };
}

/** Dropdown options arrive as `"Yes"` or `{name|label|value, color}` depending
    on which ClickUp export produced them. */
function optionOf(o: unknown): FieldOption | null {
  if (typeof o === 'string') return { value: o, label: o };
  if (o && typeof o === 'object') {
    const rec = o as Record<string, unknown>;
    const v = rec.name ?? rec.label ?? rec.value;
    if (typeof v === 'string' && v.length > 0) {
      const color = typeof rec.color === 'string' ? rec.color : undefined;
      return { value: v, label: v, color };
    }
  }
  return null;
}

/** Distinct values actually present for the `distinct: true` core columns —
    what makes "Client is ___" a picker instead of a free-text guess. */
async function distinctOptions(): Promise<Record<string, FieldOption[]>> {
  const out: Record<string, FieldOption[]> = {};
  for (const f of CORE_FIELDS) {
    if (!f.distinct) continue;
    const res = await query<{ v: string }>(
      `SELECT DISTINCT ${f.sql} AS v
         FROM task t
         LEFT JOIN container hl ON hl.id = t.home_list_id
        WHERE t.deleted_at IS NULL AND ${f.sql} IS NOT NULL AND ${f.sql} <> ''
        ORDER BY v ASC
        LIMIT 300`,
    );
    out[f.key] = res.rows.map((r) => ({ value: r.v, label: r.v }));
  }
  return out;
}

/**
 * The choices for a person field: EVERY user in the system — the assignee
 * (the dispatcher / operations manager handling the work order) can be anyone
 * on the team, whether or not they hold a work order today — plus any name
 * already written on a work order that is not a user (an ex-colleague, an
 * import), so no existing value is unreachable. Users are matched by display
 * name because that is what the JSONB bag stores.
 *
 * The AM, TL and ATL seats (Elise, 2026-10-27) offer only the people whose
 * role is that seat's (`seatRoleForField`) and nothing else — since
 * 2026-12-01 a name on a work order that is no account is no longer offered
 * (the work order's own value still shows in its editor). Completion Assignee
 * (2026-10-30) offers only AR users the same way (`ROLE_LIMITED_PERSON_FIELDS`).
 */
async function customDistinctOptions(): Promise<Record<string, FieldOption[]>> {
  const out: Record<string, FieldOption[]> = {};
  if (distinctCustomKeys.length === 0) return out;
  const people = await query<{ v: string; role: string | null }>(
    `SELECT display_name AS v, role
       FROM principal
      WHERE kind = 'human' AND status <> 'disabled'
      ORDER BY display_name ASC`,
  );
  for (const key of distinctCustomKeys) {
    const seatRole = seatRoleForField(key) ?? ROLE_LIMITED_PERSON_FIELDS[key] ?? null;
    const users = seatRole ? { rows: people.rows.filter((r) => r.role === seatRole) } : people;
    const onTasks = await query<{ v: string }>(
      `SELECT DISTINCT (t.fields->>$1) AS v
         FROM task t
        WHERE t.deleted_at IS NULL AND (t.fields->>$1) IS NOT NULL AND (t.fields->>$1) <> ''
        ORDER BY v ASC
        LIMIT 300`,
      [key],
    );
    const names = new Set(users.rows.map((r) => r.v));
    // A role-limited seat offers only that role's active accounts (Elise,
    // 2026-12-01: a stray "Fady" on work orders hid the real "Fady Curtis").
    if (!seatRole) for (const r of onTasks.rows) names.add(r.v);
    out[`fields.${key}`] = [...names]
      .sort((a, b) => a.localeCompare(b))
      .map((v) => ({ value: v, label: v }));
  }
  return out;
}

/** The FM dropdown's bag key; FM is the Client under ClickUp's spelling. */
const FM_FIELD_KEY = '22. FM';

export interface FieldCatalogue {
  fields: FieldDescriptor[];
  default_columns: string[];
}

/**
 * The Comps each client works under (2026-10-27): every billing entity it has
 * an account team (0096) or a check-in row (0100) filed under, keyed by
 * lower(btrim(name)). Feeds `comps` on the Client options, which the pickers
 * narrow by the chosen Comp. Decoration: a database before 0096 / 0100
 * answers 42P01 and the options simply carry no Comps.
 */
async function clientCompsByName(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  try {
    const r = await query<{ k: string; comps: string[] }>(
      `SELECT lower(btrim(c.name)) AS k, array_agg(DISTINCT upper(btrim(x.e)) ORDER BY upper(btrim(x.e))) AS comps
         FROM client c
         JOIN (SELECT client_id, billing_entity AS e FROM client_team
               UNION ALL
               SELECT client_id, billing_entity AS e FROM client_cico_method) x ON x.client_id = c.id
        WHERE c.deleted_at IS NULL AND btrim(coalesce(x.e, '')) <> ''
        GROUP BY 1`,
    );
    for (const row of r.rows) out.set(row.k, row.comps);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error('client comps unavailable', { code: err.code, message: err.message });
  }
  return out;
}

/**
 * Elise, 2026-12-08 · a list of clients offered in a filter or a picker names
 * only clients ON FILE (a client record in the Clients tab, not removed —
 * inactive ones included, their old work orders stay findable). A name typed
 * on a work order that is no client record is not offered. Pure.
 */
export function keepClientsOnFile(names: readonly string[], onFile: readonly string[]): string[] {
  const files = new Set(onFile.map((n) => n.trim().toLowerCase()));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const k = n.trim().toLowerCase();
    if (!k || !files.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

/** Pure. The FM is the Client under ClickUp's spelling ("Powerhouse" for PH),
    so an FM option is kept when a client on file is that option, directly or
    through the ClickUp alias table — and (Elise, 2026-12-08) it is SHOWN under
    the client's name in the Clients tab ("PH", not "Powerhouse"), its value
    unchanged so the filter still finds the work orders. One entry per client;
    when two clients land on one option, the one spelled like it names it. */
export function keepFmOptionsOnFile<O extends { value: string; label?: string }>(options: readonly O[], onFile: readonly string[]): (O & { label: string })[] {
  const norm = (v: string) => v.trim().toLowerCase();
  const labelOf = new Map<string, string>();
  const withName = options.map((o) => ({ ...o, name: o.value }));
  for (const c of onFile) {
    const hit = findOptionFor('22. FM', withName, c);
    if (!hit) continue;
    const had = labelOf.get(hit.value);
    if (had === undefined || (norm(c) === norm(hit.value) && norm(had) !== norm(hit.value))) labelOf.set(hit.value, c);
  }
  return options
    .filter((o) => labelOf.has(o.value))
    .map((o) => ({ ...o, label: labelOf.get(o.value) as string }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
}

/** Every client record on file (not removed), by name. */
export async function clientNamesOnFile(): Promise<string[]> {
  const r = await query<{ v: string }>(`SELECT name AS v FROM client WHERE deleted_at IS NULL ORDER BY lower(name)`);
  return r.rows.map((x) => x.v);
}

/** Everything the filter builder and column picker need, in one round trip. */
export async function getFieldCatalogue(): Promise<FieldCatalogue> {
  const [custom, distinct, statuses, groups] = await Promise.all([
    listCustomFields(),
    distinctOptions(),
    query<{ name: string; color: string }>(`SELECT name, color FROM status ORDER BY position ASC`),
    query<{ code: string; label: string }>(
      `SELECT code, label FROM status_group_def ORDER BY position ASC`,
    ),
  ]);
  // After `listCustomFields`, which is what decides the keys to read.
  const customDistinct = await customDistinctOptions();

  const core: FieldDescriptor[] = CORE_FIELDS.map((f) => {
    const { sql: _sql, distinct: _distinct, ...rest } = f;
    const options =
      f.key === 'status'
        ? statuses.rows.map((s) => ({ value: s.name, label: s.name, color: s.color }))
        : f.key === 'status_group'
          ? groups.rows.map((g) => ({ value: g.code, label: g.label }))
          : (distinct[f.key] ?? f.options);
    return { ...rest, options, client_safe: defaultClientSafe(f.key) };
  });

  // Wave D: the Client dropdown reads the client RECORDS (#11) and the
  // Assignee seat offers only active dispatchers (M22, D3) — the same lists
  // the API checks a write against (services/dataRules.ts).
  const [clientRecords, dispatchers, onFile] = await Promise.all([
    query<{ v: string }>(
      `SELECT name AS v FROM client WHERE deleted_at IS NULL AND is_active ORDER BY lower(name)`,
    ),
    query<{ v: string }>(
      `SELECT display_name AS v FROM principal
        WHERE kind = 'human' AND status <> 'disabled' AND role = ANY($1::text[])
        ORDER BY lower(display_name)`,
      [[...DISPATCHER_ROLE_CODES]],
    ),
    clientNamesOnFile(),
  ]);
  // 2026-12-08 · the Client and FM filters offer only clients on file.
  const coreClient = core.find((f) => f.key === 'client');
  if (coreClient?.options) {
    const kept = new Set(keepClientsOnFile(coreClient.options.map((o) => String(o.value)), onFile));
    coreClient.options = coreClient.options.filter((o) => kept.has(String(o.value)));
  }
  const clientComps = await clientCompsByName();
  const customWithOptions = custom.map((f) => {
    if (f.key === `fields.${CLIENT_FIELD_KEY}`) {
      return {
        ...f,
        type: 'select' as const,
        options: clientRecords.rows.map((r) => {
          const comps = clientComps.get(r.v.trim().toLowerCase());
          return comps ? { value: r.v, label: r.v, comps } : { value: r.v, label: r.v };
        }),
      };
    }
    // FM is the Client under ClickUp's spelling (Elise, 2026-12-08: "the FM
    // should be the values of the clients we have"), so its pickers and
    // filters offer the client records, and a filter on it reads the Client
    // (`exprFor`). The field's own ClickUp options still check a write.
    if (f.key === `fields.${FM_FIELD_KEY}`) {
      return { ...f, options: clientRecords.rows.map((r) => ({ value: r.v, label: r.v })) };
    }
    if (f.key === 'fields.Assignee') {
      return { ...f, options: dispatchers.rows.map((r) => ({ value: r.v, label: r.v })) };
    }
    if (f.key === 'fields.22. FM') {
      const fmOptions = customDistinct[f.key] ?? f.options;
      return fmOptions ? { ...f, options: keepFmOptionsOnFile(fmOptions, onFile) } : f;
    }
    return customDistinct[f.key] ? { ...f, options: customDistinct[f.key] } : f;
  });

  // 2026-11-03 (0121): Ecotrak ID stays written and synced but is never drawn.
  const shown = customWithOptions.filter((f) => !SCREEN_HIDDEN_FIELD_KEYS.includes(f.key));
  return { fields: [...core, ...shown], default_columns: [...DEFAULT_COLUMNS] };
}

// ── Resolution ───────────────────────────────────────────────────────────────

export interface ResolvedField {
  key: string;
  label: string;
  type: FieldType;
  custom: boolean;
  /** The JSONB key, for custom fields. */
  jsonKey?: string;
  /** Raw SQL for core fields (a constant from this module). */
  sql?: string;
  /** 0055 · a computed core column (see COMPUTED_WO_COLUMNS). */
  computed?: boolean;
  /** 0084 (#17) · may go out on a shared Client Update. */
  client_safe: boolean;
  /** Wave D (M2) · the declared dropdown options of a custom field, when it
      has any (the write is checked against them). */
  options?: string[];
  /** Wave D (M2) · the field_def type (`dropdown`, `users`, `currency`, …). */
  subtype?: string;
}

/** Turn a field key from a request into something safe to put in SQL, or throw.
    Unknown keys are rejected rather than ignored: silently dropping a filter
    would show the user MORE rows than they asked for, which is the dangerous
    direction to fail in. */
export async function resolveField(key: string): Promise<ResolvedField> {
  const core = CORE_BY_KEY.get(key);
  if (core) {
    return { key, label: core.label, type: core.type, custom: false, sql: core.sql, computed: core.computed, client_safe: defaultClientSafe(key) };
  }
  if (key.startsWith('fields.')) {
    const jsonKey = key.slice('fields.'.length);
    const custom = (await listCustomFields({ includeRetired: true })).find((f) => f.key === key);
    if (custom) {
      return {
        key,
        label: custom.label,
        type: custom.type,
        custom: true,
        jsonKey,
        client_safe: custom.client_safe !== false,
        options: custom.options?.map((o) => o.value),
        subtype: custom.subtype,
      };
    }
  }
  throw new ApiError('BAD_REQUEST', `Unknown field "${key}"`, { field: key });
}

// ── Filters ──────────────────────────────────────────────────────────────────

export const FILTER_OPS = [
  'is_set',
  'is_not_set',
  'eq',
  'neq',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in',
  'not_in',
  'is_true',
  'is_false',
] as const;

export type FilterOp = (typeof FILTER_OPS)[number];

/** Which operators a field of each type accepts. The web renders exactly this
    list, and the server re-checks it — a saved view can outlive a field whose
    type an administrator later changed. */
export const OPS_BY_TYPE: Record<FieldType, FilterOp[]> = {
  text: ['contains', 'not_contains', 'eq', 'neq', 'starts_with', 'ends_with', 'in', 'not_in', 'is_set', 'is_not_set'],
  select: ['eq', 'neq', 'in', 'not_in', 'contains', 'is_set', 'is_not_set'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_set', 'is_not_set'],
  money: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_set', 'is_not_set'],
  date: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_set', 'is_not_set'],
  // A datetime FILTERS like a date (whole days — see dateExpr); the extra
  // precision only shows in display and sorting.
  datetime: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_set', 'is_not_set'],
  boolean: ['is_true', 'is_false', 'is_set', 'is_not_set'],
};

export interface FilterRule {
  field: string;
  op: FilterOp;
  /** Same union as the wire contract (@theone/shared WoFilterRule): `between`
      takes a pair, `in`/`not_in` a list, everything else a scalar. The shape
      is still checked against the FIELD's type in compileRule. */
  value?: string | number | boolean | Array<string | number> | null;
  /** 'and' | 'or' against the PREVIOUS rule. See compileFilters. */
  join?: 'and' | 'or';
}

export interface FilterSet {
  match: 'all' | 'any';
  rules: FilterRule[];
}

export const EMPTY_FILTERS: FilterSet = { match: 'all', rules: [] };

/** Accumulates `$n` placeholders so every caller shares one parameter array. */
export class Params {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

/** What may follow a real day in a datetime value Postgres can cast: nothing,
    or 'T' / ' ' + HH:MM[:SS[.fff]] (hour 00–23) + an optional zone. */
const DATETIME_TAIL_RE =
  '^.{10}([T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]+)?)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)?)?$';

/** `then` only when `raw` starts with a day the calendar has; NULL otherwise.
    A shape check alone let '2027-02-30' reach the cast, which failed the whole
    list for everyone (Elise, 2026-11-25). The CASEs are nested on purpose:
    Postgres evaluates a CASE's conditions in order, AND gives no such promise,
    and the day check casts text that only the outer pattern makes safe. */
function realDayGuard(raw: string, then: string): string {
  return `CASE WHEN ${raw} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])'
    THEN CASE WHEN substring(${raw} from 9 for 2)::int
                   <= extract(day from (substring(${raw} from 1 for 7) || '-01')::date + interval '1 month' - interval '1 day')
              THEN ${then} END END`;
}

/**
 * The SQL expression for a field, TYPED for comparison.
 *
 * A custom field is text in the JSONB bag no matter what its declared type is,
 * so a numeric or date comparison has to cast — and casting whatever a ClickUp
 * export happened to put in that key will throw on the first malformed row.
 * Hence the guarded CASE: a value that does not look like a number/date
 * compares as NULL (i.e. "not set") instead of failing the whole query.
 */
function exprFor(f: ResolvedField, p: Params, forceText = false): string {
  if (!f.custom) return f.sql as string;
  // FM = the Client: most work orders leave FM empty and the rest spell it
  // ClickUp's way ("Powerhouse" for PH), so "FM is Cava" asks the Client,
  // falling back to the FM text only when the work order names no client.
  if (f.jsonKey === FM_FIELD_KEY) {
    const c = p.add(CLIENT_FIELD_KEY);
    const fm = p.add(FM_FIELD_KEY);
    return `COALESCE(NULLIF(btrim(t.fields->>${c}), ''), NULLIF(btrim(t.client), ''), t.fields->>${fm})`;
  }
  const k = p.add(f.jsonKey);
  const raw = `(t.fields->>${k})`;
  if (forceText) return raw;
  switch (f.type) {
    case 'number':
    case 'money':
      return `CASE WHEN ${raw} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN ${raw}::numeric END`;
    case 'date':
      return realDayGuard(raw, `substring(${raw} from 1 for 10)::date`);
    case 'datetime':
      // Full precision, so sorting keeps the time; a date-only value casts to
      // midnight. Filters go through dateExpr, which truncates back to days.
      // A stamp with its own zone ('…Z') compares as its Eastern clock time.
      // A time Postgres could not read after a real day counts as midnight.
      return realDayGuard(
        raw,
        `CASE WHEN ${raw} ~ '${DATETIME_TAIL_RE}' 
           THEN CASE WHEN ${raw} ~ '[0-9]{2}:[0-9]{2}.*(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
                     THEN ${raw}::timestamptz AT TIME ZONE 'America/New_York' ELSE ${raw}::timestamp END
           ELSE substring(${raw} from 1 for 10)::timestamp END`,
      );
    case 'boolean':
      return `CASE WHEN lower(${raw}) IN ('true','yes','1') THEN true
                   WHEN lower(${raw}) IN ('false','no','0') THEN false END`;
    default:
      return raw;
  }
}

/** A value coerced to the shape its field's SQL expression compares against. */
function coerce(f: ResolvedField, v: unknown): unknown {
  if (f.type === 'number' || f.type === 'money') {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new ApiError('BAD_REQUEST', `"${f.label}" needs a number`);
      return v;
    }
    // `Number("")` is 0, so stripping "abc" down to "" and trusting isFinite
    // would turn a typo into the filter `>= 0` — which quietly matches
    // everything instead of saying the value was not a number.
    const digits = String(v).replace(/[^0-9.-]/g, '');
    if (!/^-?\d*\.?\d+$/.test(digits)) {
      throw new ApiError('BAD_REQUEST', `"${f.label}" needs a number`);
    }
    return Number(digits);
  }
  if (f.type === 'date' || f.type === 'datetime') {
    const s = String(v).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      throw new ApiError('BAD_REQUEST', `"${f.label}" needs a date (YYYY-MM-DD)`);
    }
    return s;
  }
  return String(v);
}

/** `date_received` is a DATE but `created_at` is a TIMESTAMPTZ; comparing the
    latter against 'YYYY-MM-DD' would silently mean "at midnight", so timestamp
    columns are truncated to their date for every date comparison. */
function dateExpr(f: ResolvedField, p: Params): string {
  const base = exprFor(f, p);
  if (!f.custom && (f.key === 'created_at' || f.key === 'updated_at')) return `(${base})::date`;
  // Custom datetimes compare the same way: the filter UI hands over days.
  if (f.custom && f.type === 'datetime') return `(${base})::date`;
  return base;
}

function toList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    return v.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  }
  return v == null ? [] : [v];
}

/** Today, the Eastern day. */
const TODAY_SQL = `(now() AT TIME ZONE 'America/New_York')::date`;

/** Compile one rule into a boolean SQL fragment. */
/** Elise, 2026-12-18 · "Status group is …" (eq / in) files some statuses
    under another group than the stored one (STATUS_FILTER_GROUP: Ops
    Completed, Ready to Invoice, Invoiced under Closed; Invoiced Not Paid
    under Done), so the Work Orders tabs list each in one place. The stored
    group is unchanged (gates and money rules read it); not_in is untouched. */
function compileRule(f: ResolvedField, rule: FilterRule, p: Params): string {
  const base = compileRuleBase(f, rule, p);
  if (f.key !== 'status_group' || (rule.op !== 'eq' && rule.op !== 'in')) return base;
  const vals = rule.op === 'eq' ? [rule.value] : toList(rule.value);
  const wanted = new Set(vals.map((v) => String(v ?? '').trim().toLowerCase()));
  const moved = Object.keys(STATUS_FILTER_GROUP);
  const inWanted = moved.filter((n) => wanted.has(STATUS_FILTER_GROUP[n]));
  const byName = (names: string[]) => `t.status_id IN (SELECT cs.id FROM status cs WHERE lower(cs.name) = ANY(${p.add(names)}::text[]))`;
  const kept = `(${base}) AND NOT ${byName(moved)}`;
  return inWanted.length ? `(${kept}) OR ${byName(inWanted)}` : kept;
}

function compileRuleBase(f: ResolvedField, rule: FilterRule, p: Params): string {
  const allowed = OPS_BY_TYPE[f.type];
  if (!allowed.includes(rule.op)) {
    throw new ApiError('BAD_REQUEST', `"${f.label}" does not support the "${rule.op}" test`, {
      field: rule.field,
      op: rule.op,
      allowed,
    });
  }

  // Presence tests never look at `value`. For text-ish fields an empty string
  // counts as absent — an operator who filters "Trade is not set" means the
  // blank cells, and does not care whether the export wrote NULL or ''.
  if (rule.op === 'is_set' || rule.op === 'is_not_set') {
    const e = exprFor(f, p, f.custom);
    // A custom field of any type is text in the bag, so '' is a blank there
    // too (UAT T9: an emptied Scheduled Date is "not set", not "not a date").
    const blank =
      f.type === 'text' || f.type === 'select' || f.custom ? `${e} IS NULL OR ${e} = ''` : `${e} IS NULL`;
    return rule.op === 'is_set' ? `NOT (${blank})` : `(${blank})`;
  }

  if (rule.op === 'is_true' || rule.op === 'is_false') {
    const e = exprFor(f, p);
    // A checkbox nobody has touched is unchecked: "is false" must match the
    // rows where the key was never written, or filtering "Not Fully Paid is
    // unchecked" would hide most of the list. IS NOT TRUE covers NULL.
    return rule.op === 'is_true' ? `${e} IS TRUE` : `${e} IS NOT TRUE`;
  }

  if (rule.op === 'between') {
    const pair = toList(rule.value);
    if (pair.length !== 2) {
      throw new ApiError('BAD_REQUEST', `"${f.label}" between needs two values`, {
        field: rule.field,
      });
    }
    const e = f.type === 'date' || f.type === 'datetime' ? dateExpr(f, p) : exprFor(f, p);
    return `${e} BETWEEN ${p.add(coerce(f, pair[0]))} AND ${p.add(coerce(f, pair[1]))}`;
  }

  // 0243 · OP Admin often holds several names ("Dean Benson, Tom Riley"):
  // "is Dean Benson" means he is one of them, not the only one.
  if (f.jsonKey === OA_SEAT_KEY && ['eq', 'neq', 'in', 'not_in'].includes(rule.op)) {
    const vals = toList(rule.value).map((v) => String(v).trim().toLowerCase()).filter((v) => v !== '');
    const no = rule.op === 'neq' || rule.op === 'not_in';
    if (vals.length === 0) return no ? 'TRUE' : 'FALSE';
    const e = exprFor(f, p, true);
    const named = `EXISTS (SELECT 1 FROM unnest(string_to_array(COALESCE(${e}, ''), ',')) AS oa(n) WHERE lower(btrim(oa.n)) = ANY(${p.add(vals)}::text[]))`;
    return no ? `NOT ${named}` : named;
  }

  if (rule.op === 'in' || rule.op === 'not_in') {
    const vals = toList(rule.value).map((v) => coerce(f, v));
    // An empty set is a rule the user has not finished writing. `IN ()` is a
    // syntax error, so it matches nothing for `in` and everything for
    // `not_in` — the intuitive reading of an unfinished rule.
    if (vals.length === 0) return rule.op === 'in' ? 'FALSE' : 'TRUE';
    const e = exprFor(f, p, f.custom);
    const holes = vals.map((v) => p.add(v)).join(', ');
    return rule.op === 'in' ? `${e} IN (${holes})` : `(${e} IS NULL OR ${e} NOT IN (${holes}))`;
  }

  if (rule.value === undefined || rule.value === null || rule.value === '') {
    throw new ApiError('BAD_REQUEST', `"${f.label}" ${rule.op} needs a value`, {
      field: rule.field,
    });
  }

  // Substring tests are always textual, even on a number or date field —
  // "NTE contains 500" is a legitimate thing to type.
  if (
    rule.op === 'contains' ||
    rule.op === 'not_contains' ||
    rule.op === 'starts_with' ||
    rule.op === 'ends_with'
  ) {
    const e = `(${exprFor(f, p, true)})::text`;
    const s = escapeLike(String(rule.value));
    const pattern =
      rule.op === 'starts_with' ? `${s}%` : rule.op === 'ends_with' ? `%${s}` : `%${s}%`;
    const hole = p.add(pattern);
    return rule.op === 'not_contains'
      ? `(${e} IS NULL OR ${e} NOT ILIKE ${hole})`
      : `${e} ILIKE ${hole}`;
  }

  const e = f.type === 'date' || f.type === 'datetime' ? dateExpr(f, p) : exprFor(f, p);
  // 0049 · a date rule may say `today`, `today+7` or `today-1` instead of a
  // literal day, so a saved card ("past SLA") stays true tomorrow. Resolved
  // in SQL, on the Eastern day, so every card on a board agrees. `month` is
  // the first day of this month (relativeDates.ts).
  const relative =
    (f.type === 'date' || f.type === 'datetime') && typeof rule.value === 'string'
      ? RELATIVE_DATE_RE.exec(rule.value.trim())
      : null;
  const hole = relative
    ? relative[1] === 'month'
      ? `(date_trunc('month', ${TODAY_SQL}::timestamp) + make_interval(months => ${p.add(Number(relative[2] ?? 0))}::int))::date`
      : `(${TODAY_SQL} + ${p.add(Number(relative[2] ?? 0))}::int)`
    : p.add(coerce(f, rule.value));
  switch (rule.op) {
    case 'eq':
      return `${e} = ${hole}`;
    // `<>` drops NULL rows, which reads as "the filter hid rows that plainly
    // are not equal to the value". Not-equal therefore includes the blanks.
    case 'neq':
      return `(${e} IS NULL OR ${e} <> ${hole})`;
    case 'gt':
      return `${e} > ${hole}`;
    case 'gte':
      return `${e} >= ${hole}`;
    case 'lt':
      return `${e} < ${hole}`;
    case 'lte':
      return `${e} <= ${hole}`;
    default:
      throw new ApiError('BAD_REQUEST', `Unsupported operator "${rule.op}"`);
  }
}

/** Compile a whole filter set. Returns null when nothing constrains the query. */
/**
 * Compile a filter set to one SQL boolean expression.
 *
 * Two modes, decided by the rules themselves. When no rule carries a `join`,
 * `match` joins them all the same way — the saved-view filters, and every
 * automation written before mixed conditions existed. When any rule does, the
 * joins win and the set can mix: AND binds tighter than OR, exactly as in SQL,
 * so consecutive ANDs form a group and OR separates the groups. `A AND B OR C`
 * is `(A AND B) OR C`, never `A AND (B OR C)` — and the builder brackets the
 * rows the same way, so what is on screen is what runs.
 */
export async function compileFilters(
  set: FilterSet,
  p: Params,
  /** 2026-12-27 · the work-order lists: Tech Name and Tech Phone Number ask
      every technician of the work order (techMatch.ts). A rule's condition and
      a dashboard card, which groups by the field, still read the latest visit. */
  opts: { everyTech?: boolean } = {},
): Promise<string | null> {
  const rules = set.rules ?? [];
  if (rules.length === 0) return null;
  const parts: string[] = [];
  for (const rule of rules) {
    const f = await resolveField(rule.field);
    const kind = opts.everyTech ? techKindOf(f.jsonKey) : null;
    // The ordinary compile runs first: it refuses a test the field does not
    // take and a rule with no value. Its parameters go to a scratch list.
    if (kind) compileRule(f, rule, new Params());
    const tech = kind ? techRuleSql(kind, rule.op, rule.value, p) : null;
    parts.push(`(${tech ?? compileRule(f, rule, p)})`);
  }

  if (!rules.some((r) => r.join)) {
    return `(${parts.join(set.match === 'any' ? ' OR ' : ' AND ')})`;
  }

  // Rule 0 has nothing before it, so it always opens the first group.
  const groups: string[][] = [[parts[0]]];
  for (let i = 1; i < parts.length; i++) {
    if (rules[i].join === 'or') groups.push([parts[i]]);
    else groups[groups.length - 1].push(parts[i]);
  }
  return `(${groups.map((g) => `(${g.join(' AND ')})`).join(' OR ')})`;
}

// ── Sorting & grouping ───────────────────────────────────────────────────────

export interface SortSpec {
  field: string;
  dir: 'asc' | 'desc';
}

export async function compileSort(sort: SortSpec | null, p: Params): Promise<string> {
  if (!sort) return 't.created_at DESC, t.wo_number ASC';
  const f = await resolveField(sort.field);
  const dir = sort.dir === 'asc' ? 'ASC' : 'DESC';
  // NULLS LAST in both directions: an empty cell is never the most interesting
  // row, so it belongs at the bottom whichever way the column is sorted.
  return `${exprFor(f, p)} ${dir} NULLS LAST, t.wo_number ASC`;
}

/** The expression a `group_by` buckets on — always text, since the group key
    travels to the browser as a string. */
export async function compileGroupExpr(key: string, p: Params): Promise<string> {
  const f = await resolveField(key);
  return `(${exprFor(f, p, true)})::text`;
}

/** What the groups are ordered by before their own name. Only Status has an
    order of its own (STATUS_GROUPING_ORDER, then the status's position); every
    other field's groups read alphabetically. */
export function groupRankSql(key: string): string[] {
  if (key !== 'status') return [];
  const names = STATUS_GROUPING_ORDER.map((n) => `'${n.toLowerCase()}'`).join(', ');
  return [`COALESCE(array_position(ARRAY[${names}]::text[], lower(btrim(s.name))), 1000)`, 's.position'];
}

/**
 * 0042 · the expression a dashboard widget SUMs or AVGs. Only a number can be
 * added up, so anything else is refused here rather than quietly totalling
 * zero: a money card reading $0 because it was pointed at a text field is
 * worse than a card that says what is wrong with it.
 *
 * Custom fields keep `exprFor`'s guarded cast, so one malformed value counts
 * as no value instead of failing the whole card.
 */
/**
 * 0044 · the expression a LINE buckets on: a date field truncated to the day,
 * week or month, as a plain 'YYYY-MM-DD' string.
 *
 * Only a date can be a timeline, so anything else is refused here. A custom
 * field keeps `exprFor`'s guarded cast, so a row whose value is not a date
 * drops out of the line instead of failing it — and the bucket name is built
 * with date_trunc rather than string slicing, so weeks start where Postgres
 * says they start rather than where a substring happens to fall.
 */
export async function compileDateTruncExpr(
  key: string,
  bucket: 'day' | 'week' | 'month',
  p: Params,
): Promise<string> {
  const f = await resolveField(key);
  if (f.type !== 'date' && f.type !== 'datetime') {
    throw new ApiError('BAD_REQUEST', `"${f.label}" is not a date, so it cannot be a timeline`, {
      field: key,
    });
  }
  const unit = bucket === 'day' ? 'day' : bucket === 'week' ? 'week' : 'month';
  return `to_char(date_trunc('${unit}', ${exprFor(f, p)}), 'YYYY-MM-DD')`;
}

export async function compileNumericExpr(key: string, p: Params): Promise<string> {
  const f = await resolveField(key);
  if (f.type !== 'number' && f.type !== 'money') {
    throw new ApiError('BAD_REQUEST', `"${f.label}" is not a number, so it cannot be totalled`, {
      field: key,
    });
  }
  return `(${exprFor(f, p)})::numeric`;
}

/**
 * 0073 · the expression one end of a "time between" span reads when it is a
 * date field's own value. Only a date can be a moment, so anything else is
 * refused here; a custom field keeps `exprFor`'s guarded cast, so a row whose
 * value is not a date simply has no span.
 */
export async function compileTimestampExpr(key: string, p: Params): Promise<string> {
  const f = await resolveField(key);
  if (f.type !== 'date' && f.type !== 'datetime') {
    throw new ApiError('BAD_REQUEST', `"${f.label}" is not a date, so it cannot be one end of a span`, {
      field: key,
    });
  }
  return `(${exprFor(f, p)})::timestamptz`;
}

/** The SELECT fragment for one requested column, when it is a custom field.
    Core columns are already in the base projection. */
export function customSelect(f: ResolvedField, alias: string, p: Params): string {
  return `(t.fields->>${p.add(f.jsonKey)}) AS ${alias}`;
}
