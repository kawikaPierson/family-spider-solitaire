// Regenerates the catalog from a fixed set of shuffles. This is an offline
// build task, not work a phone has to do before it can start a game.
import { writeFileSync } from 'node:fs';
import { createGame } from '../engine/spiderEngine.js';
import { defaultPlan, screenStrategicComplexity } from '../engine/complexityScreen.js';
import { adapterEngine, GENERATION_RULES, bandOf, makeCacheEntry } from '../engine/difficultyDealCache.js';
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
  for (const shuffle of shuffles[n]) {
    const [series, number] = shuffle.split('-');
    const seed = { ideas:17000, check:53000, demo:1000 }[series] + Number(number);
    const root = createGame(shuffle, GENERATION_RULES(n));
    const result = screenStrategicComplexity(adapterEngine, root, { seed, suitCount: n, plan });
    if (result.attempts.some(a => a.reason === 'time-budget')) throw Error('Timed out: ' + shuffle);
    const entry = makeCacheEntry(adapterEngine, result);
    if (bandOf(entry) !== Math.floor(catalog.verified[n].length / 3)) throw Error('Recalibrate: ' + shuffle);
    // Don't ship machine-specific timings or duplicate per-attempt diagnostics.
    entry.attempts = entry.attempts.map(({ profile, tier, seed, status, reason }) => ({ profile, tier, seed, status, reason }));
    entry.savedAt = 0;
    catalog.verified[n].push(entry);
    console.log(n, shuffle, bandOf(entry), entry.certificate.openingProgress.cardsRevealed);
  }
}
writeFileSync(new URL('../assets/starterDifficultyDeals.json', import.meta.url), JSON.stringify(catalog));
