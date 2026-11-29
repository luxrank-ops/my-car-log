/* sw.js — 오프라인 100% 동작 (앱 셸 캐시 우선) */
const VERSION = 'car-log-v1.6.0';
const CORE_ASSETS = [
  './',
  './index.html',
  './css/app.css',
  './js/core.js',
  './js/seed.js',
  './js/manuals.js',
  './js/library.js',
  './js/book.js',
  './js/notice.js',
  './js/service-rules.js',
  './js/service.js',
  './js/db.js',
  './js/tasks.js',
  './js/parser.js',
  './js/ai.js',
  './js/agent.js',
  './js/xlsx-export.js',
  './js/library-ui.js',
  './js/book-ui.js',
  './js/service-ui.js',
  './js/app.js',
  './vendor/xlsx.full.min.js',
  './manifest.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION).then(cache => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('car-log-v') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Gemini 등 외부 호출은 그대로

  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then(hit => hit || fetch(req).catch(() => caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(hit => {
      if (hit) return hit;
      return fetch(req).then(res => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});

// 알림은 실행 중인 앱의 판정 결과만 표시한다. 백그라운드 타이머·예약 푸시는 없다.
self.addEventListener('notificationclick', event => {
  if (event.notification.data?.kind !== 'service-due') return;
  event.notification.close();
  event.waitUntil((async () => {
    const scope = new URL(self.registration.scope);
    const pages = await self.clients.matchAll({ type: 'window' });
    const page = pages.find(c => c.url.startsWith(scope.href));
    if (page) { await page.focus(); page.postMessage({ kind: 'service-due' }); }
    else await self.clients.openWindow(new URL('./?service=due', scope).href);
  })());
});
