/**
 * Pop-up notifications (Elise, 2026-12-20): Windows shows OBI's notices at the
 * bottom of the screen, like Teams, even with the OBI tab closed (Web Push).
 * Pins the settings rules (defaults = approvals + mentions, Do not disturb,
 * quiet hours), the push encryption (RFC 8291, decrypted here by hand), the
 * VAPID signature, the push-service allowlist, and the wiring: notify's hook,
 * the bell rule reused, the routes, the service worker, Settings in the
 * account menu, sign-out turning the browser off.
 */
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTICE_TYPES,
  POPUP_DEFAULT_KINDS,
  OBI_TIME_ZONE,
  POPUP_PAUSED_FOREVER,
  POPUP_SOUND_MAX_BYTES,
  defaultPopupSettings,
  inQuietHours,
  normalizePopupSettings,
  pauseUntil,
  POPUP_KIND_NEEDS,
  permAllows,
  popupKindRelevant,
  popupSoundProblem,
  popupSoundTypeOf,
  popupVerdict,
} from '@theone/shared';
import { encryptPayload, generateVapidKeys, pushEndpointProblem, vapidAuthorization } from '../apps/api/src/lib/webPush';

const root = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8').replace(/\r\n/g, '\n');

describe('what pops up', () => {
  it('starts with mentions and every approvals kind', () => {
    expect(POPUP_DEFAULT_KINDS).toContain('wo_mention');
    for (const [kind, t] of Object.entries(NOTICE_TYPES)) {
      expect(POPUP_DEFAULT_KINDS.includes(kind)).toBe(kind === 'wo_mention' || t.group === 'approvals');
    }
    expect(defaultPopupSettings().kinds).toEqual([...POPUP_DEFAULT_KINDS]);
  });

  it('pops a ticked kind, never an unticked one', () => {
    const s = defaultPopupSettings();
    const now = new Date('2026-12-21T15:00:00Z');
    expect(popupVerdict(s, 'wo_mention', now)).toBe('pop');
    expect(popupVerdict(s, 'status_requested', now)).toBe('pop');
    expect(popupVerdict(s, 'wo_message', now)).toBe('kind_off');
    expect(popupVerdict({ ...s, kinds: ['wo_message'] }, 'wo_message', now)).toBe('pop');
  });

  it('holds every pop-up while paused, until the time or until turned back on', () => {
    const s = defaultPopupSettings();
    const now = new Date('2026-12-21T15:00:00Z');
    expect(popupVerdict({ ...s, paused_until: '2026-12-21T16:00:00Z' }, 'wo_mention', now)).toBe('paused');
    expect(popupVerdict({ ...s, paused_until: '2026-12-21T14:00:00Z' }, 'wo_mention', now)).toBe('pop');
    expect(popupVerdict({ ...s, paused_until: POPUP_PAUSED_FOREVER }, 'wo_mention', now)).toBe('paused');
  });

  it('keeps quiet hours on the person’s own clock, across midnight too', () => {
    const q = { on: true, from: '18:00', to: '08:00', tz: 'America/Chicago' };
    expect(inQuietHours(q, new Date('2026-12-21T01:00:00Z'))).toBe(true); // 19:00 Chicago
    expect(inQuietHours(q, new Date('2026-12-21T13:30:00Z'))).toBe(true); // 07:30
    expect(inQuietHours(q, new Date('2026-12-21T15:00:00Z'))).toBe(false); // 09:00
    expect(inQuietHours({ ...q, on: false }, new Date('2026-12-21T01:00:00Z'))).toBe(false);
    expect(inQuietHours({ ...q, from: '12:00', to: '13:00' }, new Date('2026-12-21T18:30:00Z'))).toBe(true); // 12:30
    expect(popupVerdict({ ...defaultPopupSettings(), quiet: q }, 'wo_mention', new Date('2026-12-21T01:00:00Z'))).toBe('quiet_hours');
  });

  it('pauses until 8 AM tomorrow on the person’s clock', () => {
    // 2026-12-21 10:00 Chicago → 2026-12-22 08:00 Chicago = 14:00Z (CST).
    expect(pauseUntil('tomorrow', new Date('2026-12-21T16:00:00Z'), 'America/Chicago')).toBe('2026-12-22T14:00:00.000Z');
    expect(pauseUntil('1h', new Date('2026-12-21T16:00:00Z'), 'America/Chicago')).toBe('2026-12-21T17:00:00.000Z');
    expect(pauseUntil('forever', new Date(), 'UTC')).toBe(POPUP_PAUSED_FOREVER);
  });

  it('reads whatever is stored without failing', () => {
    expect(normalizePopupSettings(null)).toEqual(defaultPopupSettings());
    const s = normalizePopupSettings({ kinds: ['wo_mention', 'bad kind!', 3], sound: 'trumpet', quiet: { on: true, from: '25:00', tz: 'Mars/Base' } });
    expect(s.kinds).toEqual(['wo_mention']);
    expect(s.sound).toBe('windows');
    expect(s.quiet).toEqual({ on: true, from: '18:00', to: '08:00', tz: OBI_TIME_ZONE });
  });
});

describe('the push itself', () => {
  it('encrypts so the browser can decrypt it (RFC 8291, aes128gcm)', () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const auth = randomBytes(16);
    const text = JSON.stringify({ title: 'Jordan mentioned you on WO-12' });
    const body = encryptPayload(Buffer.from(text), ua.getPublicKey().toString('base64url'), auth.toString('base64url'));

    // The browser's side, by hand.
    const salt = body.subarray(0, 16);
    expect(body.readUInt32BE(16)).toBe(4096);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const ct = body.subarray(21 + idlen);
    const shared = ua.computeSecret(asPublic);
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
    const ikm = Buffer.from(hkdfSync('sha256', shared, auth, info, 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(plain[plain.length - 1]).toBe(2);
    expect(plain.subarray(0, plain.length - 1).toString()).toBe(text);
  });

  it('signs the request with our VAPID key, for the push service’s origin', () => {
    const keys = generateVapidKeys();
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://obi.example', 1_800_000_000_000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(m).not.toBeNull();
    const [, h, c, sig, k] = m!;
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({ aud: 'https://fcm.googleapis.com', exp: 1_800_043_200, sub: 'https://obi.example' });
    const pub = Buffer.from(keys.publicKey, 'base64url');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))).toBe(true);
  });

  it('only ever posts to a browser push service', () => {
    expect(pushEndpointProblem('https://fcm.googleapis.com/fcm/send/abc')).toBeNull();
    expect(pushEndpointProblem('https://wns2-bl2p.notify.windows.com/w/?token=x')).toBeNull();
    expect(pushEndpointProblem('https://updates.push.services.mozilla.com/wpush/v2/x')).toBeNull();
    expect(pushEndpointProblem('https://web.push.apple.com/abc')).toBeNull();
    expect(pushEndpointProblem('https://evil.example/fcm.googleapis.com')).not.toBeNull();
    expect(pushEndpointProblem('https://fcm.googleapis.com.evil.example/x')).not.toBeNull();
    expect(pushEndpointProblem('http://fcm.googleapis.com/x')).not.toBeNull();
    expect(pushEndpointProblem('https://fcm.googleapis.com:8443/x')).not.toBeNull();
    expect(pushEndpointProblem('https://169.254.169.254/latest')).not.toBeNull();
  });
});

describe('wiring', () => {
  it('notify writes the notice first, then hands the rows to the pop-up sender', () => {
    const src = read('apps', 'api', 'src', 'services', 'notices.ts');
    expect(src).toContain('RETURNING id::text, principal_id::text, kind, title, body, link');
    expect(src).toMatch(/raised = res\.rows;[\s\S]*await afterNotify\(raised\)/);
    expect(src).toContain('export async function noticesInInbox(');
  });

  it('a pop-up is only a notice the bell shows, picked and not paused', () => {
    const src = read('apps', 'api', 'src', 'services', 'popupNotices.ts');
    expect(src).toContain("popupVerdict(settings, r.kind, now) === 'pop'");
    expect(src).toContain('noticesInInbox(pid');
    expect(src).toContain('seesAllNotices(actor), entityOnlyScope(actor)');
    expect(src).toContain('onNoticesRaised((rows) => popupsForNotices(rows))');
    expect(src).toContain('if (!popupsAvailable()');
  });

  it('settings and browsers are the real person’s, never the one viewed as', () => {
    const src = read('apps', 'api', 'src', 'routes', 'popups.ts');
    expect(src).not.toContain('actingAs');
    expect(src.match(/req\.auth\.user\.id/g)?.length).toBe(8);
    expect(read('apps', 'api', 'src', 'app.ts')).toContain("app.register(popupRoutes, { prefix: '/api' })");
  });

  it('the service worker shows the card and opens the page it points at', () => {
    const sw = read('apps', 'web', 'public', 'sw.js');
    expect(sw).toContain("addEventListener('push'");
    expect(sw).toContain('showNotification(');
    expect(sw).toContain("addEventListener('notificationclick'");
    expect(sw).toContain("type: 'obi-popup-open'");
    expect(sw).toContain('openWindow(');
  });

  it('Settings is in the account menu and signing out turns the browser off', () => {
    expect(read('apps', 'web', 'src', 'components', 'AppShell.tsx')).toMatch(/to="\/settings"[\s\S]{0,200}Settings/);
    expect(read('apps', 'web', 'src', 'App.tsx')).toContain('path="/settings"');
    expect(read('apps', 'web', 'src', 'auth', 'AuthProvider.tsx')).toMatch(/await turnPopupsOff\(\);\s*const res = await apiSignOut/);
  });

  it('the migration adds the browsers table, cascading from principal', () => {
    const sql = read('packages', 'db', 'migrations', '0248_push_subscription.sql');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS push_subscription');
    expect(sql).toContain('REFERENCES principal(id) ON DELETE CASCADE');
    expect(sql).toContain('endpoint      text        NOT NULL UNIQUE');
  });
});

describe('their own sound', () => {
  const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));
  const wav = Uint8Array.from([...ascii('RIFF'), 36, 0, 0, 0, ...ascii('WAVEfmt '), 16, 0, 0, 0]);
  const id3 = Uint8Array.from([...ascii('ID3'), 4, 0, 0, 0, 0, 0, 0, 0, 0]);
  const frame = Uint8Array.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0]);

  it('reads MP3 and WAV off the bytes, and nothing else', () => {
    expect(popupSoundTypeOf(wav)).toBe('audio/wav');
    expect(popupSoundTypeOf(id3)).toBe('audio/mpeg');
    expect(popupSoundTypeOf(frame)).toBe('audio/mpeg');
    expect(popupSoundTypeOf(Uint8Array.from([...ascii('<html><script>')]))).toBeNull();
    expect(popupSoundTypeOf(Uint8Array.from([0x89, ...ascii('PNG'), 13, 10, 26, 10, 0, 0, 0, 13]))).toBeNull();
    expect(popupSoundTypeOf(wav.subarray(0, 8))).toBeNull();
  });

  it('refuses an empty, a too big or a non-audio file', () => {
    expect(popupSoundProblem(new Uint8Array(0))).toMatch(/empty/);
    const big = new Uint8Array(POPUP_SOUND_MAX_BYTES + 1);
    big.set(wav);
    expect(popupSoundProblem(big)).toMatch(/1 MB/);
    expect(popupSoundProblem(Uint8Array.from([...ascii('not a sound file')]))).toMatch(/MP3 or WAV/);
    expect(popupSoundProblem(wav)).toBeNull();
  });

  it('"My sound" is a setting that survives normalising', () => {
    expect(normalizePopupSettings({ sound: 'custom' }).sound).toBe('custom');
    expect(normalizePopupSettings({ sound: 'trumpet' }).sound).toBe('windows');
  });

  it('is kept per person, read back by its owner only, and played by the tab', () => {
    const sql = read('packages', 'db', 'migrations', '0249_popup_sound.sql');
    expect(sql).toContain('principal_id uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE');
    expect(sql).toContain('byte_size <= 1048576');
    const route = read('apps', 'api', 'src', 'routes', 'popups.ts');
    expect(route).toMatch(/app\.get\('\/popups\/sound'[\s\S]{0,200}getCustomSound\(req\.auth\.user\.id\)/);
    expect(route).toContain("'x-content-type-options', 'nosniff'");
    const svc = read('apps', 'api', 'src', 'services', 'popupNotices.ts');
    expect(svc).toContain('const problem = popupSoundProblem(bytes);');
    expect(svc).toContain("return info ? { sound, sound_v: info.updated_at } : { sound: 'windows' };");
    expect(read('apps', 'web', 'public', 'sw.js')).toContain('version: data.sound_v || null');
    expect(read('apps', 'web', 'src', 'lib', 'popups.ts')).toContain("playPopupSound('chime'); // the file is gone or unreadable");
  });
});

describe('only the types a person can receive are listed', () => {
  it('names real notice types only', () => {
    for (const kind of Object.keys(POPUP_KIND_NEEDS)) expect(NOTICE_TYPES[kind], kind).toBeDefined();
  });

  it('an OM with work orders, quotes and payment requests sees no vendor, team-lead or decider types', () => {
    const om = {
      work_orders: { view: true, edit: true },
      quotes: { view: true, edit: true },
      payments: { view: true, create: true },
      approvals: { view: true },
      vendors: { view: false },
    };
    const can = (key: string, action: 'view' | 'create' | 'edit' | 'approve') => permAllows({ role: om } as never, key, action);
    const shown = Object.keys(NOTICE_TYPES).filter((k) => popupKindRelevant(k, { can, role: 'om', superAdmin: false }));
    expect(shown).toEqual(expect.arrayContaining(['wo_assigned', 'wo_mention', 'wo_message', 'quote_due', 'quote_edited', 'payment_rejected', 'request_decided']));
    for (const hidden of ['signoff_low_rating', 'rate_change_requested', 'vendor_review', 'vendor_expiry', 'credit_note', 'work_permit', 'asset_request', 'status_requested', 'nte_increase', 'approval_reminder', 'dispatch']) {
      expect(shown, hidden).not.toContain(hidden);
    }
  });

  it('a super admin sees every type', () => {
    const can = (key: string, action: 'view' | 'create' | 'edit' | 'approve') => permAllows({}, key, action, true);
    expect(Object.keys(NOTICE_TYPES).every((k) => popupKindRelevant(k, { can, role: 'admin', superAdmin: true }))).toBe(true);
  });

  it('seat notices follow the seat: an AM gets status requests, not dispatcher ones; an ATL gets messages', () => {
    const can = (key: string, action: 'view' | 'create' | 'edit' | 'approve') => permAllows({ role: { work_orders: { view: true } } } as never, key, action);
    const am = (k: string) => popupKindRelevant(k, { can, role: 'am', superAdmin: false });
    const atl = (k: string) => popupKindRelevant(k, { can, role: 'atl', superAdmin: false });
    expect(am('status_requested')).toBe(true);
    expect(am('signoff_low_rating')).toBe(true);
    expect(am('wo_assigned')).toBe(false);
    expect(am('quote_due')).toBe(false);
    expect(am('wo_message')).toBe(false);
    expect(atl('wo_message')).toBe(true);
  });

  it('the settings page filters with it', () => {
    expect(read('apps', 'web', 'src', 'pages', 'SettingsPage.tsx')).toContain('popupKindRelevant(kind, { can, role, superAdmin })');
  });
});

describe('on for everyone (Elise, 2026-12-22)', () => {
  it('nobody is off until they turn pop-ups off', () => {
    expect(defaultPopupSettings().off).toBe(false);
    // Settings saved before the switch carry no `off`: they are on.
    expect(normalizePopupSettings({ kinds: ['wo_mention'] }).off).toBe(false);
    expect(normalizePopupSettings({ off: true }).off).toBe(true);
    expect(normalizePopupSettings({ off: 'yes' }).off).toBe(false);
  });

  it('a person who turned them off gets no pop-up in any browser', () => {
    const now = new Date('2026-12-22T15:00:00Z');
    const s = defaultPopupSettings();
    expect(popupVerdict(s, 'wo_mention', now)).toBe('pop');
    expect(popupVerdict({ ...s, off: true }, 'wo_mention', now)).toBe('turned_off');
  });

  it('each browser turns itself on after the sign-in sync, on a gesture, unless turned off or blocked', () => {
    const lib = read('apps', 'web', 'src', 'lib', 'popups.ts');
    expect(lib).toContain("if (!popupsSupported() || popupPermission() === 'denied') return;");
    expect(lib).toContain('st.settings.off) return;');
    expect(lib).toMatch(/addEventListener\('pointerdown', onGesture, true\)/);
    expect(read('apps', 'web', 'src', 'components', 'AppShell.tsx')).toContain(
      'syncPopupsForUser(user.id).then(() => autoTurnPopupsOn(user.id))',
    );
  });

  it('Turn off pop-ups is kept with the account', () => {
    const page = read('apps', 'web', 'src', 'pages', 'SettingsPage.tsx');
    expect(page).toContain('Turn off pop-ups</button>');
    expect(page).toContain('await save.mutateAsync({ ...s, off: true });');
    expect(page).toContain("if (p === 'granted' && s.off) await save.mutateAsync({ ...s, off: false });");
  });
});
