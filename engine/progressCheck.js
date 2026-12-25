// Whether any FORWARD progress (a reveal, a completed run, or a stock deal) is reachable from
// this state via some sequence of legal moves - not just whether a legal move exists at all.
// A column rearrangement that never reveals anything new is "legal" but not progress; a
// position whose only remaining moves are a closed cycle among already-exposed cards (e.g.
// shuffling a jack back and forth between two queens forever) is exactly as stuck as one with
// no legal moves at all, even though legalMoves(state) is non-empty.
//
// Exhaustively explores the reachable "lateral" graph, deduplicated by a canonical key (so a
// cycle terminates immediately instead of looping forever), rather than guessing. This is
// cheap in practice: most positions have an immediately-reachable productive move (an
// early/mid-game position can almost always deal or reveal something right away, found on
// the very first state examined), so the deeper search only actually runs on the rare,
// genuinely constrained endgame positions it's meant for. completedRuns only ever grows and
// hidden cards only ever decrease over the course of real play (nothing un-reveals or
// un-completes a run), so comparing every reachable state back to the ORIGINAL start's
// counts - rather than each state to its immediate parent - is equally correct and simpler.
import { legalMoves, applyMove, canDeal } from './spiderEngine.js';

// Guards a busy reachable graph from ever blocking the UI - treated as "assume productive,
// don't bother the player," never as a false "stuck" the player didn't earn. A wall-clock
// budget rather than a node-count cap, since how expensive each explored node is varies with
// suit count and device speed - this bounds the one thing that actually matters (how long
// render() can stall for), leaving headroom under a 16ms frame alongside the rest of its work.
const MAX_SEARCH_MS = 8;

function countFaceDown(state) {
  let count = 0;
  for (const column of state.columns) {
    for (const card of column) if (!card.faceUp) count++;
  }
  return count;
}

// Deliberately NOT spiderEngine's own stateKey, which (rightly, for its own purposes) treats
// column 3 vs column 7 as different even when both just hold the same lone queen - that's
// real information once a future stock deal is on the table, but nothing here ever deals, so
// which exact column an interchangeable card/empty-column sits in is noise, not signal. Two
// queens, or two empty columns, read as identical regardless of position - sorting the
// per-column strings before joining collapses all of those otherwise-"different" but
// functionally-identical arrangements onto one key, which is what keeps a position with
// several empty columns from blowing up into thousands of positionally-distinct permutations
// of what's really a much smaller set of DISTINCT arrangements. completedRuns is omitted
// (every state reachable here already shares the same count - see hasProductiveMoveAvailable,
// which returns the instant that count would differ) and so is stock/rules (neither a 'deal'
// move nor a rules change ever happens along this search).
function canonicalKey(state) {
  // faceUp is included, even though a column's hidden-prefix boundary never moves across
  // this whole search (nothing here ever reveals a card - that's the search's own stop
  // condition) - omitting it risks conflating two DIFFERENT columns that happen to share a
  // card sequence but not a hidden/revealed split (possible with suitCount<4's duplicate
  // ranks), which would wrongly skip exploring a real branch. Keeping it only loses the
  // sort's collapsing benefit in that same narrow case, where collapsing would've been wrong
  // anyway - genuinely identical columns (two bare queens, two empty columns) still collapse.
  const cardKey = (card) => `${card.rank}${card.suit[0]}${card.faceUp ? 'u' : 'd'}`;
  return state.columns.map((column) => column.map(cardKey).join(',')).sort().join('|');
}

export function hasProductiveMoveAvailable(state) {
  if (canDeal(state)) return true;
  const rootMoves = legalMoves(state);
  // A deal is always real progress by itself - no need to search anything once one's legal
  // right now. This is the overwhelming majority of the game (every move before the stock
  // actually runs out, or gets blocked by the empty-column rule) and skips the search
  // entirely rather than relying on the loop below to happen across the 'deal' entry itself -
  // the one case that actually needs the search below is specifically the end-of-stock
  // phase this feature targets, where no deal is available at all.


  const startCompleted = state.completedRuns.length;
  const startHidden = countFaceDown(state);
  const seen = new Set([canonicalKey(state)]);
  const queue = [{ state, moves: rootMoves }];
  const deadline = performance.now() + MAX_SEARCH_MS;

  for (let head = 0; head < queue.length; head++) {
    if (performance.now() > deadline) return true;
    const { state: current, moves } = queue[head];
    queue[head] = null;
    for (const move of moves) {
      if (performance.now() > deadline) return true;
      const next = applyMove(current, move);
      if (next.completedRuns.length > startCompleted || countFaceDown(next) < startHidden) return true;
      const key = canonicalKey(next);
      if (!seen.has(key)) {
        seen.add(key);
        if (canDeal(next)) return true;
        const nextMoves = legalMoves(next); // e.g. a lateral move just filled the last empty column
        queue.push({ state: next, moves: nextMoves });
      }
    }
  }
  return false;
}
