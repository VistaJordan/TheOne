// Routes: pop-up notifications (Elise, 2026-12-20; services/popupNotices.ts).
//
//   GET    /popups                → PopupStatus     key, settings, how many browsers
//   PUT    /popups/settings       { settings } → PopupSettings
//   POST   /popups/subscriptions  { endpoint, keys } → { ok }   this browser on
//   POST   /popups/subscriptions/remove { endpoint } → { ok }   this browser off
//   POST   /popups/test           → PopupTestResult
//   PUT    /popups/sound          { file_name, data (base64) } → PopupStatus   their own sound
//   GET    /popups/sound          → the audio file (its owner only)
//   DELETE /popups/sound          → PopupStatus
//
// Everything is the REAL signed-in person's (`req.auth.user`), never the
// person viewed as: pop-ups are a property of whoever sits at the browser.
// No permission: everyone may turn their own pop-ups on.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { POPUP_SOUND_MAX_BYTES } from '@theone/shared';
import { notFound, parse } from '../errors.js';
import { unauthorized } from '../services/auth.js';
import {
  getCustomSound,
  popupStatus,
  removeCustomSound,
  removeSubscription,
  saveCustomSound,
  savePopupSettings,
  saveSubscription,
  sendTestPopup,
} from '../services/popupNotices.js';

const subscribeSchema = z.object({
  endpoint: z.string().min(10).max(1000),
  keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(10).max(100) }),
});

const unsubscribeSchema = z.object({ endpoint: z.string().min(10).max(1000) });

const settingsSchema = z.object({ settings: z.record(z.unknown()) });

/** 1 MB of audio is about 1.4 MB as base64, plus the JSON around it. */
const SOUND_BODY_LIMIT = Math.ceil(POPUP_SOUND_MAX_BYTES * 1.4) + 16 * 1024;

const soundSchema = z.object({
  file_name: z.string().max(300),
  data: z.string().min(16).max(Math.ceil(POPUP_SOUND_MAX_BYTES * 1.4)),
});

export default async function popupRoutes(app: FastifyInstance): Promise<void> {
  app.get('/popups', async (req) => {
    if (!req.auth) throw unauthorized();
    return popupStatus(req.auth.user.id);
  });

  app.put('/popups/settings', async (req) => {
    if (!req.auth) throw unauthorized();
    const body = parse(settingsSchema, req.body);
    return savePopupSettings(req.auth.user.id, body.settings);
  });

  app.post('/popups/subscriptions', async (req) => {
    if (!req.auth) throw unauthorized();
    const body = parse(subscribeSchema, req.body);
    const ua = req.headers['user-agent'];
    await saveSubscription(req.auth.user.id, { ...body, user_agent: typeof ua === 'string' ? ua : null });
    return { ok: true };
  });

  app.post('/popups/subscriptions/remove', async (req) => {
    if (!req.auth) throw unauthorized();
    const body = parse(unsubscribeSchema, req.body);
    await removeSubscription(req.auth.user.id, body.endpoint);
    return { ok: true };
  });

  app.post('/popups/test', async (req) => {
    if (!req.auth) throw unauthorized();
    return sendTestPopup(req.auth.user.id);
  });

  // Their own sound: one file per person, read back by its owner only.
  app.put('/popups/sound', { bodyLimit: SOUND_BODY_LIMIT }, async (req) => {
    if (!req.auth) throw unauthorized();
    const body = parse(soundSchema, req.body);
    return saveCustomSound(req.auth.user.id, body);
  });

  app.get('/popups/sound', async (req, reply) => {
    if (!req.auth) throw unauthorized();
    const file = await getCustomSound(req.auth.user.id);
    if (!file) throw notFound('You have not added a sound.');
    return reply
      .header('content-type', file.content_type)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(file.bytes);
  });

  app.delete('/popups/sound', async (req) => {
    if (!req.auth) throw unauthorized();
    return removeCustomSound(req.auth.user.id);
  });
}
