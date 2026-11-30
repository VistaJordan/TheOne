/** Status colours by stage (Elise, 2026-11-30: "the colours of everything"
    must match the calmer-layout mockup). Every status in a stage shares one
    soft colour, drawn from the `--tone-*` tokens (theme/tokens.css), so the
    colour picker per status in Admin › Custom fields › Statuses no longer
    decides the pill. A status added later falls back on its group. */
export type StatusTone = 'open' | 'quote' | 'approval' | 'sched' | 'site' | 'parts' | 'done' | 'off';

const BY_NAME: Record<string, StatusTone> = {
  'open': 'open',
  'return trip needed': 'open',
  'assessment sched': 'sched',
  'job sched': 'sched',
  'pm sched': 'sched',
  'approved': 'sched',
  'on site (assessment)': 'site',
  'on site (job)': 'site',
  'waiting for quote': 'quote',
  'quote ready': 'quote',
  'waiting for advice': 'approval',
  'waiting for approval': 'approval',
  'please order parts': 'parts',
  'waiting for parts': 'parts',
  'ready to invoice': 'done',
  'done / incurred': 'done',
  'invoiced not paid': 'off',
  'invoiced': 'off',
  'cancelled / postponed': 'off',
};

const BY_GROUP: Record<string, StatusTone> = {
  open: 'open',
  active: 'site',
  pending: 'approval',
  done: 'done',
  closed: 'off',
};

export function statusTone(name: string, group?: string | null): StatusTone {
  return BY_NAME[name.trim().toLowerCase()] ?? (group ? BY_GROUP[group] : undefined) ?? 'open';
}

/** The stage's strong colour, for the small status circles and dots (the
    same in both themes, like the swatches they replace). */
export const TONE_SOLID: Record<StatusTone, string> = {
  open: '#939393',
  quote: '#fe9339',
  approval: '#9050e9',
  sched: '#2e844a',
  site: '#0176d3',
  parts: '#dd7a01',
  done: '#2e844a',
  off: '#747474',
};

export function statusToneSolid(name: string, group?: string | null): string {
  return TONE_SOLID[statusTone(name, group)];
}
