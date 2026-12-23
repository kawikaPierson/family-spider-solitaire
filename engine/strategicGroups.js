// Groups a verified certificate's primitive moves into human-sized "strategic groups" for
// the Show Solution replay transport (see ui/main.js's resumeSolutionReplay/
// stepSolutionForward/stepSolutionBackward) - replaces the old purely-mechanical
// solutionSections.js, whose "same category" merge rule fragmented harder deals into dozens
// of one-move sections (suited/mixed/empty toggle almost every move) that never read as a
// coherent idea. This instead recognizes retrospective strategic patterns (building a run,
// revealing or uncovering a card, freeing/using space, untangling mixed sequences, completing
// a run, preparing for a deal) and picks the best non-overlapping cover of the WHOLE move
// list via dynamic programming, rather than a greedy left-to-right scan.
//
// Purely a presentation/analysis layer - never reorders, adds, or removes a certificate move.
// There is no actual solver-side metadata to prefer here: complexityScreen.js's
// measureSolution detects similar rotation/uncover-join patterns, but only turns them into
// aggregate counts for scoring, and strategySearch.js's own macro moves (rotate/uncover-join/
// prepare-deal) are deliberately NOT saved into the certificate (see makeCertificate's "Save
// actual moves only, not macros"). So this is 100% retrospective analysis of the replayed
// board states, same category of work as measureSolution's own pattern detection, extended
// with a richer taxonomy and optimal (not greedy) segmentation.
import { runStart } from './strategySearch.js';

const idx = (m) => m.start ?? m.cardIndex;

export const CAPTIONS = {
  build: 'Build Runs',
  reveal: 'Reveal Cards',
  unblock: 'Unblock Cards',
  free: 'Free Column',
  space: 'Use Space',
  reorganize: 'Reorganize Runs',
  untangle: 'Untangle Suits',
  complete: 'Complete Run',
  prepareDeal: 'Prepare Deal',
  deal: 'Deal Cards',
};

// How far a preparatory/temporary move is allowed to look ahead for its payoff (the uncover-
// then-use move, or the retrieval of a parked run) before giving up and falling back to a
// generic caption - the spec's own "approximately 6 moves."
const LOOKAHEAD = 6;

const sameIdSet = (a, b) => a.length === b.length && a.slice().sort((x, y) => x - y).join(',') === b.slice().sort((x, y) => x - y).join(',');

// Replays certificate.moves through the real engine once, recording the board-state facts
// every pattern detector below needs - before/after comparison answers each of these
// directly (no inference from the move's mechanical type alone), since spiderEngine.js's
// applyMove already performs every one of these effects atomically.
function buildFacts(engine, certificate) {
  const facts = [];
  let state = JSON.parse(JSON.stringify(certificate.initialState));
  for (let i = 0; i < certificate.moves.length; i++) {
    const move = certificate.moves[i];
    const runsBefore = state.completedRuns.length;
    const emptyColumnsBefore = state.columns.filter((c) => c.length === 0).length;
    if (move.type === 'deal') {
      const nextState = engine.apply(state, move);
      facts.push({
        index: i,
        type: 'deal',
        emptyColumnsBefore,
        runCompleted: nextState.completedRuns.length > runsBefore,
      });
      state = nextState;
      continue;
    }
    const cardIndex = idx(move);
    const from = state.columns[move.from];
    const to = state.columns[move.to];
    const destEmptyBefore = !to.length;
    const kind = destEmptyBefore ? 'empty' : (to.at(-1).suit === from[cardIndex].suit ? 'suited' : 'mixed');
    const completeRun = cardIndex === runStart(from);
    const wholeColumn = cardIndex === 0; // the ENTIRE source column moves, leaving it empty
    const base = cardIndex > 0 ? from[cardIndex - 1] : null;
    const nextState = engine.apply(state, move);
    facts.push({
      index: i,
      type: 'move',
      from: move.from,
      to: move.to,
      kind,
      completeRun,
      wholeColumn,
      destEmptyBefore,
      emptyColumnsBefore,
      revealedCard: Boolean(base && !base.faceUp), // a hidden card just flipped face-up
      exposedVisible: Boolean(base && base.faceUp), // an ALREADY face-up card just got uncovered
      cardIds: from.slice(cardIndex).map((c) => c.id),
      runCompleted: nextState.completedRuns.length > runsBefore,
    });
    state = nextState;
  }
  return facts;
}

// Default caption for a move with no more specific story - by its raw mechanical kind, with
// one override: a mixed-suit placement that happens to flip a hidden card is worthwhile
// FOR the reveal, not because of where it landed (see the spec's own callout on this).
function singleCaptionFor(f) {
  if (f.revealedCard) return { caption: CAPTIONS.reveal, strategyType: 'reveal' };
  if (f.kind === 'suited') return { caption: CAPTIONS.build, strategyType: 'build' };
  if (f.kind === 'empty') return { caption: CAPTIONS.space, strategyType: 'space' };
  return { caption: CAPTIONS.reorganize, strategyType: 'reorganize' }; // mixed, no confirmed objective
}

// Deals are a hard boundary no group may cross, and "fill the only remaining empty column
// right before a deal" (mirroring strategySearch.js's own prepare-deal macro condition
// exactly) is forced out on its own too - both decided up front, before the DP below ever
// runs, so neither needs to compete on value with anything else.
function splitIntoChunksAndForcedGroups(facts) {
  const forced = [];
  const chunkRanges = [];
  let chunkStart = null;
  const closeChunk = (endExclusiveIndex) => {
    if (chunkStart !== null) {
      chunkRanges.push([chunkStart, endExclusiveIndex]);
      chunkStart = null;
    }
  };
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i];
    if (f.type === 'deal') {
      closeChunk(i - 1);
      forced.push({ startIndex: i, endIndex: i, caption: CAPTIONS.deal, strategyType: 'deal' });
      continue;
    }
    const isPrepareDeal = f.destEmptyBefore && f.emptyColumnsBefore === 1 && facts[i + 1]?.type === 'deal';
    if (isPrepareDeal) {
      closeChunk(i - 1);
      forced.push({ startIndex: i, endIndex: i, caption: CAPTIONS.prepareDeal, strategyType: 'prepareDeal' });
      continue;
    }
    if (chunkStart === null) chunkStart = i;
  }
  closeChunk(facts.length - 1);
  return { forced, chunkRanges };
}

// Generates every structurally-valid candidate group starting at local position `l` of one
// deal-free chunk - a length-1 fallback always exists, so the DP below always has somewhere
// to go from every position.
function candidatesAt(facts, chunkStart, chunkEnd, l) {
  const n = chunkEnd - chunkStart + 1;
  const g = chunkStart + l;
  const f = facts[g];
  const out = [{ len: 1, value: 5, ...singleCaptionFor(f) }];

  // Excluded when the move is itself a clean suited continuation - freeing the source column
  // is then just a side effect of an ordinary Build Runs move, not the notable thing about
  // it (and would otherwise outscore merging several such moves into one Build Runs group).
  if (f.wholeColumn && f.kind !== 'suited') out.push({ len: 1, value: 14, caption: CAPTIONS.free, strategyType: 'free' });

  if (f.kind === 'suited' && f.completeRun) {
    let len = 1;
    while (len < LOOKAHEAD && l + len < n) {
      const nf = facts[chunkStart + l + len];
      if (nf.type === 'move' && nf.kind === 'suited' && nf.completeRun) len++;
      else break;
    }
    if (len >= 2) out.push({ len, value: 10 + 6 * len, caption: CAPTIONS.build, strategyType: 'build' });
  }

  if (f.revealedCard) {
    let len = 1;
    while (len < LOOKAHEAD && l + len < n) {
      const nf = facts[chunkStart + l + len];
      if (nf.type === 'move' && nf.revealedCard) len++;
      else break;
    }
    if (len >= 2) out.push({ len, value: 10 + 6 * len, caption: CAPTIONS.reveal, strategyType: 'reveal' });
  }

  // Unblock Cards: an already-face-up card gets uncovered, then used (as source OR
  // destination) by a SUITED placement within the lookahead window - the spec's own wording
  // is explicit that the payoff here must be a suited placement, unlike the temporary-
  // parking family below.
  if (f.exposedVisible) {
    const maxL = Math.min(l + LOOKAHEAD, n - 1);
    for (let lj = l + 1; lj <= maxL; lj++) {
      const jf = facts[chunkStart + lj];
      if (jf.type === 'move' && jf.kind === 'suited' && (jf.from === f.from || jf.to === f.from)) {
        const len = lj - l + 1;
        out.push({ len, value: 20 + 4 * len, caption: CAPTIONS.unblock, strategyType: 'unblock' });
        break;
      }
    }
  }

  // Temporary parking (empty or mixed destination) followed, within the lookahead window, by
  // the EXACT same cards (confirmed by id, not just rank/suit) being picked up again from
  // where they were parked. No requirement on what the retrieval itself lands on - the point
  // is the parked run moved again, not that it immediately resolved onto a matching suit (see
  // the spec's own Example A, which lands on a mismatched king). Kind 'empty' reads as
  // Reorganize Runs; kind 'mixed' with an unrelated productive move genuinely in between
  // (touching different cards/columns) reads as the more specific Untangle Suits.
  if (f.kind === 'empty' || f.kind === 'mixed') {
    const maxL = Math.min(l + LOOKAHEAD, n - 1);
    for (let lj = l + 1; lj <= maxL; lj++) {
      const jf = facts[chunkStart + lj];
      if (jf.type === 'move' && jf.from === f.to && sameIdSet(jf.cardIds, f.cardIds)) {
        const len = lj - l + 1;
        let untangle = false;
        if (f.kind === 'mixed') {
          for (let lm = l + 1; lm < lj; lm++) {
            const mf = facts[chunkStart + lm];
            if (mf.from !== f.from && mf.from !== f.to && mf.to !== f.from && mf.to !== f.to) {
              untangle = true;
              break;
            }
          }
        }
        if (untangle) out.push({ len, value: 46 + 6 * len, caption: CAPTIONS.untangle, strategyType: 'untangle' });
        else out.push({ len, value: 40 + 6 * len, caption: CAPTIONS.reorganize, strategyType: 'reorganize' });
        break;
      }
    }
  }

  return out;
}

// Classic optimal-partition DP (the "paragraph wrapping" shape): best[n] = 0, and working
// backward, best[l] = the highest-value candidate starting at l plus whatever's optimal
// after it. Guaranteed to cover every move exactly once, since the length-1 fallback always
// exists. The constants in candidatesAt() only need to keep the spec's stated priority order
// (coordinated/temporary placements > preparatory-then-productive > connected run-building >
// individual moves) - they're not tuned parameters, just enough margin that a confident
// multi-move pattern always outscores covering the same moves as separate fallback singles.
function segmentChunk(facts, chunkStart, chunkEnd) {
  const n = chunkEnd - chunkStart + 1;
  const candidates = Array.from({ length: n }, (_, l) => candidatesAt(facts, chunkStart, chunkEnd, l));
  const best = new Array(n + 1).fill(-Infinity);
  const choice = new Array(n + 1).fill(null);
  best[n] = 0;
  for (let l = n - 1; l >= 0; l--) {
    for (const cand of candidates[l]) {
      const total = cand.value + best[l + cand.len];
      if (total > best[l]) {
        best[l] = total;
        choice[l] = cand;
      }
    }
  }
  const groups = [];
  let l = 0;
  while (l < n) {
    const cand = choice[l];
    groups.push({
      startIndex: chunkStart + l,
      endIndex: chunkStart + l + cand.len - 1,
      caption: cand.caption,
      strategyType: cand.strategyType,
    });
    l += cand.len;
  }
  return groups;
}

// A coordinated sequence that ends in a completed King-to-Ace run is always worth calling
// out as its own beat, regardless of whatever pattern the DP (or the forced Deal/Prepare
// Deal boundary) otherwise assigned it to - overridden here as a post-pass over every group
// rather than baked into the DP's own scoring, since it's a simple "does this exact move's
// application complete a run" fact, not a competing pattern. Deliberately not carved out for
// deals either - a stock deal that happens to complete a run is still a completion.
function applyCompleteRunOverride(groups, facts) {
  const result = [];
  for (const g of groups) {
    let splitAt = -1;
    for (let i = g.startIndex; i <= g.endIndex; i++) {
      if (facts[i].runCompleted) {
        splitAt = i;
        break;
      }
    }
    if (splitAt === -1) {
      result.push(g);
      continue;
    }
    result.push({ startIndex: g.startIndex, endIndex: splitAt, caption: CAPTIONS.complete, strategyType: 'complete' });
    if (splitAt < g.endIndex) {
      const remainderFirst = facts[splitAt + 1];
      const fallback = singleCaptionFor(remainderFirst);
      result.push(...applyCompleteRunOverride([{ startIndex: splitAt + 1, endIndex: g.endIndex, ...fallback }], facts));
    }
  }
  return result;
}

// Main entry point - see ui/main.js's playKnownSolution, the only caller: computed once, on
// demand, the moment the player presses "Show Solution" on an already-verified certificate.
// Never run during background generation/caching (solvableDealManager.js,
// difficultyDealCache.js, the starter-catalog script) - those only ever store/score the raw
// certificate, not a grouping of it.
export function groupSolution(engine, certificate) {
  const facts = buildFacts(engine, certificate);
  const { forced, chunkRanges } = splitIntoChunksAndForcedGroups(facts);
  let patternGroups = [];
  for (const [a, b] of chunkRanges) patternGroups.push(...segmentChunk(facts, a, b));
  let groups = [...forced, ...patternGroups].sort((a, b) => a.startIndex - b.startIndex);
  // Applied to EVERY group, including a forced Deal/Prepare Deal singleton - a stock deal
  // that happens to complete a run (the dealt card was the final Ace needed) is still a
  // completion, and "all completed suits are recognized" doesn't carve out an exception for
  // how the completion happened.
  groups = applyCompleteRunOverride(groups, facts);
  for (const group of groups) {
    group.cardsRevealed = 0;
    group.columnsFreed = 0;
    group.runsCompleted = 0;
    for (let i = group.startIndex; i <= group.endIndex; i++) {
      const f = facts[i];
      if (f.revealedCard) group.cardsRevealed++;
      if (f.wholeColumn) group.columnsFreed++;
      if (f.runCompleted) group.runsCompleted++;
    }
  }
  return groups;
}

// Which group (by array index into `groups`) a given move index falls in.
export function sectionIndexForMove(groups, moveIndex) {
  return groups.findIndex((g) => moveIndex >= g.startIndex && moveIndex <= g.endIndex);
}
