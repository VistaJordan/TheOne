import type { Phase } from '../../api/client';
import { PROGRESS_STEPS, progressStepFor, type ProgressStep } from '@theone/shared';
import { CONDITIONAL_PHASE } from '../../lib/phases';
import { Icon } from '../Icon';

interface PhaseBarProps {
  /** null → the WO sits outside the pipeline (Cancelled / Postponed): inert bar. */
  current: Phase | null;
  statusName: string;
  /** UAT Wave C (M9): the steps the work order has really been in. A step
      before the current one that is not here was skipped and gets no tick. */
  visited?: readonly ProgressStep[];
}

/** The pipeline strip: the phases, with Approval drawn as Waiting for Approval
    then Approved (Elise, 2026-12-27; `progressStepFor` in shared). `Parts` is conditional: it
    renders as a dashed track + dashed "if parts" badge unless it IS the
    current phase, and is never marked complete. */
export function PhaseBar({ current, statusName, visited }: PhaseBarProps) {
  const currentStep = progressStepFor(statusName, current);
  const inert = currentStep === null;
  const currentIndex = currentStep ? PROGRESS_STEPS.indexOf(currentStep) : -1;

  return (
    <>
      <ol
        className={`phasebar${inert ? ' is-inert' : ''}`}
        aria-label="Work order phase"
      >
        {PROGRESS_STEPS.map((phase, i) => {
          const isCurrent = !inert && i === currentIndex;
          const isConditional = phase === CONDITIONAL_PHASE && !isCurrent;
          const before = !inert && !isConditional && i < currentIndex;
          const isDone = before && (!visited || visited.includes(phase));
          const isSkipped = before && !isDone;
          const cls = [
            'phase',
            isDone ? 'is-done' : '',
            isSkipped ? 'is-skipped' : '',
            isCurrent ? 'is-current' : '',
            isConditional ? 'is-cond' : '',
          ].filter(Boolean).join(' ');

          return (
            <li key={phase} className={cls} aria-current={isCurrent ? 'step' : undefined} title={isSkipped ? `${phase}: never in this phase` : undefined}>
              <span className="phase-track" />
              <span className="phase-lbl">
                {isConditional ? (
                  <>
                    <span className="phase-name">{phase}</span>
                    <span className="phase-if">if parts</span>
                  </>
                ) : (
                  <>
                    <span className="phase-mark">
                      {isDone && <Icon name="check" size={12} />}
                      {isCurrent && <span className="phase-pulse" />}
                    </span>
                    <span className="phase-name">{phase}</span>
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {inert && (
        <div className="phase-note">
          <Icon name="alert" size={12} />
          <span>Pipeline inert — <b>{statusName}</b> sits outside the ten stages.</span>
        </div>
      )}
    </>
  );
}
