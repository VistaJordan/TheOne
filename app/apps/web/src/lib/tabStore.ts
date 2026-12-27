// What a page's filters were, kept per browser tab (sessionStorage) and per
// person, so leaving a page and coming back, or refreshing, finds the list as
// it was left (Elise, 2026-12-27). Storage that is off or full only means the
// page opens on its defaults, as it always did.

const PREFIX = 'theone.tab.';

/** Link parameters that open one thing once and are never a filter to keep. */
export const ONE_TIME_PARAMS = ['holo'] as const;

export const tabKey = (personId: string | null | undefined, name: string): string => `${PREFIX}${personId ?? '-'}.${name}`;

export function readTab<T>(key: string): T | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

export function writeTab(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage disabled or full */
  }
}

/** The remembered query string to open with, or '' for none: only when the
    address names nothing itself and the page did not just clear its filters. */
export function rememberedQuery(current: string, clearedByPage: boolean, stored: string | undefined): string {
  return current === '' && !clearedByPage ? (stored ?? '') : '';
}

/** What to remember of the address, or null to leave the memory as it is. */
export function queryToKeep(current: string, oneTime: readonly string[]): string | null {
  const sp = new URLSearchParams(current);
  return oneTime.some((k) => sp.has(k)) ? null : sp.toString();
}
