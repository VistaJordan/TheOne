// OBI's time zone is US Eastern, everywhere (Elise, 2026-12-04).
//
// Two shapes of time are on file and both are read here, the same way by the
// API and by every browser, whatever zone the computer is set to:
//   zoned     '2026-12-04T20:00:00Z'  the exact moment
//   zoneless  '2026-12-04T15:00'      what an Eastern clock read ('2026-12-04' = that day)
// `new Date(zoneless)` reads the second one in the COMPUTER's zone: never use
// it on a stored value, use easternDate().

export const OBI_TIME_ZONE = 'America/New_York';

const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: OBI_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** The Eastern wall clock at `d`, as a UTC millisecond count. */
function wallMs(d: Date): number {
  const p: Record<string, number> = {};
  for (const x of PARTS.formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

const ZONED = /[T ]\d{2}:\d{2}.*(Z|[+-]\d{2}(:?\d{2})?)$/i;
const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;

/** A stored value as the moment it names. An unreadable one is an Invalid
    Date, as `new Date` gives, so callers keep their isNaN checks. */
export function easternDate(value: string | number | Date): Date {
  if (typeof value !== 'string') return new Date(value);
  const s = value.trim();
  const m = ZONED.test(s) ? null : WALL.exec(s);
  if (!m) return new Date(s);
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  const offset = (ms: number) => wallMs(new Date(ms)) - ms;
  // Two passes: the offset at the answer may differ from the one at the guess.
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess));
}

/** 'YYYY-MM-DDTHH:MM' on an Eastern clock: what a datetime-local box holds and
    the zoneless shape the fields store. '' when there is nothing to show. */
export function easternInput(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const d = easternDate(value);
  return Number.isNaN(d.getTime()) ? '' : new Date(wallMs(d)).toISOString().slice(0, 16);
}

/** 'YYYY-MM-DD' on an Eastern calendar; today when called with nothing. */
export function easternDay(value: string | number | Date = new Date()): string {
  return easternInput(value).slice(0, 10);
}

/** What a datetime-local box holds, as the exact moment (ISO, UTC); blank → null. */
export function fromEasternInput(s: string): string | null {
  if (!s) return null;
  const d = easternDate(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
