// 0164 · ClickUp sync monitor: what OBI sends and what ClickUp holds, in one
// comparable form. Pure: services/clickupMonitor.ts reads the rows and the
// ClickUp tasks, this decides whether a mapped value is there, and
// tests/clickup-monitor.test.ts pins it.
//
// The expected side is the value the sync would send for the field (the
// `wants()` value in services/clickup.ts: an option id, people's ClickUp ids,
// epoch ms…). The actual side is what ClickUp's GET task answers, which uses
// other shapes for the same thing (a drop-down answers its orderindex, people
// come back as objects, numbers as strings). Both become a string; equal
// strings = the value is in ClickUp. Blank, null and an empty list are the
// same thing on both sides ('null').

import { CLICKUP_CHECK_STATE_LABEL, type ClickUpCheckState, type ClickUpFieldDef, type ClickUpTarget } from '@theone/shared';

/** The slice of a sync `Want` the monitor compares. */
export interface CheckWant {
  key: string;
  target: ClickUpTarget;
  field?: ClickUpFieldDef;
  /** What ClickUp is sent; null = cleared; undefined = cannot be sent. */
  value: unknown;
  time?: boolean;
}

interface CuOption {
  id: string;
  name?: string;
  label?: string;
  orderindex?: number | string;
}

export interface CuReadField {
  id: string;
  name?: string;
  type?: string;
  type_config?: { options?: CuOption[] };
  value?: unknown;
}

interface CuPerson {
  id: number | string;
  username?: string | null;
  email?: string | null;
}

/** A ClickUp task as GET /task/{id} and GET /team/{id}/task answer it. */
export interface CuReadTask {
  id: string;
  name?: string;
  description?: string | null;
  text_content?: string | null;
  status?: { status?: string } | null;
  priority?: { id?: string | number; priority?: string } | null;
  assignees?: CuPerson[];
  tags?: { name?: string }[];
  due_date?: string | number | null;
  start_date?: string | number | null;
  date_updated?: string | number;
  url?: string;
  custom_fields?: CuReadField[];
}

const NULL = 'null';

const finish = (s: string): string => (s === '' ? NULL : s);

/** Text as the comparison sees it: line endings and runs of spaces do not count. */
export function normText(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

const EASTERN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** A ClickUp date: to the minute (UTC) when the time counts, else the Eastern day. */
export function normDate(v: unknown, time: boolean | undefined): string {
  if (v === null || v === undefined || v === '') return NULL;
  const ms = Number(v);
  if (!Number.isFinite(ms)) return NULL;
  const d = new Date(ms);
  return time ? d.toISOString().slice(0, 16) : EASTERN_DAY.format(d);
}

function normNumber(v: unknown): string {
  if (v === null || v === undefined || v === '') return NULL;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.eE-]/g, ''));
  return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : NULL;
}

/** A list of ids, order not counting. */
function normIds(v: unknown): string {
  if (!Array.isArray(v)) return NULL;
  const ids = v
    .map((x) => (x && typeof x === 'object' ? (x as { id?: unknown }).id : x))
    .filter((x) => x !== null && x !== undefined && x !== '')
    .map(String)
    .sort();
  return ids.length ? ids.join(',') : NULL;
}

function normPhone(v: unknown): string {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
}

function tagsNorm(v: unknown): string {
  const list = Array.isArray(v) ? v.map((x) => String(x).toLowerCase()).sort() : [];
  return list.length ? list.join(',') : NULL;
}

const isTrue = (v: unknown) => v === true || String(v).toLowerCase() === 'true';

/** The value the sync would send, in the comparable form. */
export function expectedNorm(w: CheckWant): string {
  const v = w.value;
  switch (w.target) {
    case 'name':
    case 'description':
      return finish(normText(v));
    case 'status':
      return finish(normText(v).toLowerCase());
    case 'priority':
      return v === null || v === undefined ? NULL : String(Number(v));
    case 'assignees':
      return normIds(v);
    case 'due_date':
    case 'start_date':
      return normDate(v, w.time);
    case 'custom':
      return customNorm(w.field?.type ?? '', v, w.time, true);
    case 'tags':
      return tagsNorm(v);
    default:
      return finish(normText(v));
  }
}

function customNorm(type: string, v: unknown, time: boolean | undefined, ours: boolean, options?: CuOption[]): string {
  if (type === 'checkbox') return isTrue(v) ? 'true' : 'false';
  if (v === null || v === undefined) return NULL;
  switch (type) {
    case 'drop_down': {
      if (ours) return finish(String(v));
      // ClickUp answers the option's orderindex (older answers: its id).
      const hit = (options ?? []).find((o) => String(o.id) === String(v)) ?? (options ?? []).find((o) => o.orderindex !== undefined && Number(o.orderindex) === Number(v));
      return hit ? String(hit.id) : finish(String(v));
    }
    case 'labels':
    case 'users':
      return normIds(v);
    case 'number':
    case 'currency':
    case 'emoji':
      return normNumber(v);
    case 'date':
      return normDate(v, time);
    case 'location': {
      const addr = v && typeof v === 'object' ? (v as { formatted_address?: unknown }).formatted_address : v;
      return finish(normText(addr).toLowerCase());
    }
    case 'phone':
      return finish(normPhone(v));
    case 'email':
      return finish(normText(v).toLowerCase());
    default:
      return finish(normText(typeof v === 'object' ? JSON.stringify(v) : v));
  }
}

const personName = (p: CuPerson) => p.username || p.email || String(p.id);

function dateText(v: unknown, time: boolean | undefined): string | null {
  if (v === null || v === undefined || v === '') return null;
  const ms = Number(v);
  if (!Number.isFinite(ms)) return String(v);
  const d = new Date(ms);
  return time
    ? d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : EASTERN_DAY.format(d);
}

/** What ClickUp holds for this want: comparable form, and as ClickUp shows it. */
export function actualOf(w: CheckWant, task: CuReadTask): { norm: string; display: string | null } {
  switch (w.target) {
    case 'name':
      return { norm: finish(normText(task.name)), display: task.name ?? null };
    case 'description': {
      const d = task.description ?? task.text_content ?? null;
      return { norm: finish(normText(d)), display: d };
    }
    case 'status':
      return { norm: finish(normText(task.status?.status).toLowerCase()), display: task.status?.status ?? null };
    case 'priority': {
      const id = task.priority?.id;
      return { norm: id === undefined || id === null ? NULL : String(Number(id)), display: task.priority?.priority ?? null };
    }
    case 'assignees': {
      const people = task.assignees ?? [];
      return { norm: normIds(people), display: people.length ? people.map(personName).join(', ') : null };
    }
    case 'due_date':
    case 'start_date': {
      const v = w.target === 'due_date' ? task.due_date : task.start_date;
      return { norm: normDate(v, w.time), display: dateText(v, w.time) };
    }
    case 'tags': {
      // 0236 · OBI adds and removes only its own tags, so ClickUp may hold
      // others: checked is that every tag OBI holds is on the task.
      const names = (task.tags ?? []).map((t) => String(t.name ?? '').toLowerCase()).filter(Boolean);
      const ours = Array.isArray(w.value) ? w.value.map(String) : [];
      return { norm: tagsNorm(ours.filter((t) => names.includes(t))), display: names.length ? names.join(', ') : null };
    }
    case 'custom': {
      const f = (task.custom_fields ?? []).find((c) => c.id === w.field?.id);
      if (!f) return { norm: 'absent', display: 'Field not on this task’s List' };
      const type = f.type ?? w.field?.type ?? '';
      const options = f.type_config?.options ?? w.field?.options;
      return { norm: customNorm(type, f.value, w.time, false, options), display: customDisplay(type, f.value, w.time, options) };
    }
    default:
      return { norm: NULL, display: null };
  }
}

function customDisplay(type: string, v: unknown, time: boolean | undefined, options?: CuOption[]): string | null {
  if (type === 'checkbox') return isTrue(v) ? 'Ticked' : 'Not ticked';
  if (v === null || v === undefined || v === '') return null;
  const optName = (o: CuOption | undefined) => (o ? (o.name ?? o.label ?? o.id) : null);
  switch (type) {
    case 'drop_down':
      return optName((options ?? []).find((o) => String(o.id) === String(v)) ?? (options ?? []).find((o) => Number(o.orderindex) === Number(v))) ?? String(v);
    case 'labels':
      return Array.isArray(v)
        ? v.map((x) => {
            const id = x && typeof x === 'object' ? String((x as { id?: unknown }).id) : String(x);
            return optName((options ?? []).find((o) => String(o.id) === id)) ?? id;
          }).join(', ')
        : String(v);
    case 'users':
      return Array.isArray(v) ? v.map((p) => (p && typeof p === 'object' ? personName(p as CuPerson) : String(p))).join(', ') : String(v);
    case 'date':
      return dateText(v, time);
    case 'location':
      return v && typeof v === 'object' ? String((v as { formatted_address?: unknown }).formatted_address ?? '') : String(v);
    default:
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

/** OBI's value as written, for the table (people, dates and text as typed). */
export function obiText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() === '' ? null : v.slice(0, 4000);
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 4000);
  return String(v);
}

// ── The state of one row ─────────────────────────────────────────────────────

export type CheckState = ClickUpCheckState;

/** Decide one mapped field. `sentSig === expectedSig` = the sync believes it
    sent this value; `refusal` = ClickUp would not take it, or not all of it
    (people with no ClickUp account), or it cannot be sent — a refusal wins
    over an equal-looking ClickUp value; `actual` null = the task has not been
    read yet. A wrong row reads
    'waiting' until it has been wrong `graceMs` (the sync's own retries). */
export function decideState(a: {
  expected: string;
  actual: string | null;
  refusal: string | null;
  sentCurrent: boolean;
  problemSince: Date | null;
  now: Date;
  graceMs: number;
}): { state: CheckState; problemSince: Date | null } {
  if (!a.refusal && a.actual !== null && a.actual === a.expected) return { state: 'ok', problemSince: null };
  if (a.actual === null && !a.refusal) return { state: 'not_read', problemSince: null };
  const since = a.problemSince ?? a.now;
  if (a.now.getTime() - since.getTime() < a.graceMs) return { state: 'waiting', problemSince: since };
  if (a.refusal) return { state: 'refused', problemSince: since };
  return { state: a.sentCurrent ? 'differs' : 'not_sent', problemSince: since };
}

// ── The Teams message ────────────────────────────────────────────────────────

export interface AlertLine {
  wo_number: string;
  label: string;
  state: CheckState;
  obi_value: string | null;
  clickup_value: string | null;
  detail: string | null;
}

const cut = (s: string | null, n = 80) => (s === null ? '(blank)' : s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function alertLineText(l: AlertLine): string {
  if (l.state === 'no_task') return `${l.wo_number} · not in ClickUp${l.detail ? ` (${l.detail})` : ''}`;
  const base = `${l.wo_number} · ${l.label}: OBI "${cut(l.obi_value)}", ClickUp "${cut(l.clickup_value)}" — ${CLICKUP_CHECK_STATE_LABEL[l.state]}`;
  return l.state === 'refused' && l.detail ? `${base} (${cut(l.detail, 140)})` : base;
}

/** A Teams message (Adaptive Card, which both Workflows webhooks and the
    older connectors take), at most `max` lines then "…and N more". */
export function teamsCard(lines: AlertLine[], pageUrl: string, max = 25, test = false): unknown {
  const wos = new Set(lines.map((l) => l.wo_number)).size;
  const title = test
    ? 'OBI → ClickUp monitor: test message'
    : `OBI → ClickUp: ${lines.length} value${lines.length === 1 ? '' : 's'} on ${wos} work order${wos === 1 ? '' : 's'} did not reach ClickUp`;
  const body: unknown[] = [{ type: 'TextBlock', size: 'Medium', weight: 'Bolder', text: title, wrap: true }];
  if (test) body.push({ type: 'TextBlock', text: 'Alerts from the ClickUp sync monitor will arrive in this channel.', wrap: true });
  for (const l of lines.slice(0, max)) body.push({ type: 'TextBlock', text: `- ${alertLineText(l)}`, wrap: true, spacing: 'Small' });
  if (lines.length > max) body.push({ type: 'TextBlock', text: `…and ${lines.length - max} more.`, wrap: true, isSubtle: true });
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          msteams: { width: 'Full' },
          body,
          actions: [{ type: 'Action.OpenUrl', title: 'Open the monitor', url: pageUrl }],
        },
      },
    ],
  };
}

/** Only a Microsoft webhook host is accepted, so the link cannot point OBI's
    server at anything else. */
export function teamsWebhookProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'Paste the whole link Teams gave you (it starts with https://)';
  }
  if (u.protocol !== 'https:') return 'The Teams link must start with https://';
  const host = u.hostname.toLowerCase();
  const ok = ['.webhook.office.com', '.logic.azure.com', '.powerplatform.com', '.powerautomate.com'].some((s) => host.endsWith(s)) || host === 'webhook.office.com';
  return ok ? null : 'That is not a Teams or Power Automate webhook link';
}

/** The link as the page shows it: host and the last few characters. */
export function maskWebhook(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.hostname}/…${url.slice(-6)}`;
  } catch {
    return '…';
  }
}
