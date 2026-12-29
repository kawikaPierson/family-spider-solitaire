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
// Replay checks evidence independently of the optional search trace. Older
// certificates, or the UI's {initialState,moves} object, still work.
import { runStart, STRATEGIC_IDEAS } from './strategySearch.js';
export { STRATEGIC_IDEAS };
const idx = (m) => m.start ?? m.cardIndex;
export const CAPTIONS = Object.fromEntries(Object.entries(STRATEGIC_IDEAS).map(([k,v])=>[k,v.caption]));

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
  const trace=new Map();
  for(const t of Array.isArray(certificate.strategyTrace)?certificate.strategyTrace:[]){
    if(!t||typeof t!=='object')continue;
    if(!Number.isInteger(t.startIndex)||!Number.isInteger(t.endIndex)||t.startIndex<0||
      t.endIndex<t.startIndex||t.endIndex>=certificate.moves.length||
      !Object.hasOwn(STRATEGIC_IDEAS,t.strategyType))continue;
    for(let i=t.startIndex;i<=t.endIndex;i++)trace.set(i,t.strategyType);
  }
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
    const suitedLength=kind==='suited'?to.length-runStart(to)+from.length-cardIndex:0;
    const savedSpot=wholeColumn&&!destEmptyBefore&&
      !state.columns.some((a,j)=>j!==move.from&&j!==move.to&&a.length&&a.at(-1).rank===to.at(-1).rank)&&
      state.columns.some((a,j)=>j!==move.from&&j!==move.to&&a.length&&a[runStart(a)].rank+1===to.at(-1).rank&&a.at(-1).suit===to.at(-1).suit);
    const base = cardIndex > 0 ? from[cardIndex - 1] : null;
    const nextState = engine.apply(state, move);
    facts.push({
      index: i,
      type: 'move',
      from: move.from,
      to: move.to,
      kind,
      completeRun,
      goal:trace.get(i),
      savedSpot,
      splitImproved:!completeRun&&suitedLength>from.length-runStart(from),
      suitedLength,
      destinationSuit:from[cardIndex].suit,
      emptyGain:nextState.columns.filter(a=>!a.length).length-emptyColumnsBefore,
      sourceCleared:!nextState.columns[move.from].length,
      destCleared:!nextState.columns[move.to].length,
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
  if(f.splitImproved)out.push({len:1,value:35,...STRATEGIC_IDEAS.splitRun});
  if(f.savedSpot)out.push({len:1,value:24,...STRATEGIC_IDEAS.saveSpot});
  if(f.goal==='free'&&f.emptyGain>0)out.push({len:1,value:17,...STRATEGIC_IDEAS.free});
  if (f.wholeColumn && f.kind !== 'suited') out.push({ len: 1, value: 14, caption: CAPTIONS.free, strategyType: 'free' });

  if (f.kind === 'suited' && f.completeRun && !(f.goal==='free'&&f.emptyGain>0)) {
    let len = 1;
    while (len < LOOKAHEAD && l + len < n) {
      const nf = facts[chunkStart + l + len];
      if (nf.type === 'move' && nf.kind === 'suited' && nf.completeRun && !(nf.goal==='free'&&nf.emptyGain>0)) len++;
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
        if(f.kind==='empty'&&jf.sourceCleared&&jf.kind==='suited'&&
          facts.slice(g+1,g+len-1).some(x=>x.kind==='suited'&&(x.from===f.from||x.to===f.from))){
          out.push({len,value:65+6*len,...STRATEGIC_IDEAS.borrowSpace});
        }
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

// The DP above covers the whole certificate with non-overlapping candidate groups, but
// nothing stops it from picking the SAME idea for several adjacent groups in a row when
// nothing else fits between them - e.g. three separate "Unblock Cards" pairs back to back,
// each individually correct, but needing three separate Next presses for what reads, start
// to finish, as one idea happening three times in a row. Merges any run of adjacent
// same-strategyType groups into one, capped at MAX_MERGED_GROUP_LEN total moves (reusing
// LOOKAHEAD's own "approximately 6 moves" ceiling, just applied in the other direction: how
// far a payoff may look AHEAD vs. how far a run of repeats may reach BACK before it stops
// reading as one beat and starts reading as an undifferentiated blob) - greedy left to
// right, so a long run still breaks into several readable chunks rather than one.
const MAX_MERGED_GROUP_LEN = LOOKAHEAD;
// 'deal' is a hard per-move boundary already (see splitIntoChunksAndForcedGroups) - merging
// it would silently undo that. 'complete'/'finishSuit' are each already a single climactic
// beat in their own right (see applyCompleteRunOverride and the runsCompleted accounting
// below) - two completions back to back are two separate moments worth celebrating
// individually, not one bigger one, and test/finish.mjs's own runsCompleted===1-per-group
// invariant depends on every completion keeping its own group.
const NEVER_MERGE_TYPES = new Set(['deal', 'complete', 'finishSuit']);
function mergeAdjacentSameType(groups) {
  const merged = [];
  for (const g of groups) {
    const prev = merged.at(-1);
    const prevLen = prev ? prev.endIndex - prev.startIndex + 1 : 0;
    const gLen = g.endIndex - g.startIndex + 1;
    if (prev && prev.strategyType === g.strategyType && !NEVER_MERGE_TYPES.has(g.strategyType) &&
        prevLen + gLen <= MAX_MERGED_GROUP_LEN) {
      prev.endIndex = g.endIndex;
    } else {
      merged.push({ ...g });
    }
  }
  return merged;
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
  // After the override, not before - so a merged run of e.g. two adjacent "Complete Run"
  // groups is itself eligible for the Finish a Suit upgrade below, over its own full
  // (now-merged) range, rather than being locked out by having been two separate groups a
  // moment ago.
  groups = mergeAdjacentSameType(groups);
  for (const group of groups) {
    const first=facts[group.startIndex],last=facts[group.endIndex];
    // A prediction about reopening space only becomes a replay label after
    // the same column really cleared again, before the following stock deal.
    if(group.strategyType==='prepareDeal'){
      for(let j=group.endIndex+2;j<facts.length&&facts[j].type!=='deal';j++){
        const f=facts[j];
        if((f.from===first.to&&f.sourceCleared)||(f.to===first.to&&f.destCleared)){
          Object.assign(group,STRATEGIC_IDEAS.reopenSpace);break;
        }
      }
    }
    if(group.strategyType==='complete'&&group.endIndex>group.startIndex&&last.kind==='suited'&&
      facts.slice(group.startIndex,group.endIndex+1).every(f=>f.kind==='suited'&&f.destinationSuit===last.destinationSuit)){
      Object.assign(group,STRATEGIC_IDEAS.finishSuit);
    }
    group.prompt=STRATEGIC_IDEAS[group.strategyType].prompt;
    group.cardsRevealed = 0;
    group.columnsFreed = 0;
    group.runsCompleted = 0;
    for (let i = group.startIndex; i <= group.endIndex; i++) {
      const f = facts[i];
      if (f.revealedCard) group.cardsRevealed++;
      if (f.sourceCleared) group.columnsFreed++;
      if (f.destCleared) group.columnsFreed++;
      if (f.runCompleted) group.runsCompleted++;
    }
  }
  return groups;
}

// Which group (by array index into `groups`) a given move index falls in.
export function sectionIndexForMove(groups, moveIndex) {
  return groups.findIndex((g) => moveIndex >= g.startIndex && moveIndex <= g.endIndex);
}

// List the ideas in first-appearance order, with a link to every example.
// No second replay needed when the UI already has the groups.
export function listSolutionIdeas(groups){
  const list=new Map();
  for(const group of groups){
    const id=group.strategyType;
    if(!list.has(id))list.set(id,{...STRATEGIC_IDEAS[id],examples:[]});
    list.get(id).examples.push({startIndex:group.startIndex,endIndex:group.endIndex});
  }
  return [...list.values()];
}
