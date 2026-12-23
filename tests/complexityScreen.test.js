// Tests engine/strategySearch.js, engine/complexityScreen.js and engine/difficultyCache.js
// directly against the REAL rules engine (not a reference fixture) - proving the ported
// modules need no shape-translation adapter, since their verifyCertificate/measureSolution/
// etc. all read card.faceUp, state.completedRuns, state.rules and move.cardIndex exactly as
// spiderEngine.js produces them. Run with `npm test` alongside the other suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { legalMoves, applyMove, isWon } from '../engine/spiderEngine.js';
import { orderedDealKey, verifyCertificate } from '../engine/strategySearch.js';
import { measureSolution, chooseSimplest, screenStrategicComplexity } from '../engine/complexityScreen.js';
import { makeCacheEntry, saveBest, readBest, verifyCacheEntry, selectDealForDifficulty, sliderToScore, scoreToSlider } from '../engine/difficultyCache.js';
import { effectiveScore } from '../engine/difficultyDealCache.js';

const adapterEngine = { version: 'test-engine-v1', generatorVersion: 'test-deck-v1', legalMoves, apply: applyMove, isWon };
const RULES = { suitCount: 2, allowDealOnEmptyColumn: false };
const card = (id, rank, suit) => ({ id, rank, suit, faceUp: true });
const move = (from, to, cardIndex) => ({ type: 'move', from, to, cardIndex });

// Two columns, each a 13-card run of one suit split into a 7-card base (ranks 13-7) with the
// OTHER suit's 6-card run (ranks 6-1) parked on top, exposed and pickable as a whole unit -
// same shape as the reference package's own "crossed" fixture. Swapping those two exposed
// 6-card runs completes BOTH columns into full same-suit King-to-Ace runs at once; six dummy
// completedRuns entries stand in for "the rest of the game already won" bookkeeping, same as
// the reference fixture's own completed:6, so finishing just these two tips the game to isWon.
function crossedRoot() {
  const col0 = [
    ...Array.from({ length: 7 }, (_, i) => card(i, 13 - i, 'hearts')), // ranks 13..7 hearts
    ...Array.from({ length: 6 }, (_, i) => card(100 + i, 6 - i, 'spades')), // ranks 6..1 spades
  ];
  const col1 = [
    ...Array.from({ length: 7 }, (_, i) => card(200 + i, 13 - i, 'spades')), // ranks 13..7 spades
    ...Array.from({ length: 6 }, (_, i) => card(300 + i, 6 - i, 'hearts')), // ranks 6..1 hearts
  ];
  const columns = [col0, col1, ...Array.from({ length: 8 }, () => [])];
  return { columns, stock: [], rules: RULES, completedRuns: Array(6).fill('dummy') };
}

function makeCert(root, moves) {
  let final = JSON.parse(JSON.stringify(root));
  for (const m of moves) final = applyMove(final, m);
  assert.ok(isWon(final), 'fixture moves were expected to finish the game');
  return {
    certificateVersion: 1, policyVersion: 'test', engineVersion: adapterEngine.version, generatorVersion: adapterEngine.generatorVersion,
    dealSeed: null, initialState: JSON.parse(JSON.stringify(root)), initialKey: orderedDealKey(root), moves,
    finalKey: orderedDealKey(final),
  };
}

// The 6-card runs start at cardIndex 7 in columns 0/1 (ranks 13-7 sit below them); a parked
// run occupying a whole empty column by itself starts at cardIndex 0.
const direct = () => makeCert(crossedRoot(), [move(0, 2, 7), move(1, 0, 7), move(2, 1, 0)]);
const viaParking = () => makeCert(crossedRoot(), [move(0, 2, 7), move(2, 3, 0), move(1, 0, 7), move(3, 1, 0)]);

test('measureSolution recognizes a two-run exchange and scores it higher than a direct swap', () => {
  const directCert = direct(), parkingCert = viaParking();
  assert.ok(verifyCertificate(adapterEngine, directCert).ok);
  assert.ok(verifyCertificate(adapterEngine, parkingCert).ok);
  const directScore = measureSolution(adapterEngine, directCert);
  const parkingScore = measureSolution(adapterEngine, parkingCert);
  assert.equal(directScore.counts.exchanges, 1);
  assert.equal(directScore.counts.temporaryParking, 1); // the empty-to-empty leg still counts
  assert.ok(parkingScore.score > directScore.score);
  assert.equal(chooseSimplest(adapterEngine, [parkingCert, directCert]).complexity.score, directScore.score);
});

test('measureSolution rejects a tampered certificate and invalid weight overrides', () => {
  const cert = direct();
  const tampered = JSON.parse(JSON.stringify(cert));
  tampered.moves[0] = move(0, 0, 7);
  assert.throws(() => measureSolution(adapterEngine, tampered));
  assert.throws(() => measureSolution(adapterEngine, cert, { exchange: -1 }));
});

test('makeCacheEntry/saveBest never regress a simpler saved path to a more complex one', async () => {
  function wrap(cert) {
    const complexity = measureSolution(adapterEngine, cert);
    return {
      analysisVersion: 'strategic-portfolio-v1', status: 'proven-solvable', analysisComplete: true,
      suitCount: 2, dealSeed: null, scoreKey: complexity.scoreKey, certificate: cert, complexity,
      source: null, attempts: [], plannedAttempts: 1, verifiedSolutions: 1,
    };
  }
  const mem = new Map();
  const store = { get: async (k) => mem.get(k), put: async (x) => mem.set(x.id, JSON.parse(JSON.stringify(x))) };
  await saveBest(adapterEngine, wrap(viaParking()), store, { id: 'crossed' });
  await saveBest(adapterEngine, wrap(direct()), store, { id: 'crossed' });
  await saveBest(adapterEngine, wrap(viaParking()), store, { id: 'crossed' }); // must not regress back
  const cached = await readBest(adapterEngine, store, 'crossed');
  assert.equal(cached.complexity.score, measureSolution(adapterEngine, direct()).score);
  assert.equal(verifyCacheEntry(adapterEngine, cached), true);
});

test('selectDealForDifficulty matches within tolerance and reports need-more-deals on a miss', () => {
  const cert = direct();
  const complexity = measureSolution(adapterEngine, cert);
  const entry = {
    id: 'crossed', analysisVersion: 'strategic-portfolio-v1', analysisComplete: true, suitCount: 2,
    rules: RULES, dealSeed: null, status: 'proven-solvable', verifiedSolutions: 1, plannedAttempts: 1,
    attempts: [], source: null, certificate: cert, complexity, scoreKey: complexity.scoreKey, savedAt: Date.now(),
  };
  const targetSlider = scoreToSlider(complexity.score, 2);
  const easy = selectDealForDifficulty(adapterEngine, [entry], { rules: RULES, slider: targetSlider, random: () => 0 });
  assert.equal(easy.entry.id, 'crossed');
  const wrongRules = selectDealForDifficulty(adapterEngine, [entry], { rules: { ...RULES, allowDealOnEmptyColumn: true }, slider: targetSlider });
  assert.equal(wrongRules.entry, null);
  const farAway = selectDealForDifficulty(adapterEngine, [entry], { rules: RULES, slider: 100, tolerance: 1 });
  assert.equal(farAway.status, 'need-more-deals');
  assert.equal(farAway.entry, null);
  assert.equal(scoreToSlider(sliderToScore(61, 2), 2), 61);
});

test('effectiveScore softens placement for a deal with more independently-found solutions', () => {
  const baseEntry = (score, verifiedSolutions) => ({ complexity: { score }, verifiedSolutions });
  // No discount for just the one solution found - the common case.
  assert.equal(effectiveScore(baseEntry(10, 1)), 10);
  assert.equal(effectiveScore(baseEntry(10, undefined)), 10);
  // The exact trade-off the feature is for: a slightly HARDER raw path (10.5 vs 10) that had
  // several independently-found alternatives ends up placed as easier than a lower-scoring
  // path that was the only solution found at all.
  const oneSolutionOnly = effectiveScore(baseEntry(10, 1));
  const severalSolutions = effectiveScore(baseEntry(10.5, 4));
  assert.ok(severalSolutions < oneSolutionOnly);
  // The discount is capped, however many solutions were found.
  assert.equal(effectiveScore(baseEntry(100, 50)), 70);
});

// Slower/best-effort: a real small screenStrategicComplexity run against the real engine on
// an almost-solved 1-suit board, trimmed to one cheap policy so `npm test` stays fast - this
// is the same "no adapter needed" proof as the other screens, not a thorough search benchmark.
test('screenStrategicComplexity finds and verifies a winning path on an almost-solved real state', () => {
  const columns = Array.from({ length: 8 }, () => Array.from({ length: 12 }, (_, i) => card(i, 13 - i, 'spades')));
  columns.push(Array.from({ length: 4 }, () => card(100, 1, 'spades')), Array.from({ length: 4 }, () => card(200, 1, 'spades')));
  const root = { columns, stock: [], rules: { suitCount: 1, allowDealOnEmptyColumn: false }, completedRuns: [] };
  const result = screenStrategicComplexity(adapterEngine, root, {
    dealSeed: 1,
    plan: [{ tier: 'all', profile: 'balanced', maxMs: 3000, maxStates: 3000, maxEdges: 40000 }],
  });
  assert.equal(result.status, 'proven-solvable');
  assert.ok(result.analysisComplete);
  assert.ok(verifyCertificate(adapterEngine, result.certificate).ok);
  const entry = makeCacheEntry(adapterEngine, result, { id: 'almost-solved' });
  assert.ok(verifyCacheEntry(adapterEngine, entry));
});
