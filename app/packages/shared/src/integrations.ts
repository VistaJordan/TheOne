// 0074 · Admin › Integrations — everything OBI connects to, each with
// one switch.
//
// The list is fixed in code (a connector is code), the switch is a row per
// key in `integration_setting`. Turning one off makes every code path that
// uses the connector refuse with a clear reason — the Call button, the Quo
// webhook, the Ecotrak sync, the SharePoint filing, the assistant, outgoing
// email, uploads — while the keys and secrets stay where they are, in the
// server's environment. Turning it back on needs nothing else.
//
// `configured` is a different question from `enabled`: a connector may be on
// yet have no credentials (shown as "not configured", with what is missing),
// or be configured yet switched off.

export const INTEGRATION_KEYS = [
  'quo',
  'ecotrak',
  'ecotrak_outbound',
  'servicechannel',
  'corrigo',
  'sharepoint',
  'claude',
  'mcp',
  'email',
  'email_escalations',
  'blob',
  'entra',
  'clickup',
  'clickup_inbound',
  'google_maps',
  'teams',
  'teams_nte_reaction',
  'teams_nte_reply',
  'teams_payments',
  'email_intake_7eleven',
  'email_intake_servicechannel',
  'email_intake_openwrench',
  'email_intake_trulieve',
  'email_intake_corrigo',
  'email_intake_seamgo',
] as const;
export type IntegrationKey = (typeof INTEGRATION_KEYS)[number];

export type IntegrationGroup = 'clients' | 'email_intake' | 'team' | 'communications' | 'ai' | 'files' | 'platform';
export const INTEGRATION_GROUPS: readonly IntegrationGroup[] = ['clients', 'email_intake', 'team', 'communications', 'ai', 'files', 'platform'];
export const INTEGRATION_GROUP_LABELS: Record<IntegrationGroup, string> = {
  clients: 'Client systems',
  email_intake: 'Work orders by email',
  team: 'Team tools',
  communications: 'Calls, texts and email',
  ai: 'AI',
  files: 'Files',
  platform: 'Platform',
};

export interface IntegrationDef {
  key: IntegrationKey;
  name: string;
  vendor: string;
  group: IntegrationGroup;
  /** What it does for the team, in one or two sentences. */
  summary: string;
  /** What stops when the switch is off. */
  off_means: string;
  /** File name under /brand/integrations/. */
  logo: string;
  /** The connector exists in code. False = listed for the switch to be
      remembered, nothing reads it yet. */
  built: boolean;
  /** Cannot be switched off from inside the app. */
  locked?: boolean;
  /** Cannot be switched ON from inside the app (the code that would run
      does not exist yet). The reason is shown on the switch. */
  locked_off?: string;
  /** What the switch reads when nobody has set it, or when the setting
      cannot be read. Omitted = on (the 0074 rule). False for anything that
      talks to a client's system: if in doubt it stays off. */
  default_on?: boolean;
  /** A switch of another connector, drawn inside that one's panel and not as
      a row of its own (Elise, 2026-12-27). */
  part_of?: IntegrationKey;
}

// 0171 · Email intake: one switch per source, each OFF until turned on (a
// client's email is read and labelled in a shared mailbox). The rules per
// source are in emailIntake.ts.
function emailIntake(key: IntegrationKey, name: string, vendor: string, logo: string, what: string): IntegrationDef {
  return {
    key,
    name: `${name} emails`,
    vendor,
    group: 'email_intake',
    summary: `${what} New ones land in Incoming Work Orders with the fields filled from the email and no assignee; the email itself is kept on the work order.`,
    off_means: 'Those emails are not read: they wait in the mailbox, untouched, and are picked up when it is back on.',
    logo,
    built: true,
    default_on: false,
  };
}

export const INTEGRATIONS: IntegrationDef[] = [
  {
    key: 'ecotrak',
    name: 'Ecotrak → OBI',
    vendor: 'Ecotrak',
    group: 'clients',
    summary:
      'A work order comes into OBI when it is accepted on Ecotrak, within a minute or straight away with Sync now; one still waiting to be accepted there (or rejected) is not added, and neither is one accepted before this switch was last turned on. It arrives with no dispatcher, under Unassigned on Incoming Work Orders, with Comp SFM, the Trade, the Due Date (the ETA on Ecotrak), the store name, the description as Problem / Type / Asset and the account team of the client filled, and with the Ecotrak sheet (details and photos) and the files attached on Ecotrak on its Drive tab. Every later change made on Ecotrak (status, NTE, description, site, asset…) follows. Read only: OBI never changes anything on Ecotrak, so clients see nothing.',
    off_means:
      'OBI does not contact Ecotrak at all, not even to sign in: no new or changed work orders arrive. Work orders already here stay as they are, and the Ecotrak checks on a status change keep reading what is on file.',
    logo: 'ecotrak.png',
    built: true,
    default_on: false,
  },
  {
    key: 'ecotrak_outbound',
    name: 'OBI → Ecotrak',
    vendor: 'Ecotrak',
    group: 'clients',
    summary:
      'Changes made in OBI (status, ETA, notes) sent back to Ecotrak, where the client sees them. Not connected yet: OBI has no code that can write to Ecotrak.',
    off_means: 'Nothing is ever sent to Ecotrak. This is the only state today.',
    logo: 'ecotrak.png',
    built: false,
    default_on: false,
    locked_off: 'Not connected yet: it is built and tested on Ecotrak\'s test system first, then turned on at go-live.',
  },
  {
    key: 'servicechannel',
    name: 'ServiceChannel',
    vendor: 'ServiceChannel',
    group: 'clients',
    summary: 'Work orders and client messages for the sites that run on ServiceChannel.',
    off_means: 'Nothing yet: the connector is not built. The switch is remembered for when it is.',
    logo: 'servicechannel.png',
    built: false,
  },
  {
    key: 'corrigo',
    name: 'Corrigo',
    vendor: 'Corrigo (JLL)',
    group: 'clients',
    summary: 'Work orders and client messages for the sites that run on Corrigo.',
    off_means: 'Nothing yet: the connector is not built. The switch is remembered for when it is.',
    logo: 'corrigo.png',
    built: false,
  },
  emailIntake('email_intake_7eleven', '7-Eleven', 'ServiceNow · 7-eleven@seamlessfm.com', 'gmail.png', 'Every "has been dispatched" email 7-Eleven\'s ServiceNow sends to 7-eleven@seamlessfm.com becomes a work order, no label needed.'),
  emailIntake('email_intake_servicechannel', 'ServiceChannel', 'ServiceChannel · contact@seamlessfm.com', 'servicechannel.png', 'ServiceChannel service requests labelled Entramos in contact@seamlessfm.com become work orders, read from the TN….htm file attached.'),
  emailIntake('email_intake_openwrench', 'OpenWrench', 'OpenWrench · contact@seamlessfm.com', 'gmail.png', 'OpenWrench "Awaiting Confirmation" requests labelled Entramos in contact@seamlessfm.com become work orders.'),
  emailIntake('email_intake_trulieve', 'Trulieve', 'Accelix · contact@seamlessfm.com', 'gmail.png', 'Trulieve\'s Accelix "New Assignment for WO" emails labelled Entramos in contact@seamlessfm.com become work orders, with the pdf they carry.'),
  emailIntake('email_intake_corrigo', 'Corrigo', 'CorrigoPro · contact@seamlessfm.com', 'corrigo.png', 'CorrigoPro work order alerts labelled Entramos in contact@seamlessfm.com become work orders.'),
  emailIntake('email_intake_seamgo', 'SeamGo', 'SeamGo · contact@seamlessfm.com', 'gmail.png', 'SeamGo work order emails (Sun Holdings, Riser Fitness, Portland Leather) labelled Entramos in contact@seamlessfm.com become work orders.'),
  {
    key: 'clickup',
    name: 'ClickUp',
    vendor: 'ClickUp',
    group: 'team',
    summary: "Every new work order is created in the team's ClickUp List, and every change made in OBI (status, cost, any mapped field) follows it there. One-way: OBI is the source of truth.",
    off_means: 'Nothing is sent, and what happens while it is off is skipped for good: turning it back on carries on from that moment. Work orders received while it is off are never created in ClickUp.',
    logo: 'clickup.png',
    built: true,
  },
  {
    key: 'clickup_inbound',
    name: 'ClickUp → OBI',
    vendor: 'ClickUp',
    group: 'team',
    summary:
      "What Yoda does on ClickUp comes back: when a task's 34. Cost changes there, OBI's Cost takes ClickUp's figure, and each payment Yoda posts (\"PPR: …\" from Ion) is filed as a paid payment on the work order. A finished task reopened there is reopened in OBI too, or created when OBI does not have it. A task moved to Ready to Invoice, Invoiced Not Paid or Invoiced there moves the work order in OBI to the same status; one moved to Invoiced Not Paid that OBI does not have is created with all its fields (for the FMs and Comps ticked below). When someone removes the flag of a task whose work order is Ops Completed, the work order goes back to Done, on hold. The audit trail says it came from ClickUp.",
    off_means:
      'Nothing is read back from ClickUp: a cost, a payment, a reopened task or an invoicing status there stays in ClickUp. Turning it back on takes the next change; nothing posted while it was off is read.',
    logo: 'clickup.png',
    built: true,
    default_on: false,
  },
  {
    key: 'google_maps',
    name: 'Google Maps',
    vendor: 'Google Maps Platform',
    group: 'team',
    summary:
      'Address suggestions as an address is typed on Add work order, on a draft and on the work order itself, so a wrong address from a client is caught against the map; and the point on the map sent with an address to ClickUp.',
    off_means:
      'Nothing is sent to Google. The Address box is a plain text box again (City, State and Zip Code still fill from what is typed), and addresses going to ClickUp wait without their map point until it is back on.',
    logo: 'google-maps.png',
    built: true,
  },
  {
    key: 'quo',
    name: 'Quo',
    vendor: 'Quo (formerly OpenPhone)',
    group: 'communications',
    summary: 'Calls and texts from a work order, the sign-off sheet texted to the technician, and the call transcripts the AI quote draft reads — pushed by Quo for calls placed here, or fetched from Quo for a call picked under Import transcript.',
    off_means: 'Send to tech and texting stop, Import transcript › From a Quo call cannot look calls up, and every event Quo sends (calls, transcripts, signed sheets coming back) is refused until it is back on.',
    logo: 'quo.png',
    built: true,
  },
  {
    key: 'teams',
    name: 'Microsoft Teams',
    vendor: 'Microsoft 365',
    group: 'communications',
    summary:
      'Check-ins and check-outs posted to Teams group chats with their notes, each from the account of the person who did it. Every group has its own switch, company and hours.',
    off_means: "Nothing is posted to any group, whatever the groups' own switches say. Check-ins and check-outs work as usual.",
    logo: 'microsoft.png',
    built: true,
  },
  // Elise, 2026-12-27 · the manager's answer on the NTE increase message: two
  // switches inside the Microsoft Teams panel, off until turned on.
  {
    key: 'teams_nte_reaction',
    name: 'Managers’ reaction',
    vendor: 'Microsoft Teams',
    group: 'communications',
    part_of: 'teams',
    summary:
      'When a manager decides an NTE increase in OBI, the request in the Teams group gets their reaction, from their own account: a thumbs up for Mark as correct, an X for Send back to dispatcher. Only requests sent from OBI get one. The manager has to be in the group.',
    off_means: 'No reaction is added on Teams. The decision is saved in OBI and the dispatcher is told as usual.',
    logo: 'microsoft.png',
    built: true,
    default_on: false,
  },
  {
    key: 'teams_nte_reply',
    name: 'Managers’ reply',
    vendor: 'Microsoft Teams',
    group: 'communications',
    part_of: 'teams',
    summary:
      'The note a manager writes when deciding an NTE increase in OBI is posted as a reply to the request in the Teams group, from their own account. With no note, nothing is posted. Only requests sent from OBI get one. The manager has to be in the group.',
    off_means: 'No reply is posted on Teams. The dispatcher still gets the note in OBI.',
    logo: 'microsoft.png',
    built: true,
    default_on: false,
  },
  // 0275 (Elise, 2026-12-27) · payments are requested in Yoda; the request is
  // read off the team's Teams group.
  {
    key: 'teams_payments',
    name: 'Payment requests from Teams',
    vendor: 'Microsoft Teams',
    group: 'communications',
    summary:
      'Each payment request (PPR) posted in the Seamless payment group is shown on its work order, under Finances, within a minute or two: Requested, then Pending (a clock), Approved (a thumbs up) or Refused (a stop sign or an X) as the group reacts, and Paid once the payment comment is on ClickUp. The materials somebody paid for directly are shown too. It is for information: nothing is paid from it and the cost does not change. Starts with the requests posted after it is turned on.',
    off_means: 'The group is not read and the requests are not shown on work orders. Payments coming from ClickUp are filed as usual. Turning it back on catches up on what was posted meanwhile.',
    logo: 'microsoft.png',
    built: true,
    default_on: false,
  },
  {
    key: 'email',
    name: 'Outgoing email',
    vendor: 'Gmail (Google Workspace)',
    group: 'communications',
    summary: 'Client Updates sent by email from the shared mailbox contact@seamlessfm.com, through Gmail.',
    off_means: 'Scheduled and one-off sends fail with a clear reason and nothing is queued to go out later.',
    logo: 'gmail.png',
    built: true,
  },
  {
    key: 'email_escalations',
    name: 'Escalation emails',
    vendor: 'Gmail (Google Workspace) mailbox',
    group: 'communications',
    summary: 'An email forwarded from the Gmail mailbox to the webhook marks its work order as Escalated and pins it in the inbox.',
    off_means: 'The webhook refuses every email until it is back on; nothing is marked.',
    logo: 'gmail.png',
    built: true,
  },
  {
    key: 'claude',
    name: 'Claude',
    vendor: 'Anthropic',
    group: 'ai',
    summary: 'The assistant panel and the quote drafted from a call transcript.',
    off_means: 'The assistant says it is switched off and no quote draft can be generated.',
    logo: 'claude.png',
    built: true,
  },
  {
    key: 'mcp',
    name: 'AI connector',
    vendor: 'Claude and ChatGPT',
    group: 'ai',
    summary:
      'People connect their own Claude or ChatGPT to OBI and ask it for answers, charts and slides from OBI data. It only reads, and it sees what the person sees. Nobody can connect until a super admin turns it on for them in Users.',
    off_means: 'No app can read anything and nobody can connect a new one. Who is allowed is kept, so turning it back on resumes the connections.',
    logo: 'claude.png',
    built: true,
    default_on: false,
  },
  {
    key: 'sharepoint',
    name: 'SharePoint',
    vendor: 'Microsoft 365',
    group: 'files',
    summary: "A folder per client and per work order in the team's SharePoint library, with approved photos and files copied in.",
    off_means: 'No folders are created and no files are copied, whatever the three switches in Settings say. Folders already made keep their links.',
    logo: 'sharepoint.png',
    built: true,
  },
  {
    key: 'blob',
    name: 'File storage',
    vendor: 'Vercel Blob',
    group: 'files',
    summary: 'Where photos, files and sign-off sheets are kept.',
    off_means: 'Uploads and new sign-off sheets are off. Files already stored still open.',
    logo: 'vercel.png',
    built: true,
  },
  {
    key: 'entra',
    name: 'Microsoft sign-in',
    vendor: 'Microsoft Entra ID',
    group: 'platform',
    summary: "Who can sign in, by the company's Microsoft accounts.",
    off_means: 'Cannot be switched off from inside the app: it is how everyone gets in.',
    logo: 'microsoft.png',
    built: true,
    locked: true,
  },
];

export const INTEGRATION_BY_KEY: Record<IntegrationKey, IntegrationDef> = Object.fromEntries(
  INTEGRATIONS.map((d) => [d.key, d]),
) as Record<IntegrationKey, IntegrationDef>;

export const INTEGRATIONS_PERM_KEY = 'admin/integrations';

export interface IntegrationStatus extends IntegrationDef {
  enabled: boolean;
  /** Credentials / connection present on the server. */
  configured: boolean;
  /** One line: what is set, or what is missing. */
  configured_note: string;
  changed_by: { id: string; name: string } | null;
  changed_at: string | null;
}

export interface IntegrationsResponse {
  items: IntegrationStatus[];
  can: { edit: boolean };
}

// ── ClickUp (0078) ───────────────────────────────────────────────────────────
// The setup panel under the ClickUp row: which List new work orders land in,
// which of our fields goes to which ClickUp field, and how the queue is doing.

/** Where one of our fields can go on the ClickUp task. */
export type ClickUpTarget =
  | 'none'
  | 'name'
  | 'description'
  | 'status'
  | 'priority'
  | 'assignees'
  | 'due_date'
  | 'start_date'
  | 'tags'
  | 'custom';

export const CLICKUP_NATIVE_TARGETS: { value: Exclude<ClickUpTarget, 'none' | 'custom'>; label: string }[] = [
  { value: 'name', label: 'Task name' },
  { value: 'description', label: 'Description' },
  { value: 'status', label: 'Status' },
  { value: 'priority', label: 'Priority' },
  { value: 'assignees', label: 'Assignees' },
  { value: 'due_date', label: 'Due date' },
  { value: 'start_date', label: 'Start date' },
  // 0236 · the task's tags (the Parts tab's Tags): only what OBI added or removed goes.
  { value: 'tags', label: 'Tags' },
];

/** ClickUp field types a value can be written to. Formula, progress,
    relationship, attachment, button and location fields are read-only or
    need data we do not hold. */
export const CLICKUP_WRITABLE_TYPES: readonly string[] = [
  'drop_down',
  'labels',
  'text',
  'short_text',
  'number',
  'currency',
  'date',
  'checkbox',
  'email',
  'url',
  'phone',
  'users',
  'emoji',
  'location',
];

/** Which ClickUp field types fit one of our value types — the mapping
    dropdown offers only these. Text fits anything (written as text). */
export function clickUpFits(ourType: string, cuType: string): boolean {
  if (!CLICKUP_WRITABLE_TYPES.includes(cuType)) return false;
  // A map location (0132): only a written address goes there, placed on the
  // map by the sync (services/addressGeo.ts).
  if (cuType === 'location') return ourType === 'text';
  if (cuType === 'text' || cuType === 'short_text') return true;
  switch (ourType) {
    case 'number':
    case 'money':
      return cuType === 'number' || cuType === 'currency' || cuType === 'emoji';
    case 'date':
    case 'datetime':
      return cuType === 'date';
    case 'boolean':
      return cuType === 'checkbox';
    case 'select':
      return cuType === 'drop_down' || cuType === 'labels' || cuType === 'users';
    case 'users':
      return cuType === 'users';
    default:
      return ['email', 'url', 'phone', 'drop_down', 'labels'].includes(cuType);
  }
}

export interface ClickUpFieldDef {
  id: string;
  name: string;
  type: string;
  options?: { id: string; name: string }[];
}

export interface ClickUpMapRow {
  /** Our key: 'title', 'status', … or 'fields.<bag key>'. */
  source: string;
  label: string;
  /** Our value type, to say what a ClickUp field can take. */
  type: string;
  target: ClickUpTarget;
  cu_field_id: string | null;
  /** True when nobody has chosen yet and this is the match by name. */
  automatic: boolean;
  /** Something that will stop a value going through (an option ClickUp lacks…). */
  warning: string | null;
}

export interface ClickUpProblem {
  task_id: string;
  wo_number: string;
  error: string;
  at: string | null;
  attempts: number;
}

export interface ClickUpOverview {
  enabled: boolean;
  token_set: boolean;
  list: { id: string; name: string | null; url: string | null } | null;
  fetched_at: string | null;
  sync_from: string | null;
  last_run_at: string | null;
  last_run_note: string | null;
  /** skipped = arrived while the switch was off: never sent (0080; none
      since 0165). legacy = here before the switch went on and not changed
      since: its task is looked up on its first change (0165). */
  counts: { linked: number; waiting: number; skipped: number; matched: number; failing: number; legacy: number };
  /** 0165 · OBI's copy of every task in the ClickUp space (old work orders
      are found in it). */
  index: { complete: boolean; tasks: number };
  /** 0081 · look for the work order in ClickUp (created in the last N days)
      before creating it; 0 = off. */
  dedupe_days: number;
  problems: ClickUpProblem[];
  cu_fields: ClickUpFieldDef[];
  /** Our statuses ClickUp's List does not have (a push to them fails). */
  missing_statuses: string[];
  /** Our people with no ClickUp member of the same email. */
  unmatched_people: string[];
  map: ClickUpMapRow[];
  can: { edit: boolean };
}

// ── 0164 · ClickUp sync monitor ──────────────────────────────────────────
// Per work order and per mapped field: is OBI's value in the ClickUp task?
// Rows are `clickup_field_check` in the database.

export type ClickUpCheckState = 'ok' | 'waiting' | 'not_sent' | 'refused' | 'differs' | 'not_read' | 'no_task' | 'held';

export const CLICKUP_CHECK_STATES: ClickUpCheckState[] = ['not_sent', 'refused', 'differs', 'no_task', 'waiting', 'not_read', 'held', 'ok'];

/** The states a Teams alert is sent for (differs only when the setting says so). */
export const CLICKUP_CHECK_PROBLEM_STATES: ClickUpCheckState[] = ['not_sent', 'refused', 'differs', 'no_task'];

export const CLICKUP_CHECK_STATE_LABEL: Record<ClickUpCheckState, string> = {
  ok: 'In ClickUp',
  waiting: 'Waiting for the sync',
  not_sent: 'Not sent to ClickUp',
  refused: 'ClickUp refused it',
  differs: 'Different in ClickUp',
  not_read: 'Not read yet',
  no_task: 'No ClickUp task',
  held: 'Held on purpose',
};

export const CLICKUP_CHECK_STATE_HINT: Record<ClickUpCheckState, string> = {
  ok: 'ClickUp holds the value OBI holds.',
  waiting: 'Different for now; the sync has until the alert delay to send it.',
  not_sent: 'OBI changed the value and the sync never sent it.',
  refused: 'ClickUp would not take the value (an option or a member it lacks, a field missing from the List).',
  differs: 'OBI sent the value, but ClickUp shows something else (changed in ClickUp, or not applied).',
  not_read: 'The ClickUp task has not been read back yet.',
  no_task: 'The work order has no ClickUp task.',
  held: 'Not sent yet on purpose: waiting for acceptance in Incoming Work Orders, or here before ClickUp was switched on and not changed since.',
};

export interface ClickUpCheckRow {
  task_id: string;
  wo_number: string;
  target_key: string;
  label: string;
  cu_field_name: string | null;
  obi_value: string | null;
  clickup_value: string | null;
  state: ClickUpCheckState;
  detail: string | null;
  problem_since: string | null;
  alerted_at: string | null;
  clickup_read_at: string | null;
  checked_at: string;
  clickup_url: string | null;
}

export interface ClickUpMonitorAlert {
  id: string;
  sent_at: string;
  kind: 'alert' | 'test';
  status: 'sent' | 'failed';
  wo_count: number;
  row_count: number;
  error: string | null;
}

export interface ClickUpMonitorOverview {
  enabled: boolean;
  /** Token, List and a first sync: there is something to check. */
  ready: boolean;
  sync_from: string | null;
  last_check_at: string | null;
  last_check_note: string | null;
  setting: {
    webhook_set: boolean;
    /** Host and the last characters of the Teams link, never the whole link. */
    webhook_masked: string | null;
    alert_after_minutes: number;
    alert_differs: boolean;
  };
  work_orders: number;
  counts: Record<ClickUpCheckState, number>;
  /** Fields with the most problems, worst first. */
  by_field: { label: string; problems: number }[];
  rows: ClickUpCheckRow[];
  /** More rows matched than were sent. */
  truncated: boolean;
  alerts: ClickUpMonitorAlert[];
  can: { edit: boolean };
}

/** The error code every refused call carries when its connector is off. */
export const INTEGRATION_OFF = 'INTEGRATION_OFF';

// ── Ecotrak → OBI (0079) ─────────────────────────────────────────────────
// The panel under the Ecotrak row: is it set up, when did it last look, and
// what did that look bring in. Read only against Ecotrak, always.

export interface EcotrakRun {
  at: string;
  trigger: 'cron' | 'manual' | 'webhook';
  ok: boolean;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  /** One line for the panel: what happened, or why it stopped. */
  note: string;
  errors: string[];
}

export interface EcotrakOverview {
  enabled: boolean;
  /** The four ECOTRAK_* settings are on the server (values never leave it). */
  credentials_set: boolean;
  connection: string | null;
  last_synced_at: string | null;
  last_run: EcotrakRun | null;
  /** Work orders that came from Ecotrak and are tied to it. */
  linked: number;
  /** 0114 · Ecotrak calling us: what is registered and when it last called. */
  webhooks?: {
    url: string | null;
    registered: Array<{ action: string; registered_at: string }>;
    last_delivery_at: string | null;
    deliveries_24h: number;
  };
  /** 0223 · every field the sync writes, with its switch. */
  fields?: import('./ecotrakFieldSwitches').EcotrakFieldSwitchRow[];
  can: { edit: boolean };
}
