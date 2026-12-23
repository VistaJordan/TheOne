import { ABOVE_AND_BEYOND_KEY } from '@theone/shared';
import type { WorkOrderDetailV2 } from '../../api/client';
import { useCanEditField, useWoCatalogue } from './fieldEdit';
import { NoteField } from './ManagerFlags';

const KEY = `fields.${ABOVE_AND_BEYOND_KEY}`;

/** Elise, 2026-12-23 (0259) · the miracle we pulled off on a difficult work
    order, typed straight into an open box. Never required; anyone who can open
    the work order may fill it in (QC and the dispatchers mostly). */
export function AboveBeyondCard({ wo }: { wo: WorkOrderDetailV2 }) {
  const byKey = useWoCatalogue();
  const canEdit = useCanEditField(KEY);
  if (!byKey.get(KEY)) return null;
  return (
    <section className="card ov-above">
      <div className="card-head">
        <h2 className="card-title">Above and beyond</h2>
        {canEdit && <span className="card-meta">Optional · saves when you click away</span>}
      </div>
      <div className="ov-above-body">
        <NoteField
          wo={wo}
          fieldKey={KEY}
          label="Above and beyond"
          placeholder="What made this work order difficult, and what we did to get it done"
        />
      </div>
    </section>
  );
}
