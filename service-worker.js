// Classic (non-module) service worker, deliberately - module-type service workers aren't
// reliably supported across Android/iOS/Windows browsers yet, and importScripts() gives the
// same "pull in the generated asset list" result without that risk.
//
// BUILD_ID below is rewritten in place by scripts/generate-sw-manifest.mjs on every run and
// otherwise unused - its only job is making sure THIS file's own bytes change whenever
// precached content changes. The browser's update check does a byte-for-byte comparison of
// this exact file and nothing else; a change buried only in the imported
// sw-precache-manifest.js is invisible to that check, so without this, a new version could
// sit forever undetected no matter how much the precached content changed underneath it.
const BUILD_ID = '7746568091783e02';
importScripts('./sw-precache-manifest.js');

const CACHE_NAME = `spider-precache-${self.PRECACHE_VERSION}`;
const RUNTIME_CACHE_NAME = `spider-runtime-${self.PRECACHE_VERSION}`;

// Everything this service worker ever creates is a Cache Storage entry, entirely separate
// from localStorage/IndexedDB - player settings, saved games and stats live there, and
// nothing below ever touches it. Updating or even fully clearing every cache this file
// knows about can never lose player data.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(self.PRECACHE_URLS))
  );
  // Deliberately NOT calling skipWaiting() here - an already-open tab keeps running on its
  // current cache until the player chooses to update (see main.js's updatefound handling),
  // rather than having its assets swapped out from underneath it mid-session.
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

// A waiting worker only ever activates when the page explicitly asks it to (see the Update
// button in Settings), by posting this message.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

// Cache-first for everything precached (instant and fully offline), falling through to the
// network - and caching what it fetches, so assets added after this version was built (or
// simply missed) are available offline too from then on - and finally, for a navigation
// that can't reach the network at all, back to the precached app shell itself so the game
// always has somewhere to land rather than showing the browser's own offline error page.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(RUNTIME_CACHE_NAME);
          cache.put(request, response.clone());
        }
        return response;
      } catch (err) {
        if (request.mode === 'navigate') {
          const shell = await caches.match('./');
          if (shell) return shell;
        }
        throw err;
      }
    })()
  );
});
