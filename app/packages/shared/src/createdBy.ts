// Created by (Elise, 2026-11-30, no migration). Who raised a work order, read
// from its own `created` activity row: the actor, whether that actor is a
// person or a service principal (Ecotrak sync, Planned maintenance, a rule
// later on), and the `source` the creating path wrote into `after`. Pure: the
// API reads the row, the screens and the list column print it through here.

/** The catalogue key of the computed list column. */
export const CREATED_BY_KEY = 'created_by';

export interface WoCreatedBy {
  /** The principal who signed the `created` row; null when the row is absent
      (a work order loaded before the log existed). */
  name: string | null;
  /** 'service' = a system actor: an integration, a schedule, an automation. */
  kind: 'human' | 'service' | null;
  /** `after.source` of the `created` row: manual · intake · import · ecotrak ·
      planned_maintenance …; null when the row did not say. */
  source: string | null;
  /** When the work order was created (ISO). */
  at: string | null;
}

/** How each creating path reads on screen. */
export const CREATED_SOURCE_LABEL: Record<string, string> = {
  manual: 'Add work order',
  intake: 'Draft submitted',
  import: 'CSV import',
  ecotrak: 'Ecotrak',
  planned_maintenance: 'Planned maintenance',
  automation: 'Automation',
  email: 'Email intake',
  clickup: 'Reopened in ClickUp',
};

export function createdSourceLabel(source: string | null | undefined): string | null {
  if (!source) return null;
  return CREATED_SOURCE_LABEL[source] ?? source.replace(/_/g, ' ');
}

/** "Jordan Brown" for a person, "Ecotrak sync (automation)" for a system
    actor, "Not recorded" when nothing says. */
export function createdByText(c: Pick<WoCreatedBy, 'name' | 'kind'> | null | undefined): string {
  if (!c || !c.name) return 'Not recorded';
  return c.kind === 'service' ? `${c.name} (automation)` : c.name;
}
