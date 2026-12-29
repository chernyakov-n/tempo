// Офлайн-оболочка: сначала сеть, при отсутствии сети — кэш. Данные GitHub не кэшируются.
const C = 'tempo-v41';
const assets = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './css/app.css',
  './js/main.js',
  './js/assistant/chat.js',
  './js/assistant/cloud.js',
  './js/assistant/fit.js',
  './js/assistant/groq.js',
  './js/assistant/local.js',
  './js/assistant/memory.js',
  './js/assistant/meter.js',
  './js/assistant/moneyedit.js',
  './js/assistant/moneyplan.js',
  './js/assistant/parse.js',
  './js/assistant/plan.js',
  './js/assistant/planedit.js',
  './js/assistant/preview.js',
  './js/assistant/prompt.js',
  './js/assistant/voice.js',
  './js/core/common.js',
  './js/core/focus.js',
  './js/core/income.js',
  './js/core/money.js',
  './js/core/payments.js',
  './js/core/kinds.js',
  './js/core/people.js',
  './js/core/projects.js',
  './js/core/schedule.js',
  './js/core/timer.js',
  './js/data/backup.js',
  './js/data/github.js',
  './js/data/notifications.js',
  './js/data/store.js',
  './js/data/sync.js',
  './js/features/income.js',
  './js/features/money.js',
  './js/features/payments.js',
  './js/features/projects.js',
  './js/features/settings.js',
  './js/features/taskmenu.js',
  './js/features/tasks.js',
  './js/ui/calendar.js',
  './js/ui/cards.js',
  './js/ui/command.js',
  './js/ui/day.js',
  './js/ui/dialogs.js',
  './js/ui/gestures.js',
  './js/ui/income.js',
  './js/ui/money.js',
  './js/ui/navigation.js',
  './js/ui/projects.js',
];
self.addEventListener('install', (e) =>
  e.waitUntil(
    (async () => {
      const cache = await caches.open(C);
      await cache.addAll(assets.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => /^tempo-v\d+$/.test(k) && k !== C).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (!u.href.startsWith(self.registration.scope)) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(C);
      try {
        const r = await fetch(e.request);
        if (r.ok && r.status === 200) await cache.put(e.request, r.clone()).catch(() => {});
        return r;
      } catch {
        return (
          (await cache.match(e.request)) ||
          (e.request.mode === 'navigate' && (await cache.match('./index.html'))) ||
          Response.error()
        );
      }
    })(),
  );
});
