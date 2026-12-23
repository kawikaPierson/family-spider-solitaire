// Owns the one background strategic-complexity worker and keeps the difficulty pools topped
// up. See engine/difficultyDealCache.js for the pools themselves and solvabilityWorker.js for
// the actual search. Everything here is fire-and-forget bookkeeping - nothing blocks
// gameplay, and losing this entirely (worker fails to start, etc.) just means "Choose
// difficulty" falls back to ordinary shuffles more often, never a crash.
import {
  addVerifiedIfNeeded,
  addUnverifiedIfNeeded,
  suitCountsNeedingWork,
  takeVerifiedDeal,
  takeUnverifiedDeal,
  makeCacheEntry,
  adapterEngine,
  GENERATION_RULES,
  seedFromStarterCatalog,
} from '../engine/difficultyDealCache.js';

// A brand-new install has nothing in its pools yet - seed them once from the bundled starter
// catalog (scripts/generate-starter-deals.mjs's output) so New Game has real material right
// away instead of waiting on the background worker's first (sometimes slow) results. Marked
// as attempted regardless of outcome, so a missing/corrupt asset or an offline first load
// isn't retried on every single page load forever - the background worker fills any gaps
// either way.
const STARTER_SEEDED_KEY = 'spiderSolitaire.starterDealsSeeded.v1';
async function seedStarterCatalogOnce() {
  try {
    if (localStorage.getItem(STARTER_SEEDED_KEY)) return;
    localStorage.setItem(STARTER_SEEDED_KEY, 'true');
    const response = await fetch(new URL('../assets/starterDifficultyDeals.json', import.meta.url));
    if (!response.ok) return;
    seedFromStarterCatalog(await response.json());
  } catch {
    // Missing asset, offline on first load, corrupt JSON, localStorage unavailable, etc. -
    // the background worker still fills the pools eventually either way.
  }
}

// Below this point on the 0-100 slider, every deal comes from the verified pool - the chance
// of instead reaching for one the full portfolio search couldn't solve then rises from 0% at
// this point to 100% at slider 100. See pickDealForDifficulty.
const UNVERIFIED_BAND_START = 75;

// A run of bad luck (or just a slow 4-suit attempt, up to ~90s on its own) shouldn't make
// this spin tight against the worker - wait a bit before asking it to try that suit count
// again after a result that didn't end up being useful.
const RETRY_DELAY_MS = 15000;

let worker = null;
const pendingSuitCounts = new Set();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./solvabilityWorker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', (event) => {
    const { type, suitCount, seed, result } = event.data ?? {};
    if (type !== 'result') return;
    pendingSuitCounts.delete(suitCount);
    let useful = false;
    if (result.status === 'proven-solvable') {
      useful = addVerifiedIfNeeded(suitCount, makeCacheEntry(adapterEngine, result, {}));
    } else if (result.analysisComplete) {
      useful = addUnverifiedIfNeeded(suitCount, { seed, rules: GENERATION_RULES(suitCount), suitCount, generatedAt: Date.now() });
    }
    if (useful) ensureReplenishing();
    else setTimeout(ensureReplenishing, RETRY_DELAY_MS);
  });
  return worker;
}

// Asks the worker to keep working on every suit count currently short of its target pools,
// one request per suit count at a time. Safe to call as often as convenient (New Game, the
// option being switched on, the tab becoming visible again) - it's a no-op for any suit count
// that's already full or already has a request in flight.
export function ensureReplenishing() {
  if (document.hidden) return; // resumes via the visibilitychange listener below
  for (const suitCount of suitCountsNeedingWork()) {
    if (pendingSuitCounts.has(suitCount)) continue;
    pendingSuitCounts.add(suitCount);
    getWorker().postMessage({ type: 'fill', suitCount });
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) ensureReplenishing();
});

// Call once at app startup, in place of a bare ensureReplenishing() - attempts the one-time
// starter-catalog seed first, then kicks off background replenishment for whatever's still
// short after that (nothing, on a warm install; everything, if the fetch failed).
export async function initializeDifficultyPools() {
  await seedStarterCatalogOnce();
  ensureReplenishing();
}

// ---- Adaptive nudge: a quiet, persisted win/non-win streak that shifts the EFFECTIVE
// selection target a little, without ever touching the slider value the player actually set
// or sees. A win nudges the next difficulty-mode deal a bit harder even if they don't touch
// the slider; a run of non-wins nudges it a bit easier, growing (capped) the longer the run
// continues - so a losing streak starts seeing wins again sooner, and a winning streak gets
// a bit more bite, while "what I set the slider to" stays exactly where they left it. Only
// ever recorded for games that were themselves dealt under difficulty mode (see
// ui/main.js's startNewGame) - a plain random deal's outcome says nothing about where to
// calibrate difficulty-mode selection. ----
const STREAK_STORAGE_KEY = 'spiderSolitaire.difficultyStreak.v1';
const BIAS_PER_STREAK_STEP = 3; // slider points per consecutive same-direction result
const MAX_BIAS = 12; // "don't make those impacts huge" - caps well under half a quartile band
const MAX_STREAK_MAGNITUDE = Math.ceil(MAX_BIAS / BIAS_PER_STREAK_STEP);

function loadStreak() {
  try {
    const raw = localStorage.getItem(STREAK_STORAGE_KEY);
    const n = raw ? Number(JSON.parse(raw)) : 0;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

function saveStreak(streak) {
  try {
    localStorage.setItem(STREAK_STORAGE_KEY, JSON.stringify(streak));
  } catch {
    // Nothing to do - the nudge just resets next session.
  }
}

// Call once per New Game, for the game being LEFT, before picking the next deal - so that
// pick already reflects this outcome. A result in the same direction as the current streak
// extends it (capped); a result in the other direction flips it immediately, same as any
// ordinary winning/losing streak - one win right after a losing run starts tilting harder
// again straight away, same as the user experience this is meant to track.
export function recordDifficultyOutcome(won) {
  const current = loadStreak();
  const next = won
    ? (current > 0 ? Math.min(MAX_STREAK_MAGNITUDE, current + 1) : 1)
    : (current < 0 ? Math.max(-MAX_STREAK_MAGNITUDE, current - 1) : -1);
  saveStreak(next);
}

// The internal target actually handed to pickDealForDifficulty - the player's own slider
// value, shifted a little by the current streak. Never written back to the slider/saved
// settings; purely a selection-time adjustment.
export function adjustedSliderValue(rawSliderValue) {
  const bias = Math.max(-MAX_BIAS, Math.min(MAX_BIAS, loadStreak() * BIAS_PER_STREAK_STEP));
  return Math.max(0, Math.min(100, rawSliderValue + bias));
}

// Picks a deal for the given suit count and 0-100 difficulty slider position, or null on a
// miss (caller falls back to an ordinary random deal, same silent-fallback contract as
// before). Below UNVERIFIED_BAND_START, always a verified deal, scaled onto the pool's own
// 0-100 internal scale across that narrower range. At or above it, an increasing chance of
// reaching into the unverified pool instead - falling back to the hardest verified band if
// that pool is empty, rather than failing outright.
export function pickDealForDifficulty(suitCount, sliderValue) {
  ensureReplenishing();
  if (sliderValue < UNVERIFIED_BAND_START) {
    const internalTarget = (sliderValue / UNVERIFIED_BAND_START) * 100;
    return takeVerifiedDeal(suitCount, { targetSlider: internalTarget, tolerance: 12 });
  }
  const unverifiedChance = (sliderValue - UNVERIFIED_BAND_START) / (100 - UNVERIFIED_BAND_START);
  if (Math.random() < unverifiedChance) {
    const entry = takeUnverifiedDeal(suitCount);
    if (entry) return entry;
  }
  return takeVerifiedDeal(suitCount, { targetSlider: 100, tolerance: 12 });
}
