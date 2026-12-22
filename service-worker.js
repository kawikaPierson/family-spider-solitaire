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
const BUILD_ID = 'a368eb3b71cd2c36';
importScripts('./sw-precache-manifest.js');

const CACHE_NAME = `spider-precache-${self.PRECACHE_VERSION}`;
const RUNTIME_CACHE_NAME = `spider-runtime-${self.PRECACHE_VERSION}`;

// Everything this service worker ever creates is a Cache Storage entry, entirely separate
// from localStorage/IndexedDB - player settings, saved games and stats live there, and
// nothing below ever touches it. Updating or even fully clearing every cache this file
// knows about can never lose player data.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // cache: 'reload' bypasses the browser's own HTTP cache for each request, so a new
      // version's precache is always built from genuinely fresh bytes - without this, a
      // file the browser happened to have cached from an earlier visit could get copied
      // straight into the new version instead of actually being re-fetched.
      cache.addAll(self.PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' })))
    )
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
      // Scoped to THIS version's own caches specifically, rather than caches.match(request)
      // searching all of Cache Storage - that would also match a previous version's entries
      // if activate's cleanup hasn't finished yet, serving genuinely stale content instead
      // of what this exact worker actually precached.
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
