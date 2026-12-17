// INFI-BOARD Service Worker - Optimized Cache Eviction & Offline Support
const CACHE_NAME = 'infi-board-v26';
const CDN_CACHE = 'infi-cdn-cache-v1';
const MAX_CDN_ITEMS = 50; // Storage limit for CDN cache to prevent bloat on 2GB/4GB Android devices

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './features/',
  './features/index.html',
  './env.js',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/logo-512.png',
  './assets/logo-192.png',
  './assets/logo.png',
  './assets/INFI-BOARD.png',
  './assets/icons/pen.png',
  './assets/icons/highlighter.png',
  './assets/icons/marker.png',
  './assets/icons/chinese-pen.png',
  './assets/icons/chalk.png',
  './assets/icons/flat-marker.png',
  './assets/icons/emoji-pen.png',
  './assets/icons/laser-pen.png',
  './css/performance.css?v=26',
  './css/app.css?v=26',
  './css/onboarding.css',
  './css/animations.css',
  './js/app.js?v=26',
  './js/utils/constants.js',
  './js/utils/helpers.js',
  './js/utils/storage.js',
  './js/performance/dom-cache.js',
  './js/performance/memory-manager.js',
  './js/pdf/pdf-cache.js',
  './js/pdf/pdf-loader.js',
  './js/annotation/canvas-engine.js',
  './js/ui/thumbnails.js'
];

// Helper to limit cache size
async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await cache.delete(keys[0]);
    return trimCache(cacheName, maxItems);
  }
}

// Cache writes are opportunistic: a quota or permission failure must never
// surface as an unhandled rejection on top of the request it belongs to.
function putQuietly(cacheName, request, response) {
  caches.open(cacheName)
    .then(cache => cache.put(request, response))
    .catch(() => {});
}

self.addEventListener('install', (event) => {
  // Add one by one so a single unavailable asset cannot abort the whole
  // precache and leave the board with no offline shell.
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.all(PRECACHE_ASSETS.map(url => cache.add(url).catch(() => {})))
    )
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
  // CacheStorage only accepts GET; anything else must go straight to the page.
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Never cache Cloudflare Pages Functions, SEO crawl files, internal docs/scripts, or error beacons
  if (
    url.origin === self.location.origin &&
    (
      url.pathname.startsWith('/api/') ||
      url.pathname === '/robots.txt' ||
      /^\/sitemap[^/]*\.xml$/i.test(url.pathname) ||
      url.pathname.startsWith('/docs/') ||
      url.pathname.startsWith('/scripts/') ||
      url.pathname.startsWith('/__infi-runtime-errors__')
    )
  ) {
    return;
  }

  // Cache CDN scripts (jsPDF, PDF.js, lucide) with storage limit eviction
  if (url.hostname === 'unpkg.com' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(CDN_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(response => {
            if (response.ok) {
              putQuietly(CDN_CACHE, event.request, response.clone());
              trimCache(CDN_CACHE, MAX_CDN_ITEMS).catch(() => {});
            }
            return response;
          }).catch(() => cached);
        })
      )
    );
    return;
  }

  // App code (HTML/CSS/JS): network-first so updates never serve stale CSS/JS alongside new HTML.
  if (url.origin === self.location.origin) {
    const isAppCode =
      event.request.mode === 'navigate' ||
      url.pathname === '/' ||
      /\.(?:html|css|js)$/i.test(url.pathname);
    if (isAppCode) {
      const fetchOpts = event.request.mode === 'navigate' ? undefined : { cache: 'no-cache' };
      event.respondWith(
        fetch(event.request, fetchOpts)
          .then(response => {
            if (response.ok) putQuietly(CACHE_NAME, event.request, response.clone());
            return response;
          })
          .catch(() =>
            caches.match(event.request).then(cached => cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : undefined))
          )
      );
      return;
    }

    // Static assets (images, icons, manifest): stale-while-revalidate
    event.respondWith(
      caches.match(event.request).then(cached => {
        const fetchPromise = fetch(event.request).then(response => {
          if (response.ok) putQuietly(CACHE_NAME, event.request, response.clone());
          return response;
        }).catch(err => {
          if (!cached) throw err;
        });
        return cached || fetchPromise;
      })
    );
  }
});
