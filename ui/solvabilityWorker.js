// One job at a time. A background fill scores all nine attempts. An explicit
// request for the current game stops at the first verified win.
import { createGame } from '../engine/spiderEngine.js';
import { defaultPlan, screenStrategicComplexity } from '../engine/complexityScreen.js';
import { evaluateCandidate } from '../engine/strategySearch.js';
import { adapterEngine, GENERATION_RULES } from '../engine/difficultyDealCache.js';

function randomSeed() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function findSolution(seed, rules) {
  const root = createGame(seed, rules);
  const deadline = performance.now() + 12000;
  let count = 0;
  for (const pass of defaultPlan(rules.suitCount)) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    const result = evaluateCandidate(adapterEngine, root, {
      ...pass, seed: (123 + pass.seedOffset) >>> 0,
      maxMs: Math.min(remaining, 1800),
      maxStates: Math.min(pass.maxStates, 12000)
    });
    self.postMessage({ type: 'progress', count: ++count });
    if (result.certificate) return result.certificate;
  }
  return null;
}

self.onmessage = ({ data }) => {
  try {
    if (data?.type === 'solve') {
      const certificate = findSolution(data.seed, data.rules);
      self.postMessage({ type: 'solution', certificate });
    } else if (data?.type === 'fill') {
      const { suitCount } = data;
      const seed = randomSeed();
      const root = createGame(seed, GENERATION_RULES(suitCount));
      const result = screenStrategicComplexity(adapterEngine, root, {
        dealSeed: Math.floor(Math.random() * 1e9), suitCount
      });
      self.postMessage({ type: 'result', suitCount, seed, result });
    }
  } catch (err) {
    self.postMessage({ type: 'crash', message: String(err) });
  }
};
