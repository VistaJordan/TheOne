// Pop-up notifications (Elise, 2026-12-20). Windows shows a notification at
// the bottom of the screen, like Teams, for the notices a person picked on
// Settings › Pop-up notifications — even with the OBI tab closed (Web Push,
// lib/webPush.ts; the browser side is apps/web/public/sw.js).
//
// The bell is untouched: `notify` writes every notice as before, then calls
// `popupsForNotices` with the rows it wrote. For each recipient who has a
// browser on file, the notice pops up only when
//   - it is a notice their bell shows (`noticesInInbox`, the inbox's own rule:
//     the people on the job, By entity, After hours),
//   - its kind is ticked in their settings, and
//   - they are not paused (Do not disturb) or inside their quiet hours.
// Settings belong to the REAL signed-in person (a pref), like every pref.
// Nothing is logged: a pop-up changes no record (rule 1.2.1's prefs line).
// Never throws; the public demo sends nothing.

import {
  POPUP_SETTINGS_PREF_KEY,
  normalizePopupSettings,
  noticeOpenLink,
  noticeWithClientWo,
  popupVerdict,
  type PopupPayload,
  type PopupSettings,
  type PopupStatus,
  type PopupTestResult,
} from '@theone/shared';
import { config } from '../config.js';
import { query } from '../db.js';
import { badRequest } from '../errors.js';
import { pushEndpointProblem, sendPush, vapidKeys, type PushTarget } from '../lib/webPush.js';
import { actingFromPrincipal } from './activity.js';
import { afterHoursWideFor } from './afterHours.js';
import { loadPrincipalById } from './auth.js';
import { noticesInInbox, onNoticesRaised, type RaisedNotice } from './notices.js';
import { getPref, setPref } from './prefs.js';
import { entityOnlyScope, seesAllNotices } from './woScope.js';

/** A failing browser is dropped after this many failures in a row. */
const MAX_FAILURES = 5;

function pushSubject(): string {
  const origin = config.webOrigin;
  return origin.startsWith('https://') ? origin : 'mailto:contact@seamlessfm.com';
}

export function popupsAvailable(): boolean {
  return !config.demoMode;
}

export async function getPopupSettings(principalId: string): Promise<PopupSettings> {
  return normalizePopupSettings(await getPref(principalId, POPUP_SETTINGS_PREF_KEY));
}

export async function savePopupSettings(principalId: string, raw: unknown): Promise<PopupSettings> {
  const s = normalizePopupSettings(raw);
  await setPref(principalId, POPUP_SETTINGS_PREF_KEY, s);
  return s;
}

export async function popupStatus(principalId: string): Promise<PopupStatus> {
  const available = popupsAvailable();
  const [settings, n] = await Promise.all([
    getPopupSettings(principalId),
    query<{ n: number }>(`SELECT count(*)::int AS n FROM push_subscription WHERE principal_id = $1`, [principalId]),
  ]);
  return {
    available,
    public_key: available ? (await vapidKeys()).publicKey : null,
    settings,
    browsers: n.rows[0]?.n ?? 0,
  };
}

export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  user_agent?: string | null;
}

/** Turns pop-ups on in one browser for this person. A browser is one
    endpoint: whoever turned it on last owns it. */
export async function saveSubscription(principalId: string, sub: SubscriptionInput): Promise<void> {
  if (!popupsAvailable()) throw badRequest('Pop-up notifications are off in the public demo.');
  const problem = pushEndpointProblem(sub.endpoint);
  if (problem) throw badRequest(`That browser address cannot be used for pop-ups (${problem}).`);
  await query(
    `INSERT INTO push_subscription (principal_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE
        SET principal_id = EXCLUDED.principal_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
            user_agent = EXCLUDED.user_agent, failures = 0, last_error = NULL`,
    [principalId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, sub.user_agent?.slice(0, 300) ?? null],
  );
}

/** Turns pop-ups off in one browser (only the person's own row). */
export async function removeSubscription(principalId: string, endpoint: string): Promise<void> {
  await query(`DELETE FROM push_subscription WHERE principal_id = $1 AND endpoint = $2`, [principalId, endpoint]);
}

type SubRow = PushTarget & { id: string; principal_id: string };

async function deliver(sub: SubRow, payload: PopupPayload): Promise<boolean> {
  const out = await sendPush(sub, payload, pushSubject());
  if (out.ok) {
    await query(`UPDATE push_subscription SET last_sent_at = now(), failures = 0, last_error = NULL WHERE id = $1`, [sub.id]);
    return true;
  }
  if (out.gone) {
    await query(`DELETE FROM push_subscription WHERE id = $1`, [sub.id]);
  } else {
    await query(
      `UPDATE push_subscription SET failures = failures + 1, last_error = $2 WHERE id = $1`,
      [sub.id, out.error.slice(0, 300)],
    );
    await query(`DELETE FROM push_subscription WHERE id = $1 AND failures >= $2`, [sub.id, MAX_FAILURES]);
  }
  return false;
}

/** The hook `notify` calls with the rows it wrote. */
export async function popupsForNotices(rows: RaisedNotice[], now = new Date()): Promise<void> {
  if (!popupsAvailable() || rows.length === 0) return;
  const people = [...new Set(rows.map((r) => r.principal_id))];
  const subs = await query<SubRow>(
    `SELECT id::text, principal_id::text, endpoint, p256dh, auth FROM push_subscription WHERE principal_id = ANY($1::uuid[])`,
    [people],
  );
  if (subs.rows.length === 0) return;

  const sends: Promise<boolean>[] = [];
  for (const pid of people) {
    const mine = subs.rows.filter((s) => s.principal_id === pid);
    if (mine.length === 0) continue;
    const settings = await getPopupSettings(pid);
    const wanted = rows.filter((r) => r.principal_id === pid && popupVerdict(settings, r.kind, now) === 'pop');
    if (wanted.length === 0) continue;
    const p = await loadPrincipalById(pid);
    if (!p) continue;
    const actor = actingFromPrincipal(p);
    actor.afterHoursWide = await afterHoursWideFor(actor).catch(() => false);
    const shown = await noticesInInbox(pid, wanted.map((r) => r.id), actor.name, seesAllNotices(actor), entityOnlyScope(actor));
    for (const hit of shown) {
      const r = wanted.find((w) => w.id === hit.id);
      if (!r) continue;
      const payload: PopupPayload = {
        id: r.id,
        kind: r.kind,
        title: noticeWithClientWo(r.title, hit.obi_wo, hit.client_wo),
        body: r.body ? noticeWithClientWo(r.body, hit.obi_wo, hit.client_wo).slice(0, 300) : null,
        url: noticeOpenLink(r.kind, r.link) ?? '/notifications',
        sound: settings.sound,
        tag: `notice-${r.id}`,
      };
      for (const s of mine) sends.push(deliver(s, payload));
    }
  }
  await Promise.allSettled(sends);
}

/** Settings › Send a test: one pop-up to every browser of this person,
    whatever the settings say (except the sound, which is theirs). */
export async function sendTestPopup(principalId: string): Promise<PopupTestResult> {
  if (!popupsAvailable()) throw badRequest('Pop-up notifications are off in the public demo.');
  const settings = await getPopupSettings(principalId);
  const subs = await query<SubRow>(
    `SELECT id::text, principal_id::text, endpoint, p256dh, auth FROM push_subscription WHERE principal_id = $1`,
    [principalId],
  );
  const payload: PopupPayload = {
    id: '',
    kind: 'test',
    title: 'OBI pop-ups are on',
    body: 'This is how a notification will look. Click it to open your notifications.',
    url: '/notifications',
    sound: settings.sound,
    tag: 'obi-test',
  };
  const results = await Promise.all(subs.rows.map((s) => deliver(s, payload)));
  return { sent: results.filter(Boolean).length, failed: results.filter((ok) => !ok).length };
}

onNoticesRaised((rows) => popupsForNotices(rows));
