// Pure unit tests for the tap-to-move destination ranking in ui/movePrioritizer.js - no DOM
// shim needed (see test/ui.mjs for that), since the module is plain data in, data out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exposedSuitedRunLength,
  scoreDestination,
  rankDestinations,
  currentPlacementScore,
} from '../ui/movePrioritizer.js';

// Builds a hand-placed card for fixture columns below, where only rank/suit/faceUp matter.
const card = (rank, suit, faceUp = true) => ({ id: `${rank}${suit}`, rank, suit, faceUp });

test('exposedSuitedRunLength', async (t) => {
  await t.test('an empty column has no run', () => {
    assert.equal(exposedSuitedRunLength([]), 0);
  });

  await t.test('a single card is a run of one', () => {
    assert.equal(exposedSuitedRunLength([card(5, 'hearts')]), 1);
  });

  await t.test('counts back through a same-suit, descending-by-one, face-up chain', () => {
    const column = [card(9, 'clubs'), card(5, 'hearts'), card(4, 'hearts'), card(3, 'hearts')];
    assert.equal(exposedSuitedRunLength(column), 3);
  });

  await t.test('stops at a suit change', () => {
    const column = [card(5, 'spades'), card(4, 'hearts'), card(3, 'hearts')];
    assert.equal(exposedSuitedRunLength(column), 2);
  });

  await t.test('stops at a rank gap, even same-suit', () => {
    const column = [card(9, 'hearts'), card(4, 'hearts'), card(3, 'hearts')];
    assert.equal(exposedSuitedRunLength(column), 2);
  });

  await t.test('stops at a face-down card', () => {
    const column = [card(5, 'hearts', false), card(4, 'hearts'), card(3, 'hearts')];
    assert.equal(exposedSuitedRunLength(column), 2);
  });
});

test('scoreDestination', async (t) => {
  await t.test('an empty column scores 0', () => {
    assert.equal(scoreDestination(card(5, 'hearts'), []), 0);
  });

  await t.test('landing on a same-suit top beats landing on an off-suit top', () => {
    const sameSuit = scoreDestination(card(5, 'hearts'), [card(6, 'hearts')]);
    const offSuit = scoreDestination(card(5, 'hearts'), [card(6, 'spades')]);
    assert.ok(sameSuit > offSuit);
  });

  await t.test('landing on any real column beats landing on an empty one', () => {
    const offSuit = scoreDestination(card(5, 'hearts'), [card(6, 'spades')]);
    assert.ok(offSuit > scoreDestination(card(5, 'hearts'), []));
  });

  await t.test('within the same-suit tier, a longer existing run outranks a shorter one', () => {
    const shortRun = scoreDestination(card(5, 'hearts'), [card(6, 'hearts')]);
    const longRun = scoreDestination(card(5, 'hearts'), [card(8, 'hearts'), card(7, 'hearts'), card(6, 'hearts')]);
    assert.ok(longRun > shortRun);
  });

  await t.test('within the off-suit tier, a SHORTER existing run outranks a longer one (less buried)', () => {
    const shortRun = scoreDestination(card(5, 'hearts'), [card(6, 'spades')]);
    const longRun = scoreDestination(card(5, 'hearts'), [card(8, 'spades'), card(7, 'spades'), card(6, 'spades')]);
    assert.ok(shortRun > longRun);
  });
});

test('rankDestinations', async (t) => {
  const state = {
    columns: [
      [card(5, 'hearts')], // from: the card being moved
      [card(6, 'spades')], // off-suit landing
      [card(6, 'hearts')], // same-suit landing - best
      [], // empty column A
      [], // empty column B
    ],
  };
  const candidateMoves = [
    { type: 'move', from: 0, cardIndex: 0, to: 1 },
    { type: 'move', from: 0, cardIndex: 0, to: 3 },
    { type: 'move', from: 0, cardIndex: 0, to: 2 },
    { type: 'move', from: 0, cardIndex: 0, to: 4 },
  ];

  await t.test('best real destination sorts first', () => {
    const ranked = rankDestinations(state, candidateMoves);
    assert.equal(ranked[0].to, 2);
  });

  await t.test('only one empty-column move survives, even though several are legal', () => {
    const ranked = rankDestinations(state, candidateMoves);
    const emptyMoves = ranked.filter((m) => m.to === 3 || m.to === 4);
    assert.equal(emptyMoves.length, 1);
  });

  await t.test('the surviving empty-column move is whichever came first in enumeration order', () => {
    const ranked = rankDestinations(state, candidateMoves);
    assert.ok(ranked.some((m) => m.to === 3));
    assert.ok(!ranked.some((m) => m.to === 4));
  });

  await t.test('ties among distinct off-suit destinations keep their original order (stable sort)', () => {
    const twoOffSuit = {
      columns: [[card(5, 'hearts')], [card(6, 'spades')], [card(6, 'clubs')]],
    };
    const moves = [
      { type: 'move', from: 0, cardIndex: 0, to: 2 },
      { type: 'move', from: 0, cardIndex: 0, to: 1 },
    ];
    const ranked = rankDestinations(twoOffSuit, moves);
    assert.deepEqual(ranked.map((m) => m.to), [2, 1]);
  });
});

// Regression coverage for the bug this file was added to catch: a tapped card whose physical
// predecessor merely shares its suit - without actually being one rank higher, i.e. not a
// real continuing run, just an artifact of the initial deal's arbitrary stacking - must NOT be
// treated as "already optimally placed". That bug made one copy of a duplicate-rank card (in a
// 2+ suit-count game, every rank has multiple copies) silently refuse a perfectly legal move
// while an otherwise-identical copy elsewhere moved fine, because only one of them happened to
// be parked on a coincidental same-suit card.
test('currentPlacementScore', async (t) => {
  await t.test('a card continuing a true same-suit run (predecessor is exactly rank+1) scores as well placed', () => {
    const column = [card(6, 'hearts'), card(5, 'hearts')];
    const score = currentPlacementScore(column, 1);
    assert.equal(score, scoreDestination(card(5, 'hearts'), [card(6, 'hearts')]));
    assert.ok(score > 0);
  });

  await t.test(
    'regression: a same-suit but NON-sequential predecessor (coincidental deal stacking) does not count',
    () => {
      // 9 hearts underneath a 5 hearts: same suit, but not a real run (off by more than one rank).
      const column = [card(9, 'hearts'), card(5, 'hearts')];
      assert.equal(currentPlacementScore(column, 1), 0);
    }
  );

  await t.test('an off-suit predecessor one rank higher scores the mixed tier, not zero', () => {
    const column = [card(6, 'spades'), card(5, 'hearts')];
    const score = currentPlacementScore(column, 1);
    assert.equal(score, scoreDestination(card(5, 'hearts'), [card(6, 'spades')]));
    assert.ok(score > 0);
  });

  await t.test('a face-down predecessor never counts, even if rank+1 and same suit', () => {
    const column = [card(6, 'hearts', false), card(5, 'hearts')];
    assert.equal(currentPlacementScore(column, 1), 0);
  });

  await t.test('the bottom card of a column (no predecessor) scores 0', () => {
    const column = [card(5, 'hearts')];
    assert.equal(currentPlacementScore(column, 0), 0);
  });
});
