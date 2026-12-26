// Keeps the whole app available offline. The build fills in the two constants, so every release is a new worker with
// its own cache, and a page is always served together with the files it was built with.
const BUILD = '__BUILD__';
const FILES = ['__FILES__'];

const CACHE = `kurokorec-${BUILD}`;
const SHARED = 'kurokorec-shared';
const BASE = new URL('./', self.location).pathname;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(BASE + file, { cache: 'reload' })))),
  );
});

/** Deletes the files of older versions, once there is no other window that could still be running one of them. */
async function tidy() {
  const { installing, waiting } = self.registration;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (installing || waiting || windows.length > 1) return;
  for (const key of await caches.keys())
    if (key.startsWith('kurokorec-') && key !== CACHE && key !== SHARED) await caches.delete(key);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(tidy().then(() => self.clients.claim()));
});

// The new version waits until the person agrees to reload: an open recording must not lose its code.
self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
  if (event.data === 'tidy') event.waitUntil(tidy());
});

/** Files sent from another app's share sheet are parked in a cache, where the page picks them up. */
async function receive(request) {
  const files = (await request.formData()).getAll('files').filter((file) => typeof file !== 'string');
  const cache = await caches.open(SHARED);
  for (const old of await cache.keys()) await cache.delete(old);
  await Promise.all(
    files.map((file, i) =>
      cache.put(
        `${BASE}shared/${i}`,
        new Response(file, { headers: { 'content-type': file.type, 'x-name': encodeURIComponent(file.name) } }),
      ),
    ),
  );
  return Response.redirect(`${BASE}?start=shared`, 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  if (request.method === 'POST' && url.pathname === `${BASE}share`) {
    event.respondWith(receive(request));
    return;
  }
  if (request.method !== 'GET') return;
  event.respondWith(
    (async () => {
      const address = url.origin + url.pathname;
      const cache = await caches.open(CACHE);
      // A window that has not been reloaded yet asks for files of its own version.
      return (await cache.match(address)) ?? (await caches.match(address)) ?? fetch(request);
    })(),
  );
});
