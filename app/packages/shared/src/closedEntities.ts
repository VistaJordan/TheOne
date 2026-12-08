// Elise, 2026-11-13 / 14 / 2026-12-04 · billing entities that are closed. The
// `21. Comp` dropdown lost them in 0134 and 0137; the pickers that also read
// the entities off old work orders leave them out with this. Old work orders,
// invoices and payments keep the name they were filed under.

export const CLOSED_ENTITIES = ['AF', 'TPM', 'EDS', 'RF'] as const;

export function isClosedEntity(v: string | null | undefined): boolean {
  return (CLOSED_ENTITIES as readonly string[]).includes((v ?? '').trim().toUpperCase());
}
