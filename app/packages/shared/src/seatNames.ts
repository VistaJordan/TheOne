// Its own file so the modules that load before dataQuality.ts can read a seat.

/** Whether a comma-joined people value (a seat) names this person. */
export function seatNamesInclude(value: string | null | undefined, name: string | null | undefined): boolean {
  const me = (name ?? '').trim().toLowerCase();
  if (!me || !value) return false;
  return value
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .includes(me);
}
