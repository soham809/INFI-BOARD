// INFI-BOARD Service Worker - APK/Offline Support
// v13: Do not let env.js/sw.js network misses break the app
const CACHE_NAME = 'infi-board-v13';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles/styles.css',
  './js/app.js',
  './assets/images/default_slide_bg.jpg',
  './assets/images/logo.png',
  './assets/images/INFI-BOARD LOGO.png',
  'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:ital,wght@0,400;0,700;0,900;1,700&display=swap',
];

// Never cache these — must always be fresh from server/edge
const NEVER_CACHE = [
  '/env.js',
  '/sw.js',
];

// External CDN assets to cache on first use
const CDN_CACHE = 'infi-board-cdn-v4';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      const toCache = STATIC_ASSETS.filter(u =>
        !u.startsWith('http') &&
        !NEVER_CACHE.some(nc => u.endsWith(nc))
      );
      return cache.addAll(toCache);
    }).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== CACHE_NAME && k !== CDN_CACHE)
          .map(k => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const path = url.pathname;

  // 1. NEVER cache env.js or sw.js — always go to network
  if (NEVER_CACHE.some(nc => path === nc || path.endsWith(nc))) {
    event.respondWith(
      fetch(event.request).catch(() => {
        if (path.endsWith('/env.js')) {
          return new Response('window.ENV = window.ENV || {};', {
            headers: { 'Content-Type': 'application/javascript' }
          });
        }
        return new Response('', { status: 204 });
      })
    );
    return;
  }

  // 2. CDN assets (fonts, PDF.js, lucide) — cache on first use
  if (
    url.hostname === 'unpkg.com' ||
    url.hostname === 'cdnjs.cloudflare.com' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.open(CDN_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(response => {
            if (response.ok) cache.put(event.request, response.clone());
            return response;
          }).catch(() => cached);
        })
      )
    );
    return;
  }

  // 3. App shell — cache-first for local static files (CSS, JS, images)
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(event.request).then(cached =>
        cached || fetch(event.request).then(response => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
      )
    );
  }
});
