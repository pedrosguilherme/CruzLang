/* CruzLang — cache da aplicação para uso offline. */

const CACHE_NAME = 'cruzlang-v1';

const APP_FILES = [
  './',
  './index.html',
  './privacy.html',
  './support.html',
  './manifest.webmanifest',
  './styles.css',
  './icons/favicon.ico',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/db.js',
  './js/demo.js',
  './js/epub.js',
  './js/i18n.js',
  './js/pdf.js',
  './js/plain.js',
  './js/settings.js',
  './js/speech.js',
  './js/srs.js',
  './js/stats.js',
  './js/translate.js',
  './js/ui.js',
  './vendor/jszip.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './exemplos/lantern-keeper.epub'
];

const scopeUrl = () => self.registration.scope;
const absolute = (path) => new URL(path, scopeUrl()).toString();

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_FILES.map(absolute)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || caches.match(absolute('./index.html'));
        })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
