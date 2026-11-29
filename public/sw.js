const CACHE_NAME = 'virucs-calc-v13';

// Core local shell & assets; Vite build hook appends hashed JS/CSS bundle paths below.
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' }))
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  // Never intercept platform internal endpoints or iframe bridge scripts
  if (
    requestUrl.pathname.startsWith('/__') ||
    requestUrl.pathname.startsWith('/_aistudio')
  ) {
    return;
  }

  // In Vite dev server, keep unhashed /src/* and /@* modules fresh while still caching for offline fallback
  const isDevModule =
    requestUrl.pathname.startsWith('/src/') ||
    requestUrl.pathname.startsWith('/@') ||
    requestUrl.pathname.startsWith('/node_modules/');

  if (isDevModule) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, responseClone));
          }
          return networkResponse;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  // Cache-First strategy for full offline reliability
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            (networkResponse.type === 'basic' || networkResponse.type === 'default')
          ) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return new Response('', { status: 503, statusText: 'Offline' });
        });
    })
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = {};
    }
  }

  const rawTitle = typeof data.title === 'string' ? data.title.trim() : '';
  const rawBody = typeof data.body === 'string' ? data.body.trim() : '';
  const isLegacyScheduledPayload =
    (!rawTitle || rawTitle === 'Virucs calc') &&
    (!rawBody || /^scheduled calculation complete$/i.test(rawBody));

  const title = isLegacyScheduledPayload ? 'Reminder' : rawTitle || 'Reminder';
  const normalizedBody = /^scheduled calculation complete$/i.test(rawBody)
    ? 'Reminder'
    : rawBody;
  const options = {
    body: isLegacyScheduledPayload ? '' : normalizedBody,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: data.tag || 'virucs-calc-reminder',
    silent: false,
  };

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        const isClientOnScreen = clientList.some(
          (client) => client.visibilityState === 'visible' || client.focused === true
        );
        if (isClientOnScreen) {
          return undefined;
        }
        return self.registration.showNotification(title, options);
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('./');
        }
        return undefined;
      })
  );
});
