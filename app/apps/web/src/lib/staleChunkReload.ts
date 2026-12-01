// A tab opened before a deploy asks for a code chunk the new build no longer
// serves ("Failed to fetch dynamically imported module …/assets/client-….js").
// Vite raises `vite:preloadError` for every lazy import (pages, charts, the
// upload client); we reload the page once to pick up the new build instead of
// showing the error. A second failure within RELOAD_GUARD_MS is left to show,
// so a chunk that is really missing never loops the page (Elise, 2026-12-01).

const KEY = 'theone.staleChunkReloadAt';
export const RELOAD_GUARD_MS = 30_000;

export function shouldReloadForStaleChunk(lastReloadAt: number | null, now: number): boolean {
  return lastReloadAt === null || !Number.isFinite(lastReloadAt) || now - lastReloadAt > RELOAD_GUARD_MS;
}

export function initStaleChunkReload(): void {
  window.addEventListener('vite:preloadError', (event) => {
    let last: number | null = null;
    try {
      const raw = sessionStorage.getItem(KEY);
      last = raw === null ? null : Number(raw);
    } catch {
      /* storage unavailable: still reload once */
    }
    const now = Date.now();
    if (!shouldReloadForStaleChunk(last, now)) return;
    try {
      sessionStorage.setItem(KEY, String(now));
    } catch {
      /* ignore */
    }
    event.preventDefault();
    window.location.reload();
  });
}
