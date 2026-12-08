// The two "copy" buttons in the work-order header (Elise, 2026-11-12). Pure:
// the header hands in the bag and the core columns, this builds the text.
//
// Copy full — what our own team needs: WO #, the full address, the store,
// the scope (the WO description) and, since 2026-11-16 (Elise, UAT #41), the
// sign-off link. Since 2026-12-07 (Elise) it is OBI's own sign-off form (the
// current sheet's link, handed in as `signoff_form_link`), else what the
// Sign-Off Link field holds — never the old Paperform link.
// Copy vague — what can go to a technician who has not been hired yet: the
// street NAME, city and ZIP (no state, no WO #, no store) and the scope.
// Since 2026-12-02 (Elise) never the exact location: the building number and
// any suite / unit are left out ("7898 Bradley Long Dr, Ste 4" → "Bradley
// Long Dr").

import { ADDRESS_CITY_KEY, ADDRESS_KEY, ADDRESS_STREET_KEY, ADDRESS_ZIP_KEY, parseAddressParts } from './addressParts';

export const WO_DESCRIPTION_KEY = '35. WO Description';
export const WO_STORE_KEY = 'Store';
export const WO_SIGNOFF_LINK_KEY = '24. Sign-Off Link';

export interface WoCopySource {
  wo_number: string;
  /** The promoted column; the bag's WO description wins when set. */
  description?: string | null;
  city?: string | null;
  /** The client's WO number — what the sign-off form is prefilled with. */
  ext_name?: string | null;
  client?: string | null;
  billing_entity?: string | null;
  /** OBI's sign-off form for the current sheet (`WoSignoffResponse.form_link`). */
  signoff_form_link?: string | null;
  fields: Record<string, unknown>;
}

const text = (v: unknown): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
};

/** The scope of work: the WO description, kept as written (line breaks too). */
export function woCopyScope(src: WoCopySource): string | null {
  return text(src.fields[WO_DESCRIPTION_KEY]) ?? text(src.description);
}

const UNIT_RE = /^(?:(?:suite|ste|unit|apt|apartment|bldg|building|floor|fl|room|rm|space|spc|lot)\b\.?\s*#?\s*[\w-]*|#\s*[\w-]+)$/i;
const UNIT_TAIL_RE = /\s+(?:(?:suite|ste|unit|apt|apartment|bldg|building|floor|fl|room|rm|space|spc|lot)\.?\s*#?\s*[\w-]+|#\s*[\w-]+)\s*$/i;

/** The street with nothing that pins the exact place: the leading building
 *  number ("7898", "12-B", "100 1/2") and a suite / unit are dropped. A street
 *  that is itself numbered keeps its name ("5th Ave", "Highway 6"). Null when
 *  nothing but a number was there. */
export function vagueStreet(street: string | null | undefined): string | null {
  if (typeof street !== 'string') return null;
  const first = street
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '' && !UNIT_RE.test(p))[0];
  if (!first) return null;
  const out = first
    .replace(UNIT_TAIL_RE, '')
    // The building number: digits (with a letter, a dash range or a fraction)
    // followed by the street's name.
    .replace(/^#?\s*\d+[A-Za-z]?(?:\s*-\s*\d+[A-Za-z]?|-[A-Za-z])?(?:\s+\d\/\d)?\s+(?=\S)/, '')
    .trim();
  return out === '' || /^\d+[A-Za-z]?$/.test(out) ? null : out;
}

/** "Street name, City ZIP" — each part from its own field, else read off the
 *  address. A part nobody knows is left out. */
export function woVagueAddress(src: WoCopySource): string | null {
  const parsed = parseAddressParts(src.fields[ADDRESS_KEY]);
  const street = vagueStreet(text(src.fields[ADDRESS_STREET_KEY]) ?? parsed.street);
  const city = text(src.fields[ADDRESS_CITY_KEY]) ?? text(src.city) ?? parsed.city;
  const zip = text(src.fields[ADDRESS_ZIP_KEY]) ?? parsed.zip;
  const place = [city, zip].filter(Boolean).join(' ');
  const out = [street, place].filter(Boolean).join(', ');
  return out === '' ? null : out;
}

/** The link the technician signs off on: OBI's sign-off form for the work
 *  order's current sheet, else the Sign-Off Link field. An old Paperform link
 *  left in the field is never copied. */
export function woSignoffLink(src: WoCopySource): string | null {
  const obi = text(src.signoff_form_link);
  if (obi) return obi;
  const field = text(src.fields[WO_SIGNOFF_LINK_KEY]);
  return field && !/paperform\.co/i.test(field) ? field : null;
}

const lines = (rows: Array<[string, string | null]>): string =>
  rows
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

export function woCopyFull(src: WoCopySource): string {
  return lines([
    ['WO#', text(src.wo_number)],
    ['Address', text(src.fields[ADDRESS_KEY])],
    ['Store', text(src.fields[WO_STORE_KEY])],
    ['Scope', woCopyScope(src)],
    ['Sign-off link', woSignoffLink(src)],
  ]);
}

export function woCopyVague(src: WoCopySource): string {
  return lines([
    ['Address', woVagueAddress(src)],
    ['Scope', woCopyScope(src)],
  ]);
}
