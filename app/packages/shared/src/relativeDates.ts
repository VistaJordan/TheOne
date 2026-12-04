// Dates that move with the calendar, in a filter: `today`, `today-7`, `month`
// (the first day of this month), `month-1` (of last month). A saved card or
// view that says "received this month" stays true next month. The API resolves
// them on the Chicago day (services/woFields.ts).

export const RELATIVE_DATE_RE = /^(today|month)([+-]\d{1,3})?$/;

export function isRelativeDate(v: unknown): v is string {
  return typeof v === 'string' && RELATIVE_DATE_RE.test(v.trim());
}

/** What the filter editor offers besides a date of one's own. */
export const RELATIVE_DATE_OPTIONS: { value: string; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'today-1', label: 'Yesterday' },
  { value: 'today-7', label: '7 days ago' },
  { value: 'today-30', label: '30 days ago' },
  { value: 'today+1', label: 'Tomorrow' },
  { value: 'today+7', label: 'In 7 days' },
  { value: 'month', label: 'Start of this month' },
  { value: 'month-1', label: 'Start of last month' },
  { value: 'month+1', label: 'Start of next month' },
];

export function relativeDateLabel(v: string): string {
  const known = RELATIVE_DATE_OPTIONS.find((o) => o.value === v.trim());
  if (known) return known.label;
  const m = RELATIVE_DATE_RE.exec(v.trim());
  if (!m) return v;
  const n = Number(m[2] ?? 0);
  const unit = m[1] === 'today' ? 'day' : 'month';
  const many = `${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? '' : 's'}`;
  return unit === 'day' ? (n < 0 ? `${many} ago` : `In ${many}`) : `Start of the month ${n < 0 ? `${many} ago` : `in ${many}`}`;
}
