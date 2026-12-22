// Classic (non-module) service worker, deliberately - module-type service workers aren't
// reliably supported across Android/iOS/Windows browsers yet, and importScripts() gives the
// same "pull in the generated asset list" result without that risk.
//
// BUILD_ID is rewritten in place by scripts/generate-sw-manifest.mjs on every run and
// otherwise unused - its only job is making this file's own bytes change whenever precached
// content changes, since the browser's update check only ever byte-compares THIS file,
// never anything pulled in via importScripts() (like sw-precache-manifest.js).
const BUILD_ID = 'c3a474de1e429c7f';
importScripts('./sw-precache-manifest.js');

const CACHE_NAME = `spider-precache-${self.PRECACHE_VERSION}`;
const RUNTIME_CACHE_NAME = `spider-runtime-${self.PRECACHE_VERSION}`;

// Everything here lives in Cache Storage, entirely separate from localStorage/IndexedDB -
// player settings and saved games are untouched by anything below.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // cache: 'reload' bypasses the browser's HTTP cache per request, so the precache is
      // always built from genuinely fresh bytes rather than whatever was already cached
      // from an earlier visit.
      cache.addAll(self.PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
  // Deliberately NOT calling skipWaiting() - an already-open tab keeps its current version
  // until the player chooses to update (see main.js), not interrupted mid-session.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('spider-') && name !== CACHE_NAME && name !== RUNTIME_CACHE_NAME)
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
  // happens to still be showing.
  if (event.data?.type === 'GET_VERSION') {
    event.ports[0]?.postMessage({ version: self.PRECACHE_VERSION });
  }
});

// Cache-first, then network (caching what it fetches for next time), then - for a
// navigation that can't reach the network at all - the precached app shell itself, so the
// game always has somewhere to land instead of the browser's own offline error page.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      // Scoped to this version's own caches - caches.match(request) would also match a
      // prior version's entries before activate's cleanup finishes, serving stale content.
      const precache = await caches.open(CACHE_NAME);
      const runtimeCache = await caches.open(RUNTIME_CACHE_NAME);
      const cached = (await precache.match(request)) || (await runtimeCache.match(request));
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) {
          runtimeCache.put(request, response.clone());
        }
        return response;
      } catch (err) {
        if (request.mode === 'navigate') {
          const shell = await precache.match('./');
          if (shell) return shell;
        }
        throw err;
      }
    })()
  );
});
