/**
 * The open status change request on a Work Orders list row (Elise,
 * 2026-12-08). The Status column keeps its pill and adds a small chip naming
 * where the request wants to go: "→ Assessment Sched", "→ On Site (Job) ·
 * check-in", "→ Waiting for Quote · on hold". Only OPEN requests ride on the
 * row; a decided one waiting for the requester's acknowledgement stays on the
 * work order's header. Pure: the API fills it, the table draws it.
 */

export type ListStatusRequestKind = 'status' | 'check_in' | 'check_out';

export interface ListStatusRequest {
  approval_task_id: string;
  kind: ListStatusRequestKind;
  from_status_name: string;
  to_status_name: string;
  /** 0123 · a manager said "not yet": still open, drawn grey. */
  on_hold: boolean;
  requested_by: string | null;
  /** UTC ISO. */
  requested_at: string;
}

/** The chip's words, after its arrow. */
export function listStatusRequestText(r: Pick<ListStatusRequest, 'kind' | 'to_status_name' | 'on_hold'>): string {
  const parts = [r.to_status_name];
  if (r.kind === 'check_in') parts.push('check-in');
  if (r.kind === 'check_out') parts.push('check-out');
  if (r.on_hold) parts.push('on hold');
  return parts.join(' · ');
}

/** The chip's hover text: what was asked, by whom, how long ago, and what it waits on. */
export function listStatusRequestTitle(r: ListStatusRequest, now: Date = new Date()): string {
  const what =
    r.kind === 'check_in' ? 'Check-in requested' : r.kind === 'check_out' ? 'Check-out requested' : 'Requested';
  const lines = [`${what}: ${r.from_status_name} → ${r.to_status_name}`];
  const who = r.requested_by ? `by ${r.requested_by}` : '';
  const ago = timeAgo(r.requested_at, now);
  const byLine = [who, ago].filter(Boolean).join(' · ');
  if (byLine) lines.push(byLine);
  lines.push(r.on_hold ? 'On hold by a manager' : 'Waiting for a manager');
  return lines.join('\n');
}

/** The heading count of a group: "3 requests waiting", "1 on hold". */
export function groupRequestCounts(rows: ReadonlyArray<{ status_request?: ListStatusRequest | null }>): {
  waiting: number;
  on_hold: number;
} {
  let waiting = 0;
  let onHold = 0;
  for (const r of rows) {
    if (!r.status_request) continue;
    if (r.status_request.on_hold) onHold += 1;
    else waiting += 1;
  }
  return { waiting, on_hold: onHold };
}

function timeAgo(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.round((now.getTime() - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
