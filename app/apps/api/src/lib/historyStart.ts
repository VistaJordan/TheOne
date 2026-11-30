// The fresh start (migration 0173, Elise 2026-11-30). Before go-live the team
// wanted the screens clean of everything done while testing, WITHOUT losing
// it: the audit log is append-only (0029) and stays whole, so who signed in
// and who did what can still be looked up. `app_meta` row `history_start`
// {at} is the moment the screens start from. Every reader that SHOWS history
// or notifications to people ANDs `created_at >= HISTORY_START_SQL`:
//   - the Logs tab, per-field history, the Updates feed's status rows
//   - site / asset / client / vendor histories
//   - Admin › Audit and its CSV (super admins may tick "Include history
//     before the fresh start")
//   - the notifications inbox, its badge, the work order's Notifications tab
//     and the old /notices and /notifications lists
// Logic that READS the log (status clocks, Late Quote, created by, phases
// visited, completed on, ClickUp's cursor, cool-downs) is NOT cut: it keeps
// the full history so nothing on a work order changes meaning.
// No row = no cut (-infinity), so a database without 0173 shows everything.

export const HISTORY_START_SQL = `COALESCE((SELECT (value->>'at')::timestamptz FROM app_meta WHERE key = 'history_start'), '-infinity'::timestamptz)`;
