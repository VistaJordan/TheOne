// The steps of the progress bar in a work order's header (Elise, 2026-12-27).
// They are the lifecycle phases, except that Approval is drawn as two steps:
// Waiting for Approval, then Approved. Display only: the Phase vocabulary (who
// may do what in which phase, the lifecycle document) still has one Approval.
import type { Phase } from './index';

export type ProgressStep = Exclude<Phase, 'Approval'> | 'Waiting for Approval' | 'Approved';

/** Left-to-right order of the bar. `Parts` is the conditional step. */
export const PROGRESS_STEPS: readonly ProgressStep[] = [
  'Intake',
  'Assessment',
  'Quote',
  'Waiting for Approval',
  'Approved',
  'Scheduled',
  'In Progress',
  'Parts',
  'Done',
  'Invoiced',
];

/** The step a status sits on, from its name and its phase. Within Approval only
    the status Approved is past the wait; Waiting for Advice still waits. */
export function progressStepFor(statusName: string, phase: Phase | null): ProgressStep | null {
  if (phase !== 'Approval') return phase;
  return statusName.trim().toLowerCase() === 'approved' ? 'Approved' : 'Waiting for Approval';
}
