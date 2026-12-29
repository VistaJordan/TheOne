// Approving on their own work orders only (Elise, 2026-12-29).
//
// Admin › Roles (and Adjust) has, under every kind of approval, a tick "Only on
// work orders they are assigned to" (shared `approvesWhenAssigned`). It is the
// answer to "the support trainee has to request, and the assignee should be
// able to say yes": the assignee gets no approve right anywhere else.
//
// Mechanism: the decision routes hand the services the actor returned by
// `approverOnJob`. When the tick is on and the person is assigned to THAT work
// order, it is the same person with that one approve grant added, for this call
// only — so every rule already written on the approve grant (amount tiers, the
// roles for Zelle / Cash App, over the NTE, over the quote, the gates) still
// applies, and nothing had to learn a second kind of approver.
//
// Assigned = any people field but Support Trainee (APPROVER_SEAT_KEYS). A
// request of their own (`makerId`) never counts.

import {
  APPROVER_SEAT_KEYS,
  ASSIGNED_APPROVAL_GRANTS,
  ASSIGNED_APPROVAL_SECTIONS,
  approvesWhenAssigned,
  permAllows,
  type AssignedApprovalSection,
  type PermissionSet,
} from '@theone/shared';
import { query } from '../db.js';
import type { ActingPrincipal } from './activity.js';
import { Params } from './woFields.js';
import { assignedToSql } from './woScope.js';

/** The kinds this person decides on their own work orders and nowhere else. */
export function assignedSections(actor: ActingPrincipal): AssignedApprovalSection[] {
  if (actor.isSuperAdmin) return [];
  return ASSIGNED_APPROVAL_SECTIONS.filter(
    (s) => approvesWhenAssigned(actor.perms, s) && !permAllows(actor.perms, ASSIGNED_APPROVAL_GRANTS[s], 'approve'),
  );
}

/** "This person is assigned to the work order", over the task `alias`. */
export function approverSeatSql(actor: ActingPrincipal, p: Params, alias = 't'): string {
  return assignedToSql(p.add(actor.name), alias, APPROVER_SEAT_KEYS);
}

/** The work orders among `taskIds` this person is assigned to. */
export async function assignedJobs(actor: ActingPrincipal, taskIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(taskIds.filter(Boolean))];
  if (ids.length === 0) return new Set();
  const p = new Params();
  const seat = approverSeatSql(actor, p);
  const res = await query<{ id: string }>(`SELECT t.id::text AS id FROM task t WHERE t.id = ANY(${p.add(ids)}::uuid[]) AND ${seat}`, p.values);
  return new Set(res.rows.map((r) => r.id));
}

/** The kinds this person decides on this one work order by being assigned. */
export async function assignedSectionsOn(actor: ActingPrincipal, taskId: string): Promise<AssignedApprovalSection[]> {
  const sections = assignedSections(actor);
  return sections.length > 0 && (await assignedJobs(actor, [taskId])).has(taskId) ? sections : [];
}

/** The actor to decide this kind with on this work order: themselves, or
    themselves with the approve grant when they are assigned to it. */
export async function approverOnJob(
  actor: ActingPrincipal,
  taskId: string | null | undefined,
  section: AssignedApprovalSection,
  makerId: string | null = null,
): Promise<ActingPrincipal> {
  if (!taskId || makerId === actor.id || !assignedSections(actor).includes(section)) return actor;
  if (!(await assignedJobs(actor, [taskId])).has(taskId)) return actor;
  const key = ASSIGNED_APPROVAL_GRANTS[section];
  return {
    ...actor,
    perms: { role: actor.perms.role, overrides: { ...actor.perms.overrides, [key]: { ...actor.perms.overrides[key], approve: true } } },
  };
}

/** Marks the rows this person decides by being assigned (`can_decide`). */
export async function markAssigned<T extends { can_decide?: boolean }>(
  actor: ActingPrincipal,
  section: AssignedApprovalSection,
  items: T[],
  of: (item: T) => { taskId: string | null | undefined; makerId?: string | null },
): Promise<T[]> {
  if (!assignedSections(actor).includes(section)) return items;
  const jobs = await assignedJobs(actor, items.map((i) => of(i).taskId ?? ''));
  for (const i of items) {
    const { taskId, makerId } = of(i);
    if (taskId && jobs.has(taskId) && makerId !== actor.id) i.can_decide = true;
  }
  return items;
}

/** The active people who decide this kind on this work order by being assigned
    to it — told about a request, and reminded of it, like the managers. */
export async function assignedApproversOf(taskId: string, section: AssignedApprovalSection): Promise<{ id: string; name: string; role: string | null }[]> {
  const res = await query<{ id: string; name: string; role: string | null; perms: PermissionSet['role'] | null; overrides: PermissionSet['overrides'] | null }>(
    `SELECT p.id::text AS id, p.display_name AS name, p.role, r.permissions AS perms, p.permission_overrides AS overrides
       FROM task t
       JOIN principal p ON p.kind = 'human' AND p.status <> 'disabled' AND NOT p.is_super_admin
        AND ${assignedToSql('p.display_name', 't', APPROVER_SEAT_KEYS)}
       LEFT JOIN role r ON r.code = p.role
      WHERE t.id = $1`,
    [taskId],
  );
  return res.rows
    .filter((r) => approvesWhenAssigned({ role: r.perms ?? {}, overrides: r.overrides ?? {} }, section))
    .map(({ id, name, role }) => ({ id, name, role }));
}
