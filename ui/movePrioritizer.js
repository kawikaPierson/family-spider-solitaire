// Picking the single best destination when a tap or an ambiguous drag must choose one.
// Pure, DOM-free logic (unlike most of ui/) specifically so it can be unit-tested directly -
// see test/movePrioritizer.mjs - without pulling in main.js's whole DOM-wired module.

// How many cards long the same-suit, correctly-descending run sitting at a column's exposed
// end already is - counts backward from the last card while the chain stays face-up,
// same-suit, and descending by one (the same test the engine uses to find a movable run's
// start). Used to prefer stacking onto the longest existing suited run when multiple
// destinations would otherwise score the same tier (see scoreDestination).
export function exposedSuitedRunLength(column) {
  if (column.length === 0) return 0;
  let length = 1;
  for (let i = column.length - 1; i > 0; i--) {
    const current = column[i];
    const above = column[i - 1];
    if (!above.faceUp || above.suit !== current.suit || above.rank !== current.rank + 1) break;
    length++;
  }
  return length;
}

// Scores a candidate destination column for a given moving card: continuing a same-suit
// run outranks a mixed-suit landing, which outranks dropping onto an empty column - this
// mirrors the spec's visible-state-only destination ranking. Within the same-suit tier,
// longer existing suited runs outrank shorter ones, consolidating onto the longer run rather
// than an arbitrary one. Within the mixed-suit (off-suit) tier, it's the opposite - shorter
// runs outrank longer ones, since burying an off-suit card onto a long correct run blocks
// more progress than parking it on a short one.
//
// Assumes - as every REAL candidate destination guarantees, since a legal move can only ever
// land on a card exactly one rank higher - that destination's exposed card (if any) is
// rank+1 of the moving card. currentPlacementScore below is the one caller that can't take
// that for granted, and checks it explicitly before calling in.
export function scoreDestination(card, destination) {
  if (destination.length === 0) return 0;
  const runLength = exposedSuitedRunLength(destination);
  const sameSuit = destination[destination.length - 1].suit === card.suit;
  return sameSuit ? 200 + runLength : 100 - runLength;
}

// Given every legal {from, cardIndex, to} move for one specific pickup, ranks them best
// destination first (see scoreDestination) - the first entry is always the single best move,
// and the full order is what the re-tap cycle walks through (see handleCardTap in main.js).
// Ties among genuinely distinct destinations (e.g. two different off-suit landing spots)
// resolve to whichever came first - a deterministic guess rather than refusing to act - but
// every empty column scores identically (0) and is otherwise truly interchangeable, so only
// the first one is kept: a player cycling away from a real match should land on the next real
// option, never bounce from one empty tableau to another just because a second one happens to
// exist.
export function rankDestinations(state, candidateMoves) {
  const scored = candidateMoves.map((move) => ({
    move,
    score: scoreDestination(state.columns[move.from][move.cardIndex], state.columns[move.to]),
  }));
  scored.sort((a, b) => b.score - a.score); // stable - ties keep their original (enumeration) order
  const ranked = [];
  let sawEmpty = false;
  for (const { move, score } of scored) {
    if (score === 0) {
      if (sawEmpty) continue;
      sawEmpty = true;
    }
    ranked.push(move);
  }
  return ranked;
}

// Scores a card's CURRENT position in its own column as if that position were itself a
// candidate destination (see scoreDestination) - this is what lets handleCardTap recognize a
// tapped card that's already as well placed as it could be, and leave it alone rather than
// relocating it to a strictly worse spot just because that's the best of the OTHER columns.
//
// Only counts if the card directly beneath it is face-up AND exactly one rank higher - the
// two things a REAL legal destination always guarantees (scoreDestination's sameSuit check
// relies on that rank+1 relationship already holding). The initial deal stacks ranks
// arbitrarily, so a same-suit predecessor that ISN'T exactly one rank higher is purely
// incidental, not an actual continuing run - crediting it anyway previously let a card
// sitting on an unrelated same-suit card block its own, perfectly legal, move elsewhere
// (reported: a 2 would refuse to move onto a freshly-revealed 3 of its suit merely because a
// second, unrelated copy of that 2 happened to be parked on some other same-suit card deeper
// in the deal).
export function currentPlacementScore(column, cardIndex) {
  const card = column[cardIndex];
  const predecessor = cardIndex > 0 ? column[cardIndex - 1] : null;
  if (!predecessor?.faceUp || predecessor.rank !== card.rank + 1) return 0;
  return scoreDestination(card, column.slice(0, cardIndex));
}
