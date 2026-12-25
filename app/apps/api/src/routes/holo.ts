// Routes: Komobi and the Innovation inbox (migration 0261, services/holo.ts).
//
//   GET    /holo                        → HoloState   is it on for me, is the inbox mine
//   GET    /holo/mine                   → { items }   my own requests
//   GET    /holo/mine/:id               → HoloMineDetail
//   POST   /holo/mine                   HoloSendInput → HoloSendResult
//   POST   /holo/mine/:id/solved        This solved it (0262: Komobi's answer)
//   POST   /holo/mine/:id/chat          → AssistantConversation   Ask a follow-up
//   POST   /holo/mine/:id/contact       { note? }     Contact the Innovation Team
//   POST   /holo/mine/:id/still         { note? }     Still happening
//   GET    /holo/tickets/:id/picture    the screen picture (the sender, the inbox)
//   GET    /holo/inbox                  → HoloInbox   Innovation Team, super admins (read)
//   GET    /holo/inbox/export.csv
//   GET    /holo/inbox/:id              → HoloTicketDetail
//   POST   /holo/inbox/:id/reply        { body, new_date? }   Innovation Team
//   PATCH  /holo/inbox/:id              HoloTicketPatch       Innovation Team
//   POST   /holo/inbox/:id/merge        { into }              Innovation Team
//   GET    /holo/settings | PUT | POST /test                  Innovation Team
//   GET    /holo/shown-to               → HoloShownTo         super admins
//   PUT    /holo/shown-to               { everyone, trial }   super admins
//   GET    /admin/innovation-team | PUT /:id { on }           super admins
//
// A request belongs to the person SIGNED IN, also while they view as someone
// (it records whom); the inbox is the viewed person's, like every other page.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HOLO_NOTIFY_EVENTS, HOLO_TEXT_MAX, isRealCalendarDate } from '@theone/shared';
import type { HoloChoices } from '@theone/shared';
import { forbidden, parse } from '../errors.js';
import { unauthorized, type AuthContext } from '../services/auth.js';
import {
  confirmHolo,
  contactTeam,
  exportHolo,
  followUpHolo,
  holoPicture,
  holoShownTo,
  holoSettings,
  holoState,
  holoTicket,
  innovationTeamIds,
  listHoloInbox,
  mergeHolo,
  myRequest,
  myRequests,
  patchHolo,
  replyHolo,
  saveHoloSettings,
  sendHolo,
  setHoloShownTo,
  setInnovationTeam,
  stillHappening,
  testHoloTeams,
} from '../services/holo.js';

const idSchema = z.object({ id: z.string().uuid() });
const noteSchema = z.object({ note: z.string().max(2000).nullable().optional() });
const choicesSchema = z
  .object(Object.fromEntries(HOLO_NOTIFY_EVENTS.map((e) => [e.key, z.boolean().optional()])))
  .strict() as unknown as z.ZodType<HoloChoices>;
const sendSchema = z.object({
  kind: z.enum(['bug', 'feature', 'talk', 'note']),
  answers: z.record(z.string().max(HOLO_TEXT_MAX + 200)),
  page: z.string().max(2000).nullable().optional(),
  last_message: z.string().max(4000).nullable().optional(),
  browser: z.string().max(400).nullable().optional(),
  picture: z.string().max(4_300_000).regex(/^[A-Za-z0-9+/=]*$/).nullable().optional(),
});
const patchSchema = z.object({
  status: z.enum(['new', 'in_progress', 'fixed', 'not_a_bug', 'planned', 'done', 'declined', 'closed', 'read']).optional(),
  note: z.string().max(2000).nullable().optional(),
  kind: z.enum(['bug', 'feature', 'talk', 'unsure', 'note']).optional(),
  owner_id: z.string().uuid().nullable().optional(),
  followed_up: z.literal(true).optional(),
});

function auth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
const id = (req: FastifyRequest): string => parse(idSchema, req.params).id;

export default async function holoRoutes(app: FastifyInstance): Promise<void> {
  app.get('/holo', async (req) => holoState(auth(req).user, auth(req).actingAs));

  app.get('/holo/mine', async (req) => ({ items: await myRequests(auth(req).user.id) }));
  app.get('/holo/mine/:id', async (req) => myRequest(auth(req).user.id, id(req)));
  app.post('/holo/mine', { bodyLimit: Math.floor(4.4 * 1024 * 1024) }, async (req, reply) => {
    const a = auth(req);
    const r = await sendHolo(app, { user: a.user, actingAs: a.actingAs, cookie: req.headers.cookie ?? '' }, parse(sendSchema, req.body));
    return reply.status(201).send(r);
  });
  app.post('/holo/mine/:id/solved', async (req) => confirmHolo(auth(req).user, id(req)));
  app.post('/holo/mine/:id/chat', async (req) => {
    const a = auth(req);
    return followUpHolo({ user: a.user, actingAs: a.actingAs, cookie: req.headers.cookie ?? '' }, id(req));
  });
  app.post('/holo/mine/:id/contact', async (req) => contactTeam(auth(req).user, id(req), parse(noteSchema, req.body ?? {}).note ?? null));
  app.post('/holo/mine/:id/still', async (req) => stillHappening(auth(req).user, id(req), parse(noteSchema, req.body ?? {}).note ?? null));

  app.get('/holo/tickets/:id/picture', async (req, reply) => {
    const p = await holoPicture(auth(req).user, auth(req).actingAs, id(req));
    return reply
      .header('Content-Type', p.type)
      .header('Cache-Control', 'private, max-age=300')
      .header('X-Content-Type-Options', 'nosniff')
      .send(p.stream);
  });

  app.get('/holo/inbox', async (req) => listHoloInbox(auth(req).actingAs));
  app.get('/holo/inbox/export.csv', async (req, reply) =>
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="innovation-inbox.csv"')
      .send(await exportHolo(auth(req).actingAs)),
  );
  app.get('/holo/inbox/:id', async (req) => holoTicket(auth(req).actingAs, id(req)));
  app.post('/holo/inbox/:id/reply', async (req) => {
    const b = parse(
      z.object({ body: z.string().max(4000), new_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealCalendarDate, 'Not a real date').nullable().optional() }),
      req.body,
    );
    return replyHolo(auth(req).actingAs, id(req), b.body, b.new_date ?? null);
  });
  app.patch('/holo/inbox/:id', async (req) => patchHolo(auth(req).actingAs, id(req), parse(patchSchema, req.body)));
  app.post('/holo/inbox/:id/merge', async (req) =>
    mergeHolo(auth(req).actingAs, id(req), parse(z.object({ into: z.string().uuid() }), req.body).into),
  );

  app.get('/holo/settings', async (req) => holoSettings(auth(req).actingAs));
  app.put('/holo/settings', async (req) =>
    saveHoloSettings(
      auth(req).actingAs,
      parse(z.object({ teams_link: z.string().max(2000).nullable().optional(), teams: choicesSchema.optional(), mine: choicesSchema.optional() }), req.body),
    ),
  );
  app.post('/holo/settings/test', async (req) => testHoloTeams(auth(req).actingAs));
  app.get('/holo/shown-to', async (req) => holoShownTo(auth(req).actingAs));
  app.put('/holo/shown-to', async (req) =>
    setHoloShownTo(auth(req).actingAs, parse(z.object({ everyone: z.boolean(), trial: z.array(z.string().uuid()).max(500) }), req.body)),
  );

  const superAdmin = (req: FastifyRequest): string => {
    const p = auth(req).actingAs;
    if (!p.isSuperAdmin) throw forbidden('Only a super admin can change who is on the Innovation Team');
    return p.id;
  };
  app.get('/admin/innovation-team', async (req) => {
    superAdmin(req);
    return { ids: await innovationTeamIds() };
  });
  app.put('/admin/innovation-team/:id', async (req) => {
    const actor = superAdmin(req);
    return { ids: await setInnovationTeam(id(req), parse(z.object({ on: z.boolean() }), req.body).on, actor) };
  });
}
