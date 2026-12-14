/** Elise, 2026-12-14 · SQL for "this work order is a BFI job", as isBfiJob
    reads it (shared statusGates.ts): Bill For Incurred ticked, or the work
    order in BFI, or in Dispatcher Completed having entered it from BFI. `t`
    is the task's alias. Written with JOIN … ON and no WHERE, because it rides
    inside QUOTE_BASE_SQL, which callers finish with their own WHERE (UAT T5). */
export function bfiJobSql(t: string): string {
  return `(lower(COALESCE(${t}.fields ->> 'Bill For Incurred', '')) = 'true'
           OR EXISTS (SELECT 1 FROM (VALUES (${t}.status_id, ${t}.id::text)) k(sid, eid)
                        JOIN status bs ON bs.id = k.sid
                         AND (bs.name = 'BFI'
                              OR (bs.name = 'Dispatcher Completed'
                                  AND (SELECT a.before ->> 'status_name'
                                         FROM (VALUES (k.eid)) e(eid)
                                         JOIN activity_log a ON a.entity_id = e.eid
                                          AND a.entity_type = 'task'
                                          AND a.action = 'status_changed'
                                          AND a.after ->> 'status_name' = 'Dispatcher Completed'
                                        ORDER BY a.id DESC LIMIT 1) = 'BFI'))))`;
}
