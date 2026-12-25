// Local standing pools of deals for the "Choose difficulty" slider, so New Game can hand one
// out instantly instead of running a multi-second (sometimes multi-minute, for 4-suit) search
// on the spot. Backed by localStorage, same silent-fail-on-storage-trouble reasoning as
// everything else in this app that touches it - a pool miss just means the caller falls back
// to an ordinary shuffle, never a crash. New storage key (not the old
// spiderSolitaire.solvableDeals.v1) since the entry shape is completely different now
// (certificates + complexity scores, not bare seeds) - that old key is simply left orphaned,
// same as this app does for any other incompatible storage-shape change.
import { legalMoves, legalWholeRunMoves, createGame, applyMove, isWon } from './spiderEngine.js';
import { measureOpeningProgress, orderedDealKey } from './strategySearch.js';
import { makeCacheEntry, verifyCacheEntry, scoreToSlider, effectiveScore, CALIBRATION_VERSION } from './difficultyCache.js';

// Stamped into every certificate this app generates, and required to match exactly for a
// stored certificate to still verify (see strategySearch.js's verifyCertificate) - kept as
// constants here, the one place both the generating worker and this selection/verification
// module import them from, so they can never drift apart.
export const CERTIFICATE_ENGINE_VERSION = 'family-spider-engine-v1';
export const CERTIFICATE_GENERATOR_VERSION = 'family-spider-deck-v1';
export const adapterEngine = {
  version: CERTIFICATE_ENGINE_VERSION,
  generatorVersion: CERTIFICATE_GENERATOR_VERSION,
  legalMoves,
  legalWholeRunMoves,
  apply: applyMove,
  isWon,
};

const STORAGE_KEY = 'spiderSolitaire.difficultyDeals.v1';
export const SUIT_COUNTS = [1, 2, 4];
// Every verified deal is generated under the stricter allowDealOnEmptyColumn:false - a
// winning path found there stays legal under the relaxed rule too (that rule only ever ADDS
// legal deal moves), so the same certificate is safe to serve regardless of the player's
// current rule choice.
export const GENERATION_RULES = (suitCount) => ({ suitCount, allowDealOnEmptyColumn: false });

// Pool membership is based on the current calibration, never a stored band.
export const VERIFIED_TARGET_PER_BAND = 3;
export const BAND_COUNT = 4;
const UNVERIFIED_TARGET = 5;
export { effectiveScore, makeCacheEntry };

function emptyPools() {
  const pools = { verified: {}, unverified: {}, seeded: false };
  for (const n of SUIT_COUNTS) {
    pools.verified[n] = [];
    pools.unverified[n] = [];
  }
  return pools;
}

// A memory fallback keeps the game playable even when storage is disabled.
let memoryPools = emptyPools();
let memoryOnly = false;
function load() {
  if (memoryOnly) return memoryPools;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed) return emptyPools();
    const pools = emptyPools();
    pools.seeded = parsed.seeded === CALIBRATION_VERSION ? CALIBRATION_VERSION : false;
    for (const n of SUIT_COUNTS) {
      const list = parsed.verified?.[n];
      if (Array.isArray(list)) {
        pools.verified[n] = list.filter(e => e?.suitCount === n && e.certificate &&
          Number.isFinite(e.complexity?.score) && e.complexity.score >= 0);
      }
      const raw = parsed.unverified?.[n];
      if (Array.isArray(raw)) pools.unverified[n] = raw.filter(e => typeof e?.seed === 'string');
    }
    return pools;
  } catch {
    memoryOnly = true;
    return memoryPools;
  }
}

function save(pools) {
  memoryPools = pools;
  if (memoryOnly) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pools));
  } catch { memoryOnly = true; }
}

export function bandOf(entry, suitCount = entry.suitCount) {
  return Math.min(BAND_COUNT - 1, Math.floor(scoreToSlider(effectiveScore(entry), suitCount) / 25));
}

export function verifiedBandDepleted(n, band) {
  return load().verified[n].filter(e => bandOf(e) === band).length < VERIFIED_TARGET_PER_BAND;
}

export function unverifiedDepleted(n) {
  return load().unverified[n].length < UNVERIFIED_TARGET;
}

function validateEntry(n, entry) {
  if (!entry?.analysisComplete || entry.suitCount !== n || entry.rules?.allowDealOnEmptyColumn !== false ||
      !verifyCacheEntry(adapterEngine, entry)) return false;
  const cert = entry.certificate;
  if (typeof cert.initialState.seed !== 'string') return false;
  // dealSeed is the search RNG seed, NOT the shuffle seed.
  const root = createGame(cert.initialState.seed, GENERATION_RULES(n));
  if (orderedDealKey(root) !== cert.initialKey) return false;
  cert.openingProgress = measureOpeningProgress(adapterEngine, cert);
  entry.calibrationVersion = CALIBRATION_VERSION;
  return true;
}

function insertVerified(pools, n, entry) {
  if (!validateEntry(n, entry)) return false;
  const list = pools.verified[n];
  if (list.some(x => x.certificate.initialKey === entry.certificate.initialKey)) return false;
  const band = bandOf(entry);
  if (list.filter(x => bandOf(x) === band).length >= VERIFIED_TARGET_PER_BAND) return false;
  list.push(entry);
  return true;
}

export function addVerifiedIfNeeded(n, entry) {
  const pools = load();
  if (!insertVerified(pools, n, entry)) return false;
  save(pools);
  return true;
}

export function addUnverifiedIfNeeded(n, entry) {
  const pools = load();
  const list = pools.unverified[n];
  if (typeof entry?.seed !== 'string' || list.length >= UNVERIFIED_TARGET ||
      list.some(x => x.seed === entry.seed)) return false;
  list.push(entry);
  save(pools);
  return true;
}

export function takeVerifiedDeal(n, { targetSlider = 50, tolerance = 12 } = {}) {
  const pools = load();
  const list = pools.verified[n];
  const targetBand = Math.min(BAND_COUNT - 1, Math.floor(targetSlider / 25));
  // Check the selected proof rather than replaying every cached win on every
  // New Game. A corrupt candidate is discarded and the next one is tried.
  while (list.length) {
    const candidates = list.map((entry, index) => ({
      index, band: bandOf(entry), distance: Math.abs(scoreToSlider(effectiveScore(entry), n) - targetSlider)
    }));
    const inBand = candidates.filter(c => c.band === targetBand);
    const options = inBand.length ? inBand : candidates;
    const nearest = Math.min(...options.map(c => c.distance));
    const pool = options.filter(c => c.distance <= Math.max(tolerance, nearest));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const [entry] = list.splice(pick.index, 1);
    if (validateEntry(n, entry)) {
      save(pools);
      return entry;
    }
  }
  save(pools);
  return null;
}

export function takeUnverifiedDeal(n) {
  const pools = load();
  const list = pools.unverified[n];
  if (!list.length) return null;
  const [entry] = list.splice(Math.floor(Math.random() * list.length), 1);
  save(pools);
  return entry;
}

export function suitCountsNeedingWork() {
  return SUIT_COUNTS.filter(n => unverifiedDepleted(n) ||
    Array.from({ length: BAND_COUNT }, (_, i) => verifiedBandDepleted(n, i)).some(Boolean));
}

export function hasSeededCatalog() {
  return load().seeded;
}

// Regrade old entries once and write the entire catalog once. A failed fetch
// is never marked as successful; an ordinary reload will retry it.
export function seedFromStarterCatalog(catalog) {
  const pools = load();
  if (pools.seeded) return;
  if (!SUIT_COUNTS.every(n => Array.isArray(catalog?.verified?.[n]) && Array.isArray(catalog?.unverified?.[n]))) {
    throw new Error('Missing starter deals');
  }
  for (const n of SUIT_COUNTS) {
    // The one-time initial load is deliberately NOT capped at VERIFIED_TARGET_PER_BAND -
    // the bundled catalog was curated under a fixed sequence of shuffles, not necessarily
    // exactly three per band under the live scoring/calibration it's loaded against, so
    // keeping every entry that's still a valid, verifiable proof gives the player the most
    // material to start with rather than discarding "extra" ones the cap would otherwise
    // throw away. addVerifiedIfNeeded's own cap still applies normally to anything the
    // background worker finds afterward.
    const seenKeys = new Set();
    const verified = [];
    for (const entry of [...pools.verified[n], ...catalog.verified[n]]) {
      if (!validateEntry(n, entry)) continue;
      const key = entry.certificate.initialKey;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      verified.push(entry);
    }
    pools.verified[n] = verified;
    // The unverified/hardest-band pool isn't capped here either, for the same reason -
    // addUnverifiedIfNeeded's UNVERIFIED_TARGET cap only governs what the live worker adds.
    const seenSeeds = new Set();
    const unverified = [];
    for (const entry of [...pools.unverified[n], ...catalog.unverified[n]]) {
      if (typeof entry?.seed !== 'string' || seenSeeds.has(entry.seed)) continue;
      seenSeeds.add(entry.seed);
      unverified.push(entry);
    }
    pools.unverified[n] = unverified;
  }
  pools.seeded = CALIBRATION_VERSION;
  save(pools);
}
