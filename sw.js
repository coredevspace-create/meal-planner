// Service worker : priorite au reseau (toujours la derniere version deployee),
// le cache ne sert que de secours hors connexion.
const CACHE_NAME = 'repas-cache-v10';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './js/app.js',
  './js/utils.js',
  './js/store.js',
  './js/generator.js',
  './js/shopping.js',
  './js/firebase-sync.js',
  './js/photos.js',
  './js/backup.js',
  './manifest.json',
  './icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Seulement nos propres fichiers : Firebase, Google Drive, etc. passent directement.
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
