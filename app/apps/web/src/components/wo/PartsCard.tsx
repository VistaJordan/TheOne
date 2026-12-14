import type { WorkOrderDetailV2 } from '../../api/client';
import { FIELD } from '../../lib/fields';
import { deriveParts } from '../../lib/woDerive';
import { Icon } from '../Icon';
import { PARTS_ARRIVAL_KEY, PARTS_TAGS_KEY, PARTS_TAGS_LABEL, PARTS_TAG_OPTIONS, TECH_BUYS_PARTS_KEY, TECH_BUYS_PARTS_LABEL, parsePartsTags, partsTagsValue, techBuysTicked } from '@theone/shared';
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

/** 0236 · ClickUp's task tags. A click picks or unpicks one; the save goes
    through the field editor's route, and the ClickUp sync adds or removes the
    same tag on the task. */
function PartsTags({ wo }: PartsCardProps) {
  const key = `fields.${PARTS_TAGS_KEY}`;
  const canEdit = useCanEditField(key);
  const save = useWoFieldSave(wo.id);
  const picked = parsePartsTags((wo.fields ?? {})[PARTS_TAGS_KEY]);
  const toggle = (tag: string) => {
    const next = picked.includes(tag) ? picked.filter((t) => t !== tag) : [...picked, tag];
    save.mutate({ key, value: partsTagsValue(next) });
  };
  return (
    <div className="parts">
      <span className="parts-ic" aria-hidden="true"><Icon name="tag" /></span>
      <span>
        <span className="parts-main">{PARTS_TAGS_LABEL}</span>
        <span className="parts-tags" role="group" aria-label={PARTS_TAGS_LABEL}>
          {PARTS_TAG_OPTIONS.map((tag) => {
            const on = picked.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                className={`parts-tag${on ? ' is-on' : ''}`}
                aria-pressed={on}
                disabled={!canEdit || save.isPending}
                onClick={() => toggle(tag)}
              >
                {tag}
              </button>
            );
          })}
        </span>
        <span className="parts-sub">The same tags as on the ClickUp task: picking or removing one here updates ClickUp.</span>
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
      <PartsTags wo={wo} />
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
