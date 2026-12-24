// Local standing pools of deals for the "Choose difficulty" slider, so New Game can hand one
// out instantly instead of running a multi-second (sometimes multi-minute, for 4-suit) search
// on the spot. Backed by localStorage, same silent-fail-on-storage-trouble reasoning as
// everything else in this app that touches it - a pool miss just means the caller falls back
// to an ordinary shuffle, never a crash. New storage key (not the old
// spiderSolitaire.solvableDeals.v1) since the entry shape is completely different now
// (certificates + complexity scores, not bare seeds) - that old key is simply left orphaned,
// same as this app does for any other incompatible storage-shape change.
import { legalMoves, applyMove, isWon } from './spiderEngine.js';
import { makeCacheEntry, verifyCacheEntry, scoreToSlider } from './difficultyCache.js';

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

// Four quartile bands (matching difficultyCache.js's own 0/25/50/75/100 anchors).
export const BAND_COUNT = 4;
// Used only when there's no recorded starter baseline yet to compare against (see below) -
// a fetch failure on first load, a cleared/corrupted baseline key, etc. Same floor this app
// always used before per-band baselines existed.
const FALLBACK_FLOOR = 2;

const BASELINE_STORAGE_KEY = 'spiderSolitaire.difficultyDealBaseline.v1';

function loadBaseline() {
  try {
    const raw = localStorage.getItem(BASELINE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveBaseline(baseline) {
  try {
    localStorage.setItem(BASELINE_STORAGE_KEY, JSON.stringify(baseline));
  } catch {
    // Nothing to do - every target falls back to FALLBACK_FLOOR until this succeeds.
  }
}

function emptyPools() {
  const pools = { verified: {}, unverified: {} };
  for (const suitCount of SUIT_COUNTS) {
    pools.verified[suitCount] = [];
    pools.unverified[suitCount] = [];
  }
  return pools;
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyPools();
    const parsed = JSON.parse(raw);
    const pools = emptyPools();
    for (const suitCount of SUIT_COUNTS) {
      if (Array.isArray(parsed?.verified?.[suitCount])) pools.verified[suitCount] = parsed.verified[suitCount];
      if (Array.isArray(parsed?.unverified?.[suitCount])) pools.unverified[suitCount] = parsed.unverified[suitCount];
    }
    return pools;
  } catch {
    return emptyPools();
  }
}

function save(pools) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pools));
  } catch {
    // Nothing to do - the next add/take call just tries again.
  }
}

// How many independent search attempts (different tier/profile/seed - see
// complexityScreen.js's defaultPlan) found A winning path, not just the one we kept, nudges
// where a deal actually lands on the slider: a deal where only one attempt ever found a way
// through is treated as a bit harder than its raw move-complexity score alone suggests, since
// the player has less margin to improvise away from the exact best-known path. Each extra
// successful attempt beyond the first softens that placement a little further, capped so this
// stays a nudge rather than a rewrite of the real (verifiable) score. Deliberately NOT folded
// into complexity.score itself - that value must stay a pure function of the certificate for
// verifyCacheEntry's tamper check to mean anything; this is a separate, non-verifiable signal
// about how much the search struggled, used only for slider placement.
const SOLUTION_COUNT_DISCOUNT_PER_EXTRA = 0.03; // 3% softer per additional attempt that also succeeded
const MAX_SOLUTION_COUNT_DISCOUNT = 0.3; // cap the total discount at 30%

export function effectiveScore(entry) {
  const extraSolutions = Math.max(0, (entry.verifiedSolutions ?? 1) - 1);
  const discount = Math.min(MAX_SOLUTION_COUNT_DISCOUNT, extraSolutions * SOLUTION_COUNT_DISCOUNT_PER_EXTRA);
  return entry.complexity.score * (1 - discount);
}

function bandOf(entry, suitCount) {
  return Math.min(BAND_COUNT - 1, Math.floor(scoreToSlider(effectiveScore(entry), suitCount) / 25));
}

// How many of the bundled starter deals (scripts/generate-starter-deals.mjs's output)
// originally shipped in this suit count's given verified band / unverified pool - the fixed
// yardstick verifiedBandDepleted/unverifiedDepleted (below) compare the LIVE pool against,
// and the cap addVerifiedIfNeeded/addUnverifiedIfNeeded themselves enforce. Deliberately the
// ORIGINAL shipped batch, not the live pool's own historical high-water mark - that would
// drift upward forever as the background search keeps succeeding beyond what the catalog
// ever actually had. Falls back to FALLBACK_FLOOR if no baseline was ever recorded (see
// seedFromStarterCatalog below - this is only null if that never successfully ran).
function verifiedBandTarget(suitCount, band) {
  return loadBaseline()?.verified?.[suitCount]?.[band] ?? FALLBACK_FLOOR;
}

function unverifiedTarget(suitCount) {
  return loadBaseline()?.unverified?.[suitCount] ?? FALLBACK_FLOOR;
}

// Adds a freshly-verified entry only if its own quartile band isn't already back up to the
// starter-batch target for this suit count - discards an entry that wouldn't improve on the
// original spread rather than keeping every solved deal forever. Lands wherever its own
// complexity score actually places it - a search run to replace one depleted band still
// keeps a result that happens to fit a DIFFERENT band, as long as that band has room too.
export function addVerifiedIfNeeded(suitCount, entry) {
  if (!verifyCacheEntry(adapterEngine, entry)) return false;
  const pools = load();
  const list = pools.verified[suitCount] ?? [];
  const band = bandOf(entry, suitCount);
  const inBand = list.filter((e) => bandOf(e, suitCount) === band).length;
  if (inBand >= verifiedBandTarget(suitCount, band)) return false;
  pools.verified[suitCount] = [...list, entry];
  save(pools);
  return true;
}

export function addUnverifiedIfNeeded(suitCount, entry) {
  const pools = load();
  const list = pools.unverified[suitCount] ?? [];
  if (list.length >= unverifiedTarget(suitCount)) return false;
  pools.unverified[suitCount] = [...list, entry];
  save(pools);
  return true;
}

// Picks (and removes) a verified deal near targetSlider on difficultyCache.js's own 0-100
// internal scale for this suit count, placed by effectiveScore (see above) rather than the
// raw complexity.score difficultyCache.js's own generic selectDealForDifficulty would use -
// this app never varies weights/rules per entry, so that function's more general exact-match
// bookkeeping isn't needed here, and reimplementing its small tolerance/fallback logic
// directly is simpler than threading an alternate scoring field through it.
// A request for "hard" on a suit count whose pool simply doesn't have anything that hard yet
// (1-suit games are rarely very complex - see DEFAULT_ANCHORS in difficultyCache.js, whose
// anchors are already different per suit count for exactly this reason) still gets the
// closest/hardest thing the pool actually has, rather than bailing straight to an unscreened
// random deal - "our best available attempt at what they asked for" beats "nothing we tried
// for at all." Only returns null (caller falls back to an ordinary random deal) when the
// pool is genuinely empty for this suit count.
export function takeVerifiedDeal(suitCount, { targetSlider, tolerance = 12 } = {}) {
  const pools = load();
  const list = (pools.verified[suitCount] ?? []).filter((e) => verifyCacheEntry(adapterEngine, e));
  if (list.length === 0) return null;
  const candidates = list.map((entry) => ({ entry, distance: Math.abs(scoreToSlider(effectiveScore(entry), suitCount) - targetSlider) }));
  let pool = candidates.filter((c) => c.distance <= tolerance);
  if (!pool.length) {
    const min = Math.min(...candidates.map((c) => c.distance));
    pool = candidates.filter((c) => c.distance === min); // closest available, rather than nothing
  }
  const selected = pool[Math.floor(Math.random() * pool.length)].entry;
  pools.verified[suitCount] = list.filter((e) => e.id !== selected.id);
  save(pools);
  return selected;
}

export function takeUnverifiedDeal(suitCount) {
  const pools = load();
  const list = pools.unverified[suitCount] ?? [];
  if (list.length === 0) return null;
  const index = Math.floor(Math.random() * list.length);
  const [entry] = list.splice(index, 1);
  pools.unverified[suitCount] = list;
  save(pools);
  return entry;
}

// True once the live pool for this suit count/band has fewer entries than the starter batch
// originally shipped with - i.e. the player has actually used one and it hasn't been
// replaced yet. False (nothing to chase) once it's back up to par, even if that's a smaller
// number than some other band - this replaces exactly what got used, not padding beyond the
// original batch. 1-suit's hardest band is hardcoded to "never chase" regardless of what the
// catalog happens to contain: that band is rare enough to find for 1-suit that even the one
// from the starter batch, once used, shouldn't trigger a background hunt for another -
// takeVerifiedDeal's own closest-available fallback keeps serving the hardest one actually
// on hand instead.
export function verifiedBandDepleted(suitCount, band) {
  if (suitCount === 1 && band === BAND_COUNT - 1) return false;
  return verifiedCountInBand(suitCount, band) < verifiedBandTarget(suitCount, band);
}

function verifiedCountInBand(suitCount, band) {
  const pools = load();
  return (pools.verified[suitCount] ?? []).filter((e) => bandOf(e, suitCount) === band).length;
}

// Same "never chase" reasoning as verifiedBandDepleted's 1-suit case, but for the whole
// unverified pool rather than one band: an "unverified" entry only comes from an attempt
// that ran its full portfolio plan without ever proving a path, and this app's search solves
// 1-suit nearly every time it's tried - rare enough that chasing more isn't worth it even to
// replace a used starter-batch entry. Whatever the starter batch shipped still loads and
// serves fine (see addUnverifiedIfNeeded) - this only stops the background search from
// hunting for MORE once those are gone.
export function unverifiedDepleted(suitCount) {
  if (suitCount === 1) return false;
  const pools = load();
  return (pools.unverified[suitCount]?.length ?? 0) < unverifiedTarget(suitCount);
}

// Wraps engine/difficultyCache.js's makeCacheEntry with this app's fixed adapter engine -
// the one place the worker/manager need to reach for it.
export { makeCacheEntry };

// Merges a bundled starter catalog (assets/starterDifficultyDeals.json, built by
// scripts/generate-starter-deals.mjs) into the live pools - so a brand-new install already
// has something to deal instead of waiting on the background worker's first results. Safe to
// call any time: addVerifiedIfNeeded/addUnverifiedIfNeeded already only keep an entry if its
// band/pool still has room, so re-seeding an already-warm pool is a harmless no-op. Also
// records the catalog's own per-band/pool counts as the baseline verifiedBandDepleted/
// unverifiedDepleted compare future depletion against - done FIRST, so the add calls right
// below see the real shipped targets rather than falling back to FALLBACK_FLOOR.
export function seedFromStarterCatalog(catalog) {
  const baseline = { verified: {}, unverified: {} };
  for (const suitCount of SUIT_COUNTS) {
    const bands = Array.from({ length: BAND_COUNT }, () => 0);
    for (const entry of catalog?.verified?.[suitCount] ?? []) bands[bandOf(entry, suitCount)] += 1;
    baseline.verified[suitCount] = bands;
    baseline.unverified[suitCount] = (catalog?.unverified?.[suitCount] ?? []).length;
  }
  saveBaseline(baseline);
  for (const suitCount of SUIT_COUNTS) {
    for (const entry of catalog?.verified?.[suitCount] ?? []) addVerifiedIfNeeded(suitCount, entry);
    for (const entry of catalog?.unverified?.[suitCount] ?? []) addUnverifiedIfNeeded(suitCount, entry);
  }
}

// Read-only snapshot of every pool, for the Settings debug overlay (see
// ui/main.js's renderDifficultyDebugOverlay) - never used by selection/replenishment
// themselves, just a window onto the same counts/targets they already compute.
export function getPoolStats() {
  const suitCounts = {};
  for (const suitCount of SUIT_COUNTS) {
    const bands = Array.from({ length: BAND_COUNT }, (_, band) => ({
      count: verifiedCountInBand(suitCount, band),
      target: verifiedBandTarget(suitCount, band),
      // Mirrors verifiedBandDepleted's own hardcoded suit-1/hardest-band exclusion - shown
      // separately so the overlay can say "excluded" instead of implying 0/0 just happens
      // to already be satisfied.
      excluded: suitCount === 1 && band === BAND_COUNT - 1,
    }));
    suitCounts[suitCount] = {
      verifiedBands: bands,
      unverified: {
        count: (load().unverified[suitCount] ?? []).length,
        target: unverifiedTarget(suitCount),
        excluded: suitCount === 1,
      },
    };
  }
  return { suitCounts, hasBaseline: loadBaseline() != null };
}
