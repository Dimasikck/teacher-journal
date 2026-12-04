/* Service worker: кэширование оболочки приложения для работы офлайн.
 *
 * Стратегии:
 *  - HTML-навигации: network-first -> кэш -> офлайн-страница.
 *    Страницы содержат CSRF-токен и данные сессии, поэтому их нельзя отдавать
 *    из кэша, когда сеть есть.
 *  - Статика (CSS/JS/шрифты/иконки): cache-first с фоновым обновлением.
 *  - /api/ и не-GET запросы: только сеть (данные синхронизируются через IndexedDB).
 *
 * В кэш попадают только успешные, неперенаправленные ответы (200),
 * чтобы страница входа не «замаскировалась» под главную.
 */

const CACHE_NAME = 'teacher-journal-v10';

const APP_SHELL = [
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
  '/static/js/journal.js',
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

/** Кэшировать только «чистый» ответ 200 без редиректов. */
async function safePut(request, response) {
  try {
    if (!response || !response.ok || response.status !== 200 || response.redirected) return;
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch (error) {
    // Кэш — вспомогательный слой: его сбои не должны ломать работу приложения.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Каждый ресурс проверяем отдельно: одна ошибка не должна срывать установку.
    await Promise.all(APP_SHELL.map(async (url) => {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response && response.ok && response.status === 200 && !response.redirected) {
          await cache.put(url, response);
        }
      } catch (error) {
        /* ресурс недоступен — прогреем позже */
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  // API и не-GET запросы — только сеть.
  if (url.pathname.startsWith('/api/') || request.method !== 'GET') return;

  // Навигация: сеть -> кэш -> офлайн-заглушка.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        await safePut(request, response);
        return response;
      } catch (error) {
        const cached = await caches.match(request).catch(() => null);
        if (cached) return cached;
        const offline = await caches.match('/offline').catch(() => null);
        return offline || new Response('Нет соединения', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })());
    return;
  }

  // Статика: cache-first, в фоне обновляем кэш.
  event.respondWith((async () => {
    const cached = await caches.match(request).catch(() => null);
    const network = fetch(request).then(async (response) => {
      await safePut(request, response);
      return response;
    }).catch(() => null);
    if (cached) {
      network; // фоновое обновление
      return cached;
    }
    const response = await network;
    return response || new Response('', { status: 504 });
  })());
});

// Принудительное обновление кэша из приложения.
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});