// The built-in "All work orders" tab (0279, Elise 2026-12-29): everybody's work
// orders, for a person whose Work Orders list is only theirs and whose role has
// the tick (Admin › Roles › Which work orders). Read only: no picking, no
// editing in the rows, no import or export; a job that is not theirs opens view
// only. Like the other built-in tabs it is not saved, pinned or deleted.

import { FIELD } from './fields';
import { DEFAULT_VIEW, type ViewState } from './woView';

/** The id the page stores as `activeViewId` while this view is up. */
export const ALL_WORK_ORDERS_VIEW_ID = 'builtin:all-work-orders';

/** The usual columns, with whose job it is and where it stands up front. */
export const ALL_WORK_ORDERS_VIEW: ViewState = {
  ...DEFAULT_VIEW,
  columns: ['wo_number', `fields.${FIELD.assignee}`, 'status', ...DEFAULT_VIEW.columns.filter((c) => c !== 'wo_number')],
};
