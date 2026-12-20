// Web Push, by hand (Elise, 2026-12-20, pop-up notifications).
//
// What the browsers' push services (Chrome's FCM, Edge's WNS, Firefox's
// autopush) expect: the payload encrypted for the browser (RFC 8291,
// "aes128gcm" content encoding, RFC 8188) and the request signed with our
// VAPID key (RFC 8292). Node's own crypto does both; no package is needed.
//
// The VAPID key pair is generated on first use and kept in app_meta
// (`web_push_vapid`): every browser subscribes against its public half, so it
// must never change once people have turned pop-ups on. Nothing here reads
// an environment variable.

import { createECDH, createPrivateKey, hkdfSync, randomBytes, createCipheriv, sign as cryptoSign } from 'node:crypto';
import { query } from '../db.js';

const META_KEY = 'web_push_vapid';

export interface VapidKeys {
  /** 65-byte uncompressed P-256 point, base64url. */
  publicKey: string;
  /** 32-byte scalar, base64url. */
  privateKey: string;
}

export const b64u = (b: Buffer | Uint8Array): string => Buffer.from(b).toString('base64url');
export const unb64u = (s: string): Buffer => Buffer.from(s, 'base64url');

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

let cached: VapidKeys | null = null;

/** The server's key pair; made and stored the first time it is asked for. */
export async function vapidKeys(): Promise<VapidKeys> {
  if (cached) return cached;
  const fresh = generateVapidKeys();
  // Two instances asking at once: the first INSERT wins and both read it back.
  await query(`INSERT INTO app_meta (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`, [
    META_KEY,
    JSON.stringify(fresh),
  ]);
  const r = await query<{ value: VapidKeys }>(`SELECT value FROM app_meta WHERE key = $1`, [META_KEY]);
  const v = r.rows[0]?.value;
  if (!v?.publicKey || !v?.privateKey) throw new Error('web push keys missing');
  cached = { publicKey: v.publicKey, privateKey: v.privateKey };
  return cached;
}

/** RFC 8291 · the body of a push for one browser. `salt` and `serverKeys`
    are parameters only so the test can replay the RFC's example. */
export function encryptPayload(
  plaintext: Buffer,
  p256dh: string,
  auth: string,
  opts: { salt?: Buffer; serverPrivateKey?: Buffer } = {},
): Buffer {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('bad subscription keys');
  const ecdh = createECDH('prime256v1');
  if (opts.serverPrivateKey) ecdh.setPrivateKey(opts.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = opts.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  // One record: the text, then the last-record delimiter 0x02, no padding.
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** RFC 8292 · `Authorization: vapid t=<JWT>, k=<public key>` for an endpoint. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const pub = unb64u(keys.publicKey);
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
      d: keys.privateKey,
    },
    format: 'jwk',
  });
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(
    Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })),
  );
  const signature = cryptoSign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushOutcome = { ok: true } | { ok: false; gone: boolean; error: string };

/** Sends one push. `gone` = the browser dropped the subscription (404 / 410):
    the row should be deleted. Never throws. */
export async function sendPush(target: PushTarget, payload: unknown, subject: string, timeoutMs = 8000): Promise<PushOutcome> {
  try {
    const keys = await vapidKeys();
    const body = encryptPayload(Buffer.from(JSON.stringify(payload)), target.p256dh, target.auth);
    const res = await fetch(target.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuthorization(target.endpoint, keys, subject),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(24 * 3600),
        Urgency: 'high',
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { ok: true };
    const text = (await res.text().catch(() => '')).slice(0, 300);
    return { ok: false, gone: res.status === 404 || res.status === 410, error: `${res.status} ${text}`.trim() };
  } catch (err) {
    return { ok: false, gone: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The browsers' push services: Chrome (FCM), Edge (WNS), Firefox, Safari.
    The endpoint comes from the browser, so the server only ever POSTs to one
    of these hosts. */
export const PUSH_SERVICE_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  '.notify.windows.com',
  'push.services.mozilla.com',
  '.push.apple.com',
] as const;

/** Only https endpoints of a known push service are accepted on subscribe. */
export function pushEndpointProblem(endpoint: string): string | null {
  if (endpoint.length > 1000) return 'too long';
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return 'not a web address';
  }
  if (u.protocol !== 'https:' || u.port !== '') return 'not https';
  const host = u.hostname.toLowerCase();
  const known = PUSH_SERVICE_HOST_SUFFIXES.some((s) => (s.startsWith('.') ? host.endsWith(s) : host === s || host.endsWith(`.${s}`)));
  return known ? null : 'not a browser push service';
}
