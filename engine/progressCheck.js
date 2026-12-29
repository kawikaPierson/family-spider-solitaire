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
import { legalWholeRunMoves, applyMove, canDeal } from './spiderEngine.js';

// legalWholeRunMoves, not legalMoves - every suffix of a run is a separate legal move (you can
// peel off just the bottom few cards of a longer run instead of moving the whole thing), but
// splitting one never reaches a productive state that moving the whole run couldn't: whichever
// piece ends up adjacent to the hidden card (or needs relocating to free up what's underneath)
// always has the exact same destination requirement - same rank - as the full run would've had,
// since that requirement is set by the run's own top card, unchanged by trimming cards off its
// bottom. So splitting only ever adds extra steps to reach somewhere the whole-run move already
// reaches directly, never a genuinely new destination. legalWholeRunMoves is already trusted for
// this in the solver (a strictly harder problem - finding a complete winning path, not just one
// productive step), and skipping every non-maximal suffix here cuts the branching factor enough
// to turn some real stuck endgames from a multi-hundred-ms search that blew the deadline below
// (and so got silently treated as "not stuck") into a handful of edges.

// Guards a busy reachable graph from ever blocking the UI - treated as "assume productive,
// don't bother the player," never as a false "stuck" the player didn't earn. A wall-clock
// budget rather than a node-count cap, since how expensive each explored node is varies with
// suit count and device speed - this bounds the one thing that actually matters (how long
// render() can stall for). render() only runs once per committed move (see main.js), not once
// per animation frame, so this isn't actually competing with a 16ms frame budget - a rare,
// occasional 40ms pause right after a move is imperceptible, which buys a lot of headroom
// for the rare, genuinely-hard positions this guard exists for, on top of the ones
// legalWholeRunMoves above already turns fast.
const MAX_SEARCH_MS = 40;

// legalWholeRunMoves emits one move per (from, to) pair it's legal for, but every empty
// column accepts any run identically (destinationAccepts has no rank check at all for one) -
// so with N empty columns open, the same source run shows up as N separate moves that all
// land on canonically-identical resulting states. canonicalKey already collapses those back
// down to one bucket in `seen`, but only after each redundant one has been applied and
// hashed - wasted work that scales with how many empty columns happen to be open at once.
// Collapsing to a single representative empty-column destination per source, before any of
// that work happens, skips it instead of paying for it and throwing it away.
function dedupeEmptyColumnDestinations(state, moves) {
  const keptEmptyFor = new Set();
  return moves.filter((move) => {
    if (move.type !== 'move' || state.columns[move.to].length !== 0) return true;
    const sourceKey = `${move.from}:${move.cardIndex}`;
    if (keptEmptyFor.has(sourceKey)) return false;
    keptEmptyFor.add(sourceKey);
    return true;
  });
}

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
  const rootMoves = dedupeEmptyColumnDestinations(state, legalWholeRunMoves(state));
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
        // e.g. a lateral move just filled the last empty column
        const nextMoves = dedupeEmptyColumnDestinations(next, legalWholeRunMoves(next));
        queue.push({ state: next, moves: nextMoves });
      }
    }
  }
  return false;
}
