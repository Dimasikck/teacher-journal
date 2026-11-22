/* Service worker: кэширование оболочки приложения для работы офлайн.
 *
 * Стратегия: cache-first с версионированием кэша.
 * При установке — предзагрузка всех страниц и статики, при активации —
 * удаление старых версий кэша. Запросы к API идут только в сеть:
 * данные синхронизируются через IndexedDB-очередь (static/js/sync.js).
 */

const CACHE_NAME = 'teacher-journal-v1';

const APP_SHELL = [
  '/',
  '/calendar',
  '/students',
  '/groups',
  '/payments',
  '/reports',
  '/settings',
  '/offline',
  '/manifest.webmanifest',
  '/static/css/app.css',
  '/static/js/app.js',
  '/static/js/time.js',
  '/static/js/db.js',
  '/static/js/store.js',
  '/static/js/api.js',
  '/static/js/ui.js',
  '/static/js/sync.js',
  '/static/js/forms.js',
  '/static/js/calendar.js',
  '/static/js/dashboard.js',
  '/static/js/students.js',
  '/static/js/student_detail.js',
  '/static/js/groups.js',
  '/static/js/group_detail.js',
  '/static/js/payments.js',
  '/static/js/reports.js',
  '/static/js/settings.js',
  '/static/fonts/DejaVuSans.ttf',
  '/static/fonts/DejaVuSans-Bold.ttf',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // API и не-GET запросы — только сеть (синхронизация идёт через outbox).
  if (url.pathname.startsWith('/api/') || request.method !== 'GET') return;

  // Навигация: кэш страниц -> сеть -> офлайн-заглушка.
  // Любая ошибка кэша не должна ломать навигацию: всегда есть запасной fetch.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match(request).catch(() => null).then((cached) => cached
        || fetch(request).then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match('/offline').catch(() => null))
        .then((fallback) => fallback || new Response('Нет соединения', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }))),
    );
    return;
  }

  // Статика: cache-first, в фоне обновляем кэш.
  event.respondWith(
    caches.match(request).catch(() => null).then((cached) => {
      const network = fetch(request).then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    }).catch(() => fetch(request)),
  );
});

// Принудительное обновление кэша из приложения.
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});