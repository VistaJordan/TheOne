// 0078 · The ClickUp REST API (v2), the few calls the sync needs.
//
// Auth is a personal API token (`pk_…`) in CLICKUP_API_TOKEN, sent as the
// raw Authorization header — ClickUp's scheme, no "Bearer". ClickUp allows
// 100 requests a minute per token on most plans: a 429 that resets within
// 20 s is waited out once, anything longer stops the run with
// `ClickUpRateLimited` and the queue picks up where it left off next time.

// CLICKUP_API_BASE points the client at a stand-in server for testing.
const BASE = (process.env.CLICKUP_API_BASE?.trim() || 'https://api.clickup.com/api/v2').replace(/\/+$/, '');

export class ClickUpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

export class ClickUpRateLimited extends Error {}

export function clickUpToken(): string | null {
  const t = process.env.CLICKUP_API_TOKEN?.trim();
  return t ? t : null;
}

/** Calls made in this run — the runner stops before the per-minute allowance. */
export const callCounter = { n: 0 };

async function call<T>(method: string, path: string, body?: unknown, retried = false, timeoutMs = 20_000): Promise<T> {
  const token = clickUpToken();
  if (!token) throw new ClickUpError('CLICKUP_API_TOKEN is not set on the server', 0, 'NO_TOKEN');
  callCounter.n++;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429) {
    const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0) * 1000;
    const wait = reset ? reset - Date.now() : 60_000;
    if (!retried && wait <= 20_000) {
      await new Promise((r) => setTimeout(r, Math.max(wait, 1000)));
      return call<T>(method, path, body, true, timeoutMs);
    }
    throw new ClickUpRateLimited('ClickUp rate limit reached; the rest goes on the next run');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const j = (json ?? {}) as { err?: string; ECODE?: string };
    throw new ClickUpError(`ClickUp ${res.status}: ${j.err ?? (text.slice(0, 200) || res.statusText)}`, res.status, j.ECODE ?? null);
  }
  return json as T;
}

// ── Reading the List ─────────────────────────────────────────────────────────

export interface CuStatus {
  status: string;
  type: string;
  color?: string;
}
export interface CuList {
  id: string;
  name: string;
  statuses?: CuStatus[];
  space?: { id: string };
}
export interface CuFieldRaw {
  id: string;
  name: string;
  type: string;
  type_config?: { options?: { id: string; name?: string; label?: string; orderindex?: number }[] };
}
export interface CuMember {
  id: number;
  username: string | null;
  email: string | null;
}

export const getList = (listId: string) => call<CuList>('GET', `/list/${encodeURIComponent(listId)}`);

/** Every status each task has been in, and when it last entered it (up to 100 tasks). */
export async function getStatusHistories(taskIds: string[]): Promise<Map<string, Record<string, string>>> {
  type Held = { status?: string; total_time?: { since?: string | number } };
  const got = await call<Record<string, { status_history?: Held[] }>>('GET', `/task/bulk_time_in_status/task_ids?${taskIds.map((id) => `task_ids=${encodeURIComponent(id)}`).join('&')}`);
  return new Map(
    Object.entries(got ?? {}).map(([id, t]) => [
      id,
      Object.fromEntries((t.status_history ?? []).filter((s) => s.status && Number(s.total_time?.since) > 0).map((s) => [s.status!.toLowerCase(), new Date(Number(s.total_time!.since)).toISOString()])),
    ]),
  );
}

export async function getListFields(listId: string): Promise<CuFieldRaw[]> {
  const r = await call<{ fields: CuFieldRaw[] }>('GET', `/list/${encodeURIComponent(listId)}/field`);
  return r.fields ?? [];
}

/** The workspace (ClickUp calls it a team) and its members. */
export async function getMembers(): Promise<{ teamId: string | null; members: CuMember[] }> {
  const r = await call<{ teams: { id: string; members?: { user: { id: number; username?: string | null; email?: string | null } }[] }[] }>('GET', '/team');
  const byId = new Map<number, CuMember>();
  for (const t of r.teams ?? []) {
    for (const m of t.members ?? []) {
      byId.set(m.user.id, { id: m.user.id, username: m.user.username ?? null, email: m.user.email ?? null });
    }
  }
  return { teamId: r.teams?.[0]?.id ? String(r.teams[0].id) : null, members: [...byId.values()] };
}

export interface CuTaskSummary {
  id: string;
  /** ClickUp's own "WO-41017" id; our WO # for work orders imported from ClickUp. */
  custom_id?: string | null;
  name: string;
  url?: string;
  date_created: string;
  custom_fields?: { id: string; name: string; value?: unknown }[];
}

/** A page of the space's tasks is the last one only when ClickUp says so or
    it is empty. ClickUp answers pages SHORT of 100 in the middle of a listing
    (tasks the token may not see are dropped after the page is cut): reading
    "fewer than 100" as the end stopped OBI's copy of the space at page 53 on
    launch day, 25,000 older tasks unread — which is how the duplicate check
    missed tasks that were there (2026-12-01). */
export function listIsLast(count: number, lastPage: boolean | undefined): boolean {
  return count === 0 || lastPage === true;
}

/** ClickUp's code for a Task Custom ID nobody has. */
export const CUSTOM_ID_UNKNOWN = 'OAUTH_027';

/** A deep page of the space takes ClickUp up to half a minute. */
const LIST_TIMEOUT_MS = 90_000;

/** The task whose Task Custom ID is `customId` ("WO-41017"), asked of ClickUp
    itself; null when there is none. For a work order imported from ClickUp
    this is its own task, whatever OBI's copy of the space holds. */
export async function getTaskByCustomId(teamId: string, customId: string): Promise<CuTaskSummary | null> {
  try {
    return await call<CuTaskSummary>('GET', `/task/${encodeURIComponent(customId)}?custom_task_ids=true&team_id=${encodeURIComponent(teamId)}&include_subtasks=false`);
  } catch (e) {
    // 404 = deleted; 401 "Team not authorized" (OAUTH_027) is how ClickUp answers a
    // custom id it does not know — not a refused token.
    if (e instanceof ClickUpError && (e.status === 404 || (e.status === 401 && e.code === CUSTOM_ID_UNKNOWN))) return null;
    throw e;
  }
}

/** Every task in the space created after `createdGtMs` (closed ones too),
    100 a page. Bounded: at most `maxPages` calls. */
export async function getTasksCreatedSince(teamId: string, spaceId: string | null, createdGtMs: number, maxPages = 40): Promise<CuTaskSummary[]> {
  const out: CuTaskSummary[] = [];
  for (let page = 0; page < maxPages; page++) {
    const q = new URLSearchParams({
      date_created_gt: String(createdGtMs),
      include_closed: 'true',
      subtasks: 'true',
      order_by: 'created',
      page: String(page),
    });
    if (spaceId) q.append('space_ids[]', spaceId);
    const r = await call<{ tasks?: CuTaskSummary[]; last_page?: boolean }>('GET', `/team/${encodeURIComponent(teamId)}/task?${q}`, undefined, false, LIST_TIMEOUT_MS);
    const tasks = r.tasks ?? [];
    out.push(...tasks);
    if (tasks.length === 0 || r.last_page) break; // a short page is not the last one (LIST_LAST)
  }
  return out;
}

/** 0165 · one page (100) of the space's tasks created after `createdGtMs`,
    closed ones too. The caller pages across runs with a fixed cursor, so the
    order ClickUp answers in does not matter. */
export async function getTasksCreatedPage(teamId: string, spaceId: string | null, createdGtMs: number, page: number): Promise<{ tasks: CuTaskSummary[]; last: boolean }> {
  const q = new URLSearchParams({
    date_created_gt: String(createdGtMs),
    include_closed: 'true',
    subtasks: 'true',
    order_by: 'created',
    page: String(page),
  });
  if (spaceId) q.append('space_ids[]', spaceId);
  const r = await call<{ tasks?: CuTaskSummary[]; last_page?: boolean }>('GET', `/team/${encodeURIComponent(teamId)}/task?${q}`, undefined, false, LIST_TIMEOUT_MS);
  const tasks = r.tasks ?? [];
  return { tasks, last: listIsLast(tasks.length, r.last_page) };
}

// ── 0164 · reading tasks back (the sync monitor) ─────────────────────────────

/** One task, with its custom fields (and each field's options). */
export const getTask = <T>(taskId: string) => call<T>('GET', `/task/${encodeURIComponent(taskId)}?include_subtasks=false`);

/** One page (100) of the space's tasks updated after `updatedGtMs`, oldest
    change first, so a cursor can advance page by page. */
export async function getTasksUpdatedPage<T extends { date_updated?: string | number }>(
  teamId: string,
  spaceId: string | null,
  updatedGtMs: number,
  page: number,
): Promise<{ tasks: T[]; last: boolean }> {
  const q = new URLSearchParams({
    date_updated_gt: String(updatedGtMs),
    include_closed: 'true',
    subtasks: 'true',
    order_by: 'updated',
    reverse: 'true',
    page: String(page),
  });
  if (spaceId) q.append('space_ids[]', spaceId);
  const r = await call<{ tasks?: T[]; last_page?: boolean }>('GET', `/team/${encodeURIComponent(teamId)}/task?${q}`, undefined, false, LIST_TIMEOUT_MS);
  const tasks = r.tasks ?? [];
  return { tasks, last: listIsLast(tasks.length, r.last_page) };
}

// ── Writing tasks ────────────────────────────────────────────────────────────

export interface CuTaskBody {
  name?: string;
  description?: string;
  status?: string;
  priority?: number | null;
  due_date?: number | null;
  due_date_time?: boolean;
  start_date?: number | null;
  start_date_time?: boolean;
  assignees?: number[] | { add: number[]; rem: number[] };
  custom_fields?: { id: string; value: unknown; value_options?: { time: boolean } }[];
  /** 0236 · on a create only: ClickUp takes tags on a task through their own calls after that. */
  tags?: string[];
}

export const createTask = (listId: string, body: CuTaskBody) =>
  call<{ id: string; url?: string; custom_id?: string | null }>('POST', `/list/${encodeURIComponent(listId)}/task`, body);

export const updateTask = (taskId: string, body: CuTaskBody) =>
  call<{ id: string }>('PUT', `/task/${encodeURIComponent(taskId)}`, body);

export const setField = (taskId: string, fieldId: string, value: unknown, valueOptions?: { time: boolean }) =>
  call<unknown>('POST', `/task/${encodeURIComponent(taskId)}/field/${encodeURIComponent(fieldId)}`, {
    value,
    ...(valueOptions ? { value_options: valueOptions } : {}),
  });

export const clearField = (taskId: string, fieldId: string) =>
  call<unknown>('DELETE', `/task/${encodeURIComponent(taskId)}/field/${encodeURIComponent(fieldId)}`);

// 0236 · a task's tags (the Parts tab's Tags). The tag must exist in the space.
export const addTaskTag = (taskId: string, tag: string) =>
  call<unknown>('POST', `/task/${encodeURIComponent(taskId)}/tag/${encodeURIComponent(tag)}`);

export const removeTaskTag = (taskId: string, tag: string) =>
  call<unknown>('DELETE', `/task/${encodeURIComponent(taskId)}/tag/${encodeURIComponent(tag)}`);

/** The List id from what an administrator pastes: the id itself, or a ClickUp
    URL (`…/v/li/901234567`, `…/v/l/6-901234567-1`, `…/li/901234567`). */
export function parseListId(raw: string): string | null {
  const s = raw.trim();
  if (/^\d{4,}$/.test(s)) return s;
  const li = /\/li\/(\d+)/.exec(s);
  if (li) return li[1];
  const l = /\/l\/(?:[a-z0-9]+-)?(\d+)(?:-\d+)?/i.exec(s);
  if (l) return l[1];
  return null;
}

// ── Comments and attachments (0166, Elise 2026-11-30) ───────────────────────
// A parts request is announced on the task: its screenshot goes up as a task
// attachment, then a comment with the request's lines (and the file's link).

export interface CuAttachment {
  id: string;
  url: string;
  title?: string;
}

/** POST /task/{id}/attachment — multipart, field "attachment". */
export async function uploadTaskAttachment(taskId: string, fileName: string, bytes: Buffer, contentType: string): Promise<CuAttachment> {
  const token = clickUpToken();
  if (!token) throw new ClickUpError('CLICKUP_API_TOKEN is not set on the server', 0, 'NO_TOKEN');
  callCounter.n++;
  const form = new FormData();
  form.append('attachment', new Blob([new Uint8Array(bytes)], { type: contentType }), fileName);
  const res = await fetch(`${BASE}/task/${encodeURIComponent(taskId)}/attachment`, {
    method: 'POST',
    headers: { Authorization: token },
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  if (res.status === 429) throw new ClickUpRateLimited('ClickUp rate limit reached; the rest goes on the next run');
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const j = (json ?? {}) as { err?: string; ECODE?: string };
    throw new ClickUpError(`ClickUp ${res.status}: ${j.err ?? (text.slice(0, 200) || res.statusText)}`, res.status, j.ECODE ?? null);
  }
  return json as CuAttachment;
}

/** POST /task/{id}/comment — plain text; ClickUp answers the comment's id. */
export const postTaskComment = (taskId: string, text: string) =>
  call<{ id: string | number }>('POST', `/task/${encodeURIComponent(taskId)}/comment`, { comment_text: text, notify_all: false });

// ── 0169 · ClickUp → OBI: comments read back, and the webhook ───────────────

export interface CuComment {
  id: string;
  comment_text?: string | null;
  user?: { id?: number | string | null; username?: string | null } | null;
  date?: string | number | null;
}

/** GET /task/{id}/comment — the task's newest comments (ClickUp's page: 25). */
export async function getTaskComments(taskId: string): Promise<CuComment[]> {
  const r = await call<{ comments?: CuComment[] }>('GET', `/task/${encodeURIComponent(taskId)}/comment`);
  return r.comments ?? [];
}

export interface CuWebhook {
  id: string;
  endpoint: string;
  events?: string[];
  space_id?: string | number | null;
  secret?: string;
}

/** GET /team/{team_id}/webhook — the webhooks this token's user made. */
export async function listWebhooks(teamId: string): Promise<CuWebhook[]> {
  const r = await call<{ webhooks?: CuWebhook[] }>('GET', `/team/${encodeURIComponent(teamId)}/webhook`);
  return r.webhooks ?? [];
}

/** POST /team/{team_id}/webhook — answers the webhook with its signing secret. */
export async function createWebhook(
  teamId: string,
  body: { endpoint: string; events: string[]; space_id?: number },
): Promise<{ id: string; webhook: CuWebhook }> {
  return call<{ id: string; webhook: CuWebhook }>('POST', `/team/${encodeURIComponent(teamId)}/webhook`, body);
}

/** DELETE /webhook/{webhook_id} — removes OBI's own webhook (0174); never a task. */
export async function deleteWebhook(webhookId: string): Promise<void> {
  await call<unknown>('DELETE', `/webhook/${encodeURIComponent(webhookId)}`);
}
