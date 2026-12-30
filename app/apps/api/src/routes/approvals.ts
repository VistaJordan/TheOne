// Routes: approval tasks (0026) — the manager's inbox.
//   GET  /approvals                            (the inbox — approvals:view, trimmed to the
//                                               sections the viewer may see + their own requests,
//                                               and to the work orders they are on unless
//                                               ?after_hours=1 while After hours is on)
//   GET  /approvals/counts                     (the sidebar badge — what waits on the viewer)
//   GET  /work-orders/:id/approval-tasks       (tasks on one WO — approvals:view)
//   POST /approval-tasks/:id/approve           (open → approved — approvals/<section>:approve)
//   POST /approval-tasks/:id/reject            (open → rejected + internal note — same)
//   POST /approval-tasks/:id/claim             (take it into your lane — same)
//   POST /approval-tasks/:id/hold              (0123: a status change request stays open, on hold — same)
//   POST /approval-tasks/:id/visit-note        (a waiting visit request's note — the requester or a decider)
//   POST /approval-tasks/:id/release           (0123: lift the hold — same)
//   POST /approval-tasks/:id/acknowledge       (0025: the requester saw the decision)
//   POST /approval-tasks/:id/withdraw          (0025: the requester takes an open request back)
//
// Tasks are RAISED by the rules engine (an 'approval_task' action) — and,
// since 0025, by a person asking for a status change (POST /work-orders/:id/
// status-request, in workOrders.ts). The acting principal is resolved once,
// up front, and the permission checks for the decisions live in the service
// so no route can forget one.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { APPROVALS_PERM_KEY, mayOpenApprovals } from '@theone/shared';
import { parse, notFound } from '../errors.js';
import { resolveTaskId, actingPrincipalFromRequest } from '../services/activity.js';
import {
  acknowledgeApprovalTask,
  approvalCounts,
  approveApprovalTask,
  claimApprovalTask,
  editVisitRequestNote,
  holdApprovalTask,
  listApprovalTasks,
  listApprovalTasksForWorkOrder,
  rejectApprovalTask,
  releaseApprovalTask,
  withdrawApprovalTask,
} from '../services/approvals.js';
import { requirePerm } from '../services/permissions.js';
import { assertRecordInScope } from '../services/recordScope.js';

const idParamsSchema = z.object({ id: z.string().min(1) });
const uuidParamsSchema = z.object({ id: z.string().uuid() });
const approveSchema = z.object({
  note: z.string().trim().max(2000).nullable().optional(),
  /** 0036, rule 7.1.3: accepting a new work order names who runs it. */
  assignee: z.string().trim().max(200).nullable().optional(),
});
const rejectSchema = z.object({ note: z.string().trim().min(1).max(2000) });
/** 0123: the reason for a hold is optional. */
const visitNoteSchema = z.object({ note: z.string().max(2000) });
const holdSchema = z.object({ note: z.string().trim().max(2000).nullable().optional() });

async function taskIdOf(req: FastifyRequest): Promise<string> {
  const { id } = parse(idParamsSchema, req.params);
  const taskId = await resolveTaskId(id, actingPrincipalFromRequest(req));
  if (!taskId) throw notFound('Work order not found');
  return taskId;
}

export default async function approvalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/approvals', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    if (!mayOpenApprovals(actor.perms, actor.isSuperAdmin)) requirePerm(actor, APPROVALS_PERM_KEY, 'view', 'You cannot view approvals');
    // Elise 2026-11-16 · the work orders the viewer is on, unless they are on
    // call with After hours on (2026-11-17: decided on the server, the actor's
    // `afterHoursWide`, services/afterHours.ts — a query flag is ignored).
    return listApprovalTasks(actor, 500, { allWorkOrders: actor.afterHoursWide === true });
  });

  // No permission gate: a zero is the honest answer for someone who may do
  // nothing here, and the sidebar asks for every signed-in person.
  app.get('/approvals/counts', async (req) => approvalCounts(actingPrincipalFromRequest(req)));

  app.get('/work-orders/:id/approval-tasks', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    if (!mayOpenApprovals(actor.perms, actor.isSuperAdmin)) requirePerm(actor, APPROVALS_PERM_KEY, 'view', 'You cannot view approvals');
    const taskId = await taskIdOf(req);
    return listApprovalTasksForWorkOrder(taskId);
  });

  app.post('/approval-tasks/:id/approve', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const { note, assignee } = parse(approveSchema, req.body ?? {});
    const actor = actingPrincipalFromRequest(req);
    return { item: await approveApprovalTask(id, note?.trim() || null, actor, { assignee: assignee ?? null }) };
  });

  app.post('/approval-tasks/:id/reject', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const { note } = parse(rejectSchema, req.body);
    const actor = actingPrincipalFromRequest(req);
    return { item: await rejectApprovalTask(id, note, actor) };
  });

  app.post('/approval-tasks/:id/claim', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const actor = actingPrincipalFromRequest(req);
    return { item: await claimApprovalTask(id, actor) };
  });

  app.post('/approval-tasks/:id/hold', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const { note } = parse(holdSchema, req.body ?? {});
    const actor = actingPrincipalFromRequest(req);
    return { item: await holdApprovalTask(id, note?.trim() || null, actor) };
  });

  app.post('/approval-tasks/:id/visit-note', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const { note } = parse(visitNoteSchema, req.body);
    return { item: await editVisitRequestNote(id, note, actingPrincipalFromRequest(req)) };
  });

  app.post('/approval-tasks/:id/release', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('approval_task', id, actingPrincipalFromRequest(req)); // #13
    const actor = actingPrincipalFromRequest(req);
    return { item: await releaseApprovalTask(id, actor) };
  });

  app.post('/approval-tasks/:id/acknowledge', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    const actor = actingPrincipalFromRequest(req);
    return { item: await acknowledgeApprovalTask(id, actor) };
  });

  app.post('/approval-tasks/:id/withdraw', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    const actor = actingPrincipalFromRequest(req);
    return { item: await withdrawApprovalTask(id, actor) };
  });
}
