// The permission tree, enforced (0015).
//
// Every gate in the API goes through `allowFor(principal)` → `allow(path, action)`.
// The decision itself lives in @theone/shared (permAllows) so the browser hides
// exactly what this file refuses. What is local here is the shape of the
// refusal (a 403 that names the missing permission) and the two places where
// permissions change DATA rather than block a request: the field catalogue and
// work-order payloads, which are trimmed to the fields the caller may see.

import {
  CLIENT_MESSAGE_COLUMN_KEYS,
  mayViewClientMessages,
  REDACTABLE_CORE_KEYS,
  activityFieldKey,
  fieldPermKey,
  normalizePermMap,
  permAllows,
  type PermAction,
  type PermissionSet,
  type PermMap,
} from '@theone/shared';
import { ApiError } from '../errors.js';

export type Allow = (key: string, action: PermAction) => boolean;

export interface PermissionBearer {
  isSuperAdmin: boolean;
  perms: PermissionSet;
}

export function allowFor(p: PermissionBearer): Allow {
  return (key, action) => permAllows(p.perms, key, action, p.isSuperAdmin);
}

/** 403 unless the bearer may `action` on `key`. */
export function requirePerm(
  p: PermissionBearer,
  key: string,
  action: PermAction,
  message: string,
): void {
  if (!permAllows(p.perms, key, action, p.isSuperAdmin)) {
    throw new ApiError('FORBIDDEN', message, { required_permission: `${key}:${action}` });
  }
}

/** Request bodies arrive as unknown JSON; keep only well-formed grants. */
export function parsePermMap(raw: unknown): PermMap {
  const map = normalizePermMap(raw);
  if (Object.keys(map).length > 2000) {
    throw new ApiError('BAD_REQUEST', 'Too many permission entries');
  }
  return map;
}

// ── Field visibility ─────────────────────────────────────────────────────────

export function canViewField(allow: Allow, catalogueKey: string): boolean {
  // 0142 · the "Last client message" columns read the client conversation,
  // so they follow its view, not a field path.
  if ((CLIENT_MESSAGE_COLUMN_KEYS as readonly string[]).includes(catalogueKey)) {
    return mayViewClientMessages(allow);
  }
  return allow(fieldPermKey(catalogueKey), 'view');
}

/** Editing a field you cannot see is never meant: view is a precondition. */
export function canEditField(allow: Allow, catalogueKey: string): boolean {
  const key = fieldPermKey(catalogueKey);
  return allow(key, 'view') && allow(key, 'edit');
}

/** The catalogue as this caller may see it. */
export function visibleFields<T extends { key: string }>(allow: Allow, fields: T[]): T[] {
  return fields.filter((f) => canViewField(allow, f.key));
}

/** Column keys the caller asked for, minus the ones they may not see. */
export function visibleColumns(allow: Allow, columns: string[] | undefined): string[] | undefined {
  if (!columns) return columns;
  return columns.filter((k) => canViewField(allow, k));
}

/** 403 naming the first field the caller may not write. Keys are catalogue
    keys (`fields.<json key>` or a promoted column). */
export function assertFieldWrites(allow: Allow, catalogueKeys: string[]): void {
  for (const key of catalogueKeys) {
    if (!canEditField(allow, key)) {
      throw new ApiError('FORBIDDEN', `You cannot edit "${key.replace(/^fields\./, '')}"`, {
        required_permission: `${fieldPermKey(key)}:edit`,
      });
    }
    // 2026-12-30: the promoted `trade` column (bulk edit, the import) is the
    // Trade field, so one row in Admin › Roles decides both.
    if (key === 'trade') assertFieldWrites(allow, ['fields.Trade']);
  }
}

// The promoted columns a work-order payload can go without. Identity (id,
// wo_number, title, status) always ships — a row you cannot name is not a row.
// The list is shared (REDACTABLE_CORE_KEYS) so the audit redaction agrees.
const REDACTABLE_CORE = REDACTABLE_CORE_KEYS;

// ── M28 · audit rows on hidden fields ────────────────────────────────────────

/** May this reader see an audit row's values? Rows that name no catalogue
    field (status moves, visits, money records, sign-ins) always may. */
export function activityValuesVisible(allow: Allow, field: string | null | undefined): boolean {
  const key = activityFieldKey(field);
  return key === null || canViewField(allow, key);
}

/** Keep the row (who did what, when, to which field) but withhold the
    values when the field is hidden from the reader. Mutates and returns. */
export function redactActivityValues<T extends { field: string | null; before: unknown; after: unknown; redacted?: boolean }>(
  allow: Allow,
  row: T,
): T {
  if (activityValuesVisible(allow, row.field)) return row;
  row.before = null;
  row.after = null;
  row.redacted = true;
  return row;
}

/**
 * Trim a work-order payload (list item or detail) to what the caller may see:
 * hidden promoted columns become null, hidden keys leave the `fields` bag and
 * the projected `custom` map. Mutates and returns the same object. Cheap —
 * every check is a few map lookups — so it runs on every row of every page.
 */
export function redactWorkOrder<
  T extends {
    fields?: Record<string, unknown>;
    custom?: Record<string, string | null>;
    money?: unknown;
  },
>(allow: Allow, wo: T): T {
  const rec = wo as unknown as Record<string, unknown>;
  for (const col of REDACTABLE_CORE) {
    if (col in rec && !canViewField(allow, col)) rec[col] = null;
  }
  if (wo.fields) {
    for (const k of Object.keys(wo.fields)) {
      if (!canViewField(allow, `fields.${k}`)) delete wo.fields[k];
    }
  }
  if (wo.custom) {
    for (const k of Object.keys(wo.custom)) {
      if (!canViewField(allow, k)) delete wo.custom[k];
    }
  }
  // The derived money block is built from Cost / Total Invoiced / NTE; when
  // NTE is hidden the whole block is, since every number in it leans on it.
  if (wo.money && !canViewField(allow, 'nte')) rec.money = null;
  // M13 (0084) · a role below TL does not see Cost / Total Invoiced / Profit:
  // those figures leave the block, the Margin % stays (MARGIN_PCT_KEY is a
  // header path nobody narrows).
  if (rec.money && typeof rec.money === 'object') {
    const m = rec.money as Record<string, unknown>;
    const cost = canViewField(allow, 'fields.34. Cost');
    const invoiced = canViewField(allow, 'fields.Total Invoiced');
    if (!cost) m.cost = null;
    if (!invoiced) m.invoiced = null;
    if (!cost || !invoiced || !canViewField(allow, 'fields.Profit')) m.profit = null;
    if (!canViewField(allow, 'margin_pct')) m.marginPct = null;
  }
  // M28 · the detail's recent activity drops the rows on hidden fields.
  const recent = rec.recent_activity;
  if (Array.isArray(recent)) {
    rec.recent_activity = recent.filter((e: { field?: string | null }) => activityValuesVisible(allow, e?.field));
  }
  return wo;
}
