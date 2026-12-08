/* The steps a quote goes through. Under the NTE it ends when a manager marks it
   as correct; above the NTE it goes on to the client (quotePath.ts). */

import { Fragment } from 'react';
import { quoteStatusLabel, type QuotePath } from '@theone/shared';
import type { QuoteStatus } from '../../api/client';
import { Icon } from '../Icon';

export function pipelineFor(status: QuoteStatus, path: QuotePath): QuoteStatus[] {
  const pending: QuoteStatus = status === 'pending_approval' ? 'pending_approval' : 'pending_correction';
  const corrected: QuoteStatus[] = ['draft', pending, 'approved'];
  const withClient = status === 'sent' || status === 'client_approved' || status === 'client_declined';
  return path === 'unte' && !withClient ? corrected : [...corrected, 'sent', 'client_approved'];
}

export function QuotePipeline({ status, path, round = 1 }: { status: QuoteStatus; path: QuotePath; round?: number }) {
  const declined = status === 'client_declined';
  const steps = pipelineFor(status, path);
  const current = declined ? steps.length - 1 : steps.indexOf(status);
  return (
    <ol className="pipe" aria-label={`Quote status${round > 1 ? ` — round ${round}` : ''}`}>
      {steps.map((step, i) => {
        const done = i < current || (i === current && (status === 'client_approved' || (status === 'approved' && path === 'unte')));
        const isCurrent = i === current && !done;
        const cls = `pstep${done ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}${declined && i === current ? ' is-declined' : ''}`;
        const label =
          step === 'client_approved'
            ? declined ? 'Client declined' : 'Client decision'
            : quoteStatusLabel(step, path);
        // The connector is a SIBLING <li>, as in the comp — .pipe is the flex
        // row and .pipe-link is one of its items, not part of a step.
        return (
          <Fragment key={step}>
            <li className={cls} aria-current={isCurrent ? 'step' : undefined}>
              <span className="pstep-mark">
                {done ? <Icon name="check" size={12} /> : declined && i === current ? <Icon name="x" size={12} /> : isCurrent ? <span className="pstep-pulse" /> : i + 1}
              </span>
              {label}
            </li>
            {i < steps.length - 1 && <li className="pipe-link" aria-hidden="true" />}
          </Fragment>
        );
      })}
    </ol>
  );
}
