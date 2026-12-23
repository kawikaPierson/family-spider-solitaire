// Background deal generator for "Choose difficulty" (see solvableDealManager.js, which owns
// this worker). Runs off the main thread so the human-like strategic-complexity portfolio -
// up to ~90s worst case for a 4-suit deal, per its own defaultPlan budgets - never freezes
// gameplay. Module worker, not classic - this just imports the same pure engine/screen
// modules the main thread uses, no second implementation to keep in sync.
//
// One 'fill' message -> one full portfolio analysis -> one result. No internal retry loop
// (unlike the old restrictive-screen worker) - the manager decides whether the result was
// actually useful (fills a thin verified band, or the unverified pool) and asks again if not.
import { createGame } from '../engine/spiderEngine.js';
import { screenStrategicComplexity } from '../engine/complexityScreen.js';
import { adapterEngine, GENERATION_RULES } from '../engine/difficultyDealCache.js';

function randomSeed() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random()}`;
}

self.onmessage = (event) => {
  const { type, suitCount } = event.data ?? {};
  if (type !== 'fill') return;
  const seed = randomSeed(); // deck shuffle seed (string) - spiderEngine's own seededShuffle
  const dealSeed = Math.floor(Math.random() * 1e9); // the search's own branch-order RNG seed (integer)
  const root = createGame(seed, GENERATION_RULES(suitCount));
  const result = screenStrategicComplexity(adapterEngine, root, { dealSeed, suitCount });
  self.postMessage({ type: 'result', suitCount, seed, result });
};
