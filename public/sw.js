// Monei Finance service worker.
// It caches ONLY the app shell (HTML, CSS, JS, fonts, icons) so the app opens quickly and can show
// a "can't reach your computer" message. It never caches /api/ requests, attachments or any
// financial data: those always go straight to the desktop app.
const CACHE = 'monei-shell-v1';
const SHELL = ['/', '/index.html', '/css/app.css', '/js/theme.js', '/js/app.js', '/js/api.js', '/js/ui.js', '/js/icons.js', '/js/charts.js', '/js/chat.js', '/js/txform.js', '/js/pwa.js',
  '/vendor/chart.umd.min.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/favicon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function isShell(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false; // never: data, files, sessions
  return url.pathname === '/' || /^\/(index\.html|css\/|js\/|fonts\/|icons\/|vendor\/|favicon\.svg|manifest\.webmanifest)/.test(url.pathname);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!isShell(url)) return; // let the browser handle it normally (no caching)
  // network first so updates show up immediately; the cached shell is only a fallback when offline
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});
