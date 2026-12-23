/* What Ecotrak → OBI brings in — the work orders, their comments, files,
 * site / asset records and acceptance, then field by field — each with its own switch
 * (migration 0223, Elise 2026-12-09). Admin › Integrations › Ecotrak lists
 * them; a switch that is off means the sync leaves that field as it stands on
 * the work order (no write on create, none on a refresh, no audit row). Every
 * field is on by default except OBI's Status (2026-12-02: a work order from
 * Ecotrak starts Open and the sync never moves it); turning Status on brings
 * back the old rule — a new work order starts in the status Ecotrak's maps to,
 * and a change of Ecotrak's status moves ours.
 *
 * Pure: the ingest (apps/api/src/modules/integrations/ecotrak/ingest.ts)
 * reads the switches through `services/ecotrakFieldSwitches.ts`.
 */

/** How the sync writes a field. */
export type EcotrakFieldMode =
  /** Ecotrak's value on create and on every refresh (a blank there never empties ours). */
  | 'follows'
  /** Written only while the field is empty, and only before a dispatcher is assigned. */
  | 'fills_empty'
  /** Written once, when the work order is created. */
  | 'once'
  /** Something the sync does when it happens on Ecotrak (not a field). */
  | 'event';

/** The two parts of the list on the panel. */
export type EcotrakFieldGroup = 'records' | 'fields';

export const ECOTRAK_FIELD_SWITCH_KEYS = [
  'new_work_orders',
  'comments',
  'sheet',
  'files',
  'site_asset',
  'acceptance',
  'status',
  'ecotrak_id',
  'ecotrak_status',
  'portal_type',
  'client',
  'store',
  'title',
  'description',
  'address',
  'nte',
  'priority',
  'asset',
  'category',
  'requested_by',
  'po',
  'subtrade',
  'date_created',
  'trade',
  'comp',
  'received',
  'due',
  'team',
] as const;
export type EcotrakFieldSwitchKey = (typeof ECOTRAK_FIELD_SWITCH_KEYS)[number];

export interface EcotrakFieldDef {
  key: EcotrakFieldSwitchKey;
  /** The OBI field(s) written, as the screens name them. */
  label: string;
  /** Where the value comes from on Ecotrak. */
  from: string;
  mode: EcotrakFieldMode;
  group: EcotrakFieldGroup;
  default_on: boolean;
  /** Cannot be turned off: the sync needs it. */
  locked?: boolean;
  note?: string;
}

type Def = Omit<EcotrakFieldDef, 'group'>;
const RECORDS: readonly Def[] = [
  {
    key: 'new_work_orders',
    label: 'New work orders',
    from: 'A work order accepted on Ecotrak',
    mode: 'event',
    default_on: true,
    note: 'Off: nothing new is created in OBI; work orders already here still follow the switches below.',
  },
  {
    key: 'comments',
    label: 'Comments',
    from: 'Work order notes (new and edited)',
    mode: 'follows',
    default_on: true,
    note: 'Filed as client-visible messages on the Messages tab.',
  },
  { key: 'sheet', label: 'Ecotrak work order sheet (PDF)', from: 'Details + up to 4 pictures', mode: 'once', default_on: true, note: 'Filed on the Drive tab, From client.' },
  { key: 'files', label: 'Photos and files', from: 'The work order’s documents (first 8)', mode: 'once', default_on: true, note: 'Filed on the Drive tab, From client.' },
  { key: 'site_asset', label: 'Site and asset records', from: 'Location and asset', mode: 'follows', default_on: true, note: 'The work order is tied to the site and asset records the sync keeps.' },
  {
    key: 'acceptance',
    label: 'Acceptance in Incoming',
    from: 'Accepted / rejected on Ecotrak',
    mode: 'event',
    default_on: true,
    note: 'Closes the work order’s open acceptance in Incoming Work Orders.',
  },
];

const FIELDS: readonly Def[] = [
  {
    key: 'status',
    label: 'Status',
    from: 'Ecotrak status, mapped to ours',
    mode: 'follows',
    default_on: false,
    note: 'Off: a work order from Ecotrak starts Open and its status is never moved by the sync.',
  },
  { key: 'ecotrak_id', label: 'Ecotrak ID', from: 'Work order id', mode: 'follows', default_on: true, locked: true, note: 'How OBI and ClickUp find the work order.' },
  { key: 'ecotrak_status', label: 'Ecotrak Status', from: 'Ecotrak status, as Ecotrak writes it', mode: 'follows', default_on: true, locked: true, note: 'Read by the Ecotrak status checks.' },
  { key: 'portal_type', label: 'Client Portal Type', from: '“Ecotrak”', mode: 'follows', default_on: true },
  { key: 'client', label: 'Client', from: 'Customer name (under our client record’s name)', mode: 'follows', default_on: true },
  { key: 'store', label: 'Store', from: 'Location name (else store number)', mode: 'follows', default_on: true },
  { key: 'title', label: 'Title', from: 'Problem type (else description), first line', mode: 'follows', default_on: true },
  { key: 'description', label: 'WO Description', from: 'Problem / Type / Asset', mode: 'follows', default_on: true },
  { key: 'address', label: 'Address, City, State, Zip Code', from: 'Location address', mode: 'follows', default_on: true },
  { key: 'nte', label: 'Client NTE', from: 'NTE (the raised one when there is one)', mode: 'follows', default_on: true, note: 'On: nobody else can change the NTE of an Ecotrak work order.' },
  { key: 'priority', label: 'Priority', from: 'Priority type', mode: 'follows', default_on: true },
  { key: 'asset', label: 'Asset', from: 'Asset type', mode: 'follows', default_on: true },
  { key: 'category', label: 'Category', from: 'Category type', mode: 'follows', default_on: true },
  { key: 'requested_by', label: 'Requested By', from: 'Requested by', mode: 'follows', default_on: true },
  { key: 'po', label: 'PO', from: 'Purchase order', mode: 'follows', default_on: true },
  { key: 'subtrade', label: 'Subtrade', from: 'Trade (our trade map)', mode: 'follows', default_on: true },
  { key: 'date_created', label: 'Date Created', from: 'When we accepted it', mode: 'once', default_on: true },
  { key: 'trade', label: 'Trade', from: 'Trade (our trade map, else Handyman)', mode: 'fills_empty', default_on: true },
  { key: 'comp', label: 'Comp', from: '“SFM”', mode: 'fills_empty', default_on: true },
  { key: 'received', label: 'Received on', from: 'When the client assigned it to us', mode: 'fills_empty', default_on: true },
  { key: 'due', label: 'Due Date', from: 'Current ETA', mode: 'fills_empty', default_on: true },
  { key: 'team', label: 'AM, TL, ATL', from: 'The client’s account team', mode: 'fills_empty', default_on: true },
];

export const ECOTRAK_FIELDS: readonly EcotrakFieldDef[] = [
  ...RECORDS.map((d) => ({ ...d, group: 'records' as const })),
  ...FIELDS.map((d) => ({ ...d, group: 'fields' as const })),
];

export const ECOTRAK_FIELD_MODE_LABEL: Record<EcotrakFieldMode, string> = {
  follows: 'Follows Ecotrak',
  fills_empty: 'Fills when empty',
  once: 'Once, when created',
  event: 'When it happens on Ecotrak',
};

export const ECOTRAK_FIELD_GROUP_LABEL: Record<EcotrakFieldGroup, string> = {
  records: 'Work orders, comments and files',
  fields: 'Fields',
};

export type EcotrakFieldSwitches = Record<EcotrakFieldSwitchKey, boolean>;

export function isEcotrakFieldSwitchKey(k: string): k is EcotrakFieldSwitchKey {
  return (ECOTRAK_FIELD_SWITCH_KEYS as readonly string[]).includes(k);
}

/** The switches in force: a stored value, else the field's default; a locked field is always on. */
export function resolveEcotrakFieldSwitches(stored: Partial<Record<string, boolean>>): EcotrakFieldSwitches {
  const out = {} as EcotrakFieldSwitches;
  for (const f of ECOTRAK_FIELDS) {
    const v = stored[f.key];
    out[f.key] = f.locked ? true : typeof v === 'boolean' ? v : f.default_on;
  }
  return out;
}

/** Which switch governs each bag key the ingest writes. */
export const ECOTRAK_BAG_KEY_SWITCH: Record<string, EcotrakFieldSwitchKey> = {
  'Client Portal Type': 'portal_type',
  'Ecotrak ID': 'ecotrak_id',
  'Ecotrak Status': 'ecotrak_status',
  Store: 'store',
  Asset: 'asset',
  Category: 'category',
  'Requested By': 'requested_by',
  PO: 'po',
  Subtrade: 'subtrade',
  'Date Created': 'date_created',
  '17. Address': 'address',
  'Street Address': 'address',
  City: 'address',
  State: 'address',
  'Zip Code': 'address',
  Client: 'client',
  '35. WO Description': 'description',
  Trade: 'trade',
  '21. Comp': 'comp',
  'Date-Time Received': 'received',
  'Due Date': 'due',
  AM: 'team',
  TL: 'team',
  ATL: 'team',
};

/** The bag patch with every key whose switch is off left out (keys no switch names are kept). */
export function ecotrakSwitchedBag(bag: Record<string, unknown>, on: EcotrakFieldSwitches): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(bag)) {
    const sw = ECOTRAK_BAG_KEY_SWITCH[k];
    if (sw && !on[sw]) continue;
    out[k] = v;
  }
  return out;
}

export interface EcotrakFieldSwitchRow extends EcotrakFieldDef {
  on: boolean;
}
