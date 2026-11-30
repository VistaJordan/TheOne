import { SHAREPOINT_LINK_FIELD_KEY, clickUpLinkValue } from '@theone/shared';
import type { WorkOrderDetailV2 } from '../../api/client';
import { DASH } from '../../lib/fields';
import { Icon } from '../Icon';
import { useWoCatalogue } from './fieldEdit';

/** 0176 (Elise, 2026-11-30) · the head of the Drive tab: the work order's
    SharePoint folder, read from ClickUp's `28. Sharepoint Link` (ClickUp →
    OBI). Read only — it is changed on ClickUp. Not drawn for someone whose
    catalogue lacks the field (no view). */
export function SharePointLinkCard({ wo }: { wo: WorkOrderDetailV2 }) {
  const byKey = useWoCatalogue();
  const def = byKey.get(`fields.${SHAREPOINT_LINK_FIELD_KEY}`);
  if (!def) return null;
  const link = clickUpLinkValue((wo.fields ?? {})[SHAREPOINT_LINK_FIELD_KEY]);
  return (
    <section className="card">
      <dl className="kvlist">
        <div className="kvrow">
          <dt>{def.label}</dt>
          <dd>
            {link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className="link" title={link}>
                Open in SharePoint <Icon name="ext" size={12} />
              </a>
            ) : (
              <span className="muted" title="Filled from the ClickUp task's 28. Sharepoint Link">
                {DASH}
              </span>
            )}
          </dd>
        </div>
      </dl>
      <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>From ClickUp · change it there</p>
    </section>
  );
}
