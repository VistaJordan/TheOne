import type { WorkOrderDetailV2 } from '../../api/client';
import { FIELD } from '../../lib/fields';
import { deriveParts } from '../../lib/woDerive';
import { Icon } from '../Icon';
import { PARTS_ARRIVAL_KEY, TECH_BUYS_PARTS_KEY, TECH_BUYS_PARTS_LABEL, techBuysTicked } from '@theone/shared';
import { InlineField, useCanEditField, useWoFieldSave } from './fieldEdit';
import { PopRequestBlock } from './PopRequestBlock';

interface PartsCardProps {
  wo: WorkOrderDetailV2;
}

/** Parts tracking from the '👣 Order/Tracking Details' template + parts order
    date. The pencil edits the raw template ("ETA:\nOrder #:\n…") — the summary
    is display. The seeded WOs all carry the blank template, so the honest
    render is the empty state — not a fabricated tag.

    Above it sits rule 11.2.2's Parts Required list (0035): what the job
    needs, one part per line. Waiting for Parts and Please Order Parts are
    refused while it is empty, so the empty state says so. */
/** Elise, 2026-12-02 · when the technician buys the materials himself there
    is no parts request to make: ticked, Waiting for Parts goes ahead without
    one (either parts status). */
function TechBuysTick({ wo }: PartsCardProps) {
  const key = `fields.${TECH_BUYS_PARTS_KEY}`;
  const canEdit = useCanEditField(key);
  const save = useWoFieldSave(wo.id);
  const on = techBuysTicked((wo.fields ?? {})[TECH_BUYS_PARTS_KEY]);
  return (
    <div className="parts">
      <span className="parts-ic" aria-hidden="true"><Icon name="wrench" /></span>
      <span>
        <label className="ck parts-tick">
          <input
            type="checkbox"
            checked={on}
            disabled={!canEdit || save.isPending}
            onChange={(e) => save.mutate({ key, value: e.target.checked })}
          />
          <span className="parts-main">{TECH_BUYS_PARTS_LABEL}</span>
        </label>
        <span className="parts-sub">
          Ticked, the work order can go to Waiting for Parts or Please Order Parts without a POP request.
        </span>
        {save.error && <span className="ife-err" role="alert">{save.error}</span>}
      </span>
    </div>
  );
}

export function PartsCard({ wo }: PartsCardProps) {
  const parts = deriveParts(wo);

  return (
    <section className="card">
      <div className="card-head"><h2 className="card-title">Parts</h2></div>
      <div className="parts">
        <span className="parts-ic" aria-hidden="true"><Icon name="list" /></span>
        {/* 2026-11-16 (UAT #44): the list is the team's POP request. */}
        <PopRequestBlock wo={wo} />
      </div>
      <TechBuysTick wo={wo} />
      {/* 2026-12-04 · when the material lands: the same date Due Today's
          "Parts arriving" reads. */}
      <div className="parts">
        <span className="parts-ic" aria-hidden="true"><Icon name="clock" /></span>
        <span>
          <span className="parts-sub">Material ETA</span>
          <span className="parts-main">
            <InlineField wo={wo} fieldKey={`fields.${PARTS_ARRIVAL_KEY}`} label="Material ETA" />
          </span>
        </span>
      </div>
      <div className="parts">
        <span className="parts-ic" aria-hidden="true"><Icon name="package" /></span>
        <InlineField wo={wo} fieldKey={`fields.${FIELD.orderTracking}`} label="Order and tracking details">
          {parts ? (
            <span>
              <span className="parts-main">
                {parts.tags[0] ?? 'Parts ordered'}
                {parts.orderedOn && (
                  <>
                    <span className="sep-dot">·</span>
                    <span className="num">{parts.orderedOn}</span>
                  </>
                )}
              </span>
              {parts.detail && <span className="parts-sub">{parts.detail}</span>}
            </span>
          ) : (
            <span>
              <span className="parts-main">No parts tracked</span>
              <span className="parts-sub">Order and tracking details are empty on this WO.</span>
            </span>
          )}
        </InlineField>
      </div>
    </section>
  );
}
