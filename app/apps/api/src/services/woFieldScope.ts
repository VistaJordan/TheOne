// Elise, 2026-12-04 · a By-entity person's pickers and filters (Client, FM,
// Comp) offer only what belongs to their entities. The catalogue itself is the
// same for everyone; this trims its options for one viewer.

import { CLIENT_FIELD_KEY } from '@theone/shared';
import { query } from '../db.js';
import { findOptionFor } from '../lib/clickupValues.js';
import type { ActingPrincipal } from './activity.js';
import { Params, type FieldCatalogue } from './woFields.js';
import { clientInEntitySql, entityOnlyScope, woScopeSql } from './woScope.js';

const FM_KEY = '22. FM';
const norm = (s: string) => s.trim().toLowerCase();

export interface EntityOptionFacts {
  /** The person's billing entities, upper-cased. */
  entities: string[];
  /** Client records filed under those entities. */
  clients: string[];
  /** Client records filed elsewhere: never offered, even when a work order of
      theirs names one. */
  otherClients: string[];
  /** Client and FM values on the work orders the person can see. */
  seenClients: string[];
  seenFms: string[];
}

/** Pure. FM is the Client under ClickUp's spelling ("Powerhouse" for PH), so
    its options are matched through the ClickUp alias table. */
export function narrowOptionsToEntities(fields: FieldCatalogue['fields'], f: EntityOptionFacts): FieldCatalogue['fields'] {
  const other = new Set(f.otherClients.map(norm));
  const clients = new Set([...f.clients, ...f.seenClients].map(norm).filter((c) => !other.has(c)));
  return fields.map((field) => {
    const options = field.options;
    if (!options) return field;
    switch (field.key) {
      case 'client':
      case `fields.${CLIENT_FIELD_KEY}`:
        return { ...field, options: options.filter((o) => clients.has(norm(o.value))) };
      case `fields.${FM_KEY}`: {
        const fms = new Set(f.seenFms.map(norm));
        const fmOf = (c: string) => norm(findOptionFor(FM_KEY, options, c)?.value ?? '');
        for (const c of other) fms.delete(fmOf(c));
        for (const c of clients) fms.add(fmOf(c));
        return { ...field, options: options.filter((o) => fms.has(norm(o.value))) };
      }
      case 'billing_entity':
      case 'fields.21. Comp':
        return { ...field, options: options.filter((o) => f.entities.includes(o.value.trim().toUpperCase())) };
      default:
        return field;
    }
  });
}

/** Every live client record, split by whether a By-entity person sees it; null
    when the person is not limited. */
async function splitClients(actor: ActingPrincipal): Promise<{ mine: string[]; other: string[] } | null> {
  const p = new Params();
  const inEntity = clientInEntitySql(actor, p);
  if (!inEntity) return null;
  const r = await query<{ v: string; mine: boolean }>(`SELECT c.name AS v, ${inEntity} AS mine FROM client c WHERE c.deleted_at IS NULL`, p.values);
  return { mine: r.rows.filter((c) => c.mine).map((c) => c.v), other: r.rows.filter((c) => !c.mine).map((c) => c.v) };
}

/** A test for client names in any list: true for everything when the person is
    not limited, and for a blank name (it names no client). */
export async function clientNameFilter(actor: ActingPrincipal | undefined): Promise<(name: string | null | undefined) => boolean> {
  const split = actor ? await splitClients(actor) : null;
  if (!split) return () => true;
  const mine = new Set(split.mine.map(norm));
  return (name) => !name?.trim() || mine.has(norm(name));
}

/** The catalogue's fields as `actor` should be offered them (unchanged for
    anyone who is not on By entity). */
export async function fieldsForActor(actor: ActingPrincipal, fields: FieldCatalogue['fields']): Promise<FieldCatalogue['fields']> {
  const entities = entityOnlyScope(actor);
  const split = await splitClients(actor);
  if (!entities || !split) return fields;
  const p = new Params();
  const fmKey = p.add(FM_KEY);
  const scope = woScopeSql(actor, p) ?? 'TRUE';
  const seen = await query<{ client: string | null; fm: string | null }>(
    `SELECT DISTINCT t.client, t.fields ->> ${fmKey}::text AS fm FROM task t WHERE t.deleted_at IS NULL AND ${scope}`,
    p.values,
  );
  return narrowOptionsToEntities(fields, {
    entities,
    clients: split.mine,
    otherClients: split.other,
    seenClients: seen.rows.flatMap((r) => (r.client ? [r.client] : [])),
    seenFms: seen.rows.flatMap((r) => (r.fm ? [r.fm] : [])),
  });
}
