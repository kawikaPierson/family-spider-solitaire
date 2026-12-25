// Tests engine/strategicGroups.js against the REAL rules engine - hand-built fixtures for
// each named pattern (mirroring the old solutionSections.test.js's style), plus structural
// invariants run against a real generated certificate from the starter catalog. Run with
// `npm test` alongside the other suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, isWon } from '../engine/spiderEngine.js';
import { groupSolution, sectionIndexForMove, CAPTIONS } from '../engine/strategicGroups.js';

const adapterEngine = { apply: applyMove };
const card = (id, rank, suit, faceUp = true) => ({ id, rank, suit, faceUp });
const move = (from, to, cardIndex) => ({ type: 'move', from, to, cardIndex });
const groupsOf = (initialState, moves) => groupSolution(adapterEngine, { initialState, moves });
const asTuples = (groups) => groups.map((g) => [g.caption, g.startIndex, g.endIndex]);

const baseState = (columns, stock = [], rules = { suitCount: 4, allowDealOnEmptyColumn: true }) => ({
  columns,
  stock,
  rules,
  completedRuns: [],
});

test('consecutive suited whole-run moves merge into one Build Runs group', () => {
  const columns = [
    [card(0, 11, 'hearts')], // col0: Jack hearts
    [card(1, 12, 'hearts')], // col1: Queen hearts
    [card(2, 11, 'spades')], // col2: Jack spades
    [card(3, 12, 'spades')], // col3: Queen spades
  ];
  const moves = [move(0, 1, 0), move(2, 3, 0)];
  const groups = groupsOf(baseState(columns), moves);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.build, 0, 1]]);
});

test('a mixed-suit placement that reveals a hidden card is captioned Reveal Cards, not by its kind', () => {
  const columns = [
    [card(0, 5, 'spades', false), card(1, 11, 'hearts', true)], // col0: hidden 5s under Jack hearts
    [card(2, 12, 'spades', true)], // col1: Queen spades (mismatched suit)
  ];
  const groups = groupsOf(baseState(columns), [move(0, 1, 1)]);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.reveal, 0, 0]]);
});

test('uncovering an already-face-up card that a later suited move reuses is Unblock Cards', () => {
  const columns = [
    [card(0, 9, 'hearts'), card(1, 3, 'spades')], // col0: 9h buried under an unrelated 3s
    [card(2, 4, 'hearts')], // col1: takes the 3s away (4h accepts rank 3 of any suit)
    [card(3, 8, 'hearts')], // col2: an 8h that will land on the newly-uncovered 9h
  ];
  const moves = [move(0, 1, 1), move(2, 0, 0)];
  const groups = groupsOf(baseState(columns), moves);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.unblock, 0, 1]]);
});

test('emptying a previously-occupied column is Free Column, even when the move lands mismatched', () => {
  const columns = [
    [card(0, 9, 'hearts')], // col0: whole column is just this one card
    [card(1, 10, 'spades')], // col1: mismatched-suit destination
  ];
  const groups = groupsOf(baseState(columns), [move(0, 1, 0)]);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.free, 0, 0]]);
});

test('parking on an empty column with no confirmed retrieval is Use Space, not Free Column or Reorganize', () => {
  const columns = [
    [card(0, 2, 'clubs'), card(1, 7, 'hearts')], // col0: only the 7h is movable (doesn't chain with the 2c)
    [], // col1: empty
  ];
  const groups = groupsOf(baseState(columns), [move(0, 1, 1)]);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.space, 0, 0]]);
});

test('park on empty, then retrieve the same cards (even onto a mismatched suit) is Reorganize Runs', () => {
  const columns = [
    [card(0, 12, 'hearts')], // col0: Queen hearts, to be parked
    [], // col1: empty parking spot
    [card(1, 13, 'diamonds')], // col2: King diamonds - mismatched final destination
  ];
  const moves = [move(0, 1, 0), move(1, 2, 0)];
  const groups = groupsOf(baseState(columns), moves);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.reorganize, 0, 1]]);
});

test('mixed temp placement, an unrelated productive move, then retrieval to the real suit is Untangle Suits', () => {
  const columns = [
    [card(0, 8, 'clubs')], // col0: 8c, temporarily parked
    [card(1, 9, 'hearts')], // col1: mismatched temp landing spot
    [card(2, 5, 'spades')], // col2: unrelated 5s
    [card(3, 6, 'spades')], // col3: unrelated suited join destination for the 5s
    [card(4, 9, 'clubs')], // col4: 9c - the 8c's real matching-suit home
  ];
  const moves = [move(0, 1, 0), move(2, 3, 0), move(1, 4, 1)]; // the 8c now sits on top of col1's own 9h, at index 1
  const groups = groupsOf(baseState(columns), moves);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.untangle, 0, 2]]);
});

test('mixed temp placement retrieved with NO intervening unrelated move stays Reorganize Runs, not Untangle', () => {
  const columns = [
    [card(0, 8, 'clubs')], // col0: 8c, temporarily parked
    [card(1, 9, 'hearts')], // col1: mismatched temp landing spot
    [card(2, 9, 'clubs')], // col2: 9c - the 8c's real matching-suit home
  ];
  const moves = [move(0, 1, 0), move(1, 2, 1)]; // the 8c now sits on top of col1's own 9h, at index 1
  const groups = groupsOf(baseState(columns), moves);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.reorganize, 0, 1]]);
});

test('a move that completes a King-to-Ace run is captioned Complete Run', () => {
  const ranks = [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  const columns = [
    ranks.map((rank, i) => card(100 + i, rank, 'hearts')), // col0: K..2 hearts, complete but for the Ace
    [card(1, 1, 'hearts')], // col1: the Ace hearts that completes it
  ];
  const groups = groupsOf(baseState(columns), [move(1, 0, 0)]);
  assert.deepEqual(asTuples(groups), [[CAPTIONS.complete, 0, 0]]);
  assert.equal(groups[0].runsCompleted, 1);
});

test('filling the last empty column right before a deal is Prepare Deal, separate from Deal Cards', () => {
  const columns = [
    [card(10, 7, 'hearts')],
    [card(11, 3, 'spades'), card(12, 9, 'diamonds')], // col1: top card (9d) is movable alone
    [card(20, 2, 'hearts')],
    [card(21, 3, 'hearts')],
    [card(22, 4, 'hearts')],
    [card(23, 5, 'hearts')],
    [card(24, 6, 'hearts')],
    [card(25, 7, 'spades')],
    [card(26, 8, 'spades')],
    [], // col9: the one remaining empty column
  ];
  const stock = Array.from({ length: 10 }, (_, i) => card(200 + i, 3, 'clubs'));
  const moves = [move(1, 9, 1), { type: 'deal' }];
  const groups = groupsOf(baseState(columns, stock), moves);
  assert.deepEqual(asTuples(groups), [
    [CAPTIONS.prepareDeal, 0, 0],
    [CAPTIONS.deal, 1, 1],
  ]);
});

test('every move maps to exactly one group, in order, covering the whole certificate', () => {
  const columns = [
    [card(0, 11, 'hearts')],
    [card(1, 12, 'hearts')],
    [card(2, 11, 'spades')],
    [card(3, 12, 'spades')],
  ];
  const moves = [move(0, 1, 0), move(2, 3, 0)];
  const groups = groupsOf(baseState(columns), moves);
  for (let i = 0; i < moves.length; i++) {
    const idx = sectionIndexForMove(groups, i);
    assert.ok(idx >= 0, `move ${i} should map to a group`);
    assert.ok(i >= groups[idx].startIndex && i <= groups[idx].endIndex);
  }
  for (let i = 1; i < groups.length; i++) {
    assert.equal(groups[i].startIndex, groups[i - 1].endIndex + 1, 'groups must be contiguous with no gaps or overlaps');
  }
});

test('structural invariants hold against a real generated certificate', () => {
  const catalogPath = new URL('../assets/starterDifficultyDeals.json', import.meta.url);
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  for (const suitCount of Object.keys(catalog.verified)) {
    for (const entry of catalog.verified[suitCount]) {
      const certificate = entry.certificate;
      const groups = groupSolution(adapterEngine, certificate);

      // Full coverage, in order, no gaps or overlaps.
      assert.equal(groups[0].startIndex, 0);
      assert.equal(groups.at(-1).endIndex, certificate.moves.length - 1);
      for (let i = 1; i < groups.length; i++) {
        assert.equal(groups[i].startIndex, groups[i - 1].endIndex + 1);
      }
      for (let i = 0; i < certificate.moves.length; i++) {
        assert.ok(sectionIndexForMove(groups, i) >= 0, `move ${i} should map to a group`);
      }

      // No group spans a stock deal - a deal is always its own singleton.
      for (let i = 0; i < certificate.moves.length; i++) {
        if (certificate.moves[i].type === 'deal') {
          const g = groups[sectionIndexForMove(groups, i)];
          assert.deepEqual([g.startIndex, g.endIndex], [i, i], `deal at move ${i} must be a singleton group`);
        }
      }

      // Grouping never touches the moves themselves - replaying the flat move list still wins.
      let state = JSON.parse(JSON.stringify(certificate.initialState));
      for (const m of certificate.moves) state = applyMove(state, m);
      assert.ok(isWon(state));

      // Every run-completing move is recognized as Complete Run, or the more specific
      // Finish a Suit when the whole completing join also only used that one suit.
      let replay = JSON.parse(JSON.stringify(certificate.initialState));
      for (let i = 0; i < certificate.moves.length; i++) {
        const before = replay.completedRuns.length;
        replay = applyMove(replay, certificate.moves[i]);
        if (replay.completedRuns.length > before) {
          const caption = groups[sectionIndexForMove(groups, i)].caption;
          assert.ok([CAPTIONS.complete, CAPTIONS.finishSuit].includes(caption), `move ${i} completes a run, got "${caption}"`);
        }
      }
    }
  }
});
