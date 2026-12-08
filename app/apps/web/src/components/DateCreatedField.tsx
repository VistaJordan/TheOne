// Date Created on the forms that make a work order (Elise, 2026-12-03): shown
// first, before Received and Due, so the dates read in the record's order.
// Nobody types it: the server stamps it (dateCreated.ts, Eastern) when the work
// order is made, so this is today's Eastern day, read only and never sent.
import { easternDay } from '@theone/shared';
export function DateCreatedField({ id }: { id: string }) {
  const today = easternDay();
  return (
    <div className="field">
      <label className="lbl" htmlFor={id}>Date Created</label>
      <input id={id} className="fld" type="date" value={today} disabled title="OBI fills this in when the work order is created" />
    </div>
  );
}
