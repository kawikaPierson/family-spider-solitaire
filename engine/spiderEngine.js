// Core Spider Solitaire rules engine. Pure functions only - no DOM, no timers, no randomness
// beyond the seeded shuffle - so the exact same logic can run in the browser UI, a Web
// Worker, or a plain Node test script. Every function takes a state and returns a new one;
// nothing here mutates its inputs, which is what makes undo (by the caller just keeping a
// history of past states) trivially correct.
import { seededShuffle } from './rng.js';

export const GAME_STATE_VERSION = 1;
const COLUMN_COUNT = 10;
export const CARDS_PER_SUIT = 13;
const SUITS_BY_COUNT = {
  1: ['spades'],
  2: ['spades', 'hearts'],
  4: ['spades', 'hearts', 'diamonds', 'clubs'],
};

// How many of each rank/suit combination appear in the deck for a given suit count - e.g.
// one-suit Spider uses 8 physical copies of every spades card so the deck still totals 104.
function copiesPerSuit(suitCount) {
  return 8 / suitCount;
}

// Builds the full 104-card deck for a suit count, unshuffled. Each card gets a stable
// numeric id (useful for UI animation/keying) - the id is not part of the card's game
// identity, only its rank+suit is.
function buildDeck(suitCount) {
  const suits = SUITS_BY_COUNT[suitCount];
  if (!suits) throw new Error(`Unsupported suit count: ${suitCount}`);
  const deck = [];
  let nextId = 0;
  for (const suit of suits) {
    for (let copy = 0; copy < copiesPerSuit(suitCount); copy++) {
      for (let rank = 1; rank <= CARDS_PER_SUIT; rank++) {
        deck.push({ id: nextId++, rank, suit });
      }
    }
  }
  return deck;
}

// Deals the opening tableau the way a person actually deals cards: one card at a time to
// every column in turn, round after round, rather than slicing contiguous chunks off the
// shuffled deck. Five full rounds (50 cards) give every column 5 cards, then one more round
// to just the first four columns brings those up to 6 - exactly the spec's 6/6/6/6/5/5/5/5/5/5
// layout. Whatever's left over (50 cards) becomes the stock, untouched, for later deals.
function dealTableau(shuffledDeck) {
  const columns = Array.from({ length: COLUMN_COUNT }, () => []);
  let index = 0;
  for (let round = 0; round < 5; round++) {
    for (let col = 0; col < COLUMN_COUNT; col++) {
      columns[col].push({ ...shuffledDeck[index++], faceUp: false });
    }
  }
  for (let col = 0; col < 4; col++) {
    columns[col].push({ ...shuffledDeck[index++], faceUp: false });
  }
  // Only the exposed (last) card of each column starts face-up - everything beneath it is
  // still hidden until something reveals it.
  for (const column of columns) {
    column[column.length - 1].faceUp = true;
  }
  const stock = shuffledDeck.slice(index).map((card) => ({ ...card, faceUp: false }));
  return { columns, stock };
}

// Creates a brand-new game from a seed and rule configuration. The seed plus generator
// version plus rules together form the deal's full identity - replaying the same three
// values must always reproduce this exact board.
export function createGame(seed, rules) {
  const suitCount = rules.suitCount;
  const allowDealOnEmptyColumn = Boolean(rules.allowDealOnEmptyColumn);
  const deck = buildDeck(suitCount);
  const shuffled = seededShuffle(deck, seed);
  const { columns, stock } = dealTableau(shuffled);
  return {
    version: GAME_STATE_VERSION,
    seed,
    rules: { suitCount, allowDealOnEmptyColumn },
    columns,
    stock,
    // One entry per completed King-to-Ace run, in the order they were completed, recording
    // which suit it was - this is what lets the UI show e.g. an ace of hearts in the second
    // completed-run slot rather than just a count. isWon() just checks the array's length.
    completedRuns: [],
  };
}

// A column's "movable run" is the longest contiguous, same-suit, descending-by-one chain
// ending at its exposed (last) card. Any suffix of that chain is itself a valid chain, so
// this single start index tells the caller every legal pickup point in the column at once -
// that start index itself, and anything after it, up to the end.
function findMovableRunStart(column) {
  let start = column.length - 1;
  while (start > 0) {
    const current = column[start];
    const above = column[start - 1];
    const isContinuousDescent = above.faceUp && above.suit === current.suit && above.rank === current.rank + 1;
    if (!isContinuousDescent) break;
    start--;
  }
  return start;
}

// True if the cards from `startIndex` to the end of `column` are all face-up and form a
// valid same-suit descending run - i.e. a legal group to pick up and move together.
function isValidPickup(column, startIndex) {
  if (!Number.isInteger(startIndex)) return false;
  if (startIndex < 0 || startIndex >= column.length) return false;
  if (!column[startIndex].faceUp) return false;
  return startIndex >= findMovableRunStart(column);
}

// True if cardIndex is a legal place to pick up a run in this column - i.e. a face-up,
// same-suit, descending-by-one chain all the way to the exposed end - regardless of whether
// any destination for it currently exists. Lets the UI allow starting a drag on any
// movable run and only worry about "is there anywhere to put it" at drop time, rather than
// refusing to even pick the card up.
export function isPickupStart(state, column, cardIndex) {
  return isValidPickup(state.columns[column], cardIndex);
}

// An empty column accepts anything; a non-empty one only accepts a card ranked exactly one
// below its own exposed card, regardless of suit.
function destinationAccepts(destination, card) {
  if (destination.length === 0) return true;
  return destination[destination.length - 1].rank === card.rank + 1;
}

// Enumerates every legal move from the given state: every (source column, pickup position,
// destination column) combination that the rules allow, plus a "deal" move when the stock
// still has cards and the empty-column rule permits dealing right now.
export function legalMoves(state) {
  return enumerateMoves(state, false);
}

// The solver only considers complete movable runs. Avoid allocating every
// possible suffix in a long run just to filter those moves out again.
export function legalWholeRunMoves(state) {
  return enumerateMoves(state, true);
}

export function canDeal(state) {
  return state.stock.length >= COLUMN_COUNT &&
    (state.rules.allowDealOnEmptyColumn || state.columns.every(c => c.length));
}

function enumerateMoves(state, wholeOnly) {
  const moves = [];
  const { columns } = state;

  for (let from = 0; from < COLUMN_COUNT; from++) {
    const column = columns[from];
    if (column.length === 0) continue;
    const movableStart = findMovableRunStart(column);
    for (let cardIndex = movableStart; cardIndex < column.length && (!wholeOnly || cardIndex === movableStart); cardIndex++) {
      const movingCard = column[cardIndex];
      for (let to = 0; to < COLUMN_COUNT; to++) {
        if (to === from) continue;
        if (destinationAccepts(columns[to], movingCard)) {
          moves.push({ type: 'move', from, cardIndex, to });
        }
      }
    }
  }

  if (canDeal(state)) moves.push({ type: 'deal' });
  return moves;
}

// If the exposed end of a column is a complete, face-up, same-suit King-to-Ace run, removes
// it and reports which suit completed. Pure - returns a new column array rather than
// mutating the one passed in.
function extractCompletedRun(column) {
  if (column.length < CARDS_PER_SUIT) return { column, completedSuit: null };
  const tail = column.slice(column.length - CARDS_PER_SUIT);
  const isCompleteRun = tail.every((card, i) => card.faceUp && card.suit === tail[0].suit && card.rank === CARDS_PER_SUIT - i);
  if (!isCompleteRun) return { column, completedSuit: null };
  return { column: column.slice(0, column.length - CARDS_PER_SUIT), completedSuit: tail[0].suit };
}

// Flips the newly-exposed card face-up if a column was just left with a hidden card on top.
function revealExposedCard(column) {
  if (column.length === 0) return column;
  const last = column[column.length - 1];
  if (last.faceUp) return column;
  const revealed = column.slice();
  revealed[revealed.length - 1] = { ...last, faceUp: true };
  return revealed;
}

// Runs the required, non-optional rules effects on one column until nothing more happens:
// remove a completed suited run, reveal whatever that exposes, and check again (in case a
// future rule variant could cascade - under today's rules a single reveal can never itself
// complete a 13-card run, but looping keeps this correct rather than assuming that).
function stabilizeColumn(column, completedRunsSoFar) {
  let current = column;
  let completedRuns = completedRunsSoFar;
  for (;;) {
    const { column: afterRemoval, completedSuit } = extractCompletedRun(current);
    if (!completedSuit) {
      current = afterRemoval;
      break;
    }
    completedRuns = completedRuns.concat(completedSuit);
    current = revealExposedCard(afterRemoval);
  }
  current = revealExposedCard(current);
  return { column: current, completedRuns };
}

// Applies a single move (or stock deal) to a state and returns the resulting new state,
// including all of its automatic consequences (reveals, run completions) as one atomic
// transaction. Re-validates the move itself rather than trusting the caller, so a stray or
// stale move object from the UI can never corrupt the game state.
export function applyMove(state, move) {
  if (move.type === 'deal') {
    return dealStock(state);
  }

  const { from, cardIndex, to } = move;
  if (move.type !== 'move' || !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 0 || from >= COLUMN_COUNT || to < 0 || to >= COLUMN_COUNT) {
    throw new Error('Invalid transfer');
  }
  const column = state.columns[from];
  if (!column || !isValidPickup(column, cardIndex) || to === from) {
    throw new Error('Illegal move: pickup is not a valid same-suit descending run');
  }
  const movingCards = column.slice(cardIndex);
  const destination = state.columns[to];
  if (!destinationAccepts(destination, movingCards[0])) {
    throw new Error('Illegal move: destination does not accept this run');
  }

  const columns = state.columns.slice();
  columns[from] = revealExposedCard(column.slice(0, cardIndex));
  const { column: settledDestination, completedRuns } = stabilizeColumn(
    destination.concat(movingCards),
    state.completedRuns
  );
  columns[to] = settledDestination;

  return { ...state, columns, completedRuns };
}

// Deals one card face-up onto every column from the stock (the standard Spider stock deal).
// Re-validates the empty-column rule itself, same defensive principle as applyMove.
export function dealStock(state) {
  if (state.stock.length < COLUMN_COUNT) {
    throw new Error('Illegal deal: stock is empty');
  }
  const anyColumnEmpty = state.columns.some((column) => column.length === 0);
  if (anyColumnEmpty && !state.rules.allowDealOnEmptyColumn) {
    throw new Error('Illegal deal: a column is empty and the empty-column deal rule is off');
  }

  const stock = state.stock.slice(COLUMN_COUNT);
  let completedRuns = state.completedRuns;
  const columns = state.columns.map((column, index) => {
    const dealtCard = { ...state.stock[index], faceUp: true };
    const result = stabilizeColumn(column.concat(dealtCard), completedRuns);
    completedRuns = result.completedRuns;
    return result.column;
  });

  return { ...state, columns, stock, completedRuns };
}

// Eight completed suited runs (all 104 cards cleared away) is the win condition.
export function isWon(state) {
  return state.completedRuns.length === 8;
}

// A canonical string key for a state, used later for transposition/solver work - encodes
// every rule-relevant detail (ranks, suits, face-up status, stock order, rules) but
// deliberately ignores each card's physical id, since indistinguishable copies are
// interchangeable for search purposes.
export function stateKey(state) {
  const cardKey = (card) => `${card.rank}${card.suit[0]}${card.faceUp ? 'u' : 'd'}`;
  const columnsKey = state.columns.map((column) => column.map(cardKey).join(',')).join('|');
  const stockKey = state.stock.map(cardKey).join(',');
  return `${state.rules.suitCount}:${state.rules.allowDealOnEmptyColumn}:${state.completedRuns.join(',')}:${columnsKey}:${stockKey}`;
}

export function serialize(state) {
  return JSON.stringify(state);
}
