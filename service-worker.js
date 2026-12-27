// Classic (non-module) service worker, deliberately - module-type service workers aren't
// reliably supported across Android/iOS/Windows browsers yet, and importScripts() gives the
// same "pull in the generated asset list" result without that risk.
//
// BUILD_ID is rewritten in place by scripts/generate-sw-manifest.mjs on every run and
// otherwise unused - its only job is making this file's own bytes change whenever precached
// content changes, since the browser's update check only ever byte-compares THIS file,
// never anything pulled in via importScripts() (like sw-precache-manifest.js).
const BUILD_ID = '4f6174a517478968';
importScripts('./sw-precache-manifest.js');

const CACHE_NAME = `spider-precache-${self.PRECACHE_VERSION}`;
const scope = self.registration.scope;
const assetUrls = new Set(self.PRECACHE_URLS.map(url => new URL(url, scope).href));

// Everything here lives in Cache Storage, entirely separate from localStorage/IndexedDB -
// player settings and saved games are untouched by anything below.
// Fetch in small batches so a low-memory device doesn't decode or buffer
// hundreds of card files at once. Keep the old worker on any failed install.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    if (self.PRECACHE_VERSION !== BUILD_ID) throw Error('Update in progress: mismatched manifest');
    const cache = await caches.open(CACHE_NAME);
    const urls = [...assetUrls];
    try {
      for (let i = 0; i < urls.length; i += 8) {
        await cache.addAll(urls.slice(i,i+8).map(url => new Request(url, { cache:'reload' })));
      }
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => /^spider-(precache|runtime)-[a-f0-9]{16}$/.test(name) && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  // A waiting worker only ever activates when the page explicitly asks it to (see the
  // Update button in Settings).
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  // Lets the page show exactly which build is actually running - the source of truth for
  // "did the update really take", rather than inferring it from whether the update banner
  // happens to still be showing. Includes this worker's own URL list (not just its version)
  // so a page checking offline-readiness can validate a cache against the manifest that's
  // actually paired with it, rather than the page's own possibly-stale copy from whenever it
  // loaded - see checkOfflineReady in ui/main.js.
  if (event.data?.type === 'GET_VERSION') {
    event.ports[0]?.postMessage({ version: self.PRECACHE_VERSION, urls: self.PRECACHE_URLS });
  }
});

// Only serve application assets. Don't cache arbitrary queries, unrelated
// pages on the same host, or incomplete network responses.
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const url = new URL(request.url);
  const navigation = request.mode === 'navigate' &&
    (url.pathname === new URL(scope).pathname || url.pathname === new URL('index.html',scope).pathname);
  if (!navigation && !assetUrls.has(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(navigation ? scope : request);
    return cached || fetch(request);
  })());
});
