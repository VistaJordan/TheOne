// Who asked for the money behind an approval hold (Elise, 2026-12-16).
//
// A hold raised by a payment request carries its requester's name
// (detail.requested_by). One raised by the NTE rule does not: the rule sees
// Cost go above the NTE and raises the hold itself, so Approvals showed no
// name. Read off the records, at read time, so holds already on file show it:
//
//   1. the name the hold carries;
//   2. the requester of the payment, or the recorder of the vendor bill, the
//      hold names;
//   3. an NTE hold that names neither, when the change of Cost behind it was a
//      payment made in OBI: that payment's requester.
//
// NULL when nobody in OBI asked: Cost came from ClickUp (a payment made in
// Yoda, whose comment never says who asked), Ecotrak or an import. The inbox
// then shows the work order's dispatcher, labelled as such. NULL too for every
// other type: those are raised by the person who asks.

/** `a` is the approval_task alias. Takes no parameters. */
export function holdRequesterSql(a: string): string {
  return `CASE WHEN ${a}.type IN ('nte_override', 'over_quote', 'bill_over_owed') THEN COALESCE(
    NULLIF(btrim(${a}.detail->>'requested_by'), ''),
    (SELECT hp.display_name FROM payment_request hr JOIN principal hp ON hp.id = hr.requested_by AND hp.kind = 'human'
      WHERE hr.task_id = ${a}.task_id AND hr.id::text = ${a}.detail->>'payment_request_id'),
    (SELECT hp.display_name FROM vendor_bill hb JOIN principal hp ON hp.id = hb.created_by AND hp.kind = 'human'
      WHERE hb.task_id = ${a}.task_id AND hb.id::text = ${a}.detail->>'vendor_bill_id'),
    CASE WHEN ${a}.type = 'nte_override' THEN (
      SELECT CASE WHEN hc.after->>'via' = 'payment' THEN
               (SELECT CASE WHEN hp.kind = 'human' THEN hp.display_name END
                  FROM payment_request hr JOIN principal hp ON hp.id = hr.requested_by
                 WHERE hr.task_id = ${a}.task_id AND hr.status = 'paid' AND hr.deleted_at IS NULL
                   AND hr.paid_at <= hc.created_at
                 ORDER BY hr.paid_at DESC LIMIT 1) END
        FROM activity_log hc
       WHERE hc.entity_type = 'task' AND hc.entity_id = ${a}.task_id::text
         AND hc.field = 'fields.34. Cost' AND hc.created_at <= ${a}.updated_at
       ORDER BY hc.created_at DESC, hc.id DESC LIMIT 1) END
  ) END`;
}
