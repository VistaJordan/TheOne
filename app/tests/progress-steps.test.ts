import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHASE_BY_STATUS_NAME, PHASE_ORDER, PROGRESS_STEPS, progressStepFor } from '@theone/shared';

const step = (name: string) => progressStepFor(name, PHASE_BY_STATUS_NAME[name] ?? null);
const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('the progress bar in the work order header', () => {
  it('reads Quote, Waiting for Approval, Approved, Scheduled', () => {
    const at = PROGRESS_STEPS.indexOf('Quote');
    expect(PROGRESS_STEPS.slice(at, at + 4)).toEqual(['Quote', 'Waiting for Approval', 'Approved', 'Scheduled']);
  });

  it('is the phases in order, with only Approval split', () => {
    expect(PROGRESS_STEPS).toEqual(
      PHASE_ORDER.flatMap((p) => (p === 'Approval' ? ['Waiting for Approval', 'Approved'] : [p])),
    );
  });

  it('puts every status on a step of the bar, or on none when it has no phase', () => {
    for (const [name, phase] of Object.entries(PHASE_BY_STATUS_NAME)) {
      const s = step(name);
      if (phase === null) expect(s).toBeNull();
      else expect(PROGRESS_STEPS).toContain(s);
    }
    expect(step('Waiting for Approval')).toBe('Waiting for Approval');
    expect(step('Waiting for Advice')).toBe('Waiting for Approval');
    expect(step('Approved')).toBe('Approved');
    expect(step('Job Sched')).toBe('Scheduled');
  });

  it('the bar draws those steps', () => {
    const bar = src('apps/web/src/components/wo/PhaseBar.tsx');
    expect(bar).toContain('PROGRESS_STEPS.map(');
    expect(bar).toContain('progressStepFor(statusName, current)');
  });
});
