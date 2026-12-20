/* OBI pop-up notifications (Elise, 2026-12-20).
 *
 * The browser runs this even when no OBI tab is open. The API sends a push
 * (services/popupNotices.ts) carrying { id, kind, title, body, url, sound, tag };
 * Windows draws it at the bottom of the screen. A click opens the work order
 * on the right tab (an open OBI tab is reused) and marks the notice read.
 *
 * Sound: a page cannot pick the sound Windows plays. "Windows sound" lets
 * Windows play its own; "No sound" silences it; any other sound is played by
 * an open OBI tab (lib/popups.ts), so the card is shown silent then — with no
 * OBI tab open, Windows' own sound plays instead. "My sound" (custom) is the
 * person's own file; sound_v is its version, passed on so the tab plays it as
 * it is now.
 *
 * No caching, no fetch handler: this worker only does notifications.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function obiWindows() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.filter((c) => new URL(c.url).origin === self.location.origin);
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'OBI', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    (async () => {
      const sound = data.sound || 'windows';
      const windows = await obiWindows();
      const tabPlays = sound !== 'windows' && sound !== 'none' && windows.length > 0;
      if (tabPlays) {
        const pick = windows.find((c) => c.focused) || windows.find((c) => c.visibilityState === 'visible') || windows[0];
        pick.postMessage({ type: 'obi-popup-sound', sound, version: data.sound_v || null });
      }
      await self.registration.showNotification(data.title || 'OBI', {
        body: data.body || '',
        icon: '/brand/app/obi-192.png',
        badge: '/brand/app/obi-192.png',
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        silent: sound === 'none' || tabPlays,
        data: { id: data.id || '', url: data.url || '/notifications' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { id, url } = event.notification.data || {};
  const target = new URL(url || '/notifications', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      if (id) {
        // Read, as a click in the bell would. The tab's cookie goes with it.
        fetch('/api/notices/mark', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ read: true, items: [{ source: 'notice', id }] }),
        }).catch(() => {});
      }
      const windows = await obiWindows();
      const tab = windows.find((c) => c.focused) || windows[0];
      if (tab) {
        // The app routes in place (no reload) and keeps what is typed elsewhere.
        tab.postMessage({ type: 'obi-popup-open', url: target.pathname + target.search + target.hash });
        try {
          await tab.focus();
        } catch {
          /* focus can be refused; the message still routes the tab */
        }
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
