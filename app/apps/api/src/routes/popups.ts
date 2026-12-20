// Routes: pop-up notifications (Elise, 2026-12-20; services/popupNotices.ts).
//
//   GET    /popups                → PopupStatus     key, settings, how many browsers
//   PUT    /popups/settings       { settings } → PopupSettings
//   POST   /popups/subscriptions  { endpoint, keys } → { ok }   this browser on
//   POST   /popups/subscriptions/remove { endpoint } → { ok }   this browser off
//   POST   /popups/test           → PopupTestResult
//
// Everything is the REAL signed-in person's (`req.auth.user`), never the
// person viewed as: pop-ups are a property of whoever sits at the browser.
// No permission: everyone may turn their own pop-ups on.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../errors.js';
import { unauthorized } from '../services/auth.js';
import {
  popupStatus,
  removeSubscription,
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
}
