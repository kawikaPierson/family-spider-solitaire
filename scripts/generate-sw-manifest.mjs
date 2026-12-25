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
import { FACE_DECKS, cardArtPath } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath } from '../assets/cardArt/backRegistry.js';
import { SOUND_PATHS } from '../ui/sound.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

// Text file types among the precached set (svg is XML, so it's text too) - git's
// core.autocrlf can check these out with CRLF on Windows even though the committed blob (and
// a Linux CI checkout) is LF. Normalizing to LF before hashing (binary types below are read
// as raw bytes, untouched) keeps the hash - and so PRECACHE_VERSION/BUILD_ID - dependent only
// on logical content, not on which OS generated it.
const TEXT_EXTENSIONS = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest']);

function readForHashing(absPath) {
  if (TEXT_EXTENSIONS.has(path.extname(absPath))) {
    return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  }
  return readFileSync(absPath);
}

const RANKS = Array.from({ length: 13 }, (_, i) => i + 1);
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

const urls = new Set();

// App shell: the document itself, styles, every JS module actually imported at runtime
// (see ui/main.js's own import list), and the manifest/icons that make installation possible.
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
  'ui/solvableDealManager.js',
  'ui/solvabilityWorker.js',
  'engine/spiderEngine.js',
  'engine/rng.js',
  'engine/strategySearch.js',
  'engine/complexityScreen.js',
  'engine/difficultyCache.js',
  'engine/difficultyDealCache.js',
  'engine/progressCheck.js',
  'engine/strategicGroups.js',
  'assets/cardArt/faceDeckRegistry.js',
  'assets/cardArt/backRegistry.js',
  'assets/cardArt/cardBack.js',
  'assets/cardArt/classicDeck/manifest.js',
  'assets/starterDifficultyDeals.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-16.png',
  'icons/favicon-32.png',
];
shell.forEach((u) => urls.add(u));

// Every card, in every selectable face deck - not just the one currently in Settings. Court
// cards also get their mobile-WebP companion precached alongside the desktop SVG (see
// faceDeckRegistry.js's cardArtPath `preferMobile` option) - which device needs which isn't
// known at precache time, so both are included.
for (const deck of FACE_DECKS) {
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      urls.add(cardArtPath(deck.id, rank, suit));
      if (deck.mobileCourtArt) urls.add(cardArtPath(deck.id, rank, suit, { preferMobile: true }));
    }
  }
}

// Every selectable card back that actually loads a file (the "Simple" placeholder is drawn
// in code - see cardBack.js above - so it has no file of its own to precache).
for (const back of CARD_BACKS) {
  const url = backArtPath(back.id);
  if (url) urls.add(url);
}

// Every sound effect the game can play - flattened since a couple of entries are pools of
// several files (see ui/sound.js) rather than a single path.
Object.values(SOUND_PATHS).flat().forEach((u) => urls.add(u));

const sorted = [...urls].sort();

// Version = a content hash of every precached file plus service-worker.js's own logic (see
// that file's BUILD_ID comment for why the latter matters). Self-referential bits are
// normalized/excluded first so this stays idempotent across repeated runs.
const swPath = path.join(root, 'service-worker.js');
const swSource = readFileSync(swPath, 'utf8');
const BUILD_ID_PATTERN = /const BUILD_ID = '[^']*';/;
if (!BUILD_ID_PATTERN.test(swSource)) throw new Error('service-worker.js is missing its BUILD_ID marker');

const hash = createHash('sha256');
for (const url of sorted) {
  if (url === 'sw-precache-manifest.js') continue; // this script's own output - hashing it would be circular
  const relPath = url === './' ? 'index.html' : url;
  hash.update(readForHashing(path.join(root, relPath)));
}
hash.update(swSource.replace(BUILD_ID_PATTERN, "const BUILD_ID = '';").replace(/\r\n/g, '\n'));
const version = hash.digest('hex').slice(0, 16);

writeFileSync(swPath, swSource.replace(BUILD_ID_PATTERN, `const BUILD_ID = '${version}';`));

const out = `// GENERATED by scripts/generate-sw-manifest.mjs - do not hand-edit.
// Re-run after adding/removing a deck, back, sound, or core source file, or editing the
// content of any listed file or service-worker.js itself (the version hash covers all three).
self.PRECACHE_VERSION = ${JSON.stringify(version)};
self.PRECACHE_URLS = ${JSON.stringify(sorted, null, 2)};
`;

writeFileSync(path.join(root, 'sw-precache-manifest.js'), out);
console.log(`wrote sw-precache-manifest.js and stamped service-worker.js with ${sorted.length} URLs, version ${version}`);
