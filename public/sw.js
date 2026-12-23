// Service worker prudent du Quiz de Noël.
// But : rendre le jeu installable et ouvrir vite, SANS jamais gêner le
// multijoueur temps réel. Règles :
// - /api/, /events (SSE), /health, /audio/ : jamais interceptés, toujours réseau.
// - Page et manifest : réseau d'abord (mises à jour immédiates après déploiement),
//   copie en cache seulement si le réseau échoue.
// - Icônes, photos libres de Noël et photos de questions : cache d'abord (fichiers statiques).
const CACHE = 'quiz-noel-pwa-v3';
const PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Temps réel et données : on ne touche à rien.
  if (url.pathname.startsWith('/api/') || url.pathname === '/events' ||
      url.pathname === '/health' || url.pathname.startsWith('/audio/')) return;

  // Photos de questions : réseau d'abord, jamais un vieux cache ni un 404
  // collé côté invité (bug du 23/12) ; cache seulement en secours hors-ligne.
  if (url.pathname.startsWith('/questions/')) {
    event.respondWith(
      fetch(req).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }
  const isStatic = url.pathname.startsWith('/icons/') || url.pathname.startsWith('/famille/') || url.pathname.startsWith('/photos-libres/');
  if (isStatic) {
    event.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return res;
      }))
    );
    return;
  }

  // Navigation, page, manifest, sw.js : réseau d'abord, cache en secours.
  event.respondWith(
    fetch(req).then(res => {
      if (res.ok && (req.mode === 'navigate' || url.pathname === '/' ||
          url.pathname === '/index.html' || url.pathname === '/manifest.webmanifest')) {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(url.pathname === '/index.html' ? '/' : req, copy));
      }
      return res;
    }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req))
  );
});
