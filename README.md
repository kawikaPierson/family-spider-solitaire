# Family Spider Solitaire

This is a self-contained review build, assembled from the available game source, solver
and card-art archives. No site has been published or changed. It needs no external
services, packages, analytics or accounts. Play and settings are local to the device.

## Try the build

1. Extract the archive into a **new** folder. Leave the original game intact.
2. Open a terminal in the folder containing `index.html`. Run `python -m http.server 8000 --bind 127.0.0.1`
   (on Windows, use `py` instead of `python` if needed).
3. Open `http://localhost:8000/`. Don't double-click the HTML file. The game uses ES modules,
   a worker and a service worker. Use localhost or HTTPS. The app can run in a subfolder on
   GitHub Pages. Keep the same folder structure and capitalization.

**The standalone build is silent.** The working sound module and recordings were not among
the supplied files. No sound file has been renamed, replaced or generated.

## Merge into the existing project

Make a branch or backup first. Compare this build with the live version before replacing files,
especially if you have more recent UI edits or additional card styles. Keep the original
`ui/sound.js`, its recordings and any sound dependencies in their existing locations.
The new `ui/audioAdapter.js` uses the original `playSound` and `playRandomSound` exports
with the original cue names when the manifest lists `./ui/sound.js`.

- Merge `index.html`, `ui/`, `engine/`, `assets/starterDifficultyDeals.json`, the two
  card registries under `assets/cardArt/`. If you have a custom registry, preserve
  its existing IDs and the exports used by `ui/main.js`. The full art and
  icon set here is for standalone use; you need not overwrite working originals.
- Merge the manifest, service worker and build script. If you use a different sound
  directory outside `ui/`, `assets/`, `sounds/` or `audio/`, add it to
  `scripts/generate-sw-manifest.mjs`.
- **After merging, run `node scripts/generate-sw-manifest.mjs` in the combined project.**
  This includes the live sound module and recordings in the offline file list. Do not
  copy the standalone precache list over the newly generated one. Check that
  `sw-precache-manifest.js` includes `./ui/sound.js` and the expected audio files.
- Use Node 24 for the included checks: `node --test test/*.mjs`. No npm install is needed.
  If your project has its own package.json, keep it. Upload the updated source, assets,
  manifest, service worker and regenerated precache list together. Wait for the update
  to finish in Settings before testing offline.

## Playing

- Tap to move automatically; tap the same moved card again to cycle alternative destinations.
  Drag for a specific target. Hold a covered face-up card for **320 ms** to inspect it, even
  when it is movable. Moving past the drag threshold before then starts a normal drag.
- **Give Up** is shown when an attempt has moves. Opening it doesn't abandon the game.
  New Game selects a fresh deal; Restart uses the same shuffle; Show Solution starts a
  read-only walkthrough. Cancel preserves the position and Undo. Undo back to the initial
  board restores the New Game label.
- **New Game** on an untouched deal offers a fresh deal or a solution. After a win it also
  offers Restart and Suggested Solution. During replay the choices
  are a new game, restart or cancel. There is no way back into the abandoned attempt.
- The replay always starts from the original deal, paused. Next plays a strategy section;
  Back rewinds a section. Play/Pause controls automatic playback. A reload restores a paused
  replay, not the player's prior position. A missing solution triggers a cancellable, bounded
  search from the opening deal. An inconclusive search is **not** a finding of impossibility.
- **Settings > Appearance > Four colors** works with the chosen card style. It switches
  clubs to blue and diamonds to amber, leaving hearts red and light-deck spades black.
  Dark-deck spades use black with a pale outline. The original pip shapes stay visible.
  The minimum blue/amber ink-to-face contrast calculated from the SVG fills is 4.88:1.
  This doesn't measure the effect of dimming, display settings or individual color vision.
- The toggle changes only the relevant SVG fill/stroke values in memory, not the source
  artwork. `ui/suitPalette.js` shares requests for repeated faces and releases old image
  URLs when the palette or deck changes. Non-SVG faces, including PNGs, keep their original
  colors; embedded photographs and other artwork are not recolored. Custom decks with
  different ink values need corresponding entries in `ui/suitPalette.js`. If the site uses
  a Content Security Policy, allow same-origin image requests and `blob:` image sources.

## Difficulty and catalog

The shipped catalog contains 30 distinct shuffles: 1, 2 and 4 suits, up to four rated
bands per suit count, three per band where that band is actually findable. One suit's
hardest band and four suits' easiest band have no members - the solver essentially
always wins at one suit and essentially always struggles at four, so neither extreme
has a real example to ship. All solutions were checked under both empty-column rules
(60 completed replays). Strict-rule solutions work with the relaxed rule as well.
The pools are seeded once and replenished on demand, not all at once. Random shuffles,
the top of the difficulty slider and a depleted pool may produce a deal without a proof.

The raw strategic score and the existing discount for multiple successful searches are
retained. The opening adjustment counts how many of the initial 44 hidden tableau cards
the solver exposed **before the first stock deal**, including a reveal after a run clears.
The reference counts for one, two and four suits are 12, 13 and 17. Each extra card reduces
the selection score by 1%; each missing card raises it by 1%, capped at 10% in either
direction. The reference counts, weights and slider anchors are initial calibration choices,
not estimates of player win probability. The opening measure describes the saved solution,
not necessarily the best opening possible. See `engine/difficultyCache.js`.

The catalog is a build artifact, not something a phone must generate. To rebuild it after
changing the engine or rating scheme, use `node scripts/generate-starter-deals.mjs`, check
band coverage and rerun the tests and manifest generator. The generator checks that each
candidate still fits its intended band. It can take several minutes.

## Engineering notes and verification

Normal moves update only the stacks whose immutable column arrays changed. A new deck or
back invalidates all stacks. Resize recalculates overlap; interrupted moves and deal arrivals
settle their temporary styles. Stock and completed-run elements update on content changes.
The engine has a whole-run move generator for search, cached column encodings, compact
card-ID saves and legacy save migration. Storage failure leaves play available in memory;
persistence and offline play depend on browser storage.

The Node checks cover the solver, all 72 catalog replays, opening progress, migration,
replay, drag cancellation, hold-to-peek, state-dependent game choices, search cancellation,
deck changes and interrupted animations. UI and offline checks use simulated DOM events
and Cache Storage. They do not establish browser-specific layout or PWA installability.

Before releasing, test on iPhone Safari, Android Chrome and Windows Chrome or Edge:
- Check portrait and landscape, particularly a long column near the bottom controls.
  Rotate during a deal and mid-drag. Confirm no card disappears or remains displaced.
- Try a quick drag, a hold, a canceled drag and a tap. Change both face and back styles.
  Check the four-color suit shapes on overlapped cards and with reduced motion enabled.
- Test a rated deal and an ordinary shuffle. Cancel a search and verify Undo. Watch a
  solution, reload, then restart. Try a new game after winning.
- Confirm the original audio cues, including a completed run, work in the merged project.
  Wait for offline readiness, install, disconnect, close and reopen, and try playing again.
