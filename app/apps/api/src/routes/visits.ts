// Routes: visits (0021) — check-in / check-out as a log.
//   GET    /work-orders/:id/visits      the log, oldest first (+ the FM's default method)
//   POST   /work-orders/:id/visits      log a visit (type required)
//   PATCH  /visits/:id                  move the status / correct a stamp / edit the tech
//   DELETE /visits/:id                  remove a visit (mirrors resync to the one before)
//   GET    /visits/:id/history          every recorded change of one visit
//   PUT    /visits/:id/scheduled-checkout   schedule / change the check-out (0253)
//   DELETE /visits/:id/scheduled-checkout   cancel it, while its time has not come
//
// Reads need the CICO section's view grant, writes its edit grant (plus
// work_orders edit) — the same gate the old fields sat behind. The checks
// live in the service (requireVisitView / requireVisitEdit) so no route can
// forget one. Every write also needs the work order the visit belongs to,
// resolved BEFORE the service opens its transaction.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse, notFound } from '../errors.js';
import { resolveTaskId, actingPrincipalFromRequest } from '../services/activity.js';
import { requirePerm } from '../services/permissions.js';
import {
  assertVisitNotLocked,
  cancelScheduledCheckOut,
  createVisit,
  setScheduledCheckOut,
  deleteVisit,
  getVisitHistory,
  listVisits,
  requireVisitEdit,
  requireVisitView,
  taskIdOfVisit,
  updateVisit,
} from '../services/visits.js';
import { linkVisitVendor, rememberVisitTechs, visitTechnicianId, visitVendorId } from '../services/vendorMap.js';
import { assertRecordInScope } from '../services/recordScope.js';

const idParamsSchema = z.object({ id: z.string().min(1) });
const uuidParamsSchema = z.object({ id: z.string().uuid() });

const visitBodySchema = z.object({
  visit_type: z.string().trim().min(1).max(80).optional(),
  status: z.enum(['planned', 'checked_in', 'checked_out']).optional(),
  return_trip_needed: z.boolean().optional(),
  tech_name: z.string().max(200).nullable().optional(),
  tech_phone: z.string().max(60).nullable().optional(),
  extra_techs: z
    .array(z.object({ name: z.string().max(200), phone: z.string().max(60).nullable(), vendor_id: z.string().uuid().nullable().optional() }))
    .max(10)
    .optional(),
  method: z.string().max(60).nullable().optional(),
  method_detail: z.string().max(300).nullable().optional(),
  method_portal: z.string().max(80).nullable().optional(),
  checked_in_at: z.string().max(40).nullable().optional(),
  checked_out_at: z.string().max(40).nullable().optional(),
  /** 0157 · how the visit ended; required with a new check-out. */
  checkout_outcome: z.enum(['completed', 'quote', 'return', 'parts']).nullable().optional(),
  checkin_note: z.string().max(2000).nullable().optional(),
  checkout_note: z.string().max(2000).nullable().optional(),
  /** 0057 · the vendor record the technician was picked from; null = typed by
      hand. Not a visit column the service writes — see linkVisitVendor. */
  vendor_id: z.string().uuid().nullable().optional(),
});

/** 0253 · a check-out scheduled ahead: when, how the visit ends, its note. */
const scheduleBodySchema = z.object({
  at: z.string().min(1).max(40),
  outcome: z.enum(['completed', 'quote', 'return', 'parts']),
  note: z.string().max(2000),
});

async function taskIdOf(req: FastifyRequest): Promise<string> {
  const { id } = parse(idParamsSchema, req.params);
  const taskId = await resolveTaskId(id, actingPrincipalFromRequest(req));
  if (!taskId) throw notFound('Work order not found');
  return taskId;
}

export default async function visitRoutes(app: FastifyInstance): Promise<void> {
  app.get('/work-orders/:id/visits', async (req) => {
    requireVisitView(actingPrincipalFromRequest(req));
    return listVisits(await taskIdOf(req));
  });

  app.post('/work-orders/:id/visits', async (req, reply) => {
    const actor = actingPrincipalFromRequest(req);
    const taskId = await taskIdOf(req);
    const { vendor_id, ...body } = parse(visitBodySchema, req.body ?? {});
    const res = await createVisit(taskId, body, actor);
    // 0057 · a picked technician is remembered on the visit and becomes one of
    // this person's own on the map. After the visit is saved, never part of it.
    // One typed by hand is matched by number, or saved (2026-12-25).
    const techId = vendor_id ?? (await visitTechnicianId(res.item.tech_name, res.item.tech_phone, actor));
    if (techId) await linkVisitVendor(res.item.id, techId, actor);
    await rememberVisitTechs(res.item.id, res.item.extra_techs, actor);
    return reply.code(201).send(res);
  });

  app.patch('/visits/:id', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('wo_visit', id, actingPrincipalFromRequest(req)); // #13
    if (!(await taskIdOfVisit(id))) throw notFound('Visit not found');
    const { vendor_id, ...body } = parse(visitBodySchema, req.body ?? {});
    // Only the record behind the same name changed: nothing for the visit
    // service to write, just the link.
    if (Object.keys(body).length === 0 && vendor_id !== undefined) {
      requireVisitEdit(actor);
      await assertVisitNotLocked(id, actor);
      const all = await listVisits((await taskIdOfVisit(id))!);
      const item = all.items.find((v) => v.id === id)!;
      await linkVisitVendor(id, vendor_id ?? (await visitTechnicianId(item.tech_name, item.tech_phone, actor)), actor);
      return { item, items: all.items };
    }
    const res = await updateVisit(id, body, actor);
    // Only when the technician was touched: a check-out or a note on an older
    // visit saves nobody to the list.
    if (vendor_id) await linkVisitVendor(id, vendor_id, actor);
    // A number corrected on its own keeps the record already behind the visit.
    else if (vendor_id === null || (body.tech_phone !== undefined && !(await visitVendorId(id)))) await linkVisitVendor(id, await visitTechnicianId(res.item.tech_name, res.item.tech_phone, actor), actor);
    if (body.extra_techs) await rememberVisitTechs(id, res.item.extra_techs, actor);
    return res;
  });

  app.delete('/visits/:id', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('wo_visit', id, actingPrincipalFromRequest(req)); // #13
    if (!(await taskIdOfVisit(id))) throw notFound('Visit not found');
    return deleteVisit(id, actor);
  });

  app.put('/visits/:id/scheduled-checkout', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('wo_visit', id, actor); // #13
    if (!(await taskIdOfVisit(id))) throw notFound('Visit not found');
    return setScheduledCheckOut(id, parse(scheduleBodySchema, req.body ?? {}), actor);
  });

  app.delete('/visits/:id/scheduled-checkout', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('wo_visit', id, actor); // #13
    if (!(await taskIdOfVisit(id))) throw notFound('Visit not found');
    return cancelScheduledCheckOut(id, actor);
  });

  app.get('/visits/:id/history', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    requireVisitView(actor);
    requirePerm(actor, 'work_orders/history', 'view', 'You cannot view field history');
    const { id } = parse(uuidParamsSchema, req.params);
    await assertRecordInScope('wo_visit', id, actingPrincipalFromRequest(req)); // #13
    if (!(await taskIdOfVisit(id))) throw notFound('Visit not found');
    return { items: await getVisitHistory(id) };
  });
}
