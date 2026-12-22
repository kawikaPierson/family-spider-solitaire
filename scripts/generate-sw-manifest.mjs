// Builds sw-precache-manifest.js: the exact list of URLs the service worker precaches.
// Deliberately derived from the SAME registries/constants the app itself uses (FACE_DECKS,
// CARD_BACKS, SOUND_PATHS) rather than a hand-typed list or a blind directory walk - that
// guarantees every selectable deck/back/sound is covered (including ones the player hasn't
// chosen yet), automatically stays correct if a deck/back/sound is added later, and never
// accidentally ships dev-only leftovers (READMEs, preview.html, unused alternate art) that
// no registry actually points to.
//
// Re-run manually (`node scripts/generate-sw-manifest.mjs`) after adding/removing any deck,
// back, sound, or core source file. Not part of the deploy pipeline - the generated file is
// committed like any other source file.
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FACE_DECKS } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath } from '../assets/cardArt/backRegistry.js';
import { SOUND_PATHS } from '../ui/sound.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const RANKS = Array.from({ length: 13 }, (_, i) => i + 1);
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

const urls = new Set();

// App shell: the document itself, styles, every JS module actually imported at runtime
// (see ui/main.js's own import list - cardSvg.js/suitShapes.js are legacy and unused, so
// deliberately not listed here), and the manifest/icons that make installation possible.
const shell = [
  './',
  'index.html',
  'manifest.webmanifest',
  // The generated manifest itself - index.html loads it directly (so the page can read
  // PRECACHE_VERSION/PRECACHE_URLS), and that request goes through the service worker's own
  // fetch handler like any other same-origin GET, so it needs to be precached too or an
  // offline page load can't resolve it. Deliberately excluded from the hash below - it's
  // this script's own OUTPUT, so hashing it would be circular.
  'sw-precache-manifest.js',
  'ui/styles.css',
  'ui/main.js',
  'ui/sound.js',
  'engine/spiderEngine.js',
  'engine/rng.js',
  'assets/cardArt/faceDeckRegistry.js',
  'assets/cardArt/backRegistry.js',
  'assets/cardArt/cardBack.js',
  'assets/cardArt/classicDeck/manifest.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-16.png',
  'icons/favicon-32.png',
];
shell.forEach((u) => urls.add(u));

// Every card, in every selectable face deck - not just the one currently in Settings.
for (const deck of FACE_DECKS) {
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      urls.add(`${deck.baseDir}/${deck.filename(rank, suit)}`);
    }
  }
}

// Every selectable card back that actually loads a file (the "Simple" placeholder is drawn
// in code - see cardBack.js above - so it has no file of its own to precache).
for (const back of CARD_BACKS) {
  const url = backArtPath(back.id);
  if (url) urls.add(url);
}

// Every sound effect the game can play.
Object.values(SOUND_PATHS).forEach((u) => urls.add(u));

const sorted = [...urls].sort();

// Hash every precached file's actual CONTENT (not just the list of paths), so editing an
// existing file - tweaking an SVG's path data, adjusting main.js - changes the version just
// as reliably as adding or removing one. service-worker.js's OWN logic is folded in too (with its
// self-referential BUILD_ID line normalized out first, so this doesn't depend on whatever
// the previous run happened to stamp there) - editing the service worker's install/fetch
// logic itself needs to count as a real change just as much as any precached asset does.
// That makes the cache version fully automatic: a fresh cache ships exactly when something
// relevant actually changed, with no "did I remember to bump the version" step for whoever
// edits the app.
const hash = createHash('sha256');
for (const url of sorted) {
  if (url === 'sw-precache-manifest.js') continue; // this script's own output - hashing it would be circular
  const relPath = url === './' ? 'index.html' : url;
  hash.update(readFileSync(path.join(root, relPath)));
}
const swPath = path.join(root, 'service-worker.js');
const swSource = readFileSync(swPath, 'utf8');
const BUILD_ID_PATTERN = /const BUILD_ID = '[^']*';/;
hash.update(swSource.replace(BUILD_ID_PATTERN, "const BUILD_ID = '';"));
const version = hash.digest('hex').slice(0, 16);

// The browser's service-worker update check only ever byte-compares service-worker.js itself - never
// anything it pulls in via importScripts() - so a change visible only in the generated
// manifest below would be completely invisible to it. Stamping the same version into service-worker.js
// is what makes THIS file's bytes actually change too, which is what gets a genuine update
// noticed and installed instead of silently stuck forever on whatever version shipped first.
if (!BUILD_ID_PATTERN.test(swSource)) throw new Error('service-worker.js is missing its BUILD_ID marker');
writeFileSync(swPath, swSource.replace(BUILD_ID_PATTERN, `const BUILD_ID = '${version}';`));

const out = `// GENERATED by scripts/generate-sw-manifest.mjs - do not hand-edit.
// Re-run that script after adding/removing a deck, back, sound, or core source file, or
// after editing the content of any file it lists below, or service-worker.js itself (the version hash
// covers all three).
self.PRECACHE_VERSION = ${JSON.stringify(version)};
self.PRECACHE_URLS = ${JSON.stringify(sorted, null, 2)};
`;

writeFileSync(path.join(root, 'sw-precache-manifest.js'), out);
console.log(`wrote sw-precache-manifest.js and stamped service-worker.js with ${sorted.length} URLs, version ${version}`);
