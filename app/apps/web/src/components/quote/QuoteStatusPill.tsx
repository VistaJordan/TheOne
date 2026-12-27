/* The steps a quote goes through. Under the NTE it ends when a manager marks it
   as correct; above the NTE it goes on to the client (quotePath.ts). */

import { Fragment } from 'react';
import { quoteStatusLabel, type QuotePath } from '@theone/shared';
import type { QuoteStatus } from '../../api/client';
import { Icon } from '../Icon';

export function pipelineFor(status: QuoteStatus, path: QuotePath, bfi = false): QuoteStatus[] {
  const pending: QuoteStatus = status === 'pending_approval' ? 'pending_approval' : 'pending_correction';
  const corrected: QuoteStatus[] = ['draft', pending, 'approved'];
  // Elise, 2026-12-14 · a BFI job ends at the manager's correction, even when
  // its quote went to the client before the job became BFI.
  if (bfi && status !== 'client_approved' && status !== 'client_declined') return corrected;
  const withClient = status === 'sent' || status === 'client_approved' || status === 'client_declined';
  return path === 'unte' && !withClient ? corrected : [...corrected, 'sent', 'client_approved'];
}

export function QuotePipeline({
  status,
  path,
  round = 1,
  bfi = false,
}: {
  status: QuoteStatus;
  path: QuotePath;
  round?: number;
  /** A BFI job: corrected by a manager, never decided by the client. */
  bfi?: boolean;
}) {
  const declined = status === 'client_declined';
  const steps = pipelineFor(status, path, bfi);
  // A BFI quote sent before the job became BFI waits for the correction.
  const current = declined ? steps.length - 1 : steps.indexOf(bfi && status === 'sent' ? 'pending_correction' : status);
  return (
    <ol className="pipe" aria-label={`Quote status${round > 1 ? ` — round ${round}` : ''}`}>
      {steps.map((step, i) => {
        const done = i < current || (i === current && (status === 'client_approved' || (status === 'approved' && path === 'unte')));
        const isCurrent = i === current && !done;
        const cls = `pstep${done ? ' is-done' : ''}${i < current ? ' is-past' : ''}${isCurrent ? ' is-current' : ''}${declined && i === current ? ' is-declined' : ''}`;
        const label =
          step === 'client_approved'
            ? declined ? 'Client declined' : 'Client decision'
            : quoteStatusLabel(step, path, bfi);
        // The connector is a SIBLING <li>, as in the comp — .pipe is the flex
        // row and .pipe-link is one of its items, not part of a step.
        return (
          <Fragment key={step}>
            <li className={cls} aria-current={isCurrent ? 'step' : undefined} title={i < current ? label : undefined}>
              <span className="pstep-mark">
                {done ? <Icon name="check" size={12} /> : declined && i === current ? <Icon name="x" size={12} /> : isCurrent ? <span className="pstep-pulse" /> : i + 1}
              </span>
              {/* On a narrow bar a finished step shows its tick alone. */}
              <span className="pstep-label">{label}</span>
            </li>
            {i < steps.length - 1 && <li className="pipe-link" aria-hidden="true" />}
          </Fragment>
        );
      })}
    </ol>
  );
}
