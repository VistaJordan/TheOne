// 0078 · ClickUp sync: every new work order becomes a ClickUp task in the
// configured List, and every change made in The One follows it there.
// Since 0165 (Elise, 2026-11-30) that is EVERY work order: turning the switch
// on gives each work order already here a baseline (its values count as in
// ClickUp; nothing changed while the switch was off is sent), and its first
// change after that finds its ClickUp task (Task Custom ID = our WO #, else
// Task Name = Client WO #, else "Ecotrak ID") and sends the fields that
// changed, or creates the task when ClickUp has none.
//
// ONE-WAY on purpose: The One is the source of truth (Elise, 2026-10-13).
// Nothing is read back from ClickUp but the List's own vocabulary (fields,
// options, statuses, members); an edit made in ClickUp is overwritten by the
// next change here.
//
// The queue is the activity log. Every write to a work order already lands in
// activity_log (woAudit.ts), so the runner does not hook any write path:
//   1. MARK  — links work orders created since `sync_from` (the first run
//      with the switch on, so today's mock data never goes) and marks dirty
//      every linked one with a log row past the cursor. A 10-minute look-back
//      covers transactions that committed after a higher id was read.
//   2. PUSH  — per dirty link: no ClickUp id yet → create the task in the
//      List with everything mapped; otherwise compute every mapped value,
//      compare with what was last pushed (`pushed`), and send only what
//      differs: one PUT for the task's own fields, one call per custom field.
// Five rules bound all of it (Elise, 2026-12-01 and 12-04; written out in
// lib/clickupValues.ts, pinned by tests/clickup-sync-rules.test.ts): the flag
// is never sent; a due date is never removed; a task is never created while
// ClickUp holds one for the work order, nor created again once deleted there;
// and only what people do in OBI after the switch went on is sent — a task
// that already existed is linked with nothing written to it, and what a
// background sync (Ecotrak, the ClickUp read-back) wrote is never forwarded.
// A value ClickUp cannot take (an option its dropdown lacks, a person with no
// ClickUp account) is remembered against that value, shown in Admin ›
// Integrations, and retried only when the value changes. Network / 5xx /
// rate-limit failures back off and retry. ClickUp's own automations move the
// task out of the Incoming List on assignment — the task id does not change,
// so updates follow it (fields must live at Space or Folder level to exist
// in the List it moves to).
//
// It runs straight after every write request (app.ts, kept alive past the
// response with Vercel's waitUntil) and from a once-a-minute cron; a lease
// on clickup_config keeps two runs from pushing the same task twice.

import {
  CLICKUP_NATIVE_TARGETS,
  INTEGRATIONS_PERM_KEY,
  clickUpTagNames,
  isOpsCompletedStatus,
  isOpsOrLaterStatus,
  statusNameToday,
  partsTagChanges,
  type ClickUpFieldDef,
  type ClickUpMapRow,
  type ClickUpOverview,
  type ClickUpTarget,
} from '@theone/shared';
import { query } from '../db.js';
import { addressKey, placeAddress, type PlaceOutcome } from './addressGeo.js';
import { ApiError, badRequest } from '../errors.js';
import {
  ClickUpError,
  ClickUpRateLimited,
  addTaskTag,
  removeTaskTag,
  callCounter,
  clearField,
  clickUpToken,
  createTask,
  getList,
  getListFields,
  getMembers,
  getTask,
  getTaskByCustomId,
  getTasksCreatedPage,
  parseListId,
  postTaskComment,
  setField,
  updateTask,
  type CuMember,
  type CuStatus,
  type CuTaskBody,
  type CuTaskSummary,
} from '../lib/clickupApi.js';
import {
  fits,
  isBlank,
  bareName,
  findOptionFor,
  setClientClickUpNames,
  idKey,
  matchName,
  notPermitted,
  CLICKUP_ASSIGNEE_WINS_FROM,
  assigneeChange,
  pushedPeople,
  personKey,
  CLICKUP_PERSON_ALIASES,
  sig,
  statusSent,
  toCuDate,
  toCuFieldValue,
  CLICKUP_NEVER_CLEARED_SOURCES,
  CLICKUP_SENT_ON_LINK_SOURCES,
  CLICKUP_TRASH_COMMENT,
  CLICKUP_TRASH_STATUS_NAME,
  trashCancelDue,
  backgroundSources,
  emptiedByPeople,
  sourcesOfAuditField,
  CLICKUP_GREY_FLAG,
  flagMove,
  foregroundSources,
  toCuStatus,
  userIds,
  WRITABLE_CU_TYPES,
} from '../lib/clickupValues.js';
import { logAdminEvent } from './adminAudit.js';
import { integrationOn } from './integrations.js';
import { allowFor, requirePerm, type PermissionBearer } from './permissions.js';
import { listCustomFields } from './woFields.js';

// ── Configuration ────────────────────────────────────────────────────────────

export interface ConfigRow {
  list_id: string | null;
  list_name: string | null;
  list_url: string | null;
  cu_fields: ClickUpFieldDef[];
  cu_statuses: CuStatus[];
  cu_members: CuMember[];
  fetched_at: Date | string | null;
  sync_from: Date | string | null;
  cursor_log_id: string | number;
  resumed_at: Date | string | null;
  needs_baseline: boolean;
  team_id: string | null;
  space_id: string | null;
  dedupe_days: number;
  recent_synced_ms: string | number | null;
  last_run_at: Date | string | null;
  last_run_note: string | null;
  // 0165 · the copy of every task in the space, read page by page.
  index_cursor_ms: string | number;
  index_page: number;
  index_pass_max_ms: string | number | null;
  index_complete: boolean;
  legacy_pending: boolean;
  // 0203 · the FMs and Comps whose reopened tasks are not followed (option ids).
  reopen_fms_off?: string[];
}

export async function getConfig(): Promise<ConfigRow> {
  const r = await query<ConfigRow>(`SELECT * FROM clickup_config WHERE id = 1`);
  const row = r.rows[0];
  if (!row) throw new ApiError('CONFLICT', 'ClickUp is not set up on this database (migration 0078)');
  // 0216 · each client's ClickUp name, for every wants() that follows.
  await query<{ name: string; clickup_name: string | null }>(
    `SELECT name, clickup_name FROM client WHERE deleted_at IS NULL AND NULLIF(btrim(clickup_name), '') IS NOT NULL`,
  ).then((c) => setClientClickUpNames(c.rows), (e: unknown) => console.warn("[clickup] could not read each client's ClickUp name:", e));
  return row;
}

const iso = (d: Date | string | null): string | null => (d ? new Date(d).toISOString() : null);

/** The switch, read from the table. Not integrationOn(): its cache answers
    "on" until its first refresh, and ClickUp ships OFF — a cold instance must
    not push in that window. No row = off here, for the same reason. */
export async function switchedOn(): Promise<boolean> {
  try {
    const r = await query<{ enabled: boolean }>(`SELECT enabled FROM integration_setting WHERE key = 'clickup'`);
    return r.rows[0]?.enabled === true;
  } catch {
    return false;
  }
}

/** 0207 · the stored times have been moved to Eastern. Until they have (the
    minutes between a deploy and its migration) nothing is sent or checked: every
    time would look an hour off. */
export async function easternTimeReady(): Promise<boolean> {
  return (await query(`SELECT 1 FROM app_meta WHERE key = 'eastern_time'`)).rows.length > 0;
}

/** Token on the server and a List chosen: the runner has somewhere to write. */
export async function clickUpReady(): Promise<boolean> {
  if (!clickUpToken()) return false;
  try {
    return Boolean((await getConfig()).list_id);
  } catch {
    return false;
  }
}

// ── What can be sent: our side ───────────────────────────────────────────────

export interface Source {
  source: string;
  label: string;
  /** text | number | money | date | datetime | select | boolean | users */
  type: string;
  /** For select fields with a declared vocabulary. */
  options?: string[];
}

const CORE_SOURCES: Source[] = [
  { source: 'title', label: 'Title', type: 'text' },
  { source: 'wo_number', label: 'WO #', type: 'text' },
  { source: 'ext_name', label: 'Client WO #', type: 'text' },
  { source: 'description', label: 'Description', type: 'text' },
  { source: 'status', label: 'Status', type: 'select' },
  { source: 'priority', label: 'Priority', type: 'select' },
];

async function listSources(): Promise<Source[]> {
  const custom = await listCustomFields();
  return [
    ...CORE_SOURCES,
    ...custom
      .filter((f) => !f.computed && f.subtype !== 'attachment' && f.subtype !== 'formula')
      .map((f) => ({
        source: f.key,
        label: f.label,
        type: f.subtype === 'users' ? 'users' : f.type,
        options: f.options?.map((o) => o.label || o.value),
      })),
  ];
}

// ── The map ──────────────────────────────────────────────────────────────────

interface Mapping {
  target: ClickUpTarget;
  cu_field_id: string | null;
}

// In the team's ClickUp the task NAME is the client's WO number
// ("1084067-00000011"); "WO-41017" there is ClickUp's own custom task id,
// which only ClickUp can assign. So Client WO # names the task (our WO #
// when it is blank, never the title) and the title is not sent by default.
const NATIVE_AUTO: Record<string, ClickUpTarget> = {
  ext_name: 'name',
  title: 'none',
  description: 'description',
  status: 'status',
  priority: 'priority',
  'fields.Assignee': 'assignees',
  // 0236 · the Parts tab's Tags are the task's own tags.
  'fields.Tags': 'tags',
};

// In OBI the Client and the FM are the same company (FM = the Client under
// ClickUp's spelling), so our Client fills ClickUp's "22. FM" and our FM is
// not sent. ClickUp's own "Client" field (the store brand) is filled by a
// ClickUp automation, so nothing of ours goes there (Elise, 2026-11-10).
// The client names that ClickUp spells differently are in
// CLICKUP_OPTION_ALIASES.
const CUSTOM_AUTO: Record<string, string> = { 'fields.Client': '22. FM' };
// 0176 · the SharePoint Link came FROM ClickUp only. Since 2026-12-01
// (Elise) the folder OBI makes for a new work order is sent to ClickUp's
// field too; a link that came from ClickUp is a background write (via
// 'clickup', rule 4) and never goes back, and a blank never clears ClickUp's
// (CLICKUP_NEVER_CLEARED_SOURCES).
// The hold (0278) is OBI's own: ClickUp shows done/incurred either way.
const NOT_SENT_AUTO = new Set(['fields.22. FM', 'fields.On Hold', 'fields.On Hold Note']);

/** The match by name for a source nobody has chosen for. */
export function autoMapping(s: Source, cuFields: ClickUpFieldDef[], taken: Set<string>): Mapping {
  const native = NATIVE_AUTO[s.source];
  if (native) return { target: native, cu_field_id: null };
  if (NOT_SENT_AUTO.has(s.source)) return { target: 'none', cu_field_id: null };
  const fixed = CUSTOM_AUTO[s.source];
  if (fixed) {
    const f = cuFields.find((x) => !taken.has(x.id) && matchName(x.name) === matchName(fixed));
    return f ? { target: 'custom', cu_field_id: f.id } : { target: 'none', cu_field_id: null };
  }
  // In order of trust: our key (the old ClickUp name, verbatim), our label,
  // then the aliases; each exactly first, then without ClickUp's "32." prefix.
  const names = [matchName(s.source.replace(/^fields\./, '')), matchName(s.label)];
  if (s.source === 'wo_number') names.push('wo', 'wo number', 'work order number', 'wo no');
  const free = cuFields.filter((f) => !taken.has(f.id) && fits(s.type, f.type));
  const hit =
    names.map((n) => free.find((f) => matchName(f.name) === n)).find(Boolean) ??
    names.map((n) => free.find((f) => bareName(f.name) === n.replace(/^\d+ /, ''))).find(Boolean);
  if (hit) return { target: 'custom', cu_field_id: hit.id };
  // Our due date with no custom field of that name: ClickUp's own due date.
  if (names.includes('due date') && (s.type === 'date' || s.type === 'datetime')) return { target: 'due_date', cu_field_id: null };
  return { target: 'none', cu_field_id: null };
}

async function savedMap(): Promise<Map<string, Mapping>> {
  const r = await query<{ source: string; target: ClickUpTarget; cu_field_id: string | null }>(
    `SELECT source, target, cu_field_id FROM clickup_field_map`,
  );
  return new Map(r.rows.map((x) => [x.source, { target: x.target, cu_field_id: x.cu_field_id }]));
}

export interface Resolved extends Source, Mapping {
  automatic: boolean;
}

export async function resolveMap(cfg: ConfigRow): Promise<Resolved[]> {
  const [sources, saved] = await Promise.all([listSources(), savedMap()]);
  // Chosen custom fields are not offered to the automatic match again.
  const taken = new Set([...saved.values()].map((m) => m.cu_field_id).filter((x): x is string => Boolean(x)));
  const fieldIds = new Set(cfg.cu_fields.map((f) => f.id));
  return sources.map((s) => {
    const chosen = saved.get(s.source);
    if (chosen && (chosen.target !== 'custom' || (chosen.cu_field_id && fieldIds.has(chosen.cu_field_id)))) {
      return { ...s, ...chosen, automatic: false };
    }
    const auto = autoMapping(s, cfg.cu_fields, taken);
    if (auto.cu_field_id) taken.add(auto.cu_field_id);
    return { ...s, ...auto, automatic: true };
  });
}

// ── People ───────────────────────────────────────────────────────────────────

/** Our display name (lower-case) → ClickUp user id, matched by email. */
/** Our display name (lower-case) → ClickUp user id. By email first; then by
    full name, because the team's ClickUp emails are often the short form
    (matt@ where we hold matt.hammond@). A name two members share is not used. */
export async function peopleMap(members: CuMember[]): Promise<{ idByName: Map<string, number>; unmatched: string[] }> {
  const byEmail = new Map(members.filter((m) => m.email).map((m) => [m.email!.toLowerCase(), m.id]));
  const byPerson = new Map<string, number | null>();
  for (const m of members) {
    const k = personKey(m.username);
    if (k) byPerson.set(k, byPerson.has(k) ? null : m.id);
  }
  const r = await query<{ display_name: string; email: string | null }>(
    // Invited people count: most are assigned work before they first sign in.
    `SELECT display_name, email FROM principal WHERE kind = 'human' AND status <> 'disabled' ORDER BY display_name`,
  );
  const idByName = new Map<string, number>();
  const unmatched: string[] = [];
  for (const p of r.rows) {
    const alias = p.email ? CLICKUP_PERSON_ALIASES[p.email.toLowerCase()] : undefined;
    const id =
      (alias ? byEmail.get(alias) : undefined) ??
      (p.email ? byEmail.get(p.email.toLowerCase()) : undefined) ??
      byPerson.get(personKey(p.display_name)) ??
      undefined;
    if (id === undefined) unmatched.push(p.display_name);
    else idByName.set(p.display_name.toLowerCase(), id);
  }
  return { idByName, unmatched };
}

// ── Admin › Integrations: the panel ──────────────────────────────────────────

type Admin = PermissionBearer & { id: string };

function missingStatuses(cfg: ConfigRow, ours: string[]): string[] {
  const cu = cfg.cu_statuses.map((s) => s.status);
  return cu.length ? ours.filter((s) => statusSent(s) && toCuStatus(s, cu) === null) : [];
}

function warningFor(m: Resolved, cfg: ConfigRow, ourStatuses: string[]): string | null {
  if (m.target === 'status') {
    const missing = missingStatuses(cfg, ourStatuses);
    return missing.length ? `${missing.length} of our statuses are not in the ClickUp List` : null;
  }
  if (m.target === 'custom' && m.cu_field_id) {
    const f = cfg.cu_fields.find((x) => x.id === m.cu_field_id);
    if (f && (f.type === 'drop_down' || f.type === 'labels') && m.options?.length) {
      const missing = m.options.filter((o) => !findOptionFor(f.name, f.options ?? [], o));
      if (missing.length) return `Not options in ClickUp: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ` +${missing.length - 4}` : ''}`;
    }
  }
  return null;
}

export async function clickUpOverview(user: Admin): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'view', 'Admin › Integrations is not available to you');
  const cfg = await getConfig();
  const [map, counts, problems, statuses, people] = await Promise.all([
    resolveMap(cfg),
    query<{ linked: string; waiting: string; skipped: string; matched: string; failing: string; legacy: string; indexed: string }>(
      `SELECT count(*) FILTER (WHERE clickup_task_id IS NOT NULL) AS linked,
              count(*) FILTER (WHERE legacy AND clickup_task_id IS NULL AND NOT dirty) AS legacy,
              (SELECT count(*) FROM clickup_recent_task) AS indexed,
              count(*) FILTER (WHERE dirty AND NOT skipped) AS waiting,
              count(*) FILTER (WHERE skipped) AS skipped,
              count(*) FILTER (WHERE matched_existing) AS matched,
              -- A work order in the Trash is left alone by the sync: what ClickUp
              -- refused for it is no longer anybody's to fix (2026-12-01).
              count(*) FILTER (WHERE last_error IS NOT NULL
                                 AND EXISTS (SELECT 1 FROM task t WHERE t.id = clickup_link.task_id AND t.deleted_at IS NULL)) AS failing
         FROM clickup_link`,
    ),
    query<{ task_id: string; wo_number: string; last_error: string; last_error_at: Date | null; attempts: number }>(
      `SELECT l.task_id, t.wo_number, l.last_error, l.last_error_at, l.attempts
         FROM clickup_link l JOIN task t ON t.id = l.task_id
        WHERE l.last_error IS NOT NULL AND t.deleted_at IS NULL
        ORDER BY l.last_error_at DESC NULLS LAST LIMIT 25`,
    ),
    query<{ name: string }>(`SELECT DISTINCT name FROM status ORDER BY name`),
    peopleMap(cfg.cu_members),
  ]);
  const ourStatuses = statuses.rows.map((s) => s.name);
  const c = counts.rows[0];
  const rows: ClickUpMapRow[] = map.map((m) => ({
    source: m.source,
    label: m.label,
    type: m.type,
    target: m.target,
    cu_field_id: m.cu_field_id,
    automatic: m.automatic,
    warning: warningFor(m, cfg, ourStatuses),
  }));
  return {
    enabled: await switchedOn(),
    token_set: Boolean(clickUpToken()),
    list: cfg.list_id ? { id: cfg.list_id, name: cfg.list_name, url: cfg.list_url } : null,
    fetched_at: iso(cfg.fetched_at),
    sync_from: iso(cfg.sync_from),
    dedupe_days: cfg.dedupe_days,
    last_run_at: iso(cfg.last_run_at),
    last_run_note: cfg.last_run_note,
    counts: {
      linked: Number(c?.linked ?? 0),
      waiting: Number(c?.waiting ?? 0),
      skipped: Number(c?.skipped ?? 0),
      matched: Number(c?.matched ?? 0),
      failing: Number(c?.failing ?? 0),
      legacy: Number(c?.legacy ?? 0),
    },
    index: { complete: cfg.index_complete, tasks: Number(c?.indexed ?? 0) },
    problems: problems.rows.map((p) => ({
      task_id: p.task_id,
      wo_number: p.wo_number,
      error: p.last_error,
      at: iso(p.last_error_at),
      attempts: p.attempts,
    })),
    cu_fields: cfg.cu_fields.filter((f) => WRITABLE_CU_TYPES.has(f.type)),
    missing_statuses: missingStatuses(cfg, ourStatuses),
    unmatched_people: cfg.cu_members.length ? people.unmatched : [],
    map: rows,
    can: { edit: allowFor(user)(INTEGRATIONS_PERM_KEY, 'edit') },
  };
}

function needToken(): void {
  if (!clickUpToken()) {
    throw new ApiError('CONFLICT', 'CLICKUP_API_TOKEN is not set on the server yet', { code: 'CLICKUP_NO_TOKEN' });
  }
}

function wrapCu(e: unknown): never {
  if (e instanceof ClickUpError) {
    const msg = e.status === 401 ? 'ClickUp refused the API token' : e.status === 404 ? 'ClickUp has no List with that id (or the token cannot see it)' : e.message;
    throw new ApiError('CONFLICT', msg, { code: 'CLICKUP_ERROR' });
  }
  throw e;
}

/** Read the List's fields, statuses and the workspace members again. */
async function fetchStructure(listId: string): Promise<{
  name: string;
  fields: ClickUpFieldDef[];
  statuses: CuStatus[];
  members: CuMember[];
  teamId: string | null;
  spaceId: string | null;
}> {
  try {
    const [list, raw, team] = await Promise.all([getList(listId), getListFields(listId), getMembers()]);
    const { members, teamId } = team;
    const spaceId = list.space?.id ? String(list.space.id) : null;
    const fields: ClickUpFieldDef[] = raw.map((f) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      options: f.type_config?.options?.map((o) => ({ id: String(o.id), name: (o.name ?? o.label ?? '').trim() })),
    }));
    return { name: list.name, fields, statuses: list.statuses ?? [], members, teamId, spaceId };
  } catch (e) {
    wrapCu(e);
  }
}

export async function setClickUpList(user: Admin, raw: string): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  needToken();
  const listId = parseListId(raw);
  if (!listId) throw badRequest('Paste the List link from ClickUp (or its number)');
  const before = await getConfig();
  const s = await fetchStructure(listId);
  const url = /^https?:\/\//.test(raw.trim()) ? raw.trim() : null;
  await query(
    `UPDATE clickup_config
        SET list_id = $1, list_name = $2, list_url = $3, cu_fields = $4::jsonb, cu_statuses = $5::jsonb,
            cu_members = $6::jsonb, fetched_at = now(), updated_by = $7, updated_at = now(),
            team_id = $8, space_id = $9, recent_synced_ms = NULL
      WHERE id = 1`,
    [listId, s.name, url, JSON.stringify(s.fields), JSON.stringify(s.statuses), JSON.stringify(s.members), user.id, s.teamId, s.spaceId],
  );
  if (before.list_id !== listId) {
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: 'clickup',
      action: 'clickup_list_set',
      before: { name: 'ClickUp', list_id: before.list_id, list_name: before.list_name },
      after: { name: 'ClickUp', list_id: listId, list_name: s.name },
    });
  }
  return clickUpOverview(user);
}

export async function refreshClickUp(user: Admin): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  needToken();
  const cfg = await getConfig();
  if (!cfg.list_id) throw badRequest('Choose the ClickUp List first');
  const s = await fetchStructure(cfg.list_id);
  await query(
    `UPDATE clickup_config SET list_name = $1, cu_fields = $2::jsonb, cu_statuses = $3::jsonb, cu_members = $4::jsonb,
            team_id = $5, space_id = $6, fetched_at = now() WHERE id = 1`,
    [s.name, JSON.stringify(s.fields), JSON.stringify(s.statuses), JSON.stringify(s.members), s.teamId, s.spaceId],
  );
  // Rule 1.2.1: the button is logged even when ClickUp answered the same
  // vocabulary — the row says what was re-read (counts, not the lists).
  const counts = (c: { list_name: string | null; fields: unknown[]; statuses: unknown[]; members: unknown[] }) => ({
    name: 'ClickUp',
    list_id: cfg.list_id,
    list_name: c.list_name,
    fields: c.fields.length,
    statuses: c.statuses.length,
    members: c.members.length,
  });
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_refreshed',
    before: counts({ list_name: cfg.list_name, fields: cfg.cu_fields ?? [], statuses: cfg.cu_statuses ?? [], members: cfg.cu_members ?? [] }),
    after: counts({ list_name: s.name, fields: s.fields, statuses: s.statuses, members: s.members }),
  });
  return clickUpOverview(user);
}

const TARGETS = new Set<string>(['none', 'custom', ...CLICKUP_NATIVE_TARGETS.map((t) => t.value)]);

export async function saveClickUpMap(
  user: Admin,
  rows: { source: string; target: string; cu_field_id: string | null }[],
): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  const cfg = await getConfig();
  const sources = new Set((await listSources()).map((s) => s.source));
  const fieldIds = new Set(cfg.cu_fields.map((f) => f.id));
  const before = await resolveMap(cfg);
  for (const r of rows) {
    if (!sources.has(r.source)) throw badRequest(`Unknown field "${r.source}"`);
    if (!TARGETS.has(r.target)) throw badRequest(`Unknown ClickUp target "${r.target}"`);
    if (r.target === 'custom' && (!r.cu_field_id || !fieldIds.has(r.cu_field_id))) {
      throw badRequest(`Pick a ClickUp field for "${r.source}"`);
    }
  }
  for (const r of rows) {
    await query(
      `INSERT INTO clickup_field_map (source, target, cu_field_id, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (source) DO UPDATE SET target = EXCLUDED.target, cu_field_id = EXCLUDED.cu_field_id,
              updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [r.source, r.target, r.target === 'custom' ? r.cu_field_id : null, user.id],
    );
  }
  const after = await resolveMap(cfg);
  const pick = (m: Resolved[]) => Object.fromEntries(m.filter((x) => x.target !== 'none').map((x) => [x.source, x.cu_field_id ?? x.target]));
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_map_updated',
    before: { name: 'ClickUp field map', map: pick(before) },
    after: { name: 'ClickUp field map', map: pick(after) },
  });
  // A newly mapped field is owed on every linked work order.
  // 0165 · not the work orders from before the switch: a newly mapped field
  // goes with their next change.
  await query(`UPDATE clickup_link SET dirty = true, dirty_since = now() WHERE clickup_task_id IS NOT NULL AND NOT dirty AND NOT legacy`);
  return clickUpOverview(user);
}

/** 0081 · look for the work order in ClickUp before creating it: the
    window in days (0 = off). */
export async function setClickUpDedupe(user: Admin, days: number): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  if (!Number.isInteger(days) || days < 0 || days > 90) throw badRequest('Pick between 0 and 90 days');
  const before = (await getConfig()).dedupe_days;
  if (before !== days) {
    await query(`UPDATE clickup_config SET dedupe_days = $1, recent_synced_ms = NULL WHERE id = 1`, [days]);
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: 'clickup',
      action: 'clickup_dedupe_changed',
      before: { name: 'ClickUp: look before creating', days: before },
      after: { name: 'ClickUp: look before creating', days },
    });
  }
  return clickUpOverview(user);
}

export async function retryClickUpTask(user: Admin, taskId: string): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  // Forget the remembered failures so every value is tried again.
  const reset = await query<{ wo_number: string | null; clickup_task_id: string | null }>(
    `UPDATE clickup_link l SET dirty = true, dirty_since = now(), attempts = 0, next_try_at = NULL, create_blocked = NULL,
            retry_create = (l.clickup_task_id IS NULL),
            pushed = l.pushed - '__errors'
      WHERE l.task_id = $1
      RETURNING (SELECT t.wo_number FROM task t WHERE t.id = l.task_id) AS wo_number, l.clickup_task_id`,
    [taskId],
  );
  // Rule 1.2.1: the Retry button, keyed to the work order (field = its id).
  if (reset.rows[0]) {
    await logAdminEvent({
      actorId: user.id,
      entity: 'integration',
      entityId: 'clickup',
      action: 'clickup_task_retried',
      field: taskId,
      after: { name: 'ClickUp', task_id: taskId, wo_number: reset.rows[0].wo_number, clickup_task_id: reset.rows[0].clickup_task_id },
    });
  }
  await runClickUpSync('retry').catch(() => undefined);
  return clickUpOverview(user);
}

export async function syncClickUpNow(user: Admin): Promise<ClickUpOverview> {
  requirePerm(user, INTEGRATIONS_PERM_KEY, 'edit', 'You cannot change Admin › Integrations');
  needToken();
  if (!(await switchedOn())) throw new ApiError('CONFLICT', 'ClickUp is switched off — turn it on first');
  const run = await runClickUpSync('manual');
  // Rule 1.2.1: Sync now, with what the run it started reported.
  await logAdminEvent({
    actorId: user.id,
    entity: 'integration',
    entityId: 'clickup',
    action: 'clickup_sync_requested',
    after: { name: 'ClickUp', pushed: run.pushed, note: run.note },
  });
  return clickUpOverview(user);
}

// ── The runner ───────────────────────────────────────────────────────────────

const CALL_BUDGET = 80; // of ClickUp's 100 a minute

/** While the duplicate check is on, a new work order is created in ClickUp
    only once it is this old, so a task
    another integration makes for it meanwhile is found, not doubled.
    The minute cron picks it up; updates to linked tasks never wait.
    CLICKUP_CREATE_WAIT_SECONDS overrides it (tests). */
// 2026-12-03 (Elise): two minutes (five since 2026-12-01) — an email flow or a person may be making
// the same task in ClickUp, and a late task is cheaper than a second one.
const CREATE_WAIT_SECONDS = Math.max(0, Number(process.env.CLICKUP_CREATE_WAIT_SECONDS ?? 120) || 0);
/** 2026-12-02 (Elise): a new task is created with NO assignee; the assignee goes
    in a second call this long after, as a change. ClickUp's own "assignee
    added" automations (move the task to the dispatcher's List, Previous
    Assignees, the follower) do not fire for a task born assigned. */
export const ASSIGN_AFTER_CREATE_SECONDS = Math.max(0, Number(process.env.CLICKUP_ASSIGN_AFTER_CREATE_SECONDS ?? 60) || 0);
const TIME_BUDGET_MS = 45_000;
const BACKOFF_MIN = [1, 2, 5, 15, 60];
/** Ecotrak acceptance · how long an accepted Ecotrak work order waits before ClickUp is
    searched for it and, if absent, the task is created. */
const ACCEPT_GRACE = '1 minute'; // Elise 2026-11-30: was 10 minutes

export interface TaskRow {
  id: string;
  wo_number: string;
  ext_name: string | null;
  title: string;
  description: string | null;
  priority: string | null;
  fields: Record<string, unknown>;
  status_name: string;
  deleted_at: Date | null;
}

interface LinkRow {
  task_id: string;
  clickup_task_id: string | null;
  pushed: Record<string, unknown>;
  attempts: number;
  /** 0165 · here before the switch went on: its task is looked up, not assumed new. */
  legacy: boolean;
  /** 0165 · the values at the last switch-on (null = none: send everything). */
  baseline: Record<string, unknown> | null;
  /** 0181 · why OBI will not create a task for it (null = it may). */
  create_blocked: string | null;
  /** 0182 · a person pressed Retry: it may be created (still never doubled). */
  retry_create: boolean;
  /** The last push, else when the link was made: changes since are looked at. */
  since: Date | string;
  /** When its baseline was taken: the later of the link's birth and the last switch-on. */
  baseline_at: Date | string;
}

export function rawValue(t: TaskRow, source: string): unknown {
  switch (source) {
    case 'title':
      return t.title;
    case 'wo_number':
      return t.wo_number;
    case 'ext_name':
      return t.ext_name;
    case 'description':
      return t.description;
    case 'status':
      return t.status_name;
    case 'priority':
      return t.priority;
    default:
      return source.startsWith('fields.') ? t.fields?.[source.slice('fields.'.length)] : null;
  }
}

/** One wanted value on the ClickUp task, keyed by where it goes. */
export interface Want {
  key: string;
  /** The OBI field it comes from, and its label (0164 · the monitor). */
  source?: string;
  label?: string; // 'name' | 'status' | … | 'cf:<id>'
  target: ClickUpTarget;
  field?: ClickUpFieldDef;
  value: unknown; // what ClickUp is sent (null = clear)
  time?: boolean;
  error?: string;
}

/** A location value for ClickUp (0132): the point, and our address as written. */
export function locationValue(address: string, place: PlaceOutcome | undefined): { value?: unknown; error?: string } | null {
  if (!place || place.kind === 'later') return null; // not asked yet: send nothing this run
  if (place.kind === 'unplaceable') return { error: `"${address}" could not be placed on the map` };
  return { value: { location: { lat: place.point.lat, lng: place.point.lng }, formatted_address: address } };
}

/** Place on the map every address this work order sends to a location field. */
async function placesFor(t: TaskRow, map: Resolved[], cfg: ConfigRow): Promise<Map<string, PlaceOutcome>> {
  const out = new Map<string, PlaceOutcome>();
  for (const m of map) {
    if (m.target !== 'custom') continue;
    const field = cfg.cu_fields.find((f) => f.id === m.cu_field_id);
    if (field?.type !== 'location') continue;
    const raw = rawValue(t, m.source);
    if (isBlank(raw)) continue;
    const address = String(raw).trim();
    if (out.has(addressKey(address))) continue;
    const str = (k: string) => (isBlank(t.fields?.[k]) ? null : String(t.fields[k]));
    out.set(addressKey(address), await placeAddress(address, str('State'), str('Zip Code')));
  }
  return out;
}

export function wants(t: TaskRow, map: Resolved[], cfg: ConfigRow, idByName: Map<string, number>, places?: Map<string, PlaceOutcome>): Want[] {
  const out = new Map<string, Want>();
  for (const m of map) {
    if (m.target === 'none') continue;
    const put = (w: Want) => out.set(w.key, { ...w, source: m.source, label: m.label });
    const raw = rawValue(t, m.source);
    switch (m.target) {
      case 'name':
        // The team finds a task by the client's number: the Client WO #, else
        // our WO # — never the title (2026-12-01: SUN-113-766 went up as
        // "Fry Standup Not keeping temp").
        put({ key: 'name', target: 'name', value: String(!isBlank(raw) ? raw : t.wo_number).slice(0, 1000) });
        break;
      case 'description':
        put({ key: 'description', target: 'description', value: isBlank(raw) ? '' : String(raw) });
        break;
      case 'status': {
        if (isBlank(raw) || !statusSent(String(raw))) break;
        const cu = toCuStatus(String(raw), cfg.cu_statuses.map((s) => s.status));
        put(cu === null
            ? { key: 'status', target: 'status', value: undefined, error: `Status "${String(raw)}" has no match in the ClickUp List` }
            : { key: 'status', target: 'status', value: cu },
        );
        break;
      }
      case 'priority':
        // Rule 1 (2026-12-01): the flag is ClickUp's. Never sent, whatever the map says.
        break;
      case 'assignees': {
        const { ids, missing } = userIds(raw, idByName);
        put({
          key: 'assignees',
          target: 'assignees',
          value: ids.sort((a, b) => a - b),
          error: missing.length ? `No ClickUp member for ${missing.join(', ')} (matched by email or name)` : undefined,
        });
        break;
      }
      case 'tags':
        // 0236 · the names OBI holds; the update adds / removes only the
        // difference from what was sent last, so a tag OBI never held stays.
        put({ key: 'tags', target: 'tags', value: clickUpTagNames(raw) });
        break;
      case 'due_date':
      case 'start_date': {
        const d = toCuDate(raw);
        // Rule 2 (2026-12-01): a date is set, never removed — an empty one sends nothing.
        if (!d) break;
        put({ key: m.target, target: m.target, value: d.ms, time: d.time });
        break;
      }
      case 'custom': {
        const field = cfg.cu_fields.find((f) => f.id === m.cu_field_id);
        if (!field) break;
        const key = `cf:${field.id}`;
        if (field.type === 'location') {
          if (isBlank(raw)) {
            put({ key, target: 'custom', field, value: null });
            break;
          }
          const address = String(raw).trim();
          const loc = locationValue(address, places?.get(addressKey(address)));
          if (!loc) break;
          put(loc.error ? { key, target: 'custom', field, value: undefined, error: `${m.label}: ${loc.error}` } : { key, target: 'custom', field, value: loc.value });
          break;
        }
        const v = toCuFieldValue(field, raw, idByName);
        if (v.kind === 'error') put({ key, target: 'custom', field, value: undefined, error: `${m.label}: ${v.message}` });
        else if (v.kind === 'clear') {
          // Rule 2: the Due Date is never emptied in ClickUp, custom field or not.
          if (!CLICKUP_NEVER_CLEARED_SOURCES.has(m.source)) put({ key, target: 'custom', field, value: null });
        } else {
          const value = field.type === 'users' && Array.isArray(v.value) ? [...(v.value as number[])].sort((a, b) => a - b) : v.value;
          put({ key, target: 'custom', field, value, time: v.options?.time });
        }
        break;
      }
    }
  }
  return [...out.values()];
}

/** The tag names last sent (a want's signature: a JSON list). */
export function pushedTags(sigValue: unknown): string[] {
  try {
    const v: unknown = JSON.parse(String(sigValue ?? '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export const wantSig = (w: Want) => sig(w.time === undefined ? w.value : [w.value, w.time]);

class TaskGone extends Error {}
/** Rule 3: OBI will not create this task (the message says why). */
class CreateBlocked extends Error {}

// ── 0081 · finding a work order ClickUp already has ──────────────────────────

class DedupeNotReady extends Error {}

function ecotrakIdOf(task: CuTaskSummary): string | null {
  const f = (task.custom_fields ?? []).find((c) => bareName(c.name) === 'ecotrak id');
  return f && typeof f.value === 'string' ? f.value : f && typeof f.value === 'number' ? String(f.value) : null;
}

/** 0165 · the copy of every task in the space is current for this run. */
let indexReady = false;
const INDEX_PAGES_PER_RUN = 20;
const INDEX_TIME_BUDGET_MS = 35_000;

async function storeTasks(tasks: CuTaskSummary[]): Promise<void> {
  if (tasks.length === 0) return;
  const now = Date.now();
  await query(
    `INSERT INTO clickup_recent_task (cu_task_id, name_key, ecotrak_key, url, created_ms, custom_key, custom_id)
     SELECT x.id, x.name_key, x.ecotrak_key, x.url, x.created_ms, x.custom_key, x.custom_id
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, name_key text, ecotrak_key text, url text, created_ms bigint, custom_key text, custom_id text)
     ON CONFLICT (cu_task_id) DO UPDATE SET name_key = EXCLUDED.name_key, ecotrak_key = EXCLUDED.ecotrak_key, url = EXCLUDED.url,
            custom_key = EXCLUDED.custom_key, custom_id = COALESCE(EXCLUDED.custom_id, clickup_recent_task.custom_id)`,
    [
      JSON.stringify(
        tasks.map((k) => ({
          id: k.id,
          name_key: idKey(k.name),
          ecotrak_key: idKey(ecotrakIdOf(k)),
          url: k.url ?? `https://app.clickup.com/t/${k.id}`,
          created_ms: Number(k.date_created) || now,
          custom_key: idKey(k.custom_id),
          custom_id: k.custom_id?.trim() || null,
        })),
      ),
    ],
  );
}

/** 0165 · read every task in the space into clickup_recent_task, page by
    page, with the cursor held still during a pass (so the order ClickUp
    answers in does not matter); a pass that does not finish goes on next
    run. After the first complete pass each run reads only what was created
    since (with five minutes of overlap). */
async function refreshIndex(cfg: ConfigRow, maxPages: number): Promise<void> {
  indexReady = false;
  let teamId = cfg.team_id;
  if (!teamId) {
    teamId = (await getMembers()).teamId;
    if (!teamId) return;
    await query(`UPDATE clickup_config SET team_id = $1 WHERE id = 1`, [teamId]);
  }
  const cursor = Number(cfg.index_cursor_ms) || 0;
  let page = cfg.index_page;
  let passMax = cfg.index_pass_max_ms === null ? cursor : Number(cfg.index_pass_max_ms);
  let finished = false;
  const began = Date.now();
  // A deep page takes ClickUp half a minute: the pass is bounded in time, and
  // its place is saved after EVERY page, so a slow or failed page costs one
  // page, never the pass (2026-12-01).
  for (let i = 0; i < maxPages && callCounter.n < CALL_BUDGET && Date.now() - began < INDEX_TIME_BUDGET_MS; i++) {
    const r = await getTasksCreatedPage(teamId, cfg.space_id, cursor, page);
    await storeTasks(r.tasks);
    for (const k of r.tasks) passMax = Math.max(passMax, Number(k.date_created) || 0);
    if (r.last) {
      finished = true;
      break;
    }
    page++;
    await query(`UPDATE clickup_config SET index_page = $1, index_pass_max_ms = $2 WHERE id = 1`, [page, passMax]);
  }
  if (finished) {
    await query(
      `UPDATE clickup_config SET index_cursor_ms = $1, index_page = 0, index_pass_max_ms = NULL, index_complete = true WHERE id = 1`,
      [Math.max(0, passMax - 5 * 60_000)],
    );
    indexReady = true;
  } else {
    await query(`UPDATE clickup_config SET index_page = $1, index_pass_max_ms = $2 WHERE id = 1`, [page, passMax]);
  }
}

/** The ClickUp task this work order already has, if any — so a work order
    already in ClickUp is never created a second time (Elise, 2026-11-30).
    Every work order, new or from before the switch, is looked for in the copy
    of EVERY task in the space (0165), any age: Task Custom ID = our WO # first
    (the ClickUp import maps them so), then Task Name or "Ecotrak ID" = the
    Client WO #, our WO # or the Ecotrak ID; not held by another work order.
    Waits (DedupeNotReady) until that copy is complete and current, rather
    than risk a duplicate. */
async function findExisting(t: TaskRow): Promise<{ id: string; url: string } | null> {
  if (!indexReady) throw new DedupeNotReady("ClickUp's tasks are still being read; this work order is matched on a later run");
  const wo = idKey(t.wo_number);
  const keys = [...new Set([idKey(t.ext_name), wo, idKey(t.fields?.['Ecotrak ID'])].filter((k): k is string => Boolean(k)))];
  if (!wo && keys.length === 0) return null;
  // Rule 3 (2026-12-01): EVERY task that answers to this work order is looked
  // at, linked to another work order or not. One nobody holds is taken; when
  // every match is another (live, not trashed) work order's, nothing is created — that is how the
  // launch-day duplicates were made (an Ecotrak copy of an imported work
  // order found "no free task" and made a second one).
  const r = await query<{ cu_task_id: string; url: string | null; custom_id: string | null; holder: string | null }>(
    `SELECT r.cu_task_id, r.url, r.custom_id,
            (SELECT w.wo_number FROM clickup_link l JOIN task w ON w.id = l.task_id
              WHERE l.clickup_task_id = r.cu_task_id AND l.task_id <> $3 AND w.deleted_at IS NULL LIMIT 1) AS holder
       FROM clickup_recent_task r
      WHERE (r.custom_key = $1 OR r.name_key = ANY($2::text[]) OR r.ecotrak_key = ANY($2::text[]))
      ORDER BY (r.custom_key IS NOT DISTINCT FROM $1) DESC, r.created_ms DESC`,
    [wo, keys, t.id],
  );
  const free = r.rows.find((x) => x.holder === null);
  if (free) return { id: free.cu_task_id, url: free.url ?? `https://app.clickup.com/t/${free.cu_task_id}` };
  const held = r.rows[0];
  if (held) {
    throw new CreateBlocked(
      `ClickUp already has this work order (${held.custom_id ?? held.cu_task_id}), linked to ${held.holder} in OBI. No second task was created.`,
    );
  }
  return null;
}

/** Rule 3, second layer (2026-12-01): ClickUp itself is asked for the task
    whose Task Custom ID is our WO # — exact, and independent of OBI's copy of
    the space (which was missing 25,000 older tasks on launch day). Found and
    free → linked; found but another live work order's → nothing is created. */
async function findLive(t: TaskRow, cfg: ConfigRow): Promise<{ id: string; url: string } | null> {
  const wo = (t.wo_number ?? '').trim();
  if (!cfg.team_id || !/^[A-Za-z]+-\d+$/.test(wo)) return null; // only a ClickUp-shaped id ("WO-41017") is one
  const task = await getTaskByCustomId(cfg.team_id, wo);
  if (!task?.id) return null;
  await storeTasks([{ ...task, date_created: task.date_created ?? String(Date.now()) }]);
  const held = await query<{ wo_number: string }>(
    `SELECT w.wo_number FROM clickup_link l JOIN task w ON w.id = l.task_id
      WHERE l.clickup_task_id = $1 AND l.task_id <> $2 AND w.deleted_at IS NULL LIMIT 1`,
    [task.id, t.id],
  );
  if (held.rows[0]) {
    throw new CreateBlocked(`ClickUp already has this work order (${task.custom_id ?? task.id}), linked to ${held.rows[0].wo_number} in OBI. No second task was created.`);
  }
  return { id: task.id, url: task.url ?? `https://app.clickup.com/t/${task.id}` };
}

/** Rule 3, third layer: which work orders OBI may make a ClickUp task for at
    all. Not one that was in OBI before the switch went on (it came from
    ClickUp, or its task is someone else's to make), and not an Ecotrak one
    (the Ecotrak → ClickUp integration makes that task; OBI links to it when
    it appears). Null = it may. */
async function createRefusal(t: TaskRow, link: LinkRow): Promise<string | null> {
  if (link.retry_create) return null; // a person asked for it, after the duplicate checks above
  if (link.create_blocked) return link.create_blocked;
  if (link.legacy) {
    return 'This work order was in OBI before ClickUp was switched on, and ClickUp has no task under its number. OBI does not create one on its own (Retry creates it).';
  }
  const eco = await query(`SELECT 1 FROM cmms_wo_link WHERE task_id = $1 LIMIT 1`, [t.id]);
  if (eco.rows.length > 0) {
    return 'An Ecotrak work order: its ClickUp task is made by the Ecotrak → ClickUp integration. OBI links to it when it appears and does not create one (Retry creates it).';
  }
  return null;
}

interface RecentChange {
  action: string;
  field: string | null;
  via: string | null;
  /** The field held something before / holds something after. */
  had: boolean;
  has: boolean;
}

/** What the audit trail says happened to the work order since its last push,
    oldest first (rules 4 and 5). Ten minutes of overlap, as markDirty's: an
    edit saved while the last push was running is older than its stamp. */
async function recentChanges(taskId: string, since: Date | string): Promise<RecentChange[]> {
  const r = await query<RecentChange>(
    `SELECT a.action, a.field, a.after->>'via' AS via,
            COALESCE(btrim(a.before->>'value'), '') NOT IN ('', '[]') AS had,
            COALESCE(btrim(a.after->>'value'), '') NOT IN ('', '[]') AS has
       FROM activity_log a
      WHERE a.entity_type = 'task' AND a.entity_id = $1::text
        AND a.created_at >= $2::timestamptz - interval '10 minutes'
        AND (a.field IS NOT NULL OR a.action = 'restored')
      ORDER BY a.id`,
    [taskId, since],
  );
  return r.rows;
}

/** An empty value: sending it would wipe what ClickUp holds. */
export const wouldClear = (w: Want): boolean => w.value === null || (w.target === 'description' && w.value === '');

/** Rules 4 and 5, for a task OBI did not create in this run: is this value
    taken as already in ClickUp, so nothing is written there? */
export function leaveAsItIs(w: Want, changes: readonly RecentChange[]): boolean {
  // 2026-12-14 (Elise, 166548): the status always follows OBI. A cleanup
  // that merged Cancelled into Cancelled / Postponed was a background write,
  // so the cancel before it was taken as already in ClickUp and never sent.
  if (w.target === 'status') return false;
  if (!w.source) return wouldClear(w);
  // Rule 4: what a background sync (Ecotrak, the ClickUp read-back) wrote.
  if (backgroundSources(changes).has(w.source)) return true;
  // Rule 5: only a person emptying the field in OBI empties it in ClickUp.
  if (wouldClear(w) && !emptiedByPeople(changes).has(w.source)) return true;
  // Back from the Trash: ClickUp went on without it, so OBI's old values do
  // not overwrite it. Only what was changed in OBI around then is sent.
  return (
    changes.some((c) => c.action === 'restored') &&
    !changes.some((c) => c.field && sourcesOfAuditField(c.field).includes(w.source!))
  );
}

/** 2026-12-07: the sources OBI itself changed (not a background sync) since
    the link's baseline was taken — such a value is sent even though the
    baseline never held its field (OBI's SharePoint folder link, 170611). */
async function changedInObiSince(taskId: string, since: Date | string): Promise<Set<string>> {
  const r = await query<{ field: string | null; via: string | null }>(
    `SELECT a.field, a.after->>'via' AS via FROM activity_log a
      WHERE a.entity_type = 'task' AND a.entity_id = $1::text AND a.created_at >= $2 AND a.field IS NOT NULL
      ORDER BY a.id`,
    [taskId, since],
  );
  return foregroundSources(r.rows);
}

/** ClickUp's reply to a value it would not take is final until the value
    changes; anything else (network, 5xx, rate limit, auth) is the run's
    problem, not the value's. */
const valueRefused = (e: unknown): e is ClickUpError =>
  notPermitted(e) || (e instanceof ClickUpError && e.status >= 400 && e.status < 500 && ![401, 403, 404, 429].includes(e.status));

/** In `clickup_link.pushed`: OBI turned this task's flag grey. */
const FLAG_KEY = '__flag';

/** The status the work order's last status change took it out of. */
async function lastStatusLeft(taskId: string): Promise<{ id: string; name: string } | null> {
  const r = await query<{ id: string; name: string | null }>(
    `SELECT id::text AS id, before ->> 'status_name' AS name FROM activity_log
      WHERE entity_type = 'task' AND entity_id = $1::text AND action = 'status_changed'
      ORDER BY activity_log.id DESC LIMIT 1`,
    [taskId],
  );
  const row = r.rows[0];
  return row?.name ? { id: row.id, name: row.name } : null;
}

/** 2026-12-03 (Elise) · Ops Completed turns the ClickUp flag grey; going back
    to work takes it off again, unless somebody has set another flag since. The
    OBI priority field itself is still never sent (rule 1). */
async function followFlag(taskId: string, cuTaskId: string, statusName: string, pushed: Record<string, unknown>): Promise<string | null> {
  // 2026-12-29 · back out of Ops Completed: the grey comes off whoever set it,
  // once per move back (the move is remembered), so a flag somebody sets
  // afterwards is left alone.
  const left = pushed[FLAG_KEY] === 'grey' || isOpsOrLaterStatus(statusName) ? null : await lastStatusLeft(taskId);
  const seen = left ? `cleared:${left.id}` : null;
  const wentBack = left !== null && isOpsOrLaterStatus(statusNameToday(left.name)) && pushed[FLAG_KEY] !== seen;
  const move = flagMove(statusName, pushed[FLAG_KEY] === 'grey', wentBack);
  if (!move) return null;
  try {
    if (move === 'grey') {
      await updateTask(cuTaskId, { priority: CLICKUP_GREY_FLAG });
      pushed[FLAG_KEY] = 'grey';
      return null;
    }
    const now = await getTask<{ priority?: { id?: string | number } | null }>(cuTaskId);
    if (Number(now.priority?.id) === CLICKUP_GREY_FLAG) await updateTask(cuTaskId, { priority: null });
    const last = left ?? (await lastStatusLeft(taskId));
    if (last) pushed[FLAG_KEY] = `cleared:${last.id}`;
    else delete pushed[FLAG_KEY];
    return null;
  } catch (e) {
    if (e instanceof ClickUpError && e.status === 404) throw new TaskGone();
    // Refused for this task: said on its row, and the rest of it still counts as sent.
    if (valueRefused(e)) return `Flag: ${e.message}`;
    throw e;
  }
}

/** 2026-12-15 · does OBI's assignee replace ClickUp's on this work order? */
async function assigneeWins(taskId: string): Promise<boolean> {
  const r = await query<{ wins: boolean }>(`SELECT created_at >= $2::timestamptz AS wins FROM task WHERE id = $1`, [
    taskId,
    CLICKUP_ASSIGNEE_WINS_FROM,
  ]);
  return r.rows[0]?.wins === true;
}

/** Somebody in OBI's Assignee, and every one of them found in ClickUp: only
    then may the people on the task be replaced (a name with no ClickUp account
    must not leave the task with nobody). */
const fullAssignee = (w: Want): boolean => w.target === 'assignees' && !w.error && Array.isArray(w.value) && w.value.length > 0;

/** The people on the ClickUp task now. */
async function peopleOnTask(cuTaskId: string): Promise<number[]> {
  try {
    const cu = await getTask<{ assignees?: { id: number | string }[] }>(cuTaskId);
    return (cu.assignees ?? []).map((a) => Number(a.id)).filter(Number.isFinite);
  } catch (e) {
    if (e instanceof ClickUpError && e.status === 404) throw new TaskGone();
    throw e;
  }
}

async function pushOne(
  link: LinkRow,
  t: TaskRow,
  map: Resolved[],
  cfg: ConfigRow,
  idByName: Map<string, number>,
): Promise<{ errors: string[]; pushed: Record<string, unknown>; id: string; url: string | null; assignLater?: boolean }> {
  const all = wants(t, map, cfg, idByName, await placesFor(t, map, cfg));
  const pushed: Record<string, unknown> = { ...link.pushed };
  const remembered = (pushed.__errors ?? {}) as Record<string, { sig: string; msg: string }>;
  const errors: Record<string, { sig: string; msg: string }> = {};
  const fail = (w: Want, msg: string) => (errors[w.key] = { sig: wantSig(w), msg });

  // Assignees with someone unmatched: push the matched ones, still say who.
  const warnings: string[] = [];
  // Values we already know ClickUp will not take — skip until they change.
  const live = all.filter((w) => {
    if (w.value === undefined) {
      fail(w, w.error ?? `${w.key}: cannot be sent`);
      return false;
    }
    const r = remembered[w.key];
    if (r && r.sig === wantSig(w)) {
      errors[w.key] = r;
      return false;
    }
    if (w.error) warnings.push(w.error);
    return true;
  });

  let id = link.clickup_task_id;
  let url: string | null = null;

  // 0081 · already in ClickUp (the old Ecotrak integration, an email flow or
  // a person made it)? Link to it — and write nothing to it (rule 4, below).
  // ClickUp itself first (exact, needs no copy of the space), then the copy.
  const existing = !id ? ((await findLive(t, cfg)) ?? (await findExisting(t))) : null;
  let createdNow = false;
  // 2026-12-15: OBI has an assignee and the task found has none, or OBI's
  // replaces it (read below).
  let assigneeOnLink = false;
  // 2026-12-08: the values that still go when OBI links to an existing task.
  const sentOnLink = (w: Want): boolean =>
    (Boolean(w.source && CLICKUP_SENT_ON_LINK_SOURCES.has(w.source)) || (assigneeOnLink && w.target === 'assignees')) && w.value !== null && w.value !== undefined;
  let linkedNow = false;
  if (existing) {
    id = existing.id;
    url = existing.url;
    // 2026-12-15 (Elise): a dispatcher assigned in OBI before the link was made
    // was taken as already on the task and never sent (17 Ecotrak work orders).
    // ClickUp is asked before anything is saved, so a failed read links nothing;
    // a task somebody is already assigned to keeps its people — unless the work
    // order is new enough for OBI's assignee to replace them.
    if (!(link.legacy && link.baseline) && live.some((w) => w.target === 'assignees' && Array.isArray(w.value) && w.value.length > 0)) {
      const cu = await getTask<{ assignees?: unknown[] }>(id);
      assigneeOnLink =
        (Array.isArray(cu.assignees) && cu.assignees.length === 0) || (live.some(fullAssignee) && (await assigneeWins(t.id)));
    }
    await query(
      `UPDATE clickup_link SET clickup_task_id = $2, clickup_url = $3, matched_existing = true, create_blocked = NULL,
              clickup_custom_id = COALESCE((SELECT r.custom_id FROM clickup_recent_task r WHERE r.cu_task_id = $2), clickup_custom_id)
        WHERE task_id = $1`,
      [t.id, id, url],
    );
    // Rule 4 (2026-12-01): the task was there before OBI linked to it, so what
    // it holds stands. A work order from before the switch keeps its baseline
    // (only what changed in OBI since goes, below); any other starts from
    // "everything is already in ClickUp" — nothing is written to the task now.
    // 2026-12-08 (Elise): except the received time, which goes now
    // (CLICKUP_SENT_ON_LINK_SOURCES), and an assignee the task lacks — the
    // update pass below sends only those.
    if (!(link.legacy && link.baseline)) {
      for (const w of all) if (w.value !== undefined && !sentOnLink(w)) pushed[w.key] = wantSig(w);
      pushed.__errors = {};
      if (!live.some(sentOnLink)) return { errors: [], pushed, id, url };
      // Kept before the update below: if that fails, the next run still knows
      // what was taken as already there and sends only what is left.
      for (const w of live) if (sentOnLink(w)) delete pushed[w.key];
      await query(`UPDATE clickup_link SET pushed = $2::jsonb WHERE task_id = $1`, [t.id, JSON.stringify(pushed)]);
      linkedNow = true;
    }
  } else if (!id) {
    // Rule 3: a task deleted in ClickUp, one another work order holds, a
    // work order from before the switch and an Ecotrak one are not created
    // until a person presses Retry.
    const refusal = await createRefusal(t, link);
    if (refusal) throw new CreateBlocked(refusal);
    const body: CuTaskBody = { name: String(live.find((w) => w.key === 'name')?.value ?? t.wo_number) };
    const statusOk = new Set(cfg.cu_statuses.map((s) => s.status.toLowerCase()));
    const custom: NonNullable<CuTaskBody['custom_fields']> = [];
    for (const w of live) {
      if (w.value === null || w.value === undefined) continue;
      if (w.target === 'description') body.description = String(w.value);
      else if (w.target === 'status') {
        // An unknown status would refuse the whole create: leave the List's
        // default and say so.
        if (statusOk.size === 0 || statusOk.has(String(w.value).toLowerCase())) body.status = String(w.value);
        else fail(w, `Status "${String(w.value)}" is not in the ClickUp List`);
      } else if (w.target === 'assignees') continue; // sent later, as a change (ASSIGN_AFTER_CREATE_SECONDS)
      else if (w.target === 'due_date') Object.assign(body, { due_date: w.value as number, due_date_time: Boolean(w.time) });
      else if (w.target === 'start_date') Object.assign(body, { start_date: w.value as number, start_date_time: Boolean(w.time) });
      else if (w.target === 'tags') {
        if (Array.isArray(w.value) && w.value.length) body.tags = w.value as string[];
      } else if (w.target === 'custom' && w.field && w.field.type !== 'users') {
        custom.push({ id: w.field.id, value: w.value, ...(w.time !== undefined ? { value_options: { time: w.time } } : {}) });
      }
    }
    let created: { id: string; url?: string; custom_id?: string | null };
    let withCustom = true;
    try {
      created = await createTask(cfg.list_id!, { ...body, custom_fields: custom });
    } catch (e) {
      if (!valueRefused(e) || custom.length === 0) throw e;
      // One bad custom value refuses the whole create: make the task bare and
      // let the field-by-field pass below find the culprit.
      created = await createTask(cfg.list_id!, body);
      withCustom = false;
    }
    id = created.id;
    url = created.url ?? `https://app.clickup.com/t/${created.id}`;
    createdNow = true;
    // Record what went in with the create; the rest falls to the update pass.
    for (const w of live) {
      if (errors[w.key]) continue;
      if (w.target === 'assignees') continue; // not sent with the create: the update pass sends it later
      const sent =
        w.value === null ||
        w.target === 'name' ||
        (w.target === 'custom' ? withCustom && w.field?.type !== 'users' : true);
      if (sent) pushed[w.key] = wantSig(w);
    }
    // Persist the id before anything else can fail.
    await query(`UPDATE clickup_link SET clickup_task_id = $2, clickup_url = $3, pushed = $4::jsonb, clickup_custom_id = $5 WHERE task_id = $1`, [
      t.id,
      id,
      url,
      JSON.stringify({ ...pushed, __errors: errors }),
      created.custom_id?.trim() || null,
    ]);
  }

  // 0165 · a work order from before the switch: a field with no baseline
  // (mapped since) is taken as already in ClickUp, so only what changed in
  // OBI goes, never a sweep of every newly mapped field.
  // 2026-12-01: any link with a baseline, legacy or not — a value the
  // baseline could not hold (an address not placed on the map yet) must not
  // go out with the first unrelated edit.
  // 2026-12-07 (Elise, 170611): …unless OBI itself changed that field since
  // the baseline — OBI's SharePoint folder link was marked "in ClickUp"
  // without ever being sent. Such a value goes like any other change.
  if (link.baseline && !createdNow) {
    const fresh = live.some((w) => !(w.key in pushed)) ? await changedInObiSince(t.id, link.baseline_at) : new Set<string>();
    for (const w of live) if (!(w.key in pushed) && !(w.source && fresh.has(w.source)) && !(linkedNow && sentOnLink(w))) pushed[w.key] = wantSig(w);
  }

  // Rules 4 and 5: what a background sync wrote, an empty field nobody emptied
  // in OBI, a stale value back from the Trash — taken as already in ClickUp.
  if (!createdNow) {
    const changes = await recentChanges(t.id, link.since);
    for (const w of live) if (!(linkedNow && sentOnLink(w)) && leaveAsItIs(w, changes)) pushed[w.key] = wantSig(w);
  }

  // ── Update: only what differs from the last push ──
  // A task created just now gets its assignee on a later run, as a change.
  const assignLater = createdNow && live.some((w) => w.target === 'assignees' && Array.isArray(w.value) && w.value.length > 0);
  const due = live.filter((w) => !errors[w.key] && pushed[w.key] !== wantSig(w) && !(createdNow && w.target === 'assignees'));
  const native = due.filter((w) => w.target !== 'custom' && w.target !== 'tags');
  if (native.length) {
    const body: CuTaskBody = {};
    for (const w of native) {
      if (w.target === 'name') body.name = String(w.value);
      else if (w.target === 'description') body.description = String(w.value ?? '');
      else if (w.target === 'status' && w.value) body.status = String(w.value);
      else if (w.target === 'due_date' && w.value !== null) Object.assign(body, { due_date: w.value, due_date_time: Boolean(w.time) });
      else if (w.target === 'start_date' && w.value !== null) Object.assign(body, { start_date: w.value, start_date_time: Boolean(w.time) });
      else if (w.target === 'assignees') {
        const onTask = fullAssignee(w) && (await assigneeWins(t.id)) ? await peopleOnTask(id) : null;
        body.assignees = assigneeChange(w.value as number[], pushedPeople(pushed.assignees), onTask);
      }
    }
    try {
      await updateTask(id, body);
      for (const w of native) pushed[w.key] = wantSig(w);
    } catch (e) {
      if (e instanceof ClickUpError && e.status === 404) throw new TaskGone();
      if (!valueRefused(e)) throw e;
      // Tell the bad one apart: send each on its own.
      for (const w of native) {
        const single: CuTaskBody = {};
        for (const k of Object.keys(body) as (keyof CuTaskBody)[]) {
          if (k === w.target || (w.target === 'due_date' && k === 'due_date_time') || (w.target === 'start_date' && k === 'start_date_time')) {
            (single as Record<string, unknown>)[k] = body[k];
          }
        }
        try {
          await updateTask(id, single);
          pushed[w.key] = wantSig(w);
        } catch (e2) {
          if (!valueRefused(e2)) throw e2;
          fail(w, `${w.target}: ${e2.message}`);
        }
      }
    }
  }
  // 0236 · tags go one call each: what OBI added, then what it removed.
  for (const w of due.filter((x) => x.target === 'tags')) {
    const { add, remove } = partsTagChanges(pushedTags(pushed[w.key]), w.value as string[]);
    try {
      for (const tag of add) await addTaskTag(id, tag);
      for (const tag of remove) await removeTaskTag(id, tag);
      pushed[w.key] = wantSig(w);
    } catch (e) {
      if (!valueRefused(e) && !(e instanceof ClickUpError && e.status === 404)) throw e;
      fail(w, `Tags: ${(e as Error).message}`);
    }
  }
  for (const w of due.filter((x) => x.target === 'custom' && x.field)) {
    try {
      if (w.value === null) await clearField(id, w.field!.id);
      else if (w.field!.type === 'users') {
        const before = pushedPeople(pushed[w.key]);
        const now = w.value as number[];
        await setField(id, w.field!.id, { add: now.filter((x) => !before.includes(x)), rem: before.filter((x) => !now.includes(x)) });
      } else await setField(id, w.field!.id, w.value, w.time !== undefined ? { time: w.time } : undefined);
      pushed[w.key] = wantSig(w);
    } catch (e) {
      // A 404 here is the FIELD missing from the List the task now sits in
      // (moved by a ClickUp automation), not the task: remembered like a
      // refused value.
      if (!valueRefused(e) && !(e instanceof ClickUpError && e.status === 404)) throw e;
      fail(w, `${w.field!.name}: ${(e as Error).message}`);
    }
  }
  const flagProblem = await followFlag(t.id, id, t.status_name, pushed);
  pushed.__errors = errors;
  return { errors: [...Object.values(errors).map((x) => x.msg), ...warnings, ...(flagProblem ? [flagProblem] : [])], pushed, id, url, assignLater };
}

/** 0080 / 0165 · the switch went on. Whatever happened while it was off is
    never sent: every work order already here gets a baseline, its values as
    they stand counting as sent (no ClickUp call). One that already has a
    ClickUp task keeps it; every other one becomes `legacy`: its task is
    looked up on its first change, and only what changed then is sent. The
    cursor jumps to the newest activity row. Called from the switch itself
    (services/integrations.ts) and, as a fallback, by the runner while
    `needs_baseline` is still raised. */
export async function clickUpSwitchedOn(): Promise<void> {
  const max = Number((await query<{ m: string | null }>(`SELECT max(id)::text AS m FROM activity_log`)).rows[0]?.m ?? 0);
  // The first time ever: from now on.
  await query(`UPDATE clickup_config SET sync_from = COALESCE(sync_from, now()), resumed_at = COALESCE(resumed_at, now()) WHERE id = 1`);
  await baselineWorkOrders('all');
  await query(`UPDATE clickup_config SET cursor_log_id = $1, needs_baseline = false, legacy_pending = false WHERE id = 1`, [max]);
}

const BASELINE_CHUNK = 500;

/** Give work orders their baseline. 'all' = every work order created before
    the switch went on (and every link); 'unlinked' = only those with no link
    or a skipped one (0165, a database where ClickUp was already on). */
export async function baselineWorkOrders(which: 'all' | 'unlinked'): Promise<number> {
  const cfg = await getConfig();
  const since = cfg.resumed_at ?? cfg.sync_from ?? new Date();
  const [map, people] = await Promise.all([resolveMap(cfg), peopleMap(cfg.cu_members)]);
  let after = '00000000-0000-0000-0000-000000000000';
  let n = 0;
  for (;;) {
    const rows = await query<TaskRow & { linked: boolean }>(
      `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at,
              (l.task_id IS NOT NULL) AS linked
         FROM task t JOIN status s ON s.id = t.status_id
         LEFT JOIN clickup_link l ON l.task_id = t.id
        WHERE t.id > $1 AND t.deleted_at IS NULL
          AND ${which === 'all' ? '(l.task_id IS NOT NULL OR t.created_at < $2)' : '(l.task_id IS NULL OR l.skipped) AND t.created_at < $2'}
        ORDER BY t.id LIMIT ${BASELINE_CHUNK}`,
      [after, since],
    );
    if (rows.rows.length === 0) break;
    const batch = rows.rows.map((t) => {
      const pushed: Record<string, unknown> = {};
      for (const w of wants(t, map, cfg, people.idByName)) if (w.value !== undefined) pushed[w.key] = wantSig(w);
      if (isOpsCompletedStatus(t.status_name)) pushed[FLAG_KEY] = 'grey';
      return { task_id: t.id, pushed };
    });
    await query(
      `INSERT INTO clickup_link (task_id, legacy, pushed, baseline, dirty, skipped)
       SELECT x.task_id, true, x.pushed, x.pushed, false, false
         FROM jsonb_to_recordset($1::jsonb) AS x(task_id uuid, pushed jsonb)
       ON CONFLICT (task_id) DO UPDATE SET
         pushed = EXCLUDED.pushed, baseline = EXCLUDED.baseline, dirty = false, skipped = false,
         legacy = clickup_link.legacy OR clickup_link.clickup_task_id IS NULL,
         attempts = 0, next_try_at = NULL, last_error = NULL, last_error_at = NULL`,
      [JSON.stringify(batch)],
    );
    n += batch.length;
    after = rows.rows[rows.rows.length - 1].id;
  }
  if (which === 'unlinked') await query(`UPDATE clickup_config SET legacy_pending = false WHERE id = 1`);
  return n;
}

async function markDirty(cfg: ConfigRow): Promise<void> {
  if (!cfg.sync_from) {
    // First run with the switch on: from now on, and nothing before.
    await query(
      `UPDATE clickup_config SET sync_from = now(), cursor_log_id = COALESCE((SELECT max(id) FROM activity_log), 0) WHERE id = 1`,
    );
    return;
  }
  const max = Number((await query<{ m: string | null }>(`SELECT max(id)::text AS m FROM activity_log`)).rows[0]?.m ?? 0);
  // A re-seed restarts the ids under the cursor.
  const cursor = max < Number(cfg.cursor_log_id) ? 0 : Number(cfg.cursor_log_id);
  // Only what arrived since the switch last went on (0080).
  const since = cfg.resumed_at ?? cfg.sync_from;
  await query(
    `INSERT INTO clickup_link (task_id)
     SELECT t.id FROM task t
      WHERE t.created_at >= $1 AND t.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM clickup_link l WHERE l.task_id = t.id)
     ON CONFLICT (task_id) DO NOTHING`,
    [since],
  );
  await query(
    `UPDATE clickup_link l
        SET dirty = true,
            dirty_since = CASE WHEN l.dirty THEN l.dirty_since ELSE now() END
      WHERE l.task_id::text IN (
              SELECT a.entity_id FROM activity_log a
               WHERE a.entity_type = 'task'
                 AND (a.id > $1 OR a.created_at > now() - interval '10 minutes')
                 AND a.created_at >= $2)
        AND NOT l.dirty AND NOT l.skipped`,
    [cursor, since],
  );
  await query(`UPDATE clickup_config SET cursor_log_id = $1 WHERE id = 1`, [max]);
}

let running: Promise<{ pushed: number; note: string }> | null = null;

/** How old OBI's copy of the List's fields, statuses and members may get
    before a run reads them again (3 calls). */
export const VOCABULARY_REFRESH_MINUTES = 15;

/** The dropdown options of every field, as one comparable string. */
export function dropdownOptionsKey(fields: readonly ClickUpFieldDef[] | null | undefined): string {
  return JSON.stringify(
    (fields ?? [])
      .filter((f) => Array.isArray(f.options))
      .map((f) => [f.id, (f.options ?? []).map((o) => `${o.id}=${o.name}`).sort()])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

/**
 * 2026-12-08 (Elise: CAVA, Corner Bakery Cafe, Baseline Fitness and Love's
 * Travel were added to ClickUp's "22. FM", but OBI's copy of the List dated
 * from 2026-11-30 and 16 tasks went without their FM). The copy used to be
 * read only by the panel's refresh button. Now a run reads it again once it
 * is VOCABULARY_REFRESH_MINUTES old, and when an option was added or renamed
 * every link ClickUp had refused a value for as "not an option" is queued
 * again, so the value goes out on its own. Never throws: a failed read is
 * tried again next run.
 */
async function refreshVocabularyIfStale(cfg: ConfigRow): Promise<void> {
  if (!cfg.list_id) return;
  const age = cfg.fetched_at ? Date.now() - new Date(cfg.fetched_at).getTime() : Infinity;
  if (age < VOCABULARY_REFRESH_MINUTES * 60_000) return;
  try {
    const s = await fetchStructure(cfg.list_id);
    await query(
      `UPDATE clickup_config SET list_name = $1, cu_fields = $2::jsonb, cu_statuses = $3::jsonb, cu_members = $4::jsonb,
              team_id = COALESCE($5, team_id), space_id = COALESCE($6, space_id), fetched_at = now() WHERE id = 1`,
      [s.name, JSON.stringify(s.fields), JSON.stringify(s.statuses), JSON.stringify(s.members), s.teamId, s.spaceId],
    );
    if (dropdownOptionsKey(s.fields) !== dropdownOptionsKey(cfg.cu_fields)) await requeueRefusedOptions();
  } catch (e) {
    console.warn("[clickup] could not re-read the List's fields:", e);
  }
}

/** Every link holding a value ClickUp refused as "not an option", queued again. */
export async function requeueRefusedOptions(): Promise<number> {
  const r = await query(
    `UPDATE clickup_link SET dirty = true, dirty_since = now(), next_try_at = NULL, attempts = 0
      WHERE NOT skipped AND clickup_task_id IS NOT NULL
        AND (pushed->'__errors')::text LIKE '%is not an option%'`,
  );
  return r.rowCount ?? 0;
}

/**
 * 2026-12-08 · a client's ClickUp FM name (Clients › Edit) changed: its work
 * orders that have a ClickUp task are queued, so their "22. FM" is sent again
 * under the new name (the value differs from what was sent, so it goes).
 */
export async function requeueClientWorkOrders(clientName: string): Promise<number> {
  const r = await query(
    `UPDATE clickup_link l SET dirty = true, dirty_since = now(), next_try_at = NULL, attempts = 0
       FROM task t
      WHERE t.id = l.task_id AND t.deleted_at IS NULL AND NOT l.skipped AND l.clickup_task_id IS NOT NULL
        AND lower(btrim(COALESCE(NULLIF(btrim(t.fields->>'Client'), ''), t.client, ''))) = lower(btrim($1))`,
    [clientName],
  );
  return r.rowCount ?? 0;
}

/** One run: mark, then push until the queue is empty or the budget is spent. */
export function runClickUpSync(reason: string): Promise<{ pushed: number; note: string }> {
  running ??= runOnce(reason).finally(() => {
    running = null;
  });
  return running;
}

async function runOnce(reason: string): Promise<{ pushed: number; note: string }> {
  if (!clickUpToken() || !(await switchedOn())) return { pushed: 0, note: 'off or no token' };
  if (!(await easternTimeReady())) return { pushed: 0, note: 'waiting for migration 0207' };
  const lease = await query(
    `UPDATE clickup_config SET lease_until = now() + interval '2 minutes'
      WHERE id = 1 AND list_id IS NOT NULL AND (lease_until IS NULL OR lease_until < now())
      RETURNING id`,
  );
  if (lease.rows.length === 0) return { pushed: 0, note: 'busy or no List' };
  const started = Date.now();
  callCounter.n = 0;
  let done = 0;
  let failed = 0;
  let note = '';
  try {
    if ((await getConfig()).needs_baseline) await clickUpSwitchedOn();
    // The copy of every ClickUp task is brought up to date once a run, before
    // the first creation; until then no creation is allowed.
    indexReady = false;
    let refreshed = false;
    let indexed = false;
    const start = await getConfig();
    // 2026-12-08 · ClickUp's dropdown options, re-read on their own.
    await refreshVocabularyIfStale(start);
    // 0165 · a database where ClickUp was already on: the work orders with
    // no link (or a skipped one) get their baseline once.
    if (start.legacy_pending && start.sync_from) await baselineWorkOrders('unlinked');
    // The first full read of ClickUp's tasks goes on in the background, a few
    // pages a run.
    if (!start.index_complete && start.sync_from) {
      indexed = true;
      await refreshIndex(start, 8).catch((e: unknown) => console.warn('[clickup] could not read the ClickUp tasks:', e));
    }
    for (let pass = 0; pass < 3; pass++) {
      const cfg = await getConfig();
      await markDirty(cfg);
      const fresh = await getConfig();
      if (!fresh.sync_from) break;
      const [map, people] = await Promise.all([resolveMap(fresh), peopleMap(fresh.cu_members)]);
      // Ecotrak acceptance (2026-10-13): a work order goes to ClickUp only once it is accepted (Elise,
      // 2026-10-13): while its acceptance is open in Incoming Work Orders it
      // is neither looked for nor created. An Ecotrak work order also waits
      // ACCEPT_GRACE after it was accepted (or after it arrived already
      // accepted), so the old Ecotrak → ClickUp integration — which fires on
      // the acceptance on Ecotrak — has made its task before the 0081 lookup
      // runs. Updates to a task already linked are never held.
      const links = await query<LinkRow>(
        // Every work order also waits CREATE_WAIT_SECONDS ($2)
        // while the duplicate check is on, so a task made for it elsewhere in
        // the meantime is found.
        `SELECT l.task_id, l.clickup_task_id, l.pushed, l.attempts, l.legacy, l.baseline, l.create_blocked, l.retry_create,
                COALESCE(l.synced_at, l.created_at) AS since,
                GREATEST(l.created_at, COALESCE((SELECT resumed_at FROM clickup_config WHERE id = 1), l.created_at)) AS baseline_at
           FROM clickup_link l JOIN task t ON t.id = l.task_id
          WHERE l.dirty AND NOT l.skipped AND (l.next_try_at IS NULL OR l.next_try_at <= now())
            AND (l.clickup_task_id IS NOT NULL OR (
                  NOT EXISTS (SELECT 1 FROM approval_task a
                               WHERE a.task_id = l.task_id AND a.type = 'wo_acceptance'
                                 AND (a.status = 'open'
                                      OR (a.decided_at > now() - $1::interval
                                          AND t.fields->>'Client Portal Type' = 'Ecotrak')))
              AND NOT (COALESCE(t.fields->>'Client Portal Type', '') = 'Ecotrak' AND t.created_at > now() - $1::interval)
              AND ($2::int = 0 OR t.created_at <= now() - make_interval(secs => $2::int))))
          ORDER BY l.dirty_since LIMIT 60`,
        [ACCEPT_GRACE, fresh.dedupe_days > 0 ? CREATE_WAIT_SECONDS : 0],
      );
      if (links.rows.length === 0) break;
      if (!refreshed && links.rows.some((l) => !l.clickup_task_id)) {
        refreshed = true;
        // Every work order with no task yet is looked for in the copy of
        // every task (findExisting): brought up to date first.
        if (!indexed) {
          indexed = true;
          await refreshIndex(await getConfig(), INDEX_PAGES_PER_RUN).catch((e: unknown) => console.warn('[clickup] could not read the ClickUp tasks:', e));
        }
      }
      for (const link of links.rows) {
        if (callCounter.n >= CALL_BUDGET || Date.now() - started > TIME_BUDGET_MS) {
          note = 'budget spent; the rest goes on the next run';
          break;
        }
        const tr = await query<TaskRow>(
          `SELECT t.id, t.wo_number, t.ext_name, t.title, t.description, t.priority, t.fields, s.name AS status_name, t.deleted_at
             FROM task t JOIN status s ON s.id = t.status_id WHERE t.id = $1`,
          [link.task_id],
        );
        const t = tr.rows[0];
        if (!t || t.deleted_at) {
          // In the Trash (2026-12-10, Elise): the ClickUp task is cancelled once,
          // with a comment; a restore marks the link again and sends the status.
          if (t && link.clickup_task_id && trashCancelDue(t.deleted_at, link.pushed?.__trashed)) {
            try {
              const pushed = await cancelTrashedTask(link.clickup_task_id, link.pushed ?? {}, t.deleted_at!, fresh);
              await query(
                `UPDATE clickup_link SET pushed = $2::jsonb, dirty = false, attempts = 0, next_try_at = NULL, synced_at = now(),
                        last_error = NULL, last_error_at = NULL WHERE task_id = $1`,
                [t.id, JSON.stringify(pushed)],
              );
              done++;
            } catch (e) {
              // Over ClickUp's rate: stop the run, the next one goes on.
              const limited = e instanceof ClickUpRateLimited;
              if (limited) {
                note = (e as Error).message;
                break;
              }
              failed++;
              const attempts = link.attempts + 1;
              const wait = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)];
              await query(
                `UPDATE clickup_link SET attempts = $2, next_try_at = now() + ($3 || ' minutes')::interval,
                        last_error = $4, last_error_at = now() WHERE task_id = $1`,
                [t.id, attempts, String(wait), `Cancelling the trashed work order: ${(e as Error).message}`.slice(0, 500)],
              );
            }
            continue;
          }
          await query(`UPDATE clickup_link SET dirty = false WHERE task_id = $1`, [link.task_id]);
          continue;
        }
        try {
          const r = await pushOne(link, t, map, fresh, people.idByName);
          await query(
            `UPDATE clickup_link
                SET clickup_task_id = $2, clickup_url = COALESCE($3, clickup_url), pushed = $4::jsonb,
                    dirty = false, attempts = 0, next_try_at = NULL, synced_at = now(),
                    last_error = $5, last_error_at = CASE WHEN $5::text IS NULL THEN NULL ELSE now() END
              WHERE task_id = $1`,
            [t.id, r.id, r.url, JSON.stringify(r.pushed), r.errors.length ? r.errors.join(' · ') : null],
          );
          // Created just now: the assignee goes on a later run, as a change.
          if (r.assignLater) {
            await query(
              `UPDATE clickup_link SET dirty = true, next_try_at = now() + make_interval(secs => $2::int) WHERE task_id = $1`,
              [t.id, ASSIGN_AFTER_CREATE_SECONDS],
            );
          }
          done++;
        } catch (e) {
          if (e instanceof TaskGone) {
            // Rule 3 (2026-12-01): deleted on the ClickUp side by someone, on
            // purpose. OBI does not make it again; Retry on the panel does.
            const why = 'The ClickUp task was deleted in ClickUp. OBI does not create it again (Retry creates it).';
            if (link.clickup_task_id) await query(`DELETE FROM clickup_recent_task WHERE cu_task_id = $1`, [link.clickup_task_id]);
            await query(
              `UPDATE clickup_link SET clickup_task_id = NULL, clickup_url = NULL, pushed = '{}'::jsonb, dirty = false,
                      create_blocked = $2, last_error = $2, last_error_at = now()
                WHERE task_id = $1`,
              [t.id, why],
            );
            continue;
          }
          if (e instanceof CreateBlocked) {
            // Rule 3: nothing was created and nothing is retried on its own.
            await query(
              `UPDATE clickup_link SET dirty = false, create_blocked = $2, last_error = $2, last_error_at = now() WHERE task_id = $1`,
              [t.id, e.message.slice(0, 500)],
            );
            continue;
          }
          if (e instanceof ClickUpRateLimited) {
            note = e.message;
            break;
          }
          if (e instanceof DedupeNotReady) {
            // Leave it dirty for the next run, without counting it a failure.
            continue;
          }
          failed++;
          const attempts = link.attempts + 1;
          const wait = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)];
          await query(
            `UPDATE clickup_link SET attempts = $2, next_try_at = now() + ($3 || ' minutes')::interval,
                    last_error = $4, last_error_at = now() WHERE task_id = $1`,
            [t.id, attempts, String(wait), (e as Error).message.slice(0, 500)],
          );
          if (e instanceof ClickUpError && (e.status === 401 || e.status === 403) && !notPermitted(e)) {
            // 403: a view-only token reads the List but may not write tasks.
            note = e.status === 401 ? 'ClickUp refused the API token' : 'The API token can read ClickUp but not write to it';
            break;
          }
        }
      }
      if (note) break;
    }
    // 0166 · the queued parts-request comments, for work orders whose task
    // now exists (inside the same lease and call budget).
    if (!note) {
      const { sendQueuedComments } = await import('./clickupComments.js');
      const c = await sendQueuedComments(() => callCounter.n < CALL_BUDGET && Date.now() - started < TIME_BUDGET_MS);
      if (c.sent) note = `${c.sent} comment(s) sent`;
      if (c.failed) note = [note, `${c.failed} comment(s) failed`].filter(Boolean).join(' · ');
      if (c.stop) note = [note, c.stop].filter(Boolean).join(' · ');
    }
    // 0169 · the PPR link needs the task's custom id ("WO-48863"): filled
    // for links made before 0169, a few a run, from the copy of the space
    // when it has it, else read from the task.
    await fillCustomIds(() => callCounter.n < CALL_BUDGET && Date.now() - started < TIME_BUDGET_MS);
  } finally {
    const summary = [`${done} pushed`, failed ? `${failed} failed` : '', note, `(${reason})`].filter(Boolean).join(' · ');
    await query(`UPDATE clickup_config SET lease_until = NULL, last_run_at = now(), last_run_note = $1 WHERE id = 1`, [summary]).catch(() => undefined);
    note = summary;
  }
  return { pushed: done, note };
}

/** 2026-12-10 · a trashed work order's task: cancelled, then the comment. A task
    already gone in ClickUp is taken as done. Returns the link's new `pushed`. */
async function cancelTrashedTask(
  taskId: string,
  pushed: Record<string, unknown>,
  deletedAt: Date,
  cfg: ConfigRow,
): Promise<Record<string, unknown>> {
  const status = toCuStatus(CLICKUP_TRASH_STATUS_NAME, cfg.cu_statuses.map((s) => s.status));
  const next: Record<string, unknown> = { ...pushed, __trashed: new Date(deletedAt).toISOString() };
  try {
    if (status) {
      await updateTask(taskId, { status });
      next.status = sig(status);
    }
    await postTaskComment(taskId, CLICKUP_TRASH_COMMENT);
  } catch (e) {
    if (e instanceof ClickUpError && e.status === 404) return next;
    throw e;
  }
  return next;
}

const CUSTOM_ID_READS_PER_RUN = 30;

/** 0169 · links with a ClickUp task but no custom id on file. The copy of the
    space answers most of them with no call; the rest are read one by one. */
async function fillCustomIds(budgetLeft: () => boolean): Promise<void> {
  try {
    await query(
      `UPDATE clickup_link l SET clickup_custom_id = r.custom_id
         FROM clickup_recent_task r
        WHERE l.clickup_custom_id IS NULL AND l.clickup_task_id = r.cu_task_id AND r.custom_id IS NOT NULL`,
    );
    const r = await query<{ task_id: string; clickup_task_id: string }>(
      `SELECT task_id, clickup_task_id FROM clickup_link
        WHERE clickup_custom_id IS NULL AND clickup_task_id IS NOT NULL
        ORDER BY synced_at DESC NULLS LAST LIMIT $1`,
      [CUSTOM_ID_READS_PER_RUN],
    );
    for (const l of r.rows) {
      if (!budgetLeft()) return;
      const k = await getTask<{ id: string; custom_id?: string | null }>(l.clickup_task_id).catch(() => null);
      if (!k) continue;
      // No custom id on ClickUp: '' so it is not asked again.
      await query(`UPDATE clickup_link SET clickup_custom_id = $2 WHERE task_id = $1`, [l.task_id, k.custom_id?.trim() || '']);
    }
  } catch (e) {
    console.warn('[clickup] custom ids:', e instanceof Error ? e.message : e);
  }
}

/** After a write request: push now, kept alive past the response on Vercel.
    The cached switch is only a cheap filter; runOnce reads the table. */
export function kickClickUp(): void {
  if (!clickUpToken() || !integrationOn('clickup')) return;
  const p = runClickUpSync('after write').catch((e: unknown) => {
    console.warn('[clickup] run failed:', e instanceof Error ? e.message : e);
  });
  const ctx = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();
  ctx?.waitUntil?.(p);
}
