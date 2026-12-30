// Share a work order (0284, Elise 2026-12-30): from its header, or for the rows
// ticked on the list, with one or several people, as a viewer or an editor.
// Pure vocabulary; the rows and the checks are the API's (services/woShares.ts).

export const WO_SHARE_ACCESS = ['viewer', 'editor'] as const;
export type WoShareAccess = (typeof WO_SHARE_ACCESS)[number];

export const WO_SHARE_ACCESS_LABEL: Record<WoShareAccess, string> = { viewer: 'Viewer', editor: 'Editor' };
export const WO_SHARE_ACCESS_HINT: Record<WoShareAccess, string> = {
  viewer: 'Can open it and read it, and change nothing.',
  editor: 'Can open it and work on it, within what their role allows.',
};

/** Who may share: unset follows Work orders edit. */
export const WO_SHARE_PERM_KEY = 'work_orders/share';
export const WO_SHARE_NOTICE_KIND = 'wo_shared';
/** One share: this many work orders and people at most. */
export const WO_SHARE_MAX_ORDERS = 500;
export const WO_SHARE_MAX_PEOPLE = 50;
/** The Shared with me tab of Work Orders. */
export const SHARED_WITH_ME_LINK = '/?view=shared';

export interface WoShareEntry {
  principal_id: string;
  name: string;
  role_label: string | null;
  access: WoShareAccess;
  shared_by: string | null;
  shared_at: string;
}

export interface WoSharesResponse {
  items: WoShareEntry[];
}

export interface WoSharePerson {
  id: string;
  name: string;
  role_label: string | null;
}

export interface WoShareResult {
  work_orders: number;
  people: number;
  /** Shares added or whose access changed; the rest already stood. */
  changed: number;
}

/** "Elise shared WO-123 with you as an editor" / "Elise shared 5 work orders with you as a viewer". */
export function sharedNoticeTitle(byName: string | null, access: WoShareAccess, workOrders: readonly string[]): string {
  const who = byName && byName.trim() !== '' ? byName.trim() : 'Someone';
  const what = workOrders.length === 1 ? workOrders[0] : `${workOrders.length} work orders`;
  return `${who} shared ${what} with you as ${access === 'editor' ? 'an editor' : 'a viewer'}`;
}
