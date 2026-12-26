// Regenerates the catalog from a fixed set of known shuffles. This is an offline build task,
// not work a phone has to do before it can start a game.
//
// Best-effort, not all-or-nothing: each shuffle is kept if its own band (by the CURRENT
// scoring/calibration, not a precomputed slot) still has room - the same cap the live cache
// enforces (see insertVerified in difficultyDealCache.js) - rather than requiring it to land
// in one specific pre-assigned position in the list below. Some suit count/band combinations
// are intrinsically rare (a genuinely easy four-suit deal, a genuinely hard one-suit one), so
// a shuffle that times out or lands somewhere already full is just skipped and logged; a
// short band at the end is reported, not thrown - this list was never guaranteed complete,
// and forcing it to be would mean re-running an open-ended search that can take a very long
// time (or never finish) for exactly those rare combinations. Add more candidate shuffles
// below to backfill a reported shortfall, there's no fixed list length required.
import { writeFileSync } from 'node:fs';
import { createGame } from '../engine/spiderEngine.js';
import { defaultPlan, screenStrategicComplexity } from '../engine/complexityScreen.js';
import { adapterEngine, GENERATION_RULES, bandOf, makeCacheEntry, VERIFIED_TARGET_PER_BAND, BAND_COUNT } from '../engine/difficultyDealCache.js';
import { CALIBRATION_VERSION } from '../engine/difficultyCache.js';

const shuffles = {
  1: ['demo-0','demo-12','demo-13','demo-28','demo-14','demo-10','demo-3','demo-1','demo-19','demo-23','demo-4','demo-20'],
  2: ['ideas-10','demo-8','ideas-0','check-6','demo-35','demo-12','demo-25','ideas-1','check-11','ideas-6','demo-16','demo-10'],
  4: ['ideas-39','ideas-26','ideas-0','check-44','check-36','ideas-13','ideas-4','check-6','check-37','check-32','check-20','demo-9']
};
const catalog = { calibration: CALIBRATION_VERSION, verified: {1:[], 2:[], 4:[]}, unverified: {1:[], 2:[], 4:[]} };
for (const n of [1,2,4]) {
  const maxStates = {1:2000,2:3000,4:6000}[n];
  const plan = defaultPlan(n).map(p => ({ ...p, maxStates, maxEdges: 8 * maxStates, maxMs: 90000 }));
  const bandCounts = Array(BAND_COUNT).fill(0);
  for (const shuffle of shuffles[n]) {
    const [series, number] = shuffle.split('-');
    const seed = { ideas:17000, check:53000, demo:1000 }[series] + Number(number);
    const root = createGame(shuffle, GENERATION_RULES(n));
    const result = screenStrategicComplexity(adapterEngine, root, { seed, suitCount: n, plan });
    if (result.attempts.some(a => a.reason === 'time-budget')) {
      console.log(n, shuffle, 'skipped (timed out)');
      continue;
    }
    const entry = makeCacheEntry(adapterEngine, result);
    const band = bandOf(entry);
    if (bandCounts[band] >= VERIFIED_TARGET_PER_BAND) {
      console.log(n, shuffle, 'skipped (band', band, 'already full)');
      continue;
    }
    // Don't ship machine-specific timings or duplicate per-attempt diagnostics.
    entry.attempts = entry.attempts.map(({ profile, tier, seed, status, reason }) => ({ profile, tier, seed, status, reason }));
    entry.savedAt = 0;
    catalog.verified[n].push(entry);
    bandCounts[band]++;
    console.log(n, shuffle, band, entry.certificate.openingProgress.cardsRevealed);
  }
  const short = bandCounts.map((count, b) => ({ b, count })).filter(x => x.count < VERIFIED_TARGET_PER_BAND);
  if (short.length) {
    console.log(`  suitCount ${n}: short of ${VERIFIED_TARGET_PER_BAND} in band(s) ` +
      short.map(x => `${x.b} (${x.count})`).join(', '));
  }
}
writeFileSync(new URL('../assets/starterDifficultyDeals.json', import.meta.url), JSON.stringify(catalog));
