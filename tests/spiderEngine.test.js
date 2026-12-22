// Engine correctness tests, run with `npm test` (node's built-in test runner - no extra
// dependencies needed). Covers deck composition, deterministic dealing, move legality, and
// a long randomized playthrough that checks invariants hold no matter what sequence of
// legal moves gets played.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame,
  legalMoves,
  applyMove,
  dealStock,
  isWon,
  isPickupStart,
  serialize,
  stateKey,
} from '../engine/spiderEngine.js';

const RULES = { suitCount: 1, allowDealOnEmptyColumn: false };

// Flattens every card currently in play (tableau + stock) into one list, for composition checks.
function allCardsInPlay(state) {
  return state.columns.flat().concat(state.stock);
}

// Builds a hand-placed card for fixture states below, where only rank/suit/faceUp matter.
const makeCard = (rank, faceUp, suit = 'spades') => ({ id: rank, rank, suit, faceUp });

test('the same seed and rules always produce the exact same deal', () => {
  const first = createGame('family-game-1', RULES);
  const second = createGame('family-game-1', RULES);
  assert.equal(serialize(first), serialize(second));
});

test('a different seed produces a different deal', () => {
  const first = createGame('seed-a', RULES);
  const second = createGame('seed-b', RULES);
  assert.notEqual(serialize(first), serialize(second));
});

for (const suitCount of [1, 2, 4]) {
  test(`a fresh ${suitCount}-suit deck has exactly 104 cards with correct multiplicities`, () => {
    const state = createGame('composition-check', { suitCount, allowDealOnEmptyColumn: false });
    const cards = allCardsInPlay(state);
    assert.equal(cards.length, 104);

    const countsByRankSuit = new Map();
    for (const card of cards) {
      const key = `${card.rank}-${card.suit}`;
      countsByRankSuit.set(key, (countsByRankSuit.get(key) || 0) + 1);
    }
    const expectedCopies = 8 / suitCount;
    for (const count of countsByRankSuit.values()) {
      assert.equal(count, expectedCopies);
    }
  });
}

test('the opening tableau matches the spec: 6/6/6/6/5/5/5/5/5/5, only the exposed card face-up, 50 in stock', () => {
  const state = createGame('tableau-shape', RULES);
  const expectedLengths = [6, 6, 6, 6, 5, 5, 5, 5, 5, 5];
  state.columns.forEach((column, i) => {
    assert.equal(column.length, expectedLengths[i], `column ${i} length`);
    column.forEach((card, cardIndex) => {
      const shouldBeFaceUp = cardIndex === column.length - 1;
      assert.equal(card.faceUp, shouldBeFaceUp, `column ${i} card ${cardIndex} faceUp`);
    });
  });
  assert.equal(state.stock.length, 50);
});

test('legalMoves only offers the deal when the empty-column rule allows it', () => {
  const strictState = createGame('empty-column-strict', { suitCount: 1, allowDealOnEmptyColumn: false });
  // Force one column empty to exercise the restriction, independent of real play.
  const forcedEmptyState = { ...strictState, columns: strictState.columns.map((c, i) => (i === 0 ? [] : c)) };
  const movesWhenStrict = legalMoves(forcedEmptyState);
  assert.ok(!movesWhenStrict.some((m) => m.type === 'deal'));

  const permissiveState = { ...forcedEmptyState, rules: { ...forcedEmptyState.rules, allowDealOnEmptyColumn: true } };
  const movesWhenPermissive = legalMoves(permissiveState);
  assert.ok(movesWhenPermissive.some((m) => m.type === 'deal'));
});

test('isPickupStart recognizes every suffix of a movable run, even with nowhere to put it', () => {
  // Three same-suit descending cards with no legal destination anywhere on the board -
  // every position within the run should still count as a valid pickup (just one that
  // would snap back if dropped), not just the deepest/full-run position.
  // Every other column holds a non-matching, non-empty card (an ace) so there's truly no
  // legal destination anywhere - not even "any empty column accepts anything".
  const state = {
    version: 1,
    seed: 'fixture',
    rules: RULES,
    columns: [
      [makeCard(7, true), makeCard(6, true), makeCard(5, true)],
      ...Array.from({ length: 9 }, () => [makeCard(1, true)]),
    ],
    stock: [],
    completedRuns: [],
  };
  assert.equal(isPickupStart(state, 0, 0), true); // the 7 (whole run)
  assert.equal(isPickupStart(state, 0, 1), true); // the 6 (middle of the run)
  assert.equal(isPickupStart(state, 0, 2), true); // the 5 (just the exposed card)
  assert.equal(legalMoves(state).some((m) => m.type === 'move'), false, 'no destination exists for any of them');
});

test('applyMove rejects a move that legalMoves did not offer', () => {
  const state = createGame('illegal-move-check', RULES);
  assert.throws(() => applyMove(state, { type: 'move', from: 0, cardIndex: 0, to: 1 }));
});

test('completing a full King-to-Ace suited run removes it and credits completedRuns', () => {
  // Hand-built one-suit mini scenario: column 0 holds a complete run except the Ace, which
  // sits movable at the top of column 1 - moving it over should trigger removal + reveal.
  const almostCompleteRun = [];
  for (let rank = 13; rank >= 2; rank--) almostCompleteRun.push(makeCard(rank, true));
  const state = {
    version: 1,
    seed: 'fixture',
    rules: RULES,
    columns: [
      almostCompleteRun,
      [makeCard(9, false), makeCard(1, true)],
      [], [], [], [], [], [], [], [],
    ],
    stock: [],
    completedRuns: [],
  };
  const next = applyMove(state, { type: 'move', from: 1, cardIndex: 1, to: 0 });
  assert.deepEqual(next.completedRuns, ['spades']);
  assert.equal(next.columns[0].length, 0);
  // The card beneath the moved Ace must have been revealed as part of the same transaction.
  assert.equal(next.columns[1].length, 1);
  assert.equal(next.columns[1][0].faceUp, true);
});

test('eight completed runs is a win', () => {
  const state = createGame('win-check', RULES);
  assert.equal(isWon(state), false);
  assert.equal(isWon({ ...state, completedRuns: new Array(8).fill('spades') }), true);
});

test('a long randomized playthrough never breaks core invariants', () => {
  for (const seed of ['sim-1', 'sim-2', 'sim-3']) {
    for (const suitCount of [1, 2, 4]) {
      let state = createGame(seed, { suitCount, allowDealOnEmptyColumn: true });
      const seenKeys = new Set();
      for (let step = 0; step < 400 && !isWon(state); step++) {
        const moves = legalMoves(state);
        if (moves.length === 0) break;
        const move = moves[step % moves.length];
        state = move.type === 'deal' ? dealStock(state) : applyMove(state, move);

        // Card count and identity must be conserved - nothing created, destroyed, or duplicated.
        const cards = allCardsInPlay(state);
        assert.equal(cards.length + state.completedRuns.length * 13, 104);
        const uniqueIds = new Set(cards.map((c) => c.id));
        assert.equal(uniqueIds.size, cards.length, 'no duplicate card ids');

        // Within every column, face-down cards must all sit before any face-up card -
        // there can never be a hidden card "above" (closer to exposed) a revealed one.
        for (const column of state.columns) {
          let seenFaceUp = false;
          for (const card of column) {
            if (card.faceUp) seenFaceUp = true;
            else assert.equal(seenFaceUp, false, 'face-down card found after a face-up card');
          }
        }

        seenKeys.add(stateKey(state));
      }
      assert.ok(seenKeys.size > 0, `seed ${seed} suitCount ${suitCount} made no moves at all`);
    }
  }
});
