// 0211 · Changes people make in ClickUp (Elise, 2026-12-04), read off the
// history items of a ClickUp delivery. Pure; tests/clickup-changes.test.ts.

import { OBI_TIME_ZONE } from './easternTime';

/** Left out: Ion (OBI's own writes and Yoda's), Jordan Brown (integrations) and
    IT Admin (the account automations write the IVR links with). */
export const CLICKUP_CHANGE_EXCLUDED_USER_IDS: string[] = ['81917863', '82194556', '88042564'];

export const CLICKUP_CHANGE_KINDS = ['flag', 'status', 'comment', 'assignee', 'field', 'other'] as const;
export type ClickUpChangeKind = (typeof CLICKUP_CHANGE_KINDS)[number];

export const CLICKUP_CHANGE_KIND_LABEL: Record<ClickUpChangeKind, string> = {
  flag: 'Flags',
  status: 'Statuses',
  comment: 'Comments',
  assignee: 'Assignees',
  field: 'Fields',
  other: 'Other',
};

export interface ClickUpChangeItem {
  id?: string | number;
  date?: string | number;
  field?: string;
  before?: unknown;
  after?: unknown;
  source?: string | null;
  data?: Record<string, unknown> | null;
  user?: { id?: string | number; username?: string | null; email?: string | null } | null;
  comment?: { text_content?: string; comment_text?: string } | null;
  custom_field?: { id?: string; name?: string; type?: string; type_config?: { options?: unknown } | null } | null;
}

export interface ClickUpChange {
  id: string;
  changed_at: string;
  kind: ClickUpChangeKind;
  field: string;
  from: string | null;
  to: string | null;
  user_id: string;
  user_name: string;
  user_email: string | null;
  origin: Record<string, unknown>;
}

const MAX_TEXT = 300;

/** The team's names for ClickUp's flags. */
const FLAG: Record<string, string> = { urgent: 'Red', high: 'Yellow', normal: 'Blue', low: 'Grey' };

const FIELD_LABEL: Record<string, string> = {
  priority: 'Flag',
  status: 'Status',
  comment: 'Comment',
  assignee_add: 'Assignee added',
  assignee_rem: 'Assignee removed',
  due_date: 'Due date',
  start_date: 'Start date',
  name: 'Name',
  content: 'Description',
  section_moved: 'List',
  attachments: 'File',
  attachment: 'File',
  tag: 'Tag added',
  tag_removed: 'Tag removed',
};

/** Follow-on effects of another change, not something a person changed. */
const NOT_A_CHANGE = new Set(['follower_add', 'follower_rem', 'task_creation_notification']);

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const day = (v: unknown): string | null => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return null;
  return new Date(n).toLocaleDateString('en-US', { timeZone: OBI_TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric' });
};

function text(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(', ') || null;
  const o = obj(v);
  if (o) return text(o.status ?? o.username ?? o.name ?? o.label ?? o.title ?? o.formatted_address ?? o.priority ?? null);
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_TEXT) : null;
}

type Option = { id?: string; name?: string; label?: string };

function customValue(v: unknown, type: string, options: Option[]): string | null {
  if (type === 'checkbox') return v === true || v === 'true' ? 'Ticked' : 'Not ticked';
  if (type === 'date') return day(v);
  if (type === 'drop_down' || type === 'labels') {
    const name = (x: unknown) => {
      const o = options.find((p) => p.id === String(x));
      return o?.name ?? o?.label ?? text(x);
    };
    return Array.isArray(v) ? v.map(name).filter(Boolean).join(', ') || null : v === null || v === undefined || v === '' ? null : name(v);
  }
  return text(v);
}

/** Made by a person in ClickUp: not Ion or Jordan Brown, not an integration
    (source 'api') and not a ClickUp automation (its bot, or one's trigger). */
export function isPersonsClickUpChange(h: ClickUpChangeItem): boolean {
  const id = String(h.user?.id ?? '');
  if (!/^[1-9]\d*$/.test(id) || CLICKUP_CHANGE_EXCLUDED_USER_IDS.includes(id)) return false;
  return !isAutomatedClickUpChange(h);
}

/** Made by an integration or by a ClickUp automation, whoever's name is on it. */
export function isAutomatedClickUpChange(h: Pick<ClickUpChangeItem, 'source' | 'data' | 'user'>): boolean {
  if (h.source === 'api' || !/^[1-9]\d*$/.test(String(h.user?.id ?? ''))) return true;
  const d = h.data ?? {};
  // remapped_status: ClickUp's own status change when a task moves to another List.
  return !!(d.remapped_status || d.via === 'automation' || d.automation_id || d.trigger_id || d.automation_trigger_id);
}

/** The changes a delivery carries that a person made, ready to file. */
export function clickUpChanges(items: ClickUpChangeItem[] | undefined, defs: { id: string; options?: Option[] }[] = []): ClickUpChange[] {
  const out: ClickUpChange[] = [];
  for (const h of items ?? []) {
    const f = h.field ?? '';
    if (!h.id || !f || NOT_A_CHANGE.has(f) || !isPersonsClickUpChange(h)) continue;
    let kind: ClickUpChangeKind = 'other';
    let field = FIELD_LABEL[f] ?? f.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    let from = text(h.before);
    let to = text(h.after);
    if (f === 'priority') {
      kind = 'flag';
      const flag = (v: unknown) => {
        const p = text(v)?.toLowerCase();
        return p && p !== 'none' ? (FLAG[p] ?? p) : 'No flag';
      };
      from = flag(h.before);
      to = flag(h.after);
    } else if (f === 'status') kind = 'status';
    else if (f === 'comment') {
      kind = 'comment';
      from = null;
      to = text(h.comment?.text_content ?? h.comment?.comment_text);
    } else if (f === 'assignee_add' || f === 'assignee_rem') kind = 'assignee';
    else if (f === 'due_date' || f === 'start_date') {
      from = day(h.before);
      to = day(h.after);
    } else if (f === 'content') {
      from = to = null; // the whole description, as ClickUp's editor stores it
    } else if (f === 'custom_field') {
      kind = 'field';
      const c = h.custom_field ?? {};
      field = c.name?.trim() || 'Custom field';
      const own = c.type_config?.options;
      const options = (Array.isArray(own) ? (own as Option[]) : undefined) ?? defs.find((d) => d.id === c.id)?.options ?? [];
      from = customValue(h.before, c.type ?? '', options);
      to = customValue(h.after, c.type ?? '', options);
    }
    const at = new Date(Number(h.date) || Date.now());
    out.push({
      id: String(h.id),
      changed_at: at.toISOString(),
      kind,
      field,
      from,
      to,
      user_id: String(h.user!.id),
      user_name: h.user!.username?.trim() || h.user!.email || `ClickUp user ${h.user!.id}`,
      user_email: h.user!.email ?? null,
      origin: { source: h.source ?? null, data: h.data ?? null },
    });
  }
  return out;
}

// ── The page (Admin › Integrations › Changes made in ClickUp) ────────────────

export interface ClickUpChangeRow {
  id: string;
  changed_at: string;
  kind: ClickUpChangeKind;
  field: string;
  from: string | null;
  to: string | null;
  user_id: string;
  user_name: string;
  /** The work order as ClickUp numbers it, else the ClickUp task id. */
  task_label: string;
  task_url: string;
  /** Our work order for it, when OBI has one. */
  wo_number: string | null;
}

export type ClickUpPersonUse = 'no_account' | 'clickup_only' | 'both';

export const CLICKUP_PERSON_USE_LABEL: Record<ClickUpPersonUse, string> = {
  no_account: 'No OBI account',
  clickup_only: 'Changed nothing in OBI',
  both: 'Uses both',
};

export interface ClickUpChangePerson {
  user_id: string;
  user_name: string;
  changes: number;
  flags: number;
  statuses: number;
  last_at: string;
  /** Work orders they changed in OBI over the same days. */
  obi_work_orders: number;
  use: ClickUpPersonUse;
}

export interface ClickUpChangesResponse {
  /** ClickUp reaches OBI: the webhook is registered and the switch is on. */
  receiving: boolean;
  from: string;
  to: string;
  /** The oldest change on file, null when there is none yet. */
  since: string | null;
  people: ClickUpChangePerson[];
  rows: ClickUpChangeRow[];
  total: number;
}
