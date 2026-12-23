// hasProductiveMoveAvailable needs to tell "no legal moves at all" apart from "legal moves
// exist, but they're all a closed cycle that never makes progress" - both should count as
// stuck. Run with `npm test` alongside the other suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasProductiveMoveAvailable } from '../engine/progressCheck.js';

const RULES = { suitCount: 1, allowDealOnEmptyColumn: false };
const card = (id, rank, faceUp, suit = 'spades') => ({ id, rank, suit, faceUp });

test('a genuinely dead position (no legal moves at all) is not productive', () => {
  const columns = Array.from({ length: 10 }, (_, i) => [card(i, 7, true)]);
  const state = { columns, stock: [], rules: RULES, completedRuns: [] };
  assert.equal(hasProductiveMoveAvailable(state), false);
});

test('a jack endlessly cycling between two queens, with nothing hidden and no stock, is not productive', () => {
  const columns = [
    [card(0, 12, true)], // queen
    [card(1, 12, true)], // queen
    [card(2, 11, true)], // jack - can hop between the two queens forever
    ...Array.from({ length: 7 }, () => []),
  ];
  const state = { columns, stock: [], rules: RULES, completedRuns: [] };
  assert.equal(hasProductiveMoveAvailable(state), false);
});

test('the same cycle IS productive once a move in it would reveal a hidden card', () => {
  const columns = [
    [card(0, 13, false), card(1, 12, true)], // a hidden king under this queen
    [card(2, 12, true)],
    [card(3, 11, true)],
    ...Array.from({ length: 7 }, () => []),
  ];
  const state = { columns, stock: [], rules: RULES, completedRuns: [] };
  assert.equal(hasProductiveMoveAvailable(state), true);
});

test('an otherwise cycle-only position with a dealable stock is productive', () => {
  const columns = [
    [card(0, 12, true)],
    [card(1, 12, true)],
    [card(2, 11, true)],
    ...Array.from({ length: 7 }, () => []),
  ];
  const stock = Array.from({ length: 10 }, (_, i) => card(100 + i, 5, false));
  // allowDealOnEmptyColumn:true here - the fixture's 7 empty columns (needed for the jack/
  // queen shuffle) would otherwise block the deal under the stricter default, which isn't
  // what this test is about.
  const state = { columns, stock, rules: { ...RULES, allowDealOnEmptyColumn: true }, completedRuns: [] };
  assert.equal(hasProductiveMoveAvailable(state), true);
});

test('an ordinary early-game-shaped position is productive', () => {
  // One column with a hidden card under its exposed card, same as any real deal - any move
  // off the exposed card reveals it.
  const columns = [
    [card(0, 5, false), card(1, 4, true)],
    ...Array.from({ length: 9 }, (_, i) => [card(10 + i, 3, true)]),
  ];
  const state = { columns, stock: [], rules: RULES, completedRuns: [] };
  assert.equal(hasProductiveMoveAvailable(state), true);
});
