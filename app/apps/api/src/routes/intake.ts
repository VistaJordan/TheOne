// Routes: the Incoming Work Order Intake (section 14, 0040) — the OP
// Admin's staging area.
//   GET    /intake/drafts             the staging list (intake:view)
//   POST   /intake/drafts             start a draft (intake:create)
//   GET    /intake/drafts/:id         one draft (intake:view)
//   PATCH  /intake/drafts/:id         save what was typed (intake:edit)
//   POST   /intake/drafts/:id/submit  every field + assignee → a work order (intake:edit)
//   POST   /intake/drafts/:id/discard mark it discarded, never deleted (intake:edit)
//   POST   /intake/drafts/discard     several at once, {ids} (intake:edit)
//   GET    /intake/drafts/:id/files                   its pictures and files (0232)
//   POST   /intake/drafts/:id/files/upload-start      a path + token for one file
//   POST   /intake/drafts/:id/files                   register the stored file
//   GET    /intake/drafts/:id/files/:fileId           the bytes
//   DELETE /intake/drafts/:id/files/:fileId           take it off the draft
//
// The permission checks live in the service (requireIntake*) so no route
// can forget one.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CREATE_ORIGINS } from '@theone/shared';
import { parse } from '../errors.js';
import { actingPrincipalFromRequest } from '../services/activity.js';
import {
  createIntakeDraft,
  discardIntakeDraft,
  discardIntakeDrafts,
  getIntakeDraft,
  listIntakeDrafts,
  requireIntakeView,
  submitIntakeDraft,
  updateIntakeDraft,
} from '../services/intake.js';
import { addDraftFile, listDraftFiles, readDraftFile, removeDraftFile, startDraftUpload } from '../services/intakeFiles.js';

const uuidParamsSchema = z.object({ id: z.string().uuid() });

const draftBodySchema = z.object({
  wo_number: z.string().max(80).nullable().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  assignee: z.string().max(200).nullable().optional(),
  // 0282 · who filled in each field, for the Logs.
  origins: z.record(z.string().max(120), z.enum(CREATE_ORIGINS)).optional(),
});

const fileParamsSchema = z.object({ id: z.string().uuid(), fileId: z.string().uuid() });
const uploadStartSchema = z.object({
  file_name: z.string().min(1).max(255),
  content_type: z.string().max(200),
  byte_size: z.number().int().positive(),
});
const fileAddSchema = z.object({
  file_name: z.string().min(1).max(255),
  storage_key: z.string().min(1).max(1000),
  ticket: z.string().min(1).max(200),
});

const bulkDiscardSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) });

export default async function intakeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/intake/drafts', async (req) => {
    requireIntakeView(actingPrincipalFromRequest(req));
    return listIntakeDrafts(actingPrincipalFromRequest(req));
  });

  app.post('/intake/drafts', async (req, reply) => {
    const actor = actingPrincipalFromRequest(req);
    const body = parse(draftBodySchema, req.body ?? {});
    const item = await createIntakeDraft(body, actor);
    return reply.code(201).send({ item });
  });

  app.get('/intake/drafts/:id', async (req) => {
    requireIntakeView(actingPrincipalFromRequest(req));
    const { id } = parse(uuidParamsSchema, req.params);
    return { item: await getIntakeDraft(id, actingPrincipalFromRequest(req)) };
  });

  app.patch('/intake/drafts/:id', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    const body = parse(draftBodySchema, req.body ?? {});
    return { item: await updateIntakeDraft(id, body, actor) };
  });

  app.post('/intake/drafts/:id/submit', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    return submitIntakeDraft(id, actor);
  });

  app.post('/intake/drafts/discard', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { ids } = parse(bulkDiscardSchema, req.body ?? {});
    return discardIntakeDrafts(ids, actor);
  });

  // 0232 · pictures and files on a draft; Submit files them as From client.
  app.get('/intake/drafts/:id/files', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    return listDraftFiles(id, actingPrincipalFromRequest(req));
  });

  app.post('/intake/drafts/:id/files/upload-start', async (req) => {
    const { id } = parse(uuidParamsSchema, req.params);
    return startDraftUpload(id, parse(uploadStartSchema, req.body ?? {}), actingPrincipalFromRequest(req));
  });

  app.post('/intake/drafts/:id/files', async (req, reply) => {
    const { id } = parse(uuidParamsSchema, req.params);
    const item = await addDraftFile(id, parse(fileAddSchema, req.body ?? {}), actingPrincipalFromRequest(req));
    return reply.code(201).send({ item });
  });

  app.get('/intake/drafts/:id/files/:fileId', async (req, reply) => {
    const { id, fileId } = parse(fileParamsSchema, req.params);
    const file = await readDraftFile(id, fileId, actingPrincipalFromRequest(req));
    return reply
      .header('Content-Type', file.contentType)
      .header('Content-Disposition', `inline; filename="${file.fileName.replace(/"/g, '')}"`)
      .header('Cache-Control', 'private, max-age=300')
      .send(file.stream);
  });

  app.delete('/intake/drafts/:id/files/:fileId', async (req, reply) => {
    const { id, fileId } = parse(fileParamsSchema, req.params);
    await removeDraftFile(id, fileId, actingPrincipalFromRequest(req));
    return reply.status(204).send();
  });

  app.post('/intake/drafts/:id/discard', async (req) => {
    const actor = actingPrincipalFromRequest(req);
    const { id } = parse(uuidParamsSchema, req.params);
    return { item: await discardIntakeDraft(id, actor) };
  });
}
