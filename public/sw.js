/**
 * =============================================================================
 * ⚙️ SERVICE WORKER PWA (CARGA INSTANTÁNEA) + WEB PUSH — LIZ DONAS
 * =============================================================================
 * - Estrategia Stale-While-Revalidate para HTML y assets locales:
 *   abre la PWA al instante desde caché y actualiza en segundo plano.
 * - Recibe notificaciones Web Push firmadas con llaves VAPID.
 */

const CACHE_NAME = 'liz-donas-pwa-v2';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/admin.html',
  '/delivery.html',
  '/manifest.json',
  '/logo-liz-donas.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/pwa-push.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Nunca cachear llamadas a la API ni dominios externos
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Stale-While-Revalidate: responde al instante desde caché y refresca en segundo plano
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req).then((cached) => {
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => cached || caches.match('/index.html'));

        return cached || networkPromise;
      })
    )
  );
});

/* =============================================================================
   NOTIFICACIONES WEB PUSH (VAPID)
   ============================================================================= */
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Liz Donas 🍩',
    body: 'Tienes una nueva notificación.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    url: '/'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = Object.assign(payload, parsed);
    } catch {
      payload.body = event.data.text();
    }
  }

  const options = {
    body: payload.body,
    icon: payload.icon || '/icons/icon-192.png',
    badge: payload.badge || '/icons/icon-192.png',
    vibrate: [180, 90, 180],
    tag: payload.tag || 'liz-donas-notif',
    renotify: true,
    data: { url: payload.url || '/' }
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(targetUrl) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
