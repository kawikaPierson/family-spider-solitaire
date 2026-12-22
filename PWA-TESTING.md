# PWA verification

What's been checked automatically (by code, not a browser) vs. what still needs a real
browser or device.

## Verified automatically, already passing

- `manifest.webmanifest` is valid JSON with the required fields (`name`, `icons` including
  192/512 `any` and `maskable` purposes, `start_url`, `display`).
- Every one of the 293 URLs the service worker precaches (`sw-precache-manifest.js`) resolves
  with HTTP 200 from a local server - if any were missing, `cache.addAll()` in `service-worker.js` would
  fail atomically and silently skip precaching everything.
- `start_url`, `scope`, icon paths, and the service worker's own `importScripts()`/registration
  path all resolve correctly both at a bare localhost root and under
  `https://kawikapierson.github.io/family-spider-solitaire/` - verified with the same URL
  resolution algorithm browsers use (Node's `URL`, not a guess).
- The existing game test suite (`npm test`, 12 tests) still passes unchanged.

None of this proves a browser will actually *offer* to install the app or that a phone will
*actually* work offline - those require the real thing.

## Chrome DevTools (desktop, 5 minutes)

1. Serve the site over `https://` (the deployed GitHub Pages URL) or `http://localhost` -
   service workers refuse to register anywhere else.
2. Open DevTools → **Application** tab.
3. **Manifest** section: confirms name, icons, start_url, theme color all parsed correctly,
   and flags anything invalid.
4. **Service Workers** section: should show `service-worker.js` as activated and running.
5. Check **"Offline"** in that same panel, then reload the page - the game should load and
   be fully playable with zero network requests succeeding.
6. Run a **Lighthouse** audit (Lighthouse tab → category "Progressive Web App" isn't a
   distinct category in newer Chrome, but the installability checks surface under
   DevTools → Application → Manifest, which flags anything disqualifying).

## Android (needs a physical or emulated Android device)

1. Visit the GitHub Pages URL in Chrome.
2. Either wait for Chrome's own install banner, or open the **⋮** menu → **Install app**
   (or **Add to Home screen**, older Chrome versions phrase it differently).
3. Launch it from the home screen icon - it should open in its own window with no browser
   address bar (`display: standalone`).
4. Turn on Airplane Mode, relaunch from the home screen icon, confirm the game loads and is
   playable (deal, move cards, undo) with no connection.
5. Confirm both portrait and landscape layouts still work in the installed app.

## iPhone / iPad (needs a physical or simulated iOS device)

iOS Safari has no install *prompt* at all and ignores the web manifest for this purpose -
only the `apple-touch-icon` link tag and `apple-mobile-web-app-*` meta tags (already in
`index.html`) matter here.

1. Visit the GitHub Pages URL in Safari (must be Safari - Chrome/Firefox on iOS can't install
   to the home screen).
2. Tap the **Share** icon → **Add to Home Screen**.
3. Launch from the home screen icon - should open standalone (no Safari chrome).
4. Turn on Airplane Mode, relaunch, confirm it still loads and plays.

## Windows / desktop (Chrome or Edge)

1. Visit the GitHub Pages URL.
2. Click the install icon in the address bar (a monitor-with-arrow icon), or **⋮** menu →
   **Install Family Spider Solitaire…**.
3. Launch the installed app from the Start menu, disconnect from the network (or use
   DevTools' Offline checkbox on the installed app's own window), confirm it still loads.

## Update flow (any platform)

1. Load the app once, confirm Settings shows **"Offline-ready."**
2. Change any precached file's content (even whitespace) and run
   `npm run generate-sw-manifest` - this changes the content hash, so the next deploy ships
   under a new cache name automatically.
3. Deploy, then reopen an already-installed/open copy of the app. Settings should show
   **"An update has downloaded"** with an **Update Now** button rather than the game
   silently changing underneath you mid-session.
4. Click **Update Now** - the page reloads once, onto the new version.
5. Confirm appearance settings, hotkeys, and the saved-default settings (**Save as
   Default**) all survived - they live in `localStorage`, which nothing in `service-worker.js` ever
   touches; only old *Cache Storage* entries (the previous version's precached files) are
   cleaned up.

## Known limitations

- Service workers require a secure context: `https://` or `http://localhost`. If you ever
  test by pointing a phone at this dev machine's local-network IP
  (`http://192.168.x.x:8731`) instead of the deployed HTTPS URL, registration will silently
  fail - that's expected, not a bug. Use the real GitHub Pages URL for any on-device test.
- The very first visit still needs a real connection, to actually download and precache
  everything once. After that one visit, no connection is required again until the app is
  updated.
- iOS has no `beforeinstallprompt` event and no way to trigger installation
  programmatically - the in-app **Install App** button falls back to the instructions
  popup there, it can't show iOS's native install UI (there isn't one to show).
