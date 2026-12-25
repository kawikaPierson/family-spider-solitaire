// Owns the one background strategic-complexity worker and keeps the difficulty pools topped
// up. See engine/difficultyDealCache.js for the pools themselves (including the starter-
// batch baseline that "topped up" is measured against) and solvabilityWorker.js for the
// actual search. Everything here is fire-and-forget bookkeeping - nothing blocks gameplay,
// and losing this entirely (worker fails to start, etc.) just means "Choose difficulty"
// falls back to ordinary shuffles more often, never a crash.
//
// Demand-driven, not eager: this never pre-fills every suit count/band combination up
// front. It only ever searches for the ONE suit count the player is actually asking for
// right now (see maybeReplenish), only while "Choose difficulty" is actually on, and only to
// replace starter-batch deals that have genuinely been used - see pickDealForDifficulty.
import {
  addVerifiedIfNeeded,
  addUnverifiedIfNeeded,
  verifiedBandDepleted,
  unverifiedDepleted,
  takeVerifiedDeal,
  takeUnverifiedDeal,
  makeCacheEntry,
  adapterEngine,
  GENERATION_RULES,
  seedFromStarterCatalog, hasSeededCatalog,
  BAND_COUNT,
} from '../engine/difficultyDealCache.js';

// New Game can await the first read, but never a solver. No first-load
// race, and no permanent "seeded" flag if a fetch fails.
let starterRead = null;
export function initializeDifficultyPools() {
  if (hasSeededCatalog()) return Promise.resolve();
  if (!starterRead) {
    starterRead = fetch(new URL('../assets/starterDifficultyDeals.json', import.meta.url))
      .then(response => {
        if (!response.ok) throw new Error('Starter catalog unavailable');
        return response.json();
      })
      .then(seedFromStarterCatalog)
      .catch(() => { starterRead = null; });
  }
  return starterRead;
}

// Below this point on the 0-100 slider, every deal comes from the verified pool - the chance
// of instead reaching for one the full portfolio search couldn't solve then rises from 0% at
// this point to 100% at slider 100. See pickDealForDifficulty.
const UNVERIFIED_BAND_START = 75;

// Mandatory pause after EVERY search result - success or not - before the next one can
// start. Without this, a run of results that each immediately satisfy and re-trigger the
// next search could chain searches back to back with no gap at all; this keeps every
// attempt at least this far apart regardless of outcome. 15s on top of a search that can
// itself run up to ~90s (4-suit) is a small addition, not a meaningful slowdown to how
// quickly a depleted pool recovers.
const BREAK_MS = 15000;

let worker = null;
let pending = false; // at most one search in flight, ever - for the one suit count below
let breakTimeoutHandle = null;
let difficultyModeOn = false;
// The suit count/slider value the player is actually asking for right now - updated on
// every pickDealForDifficulty call (i.e. every New Game under difficulty mode) and
// re-consulted after the mandatory break, in case the player switched suit count or the
// slider while a search was still running.
let currentAsk = null;
let searchingSuitCount = null; // the suit count the IN-FLIGHT search was posted for, if any - read only for the error log below

function terminateWorker() {
  if (!worker) return;
  worker.terminate();
  worker = null;
}

// Stops everything immediately: kills any in-flight search (its result, if any, is simply
// never heard from again - fine, since this was only ever speculative pool-filling, nothing
// gameplay was waiting on) and clears every piece of pending state, so a later call to
// maybeReplenish starts completely fresh instead of tripping over a stale pending/cooldown
// flag.
function cancelReplenishing() {
  if (breakTimeoutHandle) {
    clearTimeout(breakTimeoutHandle);
    breakTimeoutHandle = null;
  }
  terminateWorker();
  pending = false;
  searchingSuitCount = null;
}

// Called whenever "Choose difficulty" itself is toggled (see ui/main.js's
// onDifficultyEnabledChange) - turning it off stops the worker outright, same as it never
// having started. Turning it back on doesn't eagerly search anything by itself - there's
// nothing to replace yet until the next pickDealForDifficulty call (the next New Game)
// actually takes something from a pool.
export function setDifficultyMode(enabled) {
  difficultyModeOn = enabled;
  if (!enabled) cancelReplenishing();
}

// Don't keep a mobile device awake for speculative work. An explicit
// request for help also takes precedence over a background refill.
let searchingForPlayer = false;
export function suspendReplenishment(suspended) {
  searchingForPlayer = suspended;
  if (suspended) cancelReplenishing();
  else if (currentAsk) maybeReplenish(currentAsk.suitCount, currentAsk.sliderValue);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) cancelReplenishing();
  else if (currentAsk) maybeReplenish(currentAsk.suitCount, currentAsk.sliderValue);
});

// Clears the in-flight-search bookkeeping and schedules the usual mandatory break before
// trying again - shared by both a clean 'result' and a 'crash'/hard 'error', so neither one
// leaves `pending` stuck true forever (which would otherwise silently wedge replenishment:
// maybeReplenish bails out early on `pending` with no other way to ever clear it).
function finishSearch() {
  pending = false;
  searchingSuitCount = null;
  breakTimeoutHandle = setTimeout(() => {
    breakTimeoutHandle = null;
    if (currentAsk) maybeReplenish(currentAsk.suitCount, currentAsk.sliderValue);
  }, BREAK_MS);
}

function getWorker() {
  if (worker) return worker;
  const instance = new Worker(new URL('./solvabilityWorker.js', import.meta.url), { type: 'module' });
  worker = instance;
  const fail = () => {
    if (worker !== instance || !pending) return;
    terminateWorker();
    finishSearch();
  };
  instance.addEventListener('message', ({ data }) => {
    if (instance !== worker || !pending) return;
    if (data?.type === 'crash') return fail();
    if (data?.type !== 'result') return;
    const { suitCount, seed, result } = data;
    try {
      if (suitCount !== searchingSuitCount) throw new Error('Unexpected suit count');
      if (result.status === 'proven-solvable') {
        addVerifiedIfNeeded(suitCount, makeCacheEntry(adapterEngine, result));
      } else if (result.analysisComplete) {
        addUnverifiedIfNeeded(suitCount, { seed, rules: GENERATION_RULES(suitCount), suitCount, generatedAt: Date.now() });
      }
      finishSearch();
    } catch { fail(); }
  });
  instance.addEventListener('error', fail);
  instance.addEventListener('messageerror', fail);
  return instance;
}

// The one entry point that can actually start a search. Checks the CURRENT state of the
// pools against the starter-batch baseline for exactly this suit count/band - if a suitable
// deal is already ready, there's nothing to chase, even if some other band or suit count the
// player isn't asking for right now is thin.
function maybeReplenish(suitCount, sliderValue) {
  currentAsk = { suitCount, sliderValue };
  // breakTimeoutHandle (not just pending) - pending is already false for the whole
  // mandatory-break window after a search finishes (see finishSearch), so without this a
  // call landing during that window would start a second search before the break was up.
  if (!difficultyModeOn || searchingForPlayer || document.hidden || pending || breakTimeoutHandle) return;
  const band = Math.min(BAND_COUNT - 1, Math.floor(sliderValue / UNVERIFIED_BAND_START * BAND_COUNT));
  const short = band === BAND_COUNT - 1
    ? verifiedBandDepleted(suitCount, band) || unverifiedDepleted(suitCount)
    : verifiedBandDepleted(suitCount, band);
  if (!short) return;
  pending = true;
  searchingSuitCount = suitCount;
  try {
    getWorker().postMessage({ type: 'fill', suitCount });
  } catch {
    // Some browsers reject module workers or block them in private mode.
    terminateWorker();
    finishSearch();
  }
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
// Checks whether to kick off a replacement search AFTER taking, not before - a deal that's
// already ready shouldn't cost a background search just because someone looked at the pool.
export function pickDealForDifficulty(suitCount, sliderValue) {
  let picked;
  if (sliderValue < UNVERIFIED_BAND_START) {
    const internalTarget = (sliderValue / UNVERIFIED_BAND_START) * 100;
    picked = takeVerifiedDeal(suitCount, { targetSlider: internalTarget, tolerance: 12 });
  } else {
    const unverifiedChance = (sliderValue - UNVERIFIED_BAND_START) / (100 - UNVERIFIED_BAND_START);
    picked = Math.random() < unverifiedChance ? takeUnverifiedDeal(suitCount) : null;
    if (!picked) picked = takeVerifiedDeal(suitCount, { targetSlider: 100, tolerance: 12 });
  }
  maybeReplenish(suitCount, sliderValue);
  return picked;
}
