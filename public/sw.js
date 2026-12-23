const CACHE_NAME = 'primal-splice-static-v1.0';

const PRECACHE_STATIC = [
  '/manifest.json',
  '/favicon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/og-cover.png',
];

function isCacheFirstStatic(pathname) {
  return (
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/audio/animals/') ||
    pathname === '/og-cover.png' ||
    pathname === '/favicon.png' ||
    pathname === '/manifest.json'
  );
}

function isDevHmrPath(pathname) {
  return (
    pathname.startsWith('/@vite') ||
    pathname.startsWith('/@fs') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_STATIC).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((oldKey) => caches.delete(oldKey)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 1. Network-Only Bypass: all non-GET requests (POST/PUT/etc.)
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 2. Network-Only Bypass: all external domains & Supabase API (always real-time Global Leaderboard!)
  if (
    url.origin !== self.location.origin ||
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('supabase.in')
  ) {
    return;
  }

  // Never interfere with local Vite dev server modules / HMR
  if (isDevHmrPath(url.pathname)) return;

  // 3. Cache-First: lightweight static icons, audio clips, OG image, manifest
  if (isCacheFirstStatic(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        });
      }),
    );
    return;
  }

  // 4. Network-First (with cache fallback): HTML navigations & versioned JS/CSS bundles
  // Guarantees Vercel deployments reach players immediately with zero stale-cache lock-in.
  if (
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname.startsWith('/assets/')
  ) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('/'))),
    );
  }
});
