// 0168 · ClickUp signs every webhook delivery: X-Signature = the hex
// HMAC-SHA256 of the raw body, keyed with the secret ClickUp handed back when
// the webhook was created. Pure (node:crypto only), so the suite can test it.

import { createHmac, timingSafeEqual } from 'node:crypto';

export function clickUpSignature(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

/** Constant-time check of a delivery's X-Signature. */
export function clickUpSignatureOk(rawBody: string, signature: string | null | undefined, secret: string): boolean {
  if (!signature || !secret) return false;
  const want = Buffer.from(clickUpSignature(rawBody, secret), 'utf8');
  const got = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}
