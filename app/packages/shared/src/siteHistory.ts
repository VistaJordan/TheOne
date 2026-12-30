// Site history (Elise, 2026-12-27): every OBI work order at the same place.
// Pure: the API reads the rows, this file says which addresses are one site.
//
// One site = the same client, the same street number and street name and the
// same 5-digit ZIP. "Ave" and "Avenue", capitals and punctuation do not count.
// Two different suite numbers are two sites; an address with no suite matches
// either. The Store field is never read: one store is written many ways.

import { parseAddressParts } from './addressParts';

export const SITE_HISTORY_TAB = 'site-history';

export interface SiteAddressSource {
  client: string | null | undefined;
  address: unknown;
  /** The work order's own Street Address / City / Zip Code fields, for an
      address that does not say them. */
  street?: unknown;
  city?: unknown;
  zip?: unknown;
}

export interface SiteKey {
  client: string;
  zip: string;
  street: string;
  /** Suite / unit, or null when the address names none. */
  unit: string | null;
}

const SAME_WORD: Record<string, string> = {
  avenue: 'ave', av: 'ave', street: 'st', saint: 'st', road: 'rd', drive: 'dr', driv: 'dr', boulevard: 'blvd', boulevrd: 'blvd', blv: 'blvd',
  lane: 'ln', place: 'pl', court: 'ct', circle: 'cir', parkway: 'pkwy', pky: 'pkwy', parkwy: 'pkwy', highway: 'hwy', freeway: 'fwy',
  expressway: 'expy', expwy: 'expy', terrace: 'ter', trail: 'trl', square: 'sq', plaza: 'plz', turnpike: 'tpke', pike: 'pike',
  route: 'rte', rt: 'rte', crossing: 'xing', cove: 'cv', point: 'pt', fort: 'ft', mount: 'mt', center: 'ctr', centre: 'ctr', heights: 'hts',
  junction: 'jct', extension: 'ext', interstate: 'i',
  north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th',
};

const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '');

// The unit's own number holds a digit, or is one letter ("Unit B"), so
// "Space Center Blvd" keeps its name.
const UNIT = /(?:^|[\s,])(?:(?:suite|ste|unit|apt|apartment|space|spc)\b\.?\s*#?\s*|#\s*)([a-z]?-?\d[\w-]*|[a-z])(?=$|[\s,.])/i;

/** The street of an address written with no commas: the ZIP, the state and
    the city (when the work order says it) taken off its end. */
function streetWithoutCommas(address: string, city: string): string {
  let s = address.replace(/[,\s]*\b(?:usa|u\.s\.a\.?|united states)\s*$/i, '').replace(/\s*\b\d{5}(?:-\d{4})?\s*$/, '').replace(/\s+[A-Z]{2}\s*$/, '');
  if (city && s.toLowerCase().endsWith(` ${city.toLowerCase()}`)) s = s.slice(0, -city.length - 1);
  return s.trim();
}

function plainStreet(street: string): string {
  return street
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => SAME_WORD[w] ?? w)
    .join(' ')
    // "I-35" and "I35" are one road.
    .replace(/\bi (\d+)\b/g, 'i$1');
}

/** What makes the place, or null when the address does not say enough. */
export function siteKeyOf(src: SiteAddressSource): SiteKey | null {
  const client = text(src.client).toLowerCase();
  const address = text(src.address);
  const parts = parseAddressParts(address);
  const zip = /^\d{5}/.exec(parts.zip ?? text(src.zip))?.[0] ?? null;
  if (!client || !zip) return null;
  const full = parts.street ?? (text(src.street) || (address.includes(',') ? address.split(',')[0] : streetWithoutCommas(address, text(src.city))));
  const unit = UNIT.exec(full);
  const base = unit ? `${full.slice(0, unit.index)}, ${full.slice(unit.index + unit[0].length)}` : full;
  // "Uncle Julio's, 100 N LaSalle St": the part that starts with the number.
  const pieces = base.split(',').map((p) => p.trim()).filter(Boolean);
  const street = plainStreet(pieces.find((p) => /^\d/.test(p)) ?? pieces.join(' '));
  if (!street || !street.includes(' ')) return null;
  return { client, zip, street, unit: unit ? unit[1].toLowerCase().replace(/[^a-z0-9]/g, '') : null };
}

export function isSameSite(a: SiteKey | null, b: SiteKey | null): boolean {
  if (!a || !b) return false;
  return a.client === b.client && a.zip === b.zip && a.street === b.street && (a.unit === null || b.unit === null || a.unit === b.unit);
}

/** One line for the Problem column: what follows "Problem:" when the
    description has it, else the description. */
export function siteHistoryProblem(description: unknown, title: string | null): string | null {
  const s = typeof description === 'string' ? description.trim() : '';
  const named = /^\s*problem\s*:\s*(\S.*)$/im.exec(s)?.[1];
  const one = (named ?? s).replace(/\s+/g, ' ').trim() || (title ?? '').trim();
  return one ? (one.length > 300 ? `${one.slice(0, 299)}…` : one) : null;
}

export interface SiteHistoryItem {
  id: string;
  wo_number: string;
  ext_name: string | null;
  received: string | null;
  trade: string | null;
  problem: string | null;
  status: { name: string; color: string };
  open: boolean;
  technician: string | null;
  dispatcher: string | null;
  nte: number | null;
  quote: number | null;
  cost: number | null;
}

export interface SiteHistoryResponse {
  /** Null = the address does not say enough to find the site. */
  site: { client: string; address: string } | null;
  items: SiteHistoryItem[];
  /** Which amounts this person may see (a hidden one has no column). */
  shows: { nte: boolean; quote: boolean; cost: boolean };
}

/** On a work order that is not theirs, opened to read: it is at the same site as
    one of theirs, or (`all`, 0279) their role may read every work order. */
export interface WoViewOnly {
  dispatcher: string | null;
  all?: boolean;
  /** 0284 · somebody shared it with them as a viewer. */
  shared?: boolean;
}

export function viewOnlySentence(v: WoViewOnly): string {
  if (v.shared) return 'View only: this work order was shared with you as a viewer. You can read it but not change it.';
  if (v.all) {
    return v.dispatcher
      ? `View only: this job belongs to ${v.dispatcher}. You can read it but not change it.`
      : 'View only: this job is not assigned to you. You can read it but not change it.';
  }
  return v.dispatcher
    ? `View only: this job belongs to ${v.dispatcher}. You can read it because it is at the same site as one of your jobs.`
    : 'View only: this job is not assigned to you. You can read it because it is at the same site as one of your jobs.';
}
