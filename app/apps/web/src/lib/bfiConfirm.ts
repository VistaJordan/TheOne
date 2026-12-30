// Elise, 2026-12-30 · marking a work order Bill for incurred takes the proposed
// part off its quote (API: services/bfiTick.ts). Every screen that can do it —
// the BFI status, the Bill For Incurred box, bulk edit — asks here first.

import { BFI_CONFIRM_TEXT, BFI_CONFIRM_TITLE, BFI_KEY, flagTicked, isBfiStatus } from '@theone/shared';
import { askConfirm } from './appDialogs';

/** True to go ahead. */
export function confirmBfi(): Promise<boolean> {
  return askConfirm({ title: BFI_CONFIRM_TITLE, message: BFI_CONFIRM_TEXT, confirmLabel: 'OK' });
}

/** Asks only when the status picked is BFI. */
export async function confirmStatusPick(statusName: string): Promise<boolean> {
  return !isBfiStatus(statusName) || confirmBfi();
}

export function ticksBfi(fieldKey: string, value: unknown): boolean {
  return fieldKey === `fields.${BFI_KEY}` && flagTicked(value);
}
