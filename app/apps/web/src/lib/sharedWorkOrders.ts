// The built-in "Shared with me" tab (0284, Elise 2026-12-30): the work orders
// somebody shared with this person, as a viewer or an editor. Drawn once there
// is one. The rows are read only; the work order itself opens with the access it
// was shared with. Not saved, pinned or deleted, like the other built-in tabs.

import { ALL_WORK_ORDERS_VIEW } from './allWorkOrders';
import type { ViewState } from './woView';

export const SHARED_VIEW_ID = 'builtin:shared-with-me';
export const SHARED_VIEW: ViewState = ALL_WORK_ORDERS_VIEW;
