// INFI-BOARD Service Worker - Optimized Cache Eviction & Offline Support
const CACHE_NAME = 'infi-board-v3';
const CDN_CACHE = 'infi-board-cdn-v2';
const MAX_CDN_ITEMS = 40; // Storage limit for CDN cache to prevent bloat on 2GB/4GB Android devices

const STATIC_ASSETS = [
  './',
  './index.html',
  './AI.html',
  './env.js',
  'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:ital,wght@0,400;0,700;0,900;1,700&display=swap',
];

// Helper: Trim cache size to prevent storage quota exhaustion
async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await cache.delete(keys[0]);
    return trimCache(cacheName, maxItems);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(STATIC_ASSETS.filter(u => !u.startsWith('http')));
    }).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Background cleanup of obsolete cache versions
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME && k !== CDN_CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Cache CDN scripts (jsPDF, PDF.js, lucide) with storage limit eviction
  if (url.hostname === 'unpkg.com' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(CDN_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(response => {
            if (response.ok) {
              cache.put(event.request, response.clone());
              trimCache(CDN_CACHE, MAX_CDN_ITEMS);
            }
            return response;
          }).catch(() => cached);
        })
      )
    );
    return;
  }

  // App shell: stale-while-revalidate for local assets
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
