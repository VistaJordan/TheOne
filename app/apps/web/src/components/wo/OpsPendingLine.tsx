/* 2026-12-03 (Elise) · a work order in Done still has things to fill before it
   can be Ops Completed. This line under the header's first row says which, on
   every tab, folded or not. */

import { Link } from 'react-router-dom';
import { OPS_COMPLETED_STATUS_NAME, gateStepText, type OpsGateCheck, type OpsPending } from '@theone/shared';
import { Icon } from '../Icon';

const STEP_TAB: Record<OpsGateCheck, string> = {
  visit: 'cico',
  on_hold: '', // drawn by OnHoldLine, never a step here
  quote: 'quotes',
  quote_submitted: 'quotes',
  quote_corrected: 'quotes',
  quote_client_approved: 'quotes',
  payment: 'money',
  after_photo: 'drive',
  signoff: 'drive',
  bfi_proof: 'drive',
};

export function OpsPendingLine({ woNumber, pending }: { woNumber: string; pending: OpsPending }) {
  const held = pending.missing.includes('on_hold');
  const missing = pending.missing.filter((step) => step !== 'on_hold');

  if (missing.length === 0) {
    return (
      <div className="ops-pending is-ready" role="status">
        <Icon name="check-circle" size={14} />
        <span>
          {held
            ? 'Everything is filled. The status changes by itself once the hold is removed.'
            : `Everything is filled. The status changes to ${OPS_COMPLETED_STATUS_NAME} by itself.`}
        </span>
      </div>
    );
  }
  return (
    <div className="ops-pending" role="status">
      <span className="ops-pending-k">
        <Icon name="alert" size={14} />
        Pending…
      </span>
      <ul className="ops-pending-steps" aria-label={`To fill before ${OPS_COMPLETED_STATUS_NAME}`}>
        {missing.map((step) => (
          <li key={step}>
            <Link to={`/work-orders/${encodeURIComponent(woNumber)}?tab=${STEP_TAB[step]}`}>{gateStepText(step)}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
