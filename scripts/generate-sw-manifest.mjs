// Builds sw-precache-manifest.js: the exact list of URLs the service worker precaches.
// Card/back/sound entries are derived from the app's own registries (FACE_DECKS, CARD_BACKS,
// SOUND_PATHS) rather than a blind folder walk - that guarantees every selectable deck/back/
// sound is covered (including ones the player hasn't chosen yet), stays correct automatically
// if one is added later, and never accidentally ships a dev-only leftover (a license notice,
// an unused alternate art folder) that no registry actually points to.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join } from 'node:path';
import { FACE_DECKS, cardArtPath } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath } from '../assets/cardArt/backRegistry.js';
import { SOUND_PATHS } from '../ui/sound.js';

const root = fileURLToPath(new URL('../', import.meta.url));

// git's core.autocrlf can check these text types out with CRLF on Windows even though the
// committed blob (and a Linux CI checkout) is LF - normalizing before hashing (binary types
// below are read as raw bytes, untouched) keeps the hash, and so PRECACHE_VERSION/BUILD_ID,
// dependent only on logical content, not on which OS generated it. A pure line-ending change
// would otherwise look like a real update to every installed player.
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt']);
function readForHashing(absPath) {
  if (TEXT_EXTENSIONS.has(extname(absPath))) return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  return readFileSync(absPath);
}

function collect(folder) {
  const found = [];
  for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    const file = folder + '/' + item.name;
    if (item.isDirectory()) found.push(...collect(file));
    else if (item.isFile()) found.push(file);
  }
  return found;
}

const RANKS = Array.from({ length: 13 }, (_, i) => i + 1);
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

const assets = new Set([
  'index.html', 'manifest.webmanifest', 'assets/starterDifficultyDeals.json',
  'assets/cardArt/faceDeckRegistry.js', 'assets/cardArt/backRegistry.js',
  'assets/cardArt/cardBack.js', 'assets/cardArt/classicDeck/manifest.js',
]);
for (const folder of ['ui', 'engine', 'icons']) collect(folder).forEach(u => assets.add(u));
for (const folder of ['sounds', 'audio']) if (existsSync(join(root, folder))) collect(folder).forEach(u => assets.add(u));

// Every card, in every selectable face deck - not just the one currently in Settings. Court
// cards also get their mobile-WebP companion precached alongside the desktop SVG (see
// faceDeckRegistry.js's cardArtPath `preferMobile` option) - which device needs which isn't
// known at precache time, so both are included.
for (const deck of FACE_DECKS) {
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      assets.add(cardArtPath(deck.id, rank, suit));
      if (deck.mobileCourtArt) assets.add(cardArtPath(deck.id, rank, suit, { preferMobile: true }));
    }
  }
}
// Every selectable card back that actually loads a file (the drawn placeholder has none).
for (const back of CARD_BACKS) {
  const url = backArtPath(back.id);
  if (url) assets.add(url);
}
// Every sound effect the game can play - flattened since a couple of entries are pools of
// several files rather than a single path (see ui/sound.js).
Object.values(SOUND_PATHS).flat().forEach(u => assets.add(u));

const sorted = [...assets].sort();
const hash = createHash('sha256');
const workerFile = join(root, 'service-worker.js');
const worker = readFileSync(workerFile, 'utf8').replace(/const BUILD_ID = '[^']*';/, "const BUILD_ID = 'pending';");
hash.update(worker.replace(/\r\n/g, '\n'));
for (const path of sorted) hash.update(path + '\0').update(readForHashing(join(root, path)));
const version = hash.digest('hex').slice(0, 16);
const urls = ['./', './sw-precache-manifest.js', ...sorted.map(path => './' + path)];
writeFileSync(join(root, 'sw-precache-manifest.js'),
  'self.PRECACHE_VERSION = ' + JSON.stringify(version) + ';\nself.PRECACHE_URLS = ' + JSON.stringify(urls, null, 2) + ';\n');
writeFileSync(workerFile, worker.replace("const BUILD_ID = 'pending';", "const BUILD_ID = '" + version + "';"));
console.log('Precache:', urls.length, 'URLs, version', version);
