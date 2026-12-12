/* SocGO AI service worker (v2):
   - Always fetches fresh HTML (cache: 'no-store') so mobile PWA never loads stale index.html with deleted CSS/JS hashes.
   - Never caches API, realtime (SSE), uploaded files, or non-200/HTML-fallback responses for JS/CSS. */
const VERSION = 'socgo-v2';
const SHELL = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/brand/socgo-icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api') ||
    url.pathname.startsWith('/uploads') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/version.txt'
  ) {
    return;
  }

  // Navigation (HTML): ALWAYS bypass HTTP cache so new deploys load matching CSS/JS hashes immediately
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(new Request(req.url, { cache: 'no-store' })).catch(() =>
        caches.match('/').then((r) => r || Response.error())
      )
    );
    return;
  }

  // Static hashed assets: only cache if 200 OK AND not an HTML fallback
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/brand/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            const isBadFallback =
              (url.pathname.endsWith('.css') && !ct.includes('css')) ||
              (url.pathname.endsWith('.js') && !ct.includes('javascript'));
            if (res.ok && !isBadFallback) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
  }
});
