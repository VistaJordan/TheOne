import { SHAREPOINT_LINK_FIELD_KEY, clickUpLinkValue } from '@theone/shared';
import type { WorkOrderDetailV2 } from '../../api/client';
import { DASH } from '../../lib/fields';
import { SharePointFolderChip } from '../SharePointFolderChip';
import { useWoCatalogue } from './fieldEdit';

/** 0176 (Elise, 2026-11-30) · the head of the Drive tab: the work order's
    SharePoint folder. One line: the label and the link beside it (Elise,
    2026-12-01). The value is the work order's `28. Sharepoint Link`: the
    folder OBI made for it (services/sharepoint.ts), or ClickUp's link while
    "ClickUp → OBI" is on. Read only. Not drawn for someone whose catalogue
    lacks the field (no view). */
export function SharePointLinkCard({ wo }: { wo: WorkOrderDetailV2 }) {
  const byKey = useWoCatalogue();
  const def = byKey.get(`fields.${SHAREPOINT_LINK_FIELD_KEY}`);
  if (!def) return null;
  const link = clickUpLinkValue((wo.fields ?? {})[SHAREPOINT_LINK_FIELD_KEY]);
  return (
    <section className="card splink">
      <span className="splink-label">{def.label}</span>
      {link ? (
        <a href={link} target="_blank" rel="noopener noreferrer" className="link splink-value" title={link}>
          {link}
        </a>
      ) : (
        <>
          <span className="muted">{DASH}</span>
          {/* 2026-12-03 · why there is none, and a button to make it now. */}
          <SharePointFolderChip kind="work_order" id={wo.id} showReason />
        </>
      )}
    </section>
  );
}
