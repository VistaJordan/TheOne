/* What an Ecotrak work order fills in OBI beyond its own keys (Elise,
 * 2026-12-01), mapped from the old Ecotrak → ClickUp automation
 * (C:\Ecotrak-Automation, lib/map.js): the Trade FIELD (the sync wrote only
 * the column, so "Fill before assigning" kept asking for it), Comp (always
 * SFM on Ecotrak work), the Due Date (Ecotrak's current ETA), Received on to
 * the minute, the Store as the location's NAME, the WO Description as
 * Problem / Type / Asset, and the client under OUR record's name.
 *
 * Pure: no database, no network. The ingest decides what is overwritten and
 * what is only filled while empty.
 */

import { looseKey, matchClientRecord } from '@theone/shared';
import { clickUpClientAlias } from '../../../lib/clickupValues.js';
import { wallStamp } from '../../../lib/businessDays.js';
import type { EcotrakWorkOrder } from './client.js';
import { resolveTrade } from './tradeMap.js';

/** Seamless FM is always the company on an Ecotrak work order. */
export const ECOTRAK_COMP = 'SFM';

/**
 * Ecotrak's customer name → the names we may have that client under, where
 * the two differ by more than case, spacing and punctuation (those are
 * matched without a row here). From the old automation's FM_ALIAS and
 * SP_CLIENT_FOLDER_ALIAS. Keyed by `looseKey` of Ecotrak's name.
 */
export const ECOTRAK_CLIENT_ALIASES: Record<string, string[]> = {
  flynnrestaurantgroup: ['Flynn Group', 'Flynn'],
  pcrkgroup: ['PCRK'],
  greenthumbindustriesgti: ['Green Thumb Industries', 'Green Thumb'],
  wingstoprestaurantsinc: ['Wingstop'],
};

/** Ecotrak's customer name, trimmed (it sends "Sizzling Platter "). */
export function ecotrakCustomerName(wo: Pick<EcotrakWorkOrder, 'customer'>): string | null {
  const n = wo.customer?.customer_name?.trim();
  return n ? n : null;
}

/**
 * The client record an Ecotrak customer names, in the record's spelling: an
 * alias first (so "Flynn Restaurant Group" lands on Flynn even when a record
 * under Ecotrak's own spelling was adopted earlier), then the name itself —
 * exact, then without punctuation and spaces, then the ClickUp spelling.
 * Null = no active record: the caller keeps Ecotrak's name.
 */
export function resolveEcotrakClient(
  name: string | null,
  records: readonly { name: string; is_active: boolean; clickup_name?: string | null }[],
): string | null {
  if (!name) return null;
  const candidates = [...(ECOTRAK_CLIENT_ALIASES[looseKey(name)] ?? []), name];
  for (const c of candidates) {
    const hit =
      matchClientRecord(c, records) ??
      records.find((r) => r.is_active && looseKey(r.name) === looseKey(c))?.name ??
      clickUpClientAlias(c, records);
    if (hit) return hit;
  }
  return null;
}

/** "Problem: … / Type: … / Asset: …", the old automation's WO Description. */
export function ecotrakDescription(
  wo: Pick<EcotrakWorkOrder, 'description' | 'problem_type' | 'asset_type_name'>,
): string | null {
  const one = (v: string | null | undefined) => (v ?? '').trim();
  const lines = [
    one(wo.description) && `Problem: ${one(wo.description)}`,
    one(wo.problem_type) && `Type: ${one(wo.problem_type)}`,
    one(wo.asset_type_name) && `Asset: ${one(wo.asset_type_name)}`,
  ].filter(Boolean);
  return lines.length > 0 ? lines.join('\n') : null;
}

/** The location's name ("Wendy's Franklin 8752"), else its store number. */
export function ecotrakStore(wo: Pick<EcotrakWorkOrder, 'location'>): string | null {
  return wo.location?.name?.trim() || wo.location?.store_number?.trim() || null;
}

/** An Ecotrak timestamp ("2025-07-01T21:21:00.000+0000", "…Z"; no zone =
 *  UTC) as an instant. */
export function ecotrakInstant(raw: string | null | undefined): Date | null {
  const t = (raw ?? '').trim();
  if (!t) return null;
  let iso = t.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(iso)) iso = `${iso}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The bag's datetime shape ('YYYY-MM-DDTHH:MM', Eastern wall time). */
export function ecotrakWallTime(raw: string | null | undefined): string | null {
  const d = ecotrakInstant(raw);
  return d ? wallStamp(d) : null;
}

/**
 * The fields filled only while EMPTY on the work order (a person's value is
 * never overwritten): Trade, Comp, Received on to the minute, and the Due
 * Date from Ecotrak's current ETA — left out when it falls before the day the
 * work order was received (the editor would refuse that pair).
 *
 * Received on (Elise, 2026-12-08) is when the work order was ASSIGNED to us
 * (`assignedAt`: Ecotrak's history on a new one, else the first time the sync
 * saw it waiting for our acceptance),
 * not when the client raised it; Ecotrak's creation time only when we never
 * saw it waiting.
 */
export function ecotrakFillWhenEmpty(
  wo: Pick<EcotrakWorkOrder, 'current_eta' | 'date_created'>,
  generalTrade: string | null,
  assignedAt: Date | null = null,
): Record<string, unknown> {
  const out: Record<string, unknown> = { '21. Comp': ECOTRAK_COMP };
  if (generalTrade) out['Trade'] = generalTrade;
  const received = assignedAt ? wallStamp(assignedAt) : ecotrakWallTime(wo.date_created);
  if (received) out['Date-Time Received'] = received;
  const due = ecotrakWallTime(wo.current_eta);
  if (due && (!received || due.slice(0, 10) >= received.slice(0, 10))) out['Due Date'] = due;
  return out;
}

/** The trade an Ecotrak work order gets when the map does not know its trade. */
export const ECOTRAK_FALLBACK_TRADE = 'Handyman';

/** One of OBI's general trades for Ecotrak's trade: the map's answer, Handyman
 *  for a trade the map does not know, and nothing when Ecotrak sends none. */
export function ecotrakGeneralTrade(raw: string | null | undefined): string | null {
  if (!raw || raw.trim() === '') return null;
  return resolveTrade(raw)?.general ?? ECOTRAK_FALLBACK_TRADE;
}

/** Blank as the gate reads it: nothing, or only spaces. */
export function bagBlank(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}
