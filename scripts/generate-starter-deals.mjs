// One-off starter-catalog generator for "Choose difficulty": runs the real portfolio search
// (engine/complexityScreen.js) across random seeds until each suit count has a handful of
// verified deals in every difficulty quartile (plus a few the full portfolio couldn't solve,
// for the hardest slider band), then writes the result to assets/starterDifficultyDeals.json.
// Committed like any other generated asset (see generate-icons.mjs) so a brand-new install
// already has something ready to deal instead of starting from a cold, empty cache - the
// live background worker (ui/solvabilityWorker.js) keeps topping this up and diversifying it
// further after that. Re-run manually (`node scripts/generate-starter-deals.mjs`) after any
// change to the scoring weights, the search policies, or the engine's own rules - those would
// all invalidate previously-generated certificates' relevance (verifyCacheEntry already
// guards against serving a stale one, but a fresh catalog is more useful than a rejected one).
//
// This can take a long time (4-suit attempts alone are budgeted up to ~90s each, and several
// seeds are typically needed to land one in every still-thin band) - expect anywhere from a
// few minutes to possibly an hour depending on how cooperative the random seeds are. Progress
// prints as it goes; safe to re-run if interrupted (rebuilds a fresh catalog from scratch
// rather than resuming, since the per-suit-count attempt caps keep any single run bounded).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createGame } from '../engine/spiderEngine.js';
import { screenStrategicComplexity } from '../engine/complexityScreen.js';
import { scoreToSlider } from '../engine/difficultyCache.js';
import { adapterEngine, makeCacheEntry, GENERATION_RULES, effectiveScore } from '../engine/difficultyDealCache.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const VERIFIED_TARGET_PER_BAND = 3;
const BAND_COUNT = 4;
const UNVERIFIED_TARGET = 3;
// Generous but bounded - a thin band stops getting attempts once this many tries have gone
// into this suit count, rather than spinning forever on an unlucky run of seeds.
const MAX_ATTEMPTS_PER_SUIT_COUNT = { 1: 60, 2: 60, 4: 40 };

// Same effectiveScore-based placement difficultyDealCache.js's own live bandOf uses (solution
// count softens a deal's effective difficulty a little - see that file) - kept as one shared
// import rather than a second copy of the formula, so a starter-catalog run and the live
// background worker always agree on which band an entry actually belongs in.
function bandOf(entry, suitCount) {
  return Math.min(BAND_COUNT - 1, Math.floor(scoreToSlider(effectiveScore(entry), suitCount) / 25));
}

const catalog = { verified: {}, unverified: {} };

for (const suitCount of [1, 2, 4]) {
  console.log(`\n=== suitCount=${suitCount} ===`);
  const verified = [];
  const unverified = [];
  const bandCounts = Array(BAND_COUNT).fill(0);
  let attempt = 0;
  const maxAttempts = MAX_ATTEMPTS_PER_SUIT_COUNT[suitCount];
  while (attempt < maxAttempts && (bandCounts.some((n) => n < VERIFIED_TARGET_PER_BAND) || unverified.length < UNVERIFIED_TARGET)) {
    const seed = `starter-${suitCount}-${attempt}`;
    const dealSeed = attempt + 1;
    attempt++;
    const root2 = createGame(seed, GENERATION_RULES(suitCount));
    const start = performance.now();
    const result = screenStrategicComplexity(adapterEngine, root2, { dealSeed, suitCount });
    const ms = performance.now() - start;
    if (result.status === 'proven-solvable') {
      const entry = makeCacheEntry(adapterEngine, result, { id: `starter-${suitCount}-${attempt}` });
      const band = bandOf(entry, suitCount);
      if (bandCounts[band] < VERIFIED_TARGET_PER_BAND) {
        bandCounts[band]++;
        verified.push(entry);
        console.log(`  attempt ${attempt}/${maxAttempts}: KEPT (band ${band}, score ${entry.complexity.score}) in ${(ms / 1000).toFixed(1)}s - bands now [${bandCounts.join(',')}]`);
      } else {
        console.log(`  attempt ${attempt}/${maxAttempts}: solved (band ${band}, score ${entry.complexity.score}) but that band is already full - discarded`);
      }
    } else if (unverified.length < UNVERIFIED_TARGET) {
      unverified.push({ seed, rules: GENERATION_RULES(suitCount), suitCount, generatedAt: Date.now() });
      console.log(`  attempt ${attempt}/${maxAttempts}: inconclusive in ${(ms / 1000).toFixed(1)}s - kept for the unverified/hardest pool (${unverified.length}/${UNVERIFIED_TARGET})`);
    } else {
      console.log(`  attempt ${attempt}/${maxAttempts}: inconclusive in ${(ms / 1000).toFixed(1)}s - unverified pool already full, discarded`);
    }
  }
  catalog.verified[suitCount] = verified;
  catalog.unverified[suitCount] = unverified;
  console.log(`  final bands for suitCount=${suitCount}: [${bandCounts.join(',')}] (target ${VERIFIED_TARGET_PER_BAND} each), unverified ${unverified.length}/${UNVERIFIED_TARGET}, used ${attempt}/${maxAttempts} attempts`);
}

const outPath = path.join(root, 'assets', 'starterDifficultyDeals.json');
writeFileSync(outPath, JSON.stringify(catalog));
console.log(`\nWrote ${outPath}`);
