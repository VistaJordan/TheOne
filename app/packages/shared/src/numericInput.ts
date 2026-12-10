/**
 * Money and number boxes take figures only (Elise, 2026-11-13: "the client
 * NTE should take numbers only, no letters"). Pure; used by every typed field
 * input in the browser and mirrored by the API's coerceValue, which refuses
 * letters instead of dropping them (it used to read "5e3" as 53).
 */

/** Digits and nothing else, `max` at most (a routing or account number). */
export function digitsOnly(raw: string, max: number): string {
  return raw.replace(/\D/g, '').slice(0, max);
}

/** What a money / number box keeps of a keystroke or a paste: digits and one
    decimal point, two decimals at most (every box since 2026-12-10, Elise:
    "limit decimals to 2"; money only before), a leading minus only where the
    field allows it. Letters, "e", "+", spaces and commas never get in. */
export function numericInputValue(
  raw: string,
  opts: { money?: boolean; allowNegative?: boolean } = {},
): string {
  const negative = !!opts.allowNegative && /^\s*-/.test(raw);
  let out = '';
  let dot = false;
  for (const ch of raw) {
    if (ch >= '0' && ch <= '9') out += ch;
    else if (ch === '.' && !dot) { out += ch; dot = true; }
  }
  if (dot) {
    const [whole, frac] = out.split('.');
    out = `${whole}.${(frac ?? '').slice(0, 2)}`;
  }
  return negative ? `-${out}` : out;
}

/** The API's reading of a typed figure: a number, a "$" and thousands commas
    allowed, anything else (letters included) refused with null. */
export function parseTypedNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw ?? '').trim().replace(/^\$\s*/, '').replace(/^(-?)\$\s*/, '$1').replace(/,(?=\d{3}(\D|$))/g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A figure held to two decimals (Elise, 2026-12-10): what the API stores for
    a number field and how a box shows a value saved before. */
export function twoDecimals(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
