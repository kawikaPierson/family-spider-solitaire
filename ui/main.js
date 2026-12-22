// Wires the pure engine to the DOM: renders the board, and turns pointer input (mouse drag
// or a touch/click tap - both funnel through the same Pointer Events path) into engine
// moves. All game-session bookkeeping that ISN'T part of the rules themselves - undo
// history, drag state, hotkeys - lives here, not in the engine.
import { createGame, legalMoves, applyMove, dealStock, isWon, isPickupStart } from '../engine/spiderEngine.js';
import { FACE_DECKS, cardArtPath } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath } from '../assets/cardArt/backRegistry.js';
import { buildCardBackSvg } from '../assets/cardArt/cardBack.js';
import { playSound } from './sound.js';

const DRAG_THRESHOLD_PX = 6;

// ---- Game session state. The engine itself is stateless; everything here is UI-session bookkeeping. ----
let gameState = null;
let history = [];
let pendingPointer = null; // tracks one pointerdown-to-pointerup gesture, tap or drag
let hotkeys = { undo: 'u', hint: 'h' };
// Appearance is purely cosmetic and independent of game rules - changing it re-renders the
// current game immediately rather than waiting for the next new game. Any back can be
// paired with any face deck or theme; nothing here restricts those combinations.
let appearance = { theme: 'light', background: 'green-felt', faceDeck: 'publicDomain', back: 'spider-silk' };
let columnLayoutMetrics = []; // per-column {cardHeight, faceUpStep, faceDownStep}, refreshed each render; hints reuse it to land precisely
let hintAnimating = false; // true while a Hint sequence is playing through its moves

const boardEl = document.getElementById('board');
const stockEl = document.getElementById('stock');
const statusEl = document.getElementById('status');
const undoButton = document.getElementById('undoButton');
const completedRowEl = document.getElementById('completedRow');
const settingsPanelEl = document.getElementById('settingsPanel');
const settingsBackdropEl = document.getElementById('settingsBackdrop');
const undoHotkeyButton = document.getElementById('undoHotkeyButton');
const hintHotkeyButton = document.getElementById('hintHotkeyButton');
const themeSelect = document.getElementById('themeSelect');
const backgroundSelect = document.getElementById('backgroundSelect');
const faceDeckSelect = document.getElementById('faceDeckSelect');
const backSelect = document.getElementById('backSelect');
const confirmDialogEl = document.getElementById('confirmDialog');
const confirmBackdropEl = document.getElementById('confirmBackdrop');
const confirmMessageEl = document.getElementById('confirmMessage');
const confirmOkButton = document.getElementById('confirmOkButton');
const confirmCancelButton = document.getElementById('confirmCancelButton');
const saveDefaultsButton = document.getElementById('saveDefaultsButton');

// ---- A centered, in-page confirm dialog standing in for window.confirm(), which shows as
// a separate browser-chrome popup rather than anything styled like the rest of the app. ----

function showConfirm(message) {
  return new Promise((resolve) => {
    confirmMessageEl.textContent = message;
    confirmDialogEl.hidden = false;
    confirmBackdropEl.hidden = false;

    function settle(result) {
      confirmDialogEl.hidden = true;
      confirmBackdropEl.hidden = true;
      confirmOkButton.removeEventListener('click', onOk);
      confirmCancelButton.removeEventListener('click', onCancel);
      confirmBackdropEl.removeEventListener('click', onCancel);
      resolve(result);
    }
    function onOk() { settle(true); }
    function onCancel() { settle(false); }

    confirmOkButton.addEventListener('click', onOk);
    confirmCancelButton.addEventListener('click', onCancel);
    confirmBackdropEl.addEventListener('click', onCancel);
  });
}

// ---- Saved default settings: lets the player set up appearance/rules/hotkeys once and
// have every future session (and every "New Game") start from that instead of the
// hardcoded defaults above. Lives in localStorage - this device only, nothing remote. ----
const SETTINGS_STORAGE_KEY = 'spiderSolitaire.savedSettings.v1';

function loadSavedDefaults() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // corrupt or inaccessible storage - just fall back to the hardcoded defaults
  }
}

// Applies a previously-saved settings object to the live UI state, before the first
// render. Separate from loadSavedDefaults() so "Save as Default" can reuse neither of
// them, just currentRuleSelections() and the live `appearance`/`hotkeys`.
function applySavedDefaults(saved) {
  if (saved.appearance) appearance = { ...appearance, ...saved.appearance };
  if (saved.hotkeys) hotkeys = { ...hotkeys, ...saved.hotkeys };
  if (saved.rules) {
    document.getElementById('suitCountSelect').value = String(saved.rules.suitCount);
    document.getElementById('allowEmptyDealCheckbox').checked = Boolean(saved.rules.allowDealOnEmptyColumn);
  }
  undoHotkeyButton.textContent = hotkeys.undo.toUpperCase();
  hintHotkeyButton.textContent = hotkeys.hint.toUpperCase();
}

function saveCurrentAsDefault() {
  const saved = { appearance, hotkeys, rules: currentRuleSelections() };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
    const original = saveDefaultsButton.textContent;
    saveDefaultsButton.textContent = 'Saved!';
    setTimeout(() => { saveDefaultsButton.textContent = original; }, 1200);
  } catch {
    // Storage unavailable (private browsing, quota, etc.) - saving defaults just isn't
    // possible right now; nothing in the current game depends on it, so fail quietly.
  }
}

// ---- Starting, restarting, and undoing games ----

// Random per-device seed for "New Game" - this is just picking WHICH deal to play, not the
// shuffle itself (that's always the engine's seeded shuffle), so Math.random()/crypto here
// is fine even though the spec rules out Math.random() for the shuffle algorithm itself.
function randomSeed() {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
  return `${Date.now()}-${Math.random()}`;
}

function currentRuleSelections() {
  const suitCount = Number(document.getElementById('suitCountSelect').value);
  const allowDealOnEmptyColumn = document.getElementById('allowEmptyDealCheckbox').checked;
  return { suitCount, allowDealOnEmptyColumn };
}

async function startNewGame() {
  const hasUnfinishedProgress = gameState && !isWon(gameState) && history.length > 0;
  if (hasUnfinishedProgress) {
    const proceed = await showConfirm('Start a new game?\nThe current one will be closed.');
    if (!proceed) return;
  }
  gameState = createGame(randomSeed(), currentRuleSelections());
  history = [];
  render();
}

async function restartGame() {
  if (!gameState) return;
  const proceed = await showConfirm('Restart this deal from the very beginning?');
  if (!proceed) return;
  gameState = createGame(gameState.seed, gameState.rules);
  history = [];
  render();
}

function undo() {
  if (history.length === 0) return;
  gameState = history.pop();
  render();
}

// Applies a move (or stock deal) as one undoable transaction, then re-renders. For a
// tap-committed move, animates the run's travel from its old screen position to its new
// one (a "FLIP": capture First position, Last position after the DOM updates, Invert into
// a transform, then Play the transition back to identity). Drag-committed moves skip this -
// the drag itself already showed the card traveling under the pointer, so replaying a FLIP
// from the card's original pre-drag position would just repeat that motion a second time.
function commitMove(move, { animate = true } = {}) {
  if (move.type === 'deal') {
    animateStockDeparture();
    playDealSound();
  } else {
    playSound('cardFlip');
  }
  const movingCardIds = animate && move.type !== 'deal' ? gameState.columns[move.from].slice(move.cardIndex).map((c) => c.id) : [];
  const completedRunsBefore = gameState.completedRuns.length;
  animateCardTravel(movingCardIds, () => {
    history.push(gameState);
    gameState = move.type === 'deal' ? dealStock(gameState) : applyMove(gameState, move);
    render();
    // A run completing is its own moment, regardless of what move triggered it (a card
    // placement or a stock deal both can) - its own sound, right as it lands up top.
    if (gameState.completedRuns.length > completedRunsBefore) playSound('run');
  });
}

// Deal sends a card to every column at once - a few staggered card-drop plays reads
// better than one single sound for ten simultaneous cards landing.
function playDealSound() {
  playSound('cardDrop');
  setTimeout(() => playSound('cardDrop'), 140);
  setTimeout(() => playSound('cardDrop'), 280);
  setTimeout(() => playSound('cardDrop'), 420);
}


// Runs `applyStateChange` (which re-renders the board) and, for every card id in
// `movingCardIds`, animates that card's element from where it was on screen before the
// change to where it ended up after - a few genuinely interpolated frames of travel rather
// than an instant jump. Skips the animation entirely under prefers-reduced-motion.
function animateCardTravel(movingCardIds, applyStateChange) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const oldRects = new Map();
  if (!reduceMotion) {
    for (const id of movingCardIds) {
      const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
      if (el) oldRects.set(id, el.getBoundingClientRect());
    }
  }

  applyStateChange();

  if (reduceMotion) return;
  for (const [id, oldRect] of oldRects) {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (!el) continue;
    const newRect = el.getBoundingClientRect();
    const dx = oldRect.left - newRect.left;
    const dy = oldRect.top - newRect.top;
    if (dx === 0 && dy === 0) continue;

    el.style.zIndex = '30'; // lift above whatever it travels over mid-flight
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    el.getBoundingClientRect(); // force a reflow so the "from" position actually paints...
    requestAnimationFrame(() => {
      // ...before this "to" change is what actually gets transitioned.
      el.style.transition = 'transform 200ms ease-out';
      el.style.transform = 'translate(0px, 0px)';
    });
    el.addEventListener('transitionend', () => {
      el.style.transition = '';
      el.style.transform = '';
      el.style.zIndex = '';
    }, { once: true });
  }
}

// ---- Picking the single best destination when a tap or an ambiguous drag must choose one ----

// Scores a candidate destination column for a given moving card: continuing a same-suit
// run outranks a mixed-suit landing, which outranks dropping onto an empty column - this
// mirrors the spec's visible-state-only destination ranking.
function scoreDestination(column, destination) {
  if (destination.length === 0) return 0;
  const exposed = destination[destination.length - 1];
  return exposed.suit === column.suit ? 2 : 1;
}

// Given every legal {from, cardIndex, to} move for one specific pickup, returns the single
// best one. Ties (e.g. two equally good same-suit destinations) resolve to whichever came
// first - a deterministic guess rather than refusing to act.
function pickBestMove(state, candidateMoves) {
  let best = null;
  let bestScore = -1;
  for (const move of candidateMoves) {
    const movingCard = state.columns[move.from][move.cardIndex];
    const score = scoreDestination(movingCard, state.columns[move.to]);
    if (score > bestScore) {
      bestScore = score;
      best = move;
    }
  }
  return best;
}

// ---- Rendering ----

function cardFaceHtml(card) {
  const path = cardArtPath(appearance.faceDeck, card.rank, card.suit);
  return `<img class="cardArt" src="${path}" alt="${card.rank} of ${card.suit}" draggable="false" />`;
}

// Either the selected real back art, or our own drawn placeholder if "Simple (placeholder)"
// is selected (or as a safe fallback if something's ever misconfigured).
function cardBackHtml() {
  const path = backArtPath(appearance.back);
  if (!path) return buildCardBackSvg();
  // Deliberately NOT class="cardArt" - that class is how drag-start tells a face-up (and
  // therefore pickable) card apart from a face-down one.
  return `<img class="cardBackArt" src="${path}" alt="" draggable="false" />`;
}

// Builds one card element (face-up art or back art), tagged with the data it needs for
// click/drag handling and for the overlap styling rule (less overlap for a card whose
// predecessor is face-down, more for one whose predecessor is face-up).
function buildCardElement(card, column, cardIndex, previousCard) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.column = String(column);
  el.dataset.cardIndex = String(cardIndex);
  el.dataset.cardId = String(card.id); // stable across renders - how the travel animation finds "the same card" before and after a move
  el.innerHTML = card.faceUp ? cardFaceHtml(card) : cardBackHtml();
  if (previousCard) {
    el.classList.add(previousCard.faceUp ? 'afterFaceUp' : 'afterFaceDown');
  }
  // A face-up card that ISN'T a legal pickup (the suited descending run above it breaks
  // here) is visibly dimmed - purely from what's already on screen, no hidden information.
  if (card.faceUp && !isPickupStart(gameState, column, cardIndex)) {
    el.classList.add('notMovable');
  }
  return el;
}

function render() {
  renderBoard();
  renderStock();
  renderCompletedRow();
  renderStatus();
  undoButton.disabled = history.length === 0;
}

function renderBoard() {
  boardEl.innerHTML = '';
  const columnEls = gameState.columns.map((column, columnIndex) => {
    const columnEl = document.createElement('div');
    columnEl.className = 'column';
    columnEl.dataset.column = String(columnIndex);
    column.forEach((card, cardIndex) => {
      columnEl.appendChild(buildCardElement(card, columnIndex, cardIndex, column[cardIndex - 1]));
    });
    boardEl.appendChild(columnEl);
    return columnEl;
  });
  applyDynamicOverlap(columnEls);
}

// Default overlap, as a fraction of card height, for a card whose predecessor is face-down
// vs. face-up (face-up needs more of itself showing so its corner index stays legible).
const DEFAULT_FACE_DOWN_STEP_FRACTION = 0.157;
const DEFAULT_FACE_UP_STEP_FRACTION = 0.343;
const MIN_FACE_UP_STEP_PX = 14; // never compress so far a card becomes an unclickable sliver

// Shrinks the overlap between a column's own stacked cards just enough that IT fits the
// visible viewport height, instead of running off the bottom of the screen - cards scrunch
// together rather than forcing the page to scroll. This is deliberately computed per
// column: a long pile compresses on its own, but a short column next to it keeps its
// normal, uncompressed spacing rather than shrinking just because some other pile is tall.
function applyDynamicOverlap(columnEls) {
  const widthSample = columnEls.find((el) => el.children.length > 0) || columnEls[0];
  if (!widthSample) return;
  const columnWidth = widthSample.getBoundingClientRect().width;
  if (!columnWidth) return;
  const cardHeight = columnWidth * (280 / 200);

  const boardTop = boardEl.getBoundingClientRect().top;
  const availableHeight = Math.max(cardHeight, window.innerHeight - boardTop - 16);
  const availableExtra = availableHeight - cardHeight;
  const defaultFaceUpStep = cardHeight * DEFAULT_FACE_UP_STEP_FRACTION;
  const defaultFaceDownStep = cardHeight * DEFAULT_FACE_DOWN_STEP_FRACTION;

  columnLayoutMetrics = columnEls.map((columnEl, columnIndex) => {
    const column = gameState.columns[columnIndex];

    // Conservative worst case for THIS column only: assume every one of its own cards
    // after the first needs the larger (face-up) step, then see how much that would need
    // to shrink to make just this pile fit - unrelated to how tall any other column is.
    const neededExtra = (column.length - 1) * defaultFaceUpStep;
    const scale = neededExtra > 0 ? Math.max(0, Math.min(1, availableExtra / neededExtra)) : 1;
    const faceUpStep = Math.max(MIN_FACE_UP_STEP_PX, defaultFaceUpStep * scale);
    const faceDownStep = Math.max(MIN_FACE_UP_STEP_PX * 0.6, defaultFaceDownStep * scale);

    Array.from(columnEl.children).forEach((cardEl, cardIndex) => {
      if (cardIndex === 0) {
        cardEl.style.marginTop = '0px';
        return;
      }
      const step = column[cardIndex - 1].faceUp ? faceUpStep : faceDownStep;
      cardEl.style.marginTop = `${step - cardHeight}px`;
    });

    return { cardHeight, faceUpStep, faceDownStep };
  });
}

const STOCK_LAYER_WIDTH_FRACTION = 0.2; // each layer behind the front one offsets left by ~20% of a card's width

// Shows one card-back layer per remaining deal (stock is always dealt a full round - one
// card to every column - at a time), fanned right-to-left with enough of each one showing
// to count them at a glance, instead of a plain number. The frontmost (zero-offset, on the
// right) layer is the one that'll actually deal next.
function renderStock() {
  stockEl.innerHTML = '';
  const dealsRemaining = Math.floor(gameState.stock.length / gameState.columns.length);
  stockEl.classList.toggle('empty', dealsRemaining === 0);
  const stockWidth = stockEl.getBoundingClientRect().width;
  const stepPx = stockWidth * STOCK_LAYER_WIDTH_FRACTION;
  for (let i = dealsRemaining - 1; i >= 0; i--) {
    const layerEl = document.createElement('div');
    layerEl.className = 'card stockLayer';
    layerEl.style.transform = `translateX(${-i * stepPx}px)`;
    layerEl.innerHTML = cardBackHtml();
    stockEl.appendChild(layerEl);
  }
}

// Fires just before a deal actually commits: clones the current frontmost stock layer into
// a floating copy and slides it down and out, so dealing reads as "that card left the pile"
// rather than the stack just silently getting one layer shorter.
function animateStockDeparture() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const topLayer = stockEl.lastElementChild;
  if (!topLayer) return;
  const rect = topLayer.getBoundingClientRect();
  const clone = topLayer.cloneNode(true);
  Object.assign(clone.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: '0',
    transform: 'none',
    transition: 'none',
    zIndex: '45',
    pointerEvents: 'none',
  });
  document.body.appendChild(clone);
  requestAnimationFrame(() => {
    clone.style.transition = 'transform 220ms ease-in, opacity 220ms ease-in';
    clone.style.transform = 'translateY(48px)';
    clone.style.opacity = '0';
  });
  setTimeout(() => clone.remove(), 260);
}

// Eight slots, filled left-to-right with the ace of whichever suit just completed - a
// visible tally players can watch fill up, rather than a plain "0/8" number.
function renderCompletedRow() {
  completedRowEl.innerHTML = '';
  for (let i = 0; i < 8; i++) {
    const slot = document.createElement('div');
    slot.className = 'completedSlot';
    const suit = gameState.completedRuns[i];
    if (suit) {
      slot.classList.add('filled');
      slot.innerHTML = `<img src="${cardArtPath(appearance.faceDeck, 1, suit)}" alt="${suit} completed" />`;
    }
    completedRowEl.appendChild(slot);
  }
}

function renderStatus() {
  if (isWon(gameState)) {
    statusEl.textContent = 'You win! All eight suits cleared.';
    statusEl.className = 'status won';
    return;
  }
  const moves = legalMoves(gameState);
  if (moves.length === 0) {
    statusEl.textContent = 'No more moves or deals available. Undo or restart to keep going.';
    statusEl.className = 'status stuck';
    return;
  }
  statusEl.textContent = '';
  statusEl.className = 'status';
}

// ---- Tapping a card: unlike the old select-then-pick-a-destination flow, a tap now
// immediately commits to whatever the best legal destination is, if one exists. ----

function handleCardTap(columnIndex, cardIndex) {
  if (cardIndex === null) return; // tapped empty space - nothing to pick up
  const candidateMoves = legalMoves(gameState).filter(
    (m) => m.type === 'move' && m.from === columnIndex && m.cardIndex === cardIndex
  );
  if (candidateMoves.length === 0) return; // not a legal pickup, or no legal destination exists
  commitMove(pickBestMove(gameState, candidateMoves));
}

function handleStockTap() {
  const dealMove = legalMoves(gameState).find((m) => m.type === 'deal');
  if (dealMove) commitMove(dealMove);
}

// ---- Pointer handling: one pointerdown-move-up cycle decides for itself whether it was a
// tap (handled above) or an actual drag (handled below), based on how far the pointer moved. ----

function cardRunCardElements(columnEl, fromCardIndex) {
  return Array.from(columnEl.querySelectorAll('.card')).filter((el) => Number(el.dataset.cardIndex) >= fromCardIndex);
}

function buildDragGhost(cardElements, pointerEvent) {
  const firstRect = cardElements[0].getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'dragGhost';
  ghost.style.width = `${firstRect.width}px`;
  cardElements.forEach((el, i) => {
    const clone = el.cloneNode(true);
    // cloneNode copies inline styles too, including the overlap margin-top the card had in
    // its original column - the top card of the floating ghost needs that cleared (nothing
    // precedes it here), while every card after it keeps the spacing it already had, since
    // that's still correct for its position within this same run.
    if (i === 0) clone.style.marginTop = '0px';
    ghost.appendChild(clone);
  });
  document.body.appendChild(ghost);
  return { ghost, grabOffsetX: pointerEvent.clientX - firstRect.left, grabOffsetY: pointerEvent.clientY - firstRect.top };
}

// ---- Hints: one click plays through EVERY legal move in turn, demonstrating each by
// animating the card(s) to their destination and back - never touching gameState or
// history, since this is purely a "here's a thing you could do" demonstration. Every
// distinct destination gets its own turn, not just one representative per source card.
// Runs about twice as fast as a normal committed move's travel animation (200ms), since
// playing through a whole list needs to stay snappy. ----

const HINT_TRAVEL_MS = 160; // quick, but not as extreme as the original 100ms
const HINT_HOLD_MS = 500; // a real pause at the destination to register where it landed
const HINT_REDUCED_MOTION_FLASH_MS = 500;

// Where a hint's card(s) would land if the move were actually made - reuses the same step
// metrics applyDynamicOverlap just computed, so the demo lands exactly where the real card
// would. The destination's own exposed card is always face-up, so the step is always the
// face-up one.
function computeHintTargetPosition(toColumn) {
  const destColumnEl = boardEl.querySelector(`.column[data-column="${toColumn}"]`);
  const destColumn = gameState.columns[toColumn];
  if (destColumn.length === 0) {
    const rect = destColumnEl.getBoundingClientRect();
    return { left: rect.left, top: rect.top };
  }
  const lastCardRect = destColumnEl.lastElementChild.getBoundingClientRect();
  return { left: lastCardRect.left, top: lastCardRect.top + columnLayoutMetrics[toColumn].faceUpStep };
}

// Demonstrates one move (there and back), then calls onDone - the caller chains these to
// play a whole list in sequence.
function animateHintMove(move, onDone) {
  const columnEl = boardEl.querySelector(`.column[data-column="${move.from}"]`);
  const cardElements = cardRunCardElements(columnEl, move.cardIndex);
  const startRect = cardElements[0].getBoundingClientRect();

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // No motion: just flash the source cards and destination column instead of traveling.
    const destColumnEl = boardEl.querySelector(`.column[data-column="${move.to}"]`);
    cardElements.forEach((el) => el.classList.add('hintFlash'));
    destColumnEl.classList.add('hintFlash');
    setTimeout(() => {
      cardElements.forEach((el) => el.classList.remove('hintFlash'));
      destColumnEl.classList.remove('hintFlash');
      onDone();
    }, HINT_REDUCED_MOTION_FLASH_MS);
    return;
  }

  const { ghost } = buildDragGhost(cardElements, { clientX: startRect.left, clientY: startRect.top });
  cardElements.forEach((el) => { el.style.visibility = 'hidden'; });
  ghost.style.left = `${startRect.left}px`;
  ghost.style.top = `${startRect.top}px`;
  ghost.getBoundingClientRect(); // force the "from" position to commit before the transition starts below
  const target = computeHintTargetPosition(move.to);

  requestAnimationFrame(() => {
    ghost.style.transition = `left ${HINT_TRAVEL_MS}ms ease-in-out, top ${HINT_TRAVEL_MS}ms ease-in-out`;
    ghost.style.left = `${target.left}px`;
    ghost.style.top = `${target.top}px`;
  });
  setTimeout(() => {
    ghost.style.left = `${startRect.left}px`;
    ghost.style.top = `${startRect.top}px`;
    setTimeout(() => {
      ghost.remove();
      cardElements.forEach((el) => { el.style.visibility = ''; });
      onDone();
    }, HINT_TRAVEL_MS);
  }, HINT_TRAVEL_MS + HINT_HOLD_MS);
}

function playHintSequence(moves, index) {
  if (index >= moves.length) {
    hintAnimating = false;
    return;
  }
  animateHintMove(moves[index], () => playHintSequence(moves, index + 1));
}

function showHint() {
  if (hintAnimating) return; // a sequence is already playing - let it finish
  const moves = legalMoves(gameState).filter((m) => m.type === 'move');
  if (moves.length === 0) return; // genuinely nothing to demonstrate right now
  hintAnimating = true;
  playHintSequence(moves, 0);
}

function columnCenterX(columnIndex) {
  const columnEl = boardEl.querySelector(`.column[data-column="${columnIndex}"]`);
  const rect = columnEl.getBoundingClientRect();
  return rect.left + rect.width / 2;
}

// Picks a legal destination the dragged card has moved MORE than halfway toward - i.e. its
// current center is closer to that column's center than to the origin column's center -
// OR it's simply overlapping that column at all (covers adjacent columns, where "more than
// halfway" can be a bigger ask than it should be even though the intent is obvious). Among
// everything that clears either bar, the nearest one wins. Explicitly: "it's easy to undo
// a bad guess, so default to moving it somewhere" rather than snapping back on anything
// short of fully landed.
function resolveDropColumn(ghostEl, fromColumn, candidateColumns) {
  const ghostRect = ghostEl.getBoundingClientRect();
  const ghostCenterX = ghostRect.left + ghostRect.width / 2;
  const distanceToOrigin = Math.abs(ghostCenterX - columnCenterX(fromColumn));

  let best = null;
  let bestDistance = Infinity;
  for (const columnIndex of candidateColumns) {
    const columnEl = boardEl.querySelector(`.column[data-column="${columnIndex}"]`);
    const rect = columnEl.getBoundingClientRect();
    const distanceToDestination = Math.abs(ghostCenterX - columnCenterX(columnIndex));
    const pastTheHalfwayPoint = distanceToDestination < distanceToOrigin;
    const overlapsDestination = ghostRect.left < rect.right && ghostRect.right > rect.left;
    if ((pastTheHalfwayPoint || overlapsDestination) && distanceToDestination < bestDistance) {
      bestDistance = distanceToDestination;
      best = columnIndex;
    }
  }
  return best;
}

function onBoardPointerDown(event) {
  const cardEl = event.target.closest('.card');
  const columnEl = event.target.closest('.column');
  if (!columnEl) return;

  const column = Number(columnEl.dataset.column);
  const cardIndex = cardEl ? Number(cardEl.dataset.cardIndex) : null;
  // Only a face-up card (never empty space on a non-empty column, never a face-down card)
  // can start a drag; tapping empty space is still handled, just with no drag possible.
  const dragCandidateEl = cardEl && cardEl.querySelector('.cardArt') ? cardEl : null;

  pendingPointer = {
    column,
    cardIndex,
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    captureEl: dragCandidateEl || columnEl,
    dragCandidateEl,
    dragging: false,
    ghost: null,
    hiddenEls: [],
  };
  pendingPointer.captureEl.setPointerCapture(event.pointerId);
  pendingPointer.captureEl.addEventListener('pointermove', onBoardPointerMove);
  pendingPointer.captureEl.addEventListener('pointerup', onBoardPointerUp);
  pendingPointer.captureEl.addEventListener('pointercancel', onBoardPointerCancel);
}

function onBoardPointerMove(event) {
  const pending = pendingPointer;
  if (!pending || !pending.dragCandidateEl) return;

  const dx = event.clientX - pending.startX;
  const dy = event.clientY - pending.startY;

  if (!pending.dragging) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    // Any valid run can be picked up and dragged, even if nothing currently accepts it -
    // it'll just snap back on drop. Refusing to even start the drag felt like nothing
    // happened at all, which is worse than letting the player try and see it bounce back.
    if (!isPickupStart(gameState, pending.column, pending.cardIndex)) return; // not a valid run at all
    const columnEl = boardEl.querySelector(`.column[data-column="${pending.column}"]`);
    const cardElements = cardRunCardElements(columnEl, pending.cardIndex);
    const { ghost, grabOffsetX, grabOffsetY } = buildDragGhost(cardElements, event);
    pending.dragging = true;
    pending.ghost = ghost;
    pending.grabOffsetX = grabOffsetX;
    pending.grabOffsetY = grabOffsetY;
    pending.hiddenEls = cardElements;
    cardElements.forEach((el) => { el.style.visibility = 'hidden'; });
  }

  pending.ghost.style.left = `${event.clientX - pending.grabOffsetX}px`;
  pending.ghost.style.top = `${event.clientY - pending.grabOffsetY}px`;
}

function onBoardPointerUp(event) {
  const pending = pendingPointer;
  if (!pending) return;
  pending.captureEl.releasePointerCapture(pending.pointerId);
  pending.captureEl.removeEventListener('pointermove', onBoardPointerMove);
  pending.captureEl.removeEventListener('pointerup', onBoardPointerUp);
  pending.captureEl.removeEventListener('pointercancel', onBoardPointerCancel);
  pendingPointer = null;

  if (pending.dragging) {
    const candidateMoves = legalMoves(gameState).filter(
      (m) => m.type === 'move' && m.from === pending.column && m.cardIndex === pending.cardIndex
    );
    const toColumn = resolveDropColumn(pending.ghost, pending.column, candidateMoves.map((m) => m.to));
    pending.ghost.remove();
    const move = toColumn !== null ? candidateMoves.find((m) => m.to === toColumn) : undefined;
    if (move) {
      commitMove(move, { animate: false });
    } else {
      render(); // snap back - re-rendering from the unchanged state un-hides the originals
    }
    return;
  }

  // No real drag happened (pointer never crossed the threshold) - treat it as a plain tap.
  handleCardTap(pending.column, pending.cardIndex);
}

function onBoardPointerCancel() {
  const pending = pendingPointer;
  if (!pending) return;
  pending.captureEl.removeEventListener('pointermove', onBoardPointerMove);
  pending.captureEl.removeEventListener('pointerup', onBoardPointerUp);
  pending.captureEl.removeEventListener('pointercancel', onBoardPointerCancel);
  if (pending.ghost) pending.ghost.remove();
  pendingPointer = null;
  render(); // restores visibility on any cards hidden mid-drag
}

// ---- Settings panel + hotkeys ----

function openSettings() {
  settingsPanelEl.hidden = false;
  settingsBackdropEl.hidden = false;
}

// Which hotkey action (if any) is currently waiting for its next keypress to rebind to,
// and the button that should reflect it - generalized so Undo and Hint (and future
// actions) share one listening/rebinding mechanism instead of each duplicating it.
let listeningForHotkeyAction = null;
const HOTKEY_BUTTONS = { undo: undoHotkeyButton, hint: hintHotkeyButton };
const HOTKEY_ACTIONS = { undo, hint: showHint };

function closeSettings() {
  settingsPanelEl.hidden = true;
  settingsBackdropEl.hidden = true;
  stopListeningForHotkey();
}

function stopListeningForHotkey() {
  if (listeningForHotkeyAction) HOTKEY_BUTTONS[listeningForHotkeyAction].classList.remove('listening');
  listeningForHotkeyAction = null;
}

function startListeningForHotkey(action) {
  stopListeningForHotkey();
  listeningForHotkeyAction = action;
  HOTKEY_BUTTONS[action].classList.add('listening');
  HOTKEY_BUTTONS[action].textContent = '...';
}

function onGlobalKeyDown(event) {
  if (listeningForHotkeyAction) {
    event.preventDefault();
    const action = listeningForHotkeyAction;
    hotkeys[action] = event.key.toLowerCase();
    HOTKEY_BUTTONS[action].textContent = hotkeys[action].toUpperCase();
    HOTKEY_BUTTONS[action].classList.remove('listening');
    listeningForHotkeyAction = null;
    return;
  }
  // Ignore hotkeys while any other control might legitimately want the keystroke.
  if (event.target.closest('select, input, button')) return;
  const key = event.key.toLowerCase();
  for (const action in HOTKEY_ACTIONS) {
    if (hotkeys[action] === key) {
      event.preventDefault();
      HOTKEY_ACTIONS[action]();
      return;
    }
  }
}

// ---- Appearance: face deck, card back, background, and light/dark theme. All are
// independent choices (any face deck with any back with any background), but picking a
// theme is also a *shortcut* that re-points the other three at a matching preset in one
// click - changing any of them afterward overrides just that one piece, not the theme.

const THEME_PRESETS = {
  light: { faceDeck: 'publicDomain', back: 'spider-silk', background: 'green-felt' },
  dark: { faceDeck: 'aiDarkClassic', back: 'spider-silk-dark', background: 'dark-charcoal' },
};

function populateAppearanceSelects() {
  for (const deck of FACE_DECKS) {
    const option = document.createElement('option');
    option.value = deck.id;
    option.textContent = deck.label; // labels already spell out "Dark ..." where relevant
    faceDeckSelect.appendChild(option);
  }
  for (const back of CARD_BACKS) {
    const option = document.createElement('option');
    option.value = back.id;
    option.textContent = back.name;
    backSelect.appendChild(option);
  }
  themeSelect.value = appearance.theme;
  backgroundSelect.value = appearance.background;
  faceDeckSelect.value = appearance.faceDeck;
  backSelect.value = appearance.back;
}

function applyTheme() {
  document.documentElement.dataset.theme = appearance.theme;
  document.documentElement.dataset.background = appearance.background;
}

function onThemeChange() {
  const preset = THEME_PRESETS[themeSelect.value];
  appearance = { ...appearance, theme: themeSelect.value, ...preset };
  backgroundSelect.value = appearance.background;
  faceDeckSelect.value = appearance.faceDeck;
  backSelect.value = appearance.back;
  applyTheme();
  render();
}

function onBackgroundChange() {
  appearance = { ...appearance, background: backgroundSelect.value };
  applyTheme();
}

function onFaceDeckChange() {
  appearance = { ...appearance, faceDeck: faceDeckSelect.value };
  render();
}

function onBackChange() {
  appearance = { ...appearance, back: backSelect.value };
  render();
}

// ---- Wiring up the page ----

boardEl.addEventListener('pointerdown', onBoardPointerDown);
stockEl.addEventListener('click', handleStockTap);
document.getElementById('newGameButton').addEventListener('click', startNewGame);
document.getElementById('restartButton').addEventListener('click', restartGame);
undoButton.addEventListener('click', undo);
document.getElementById('hintButton').addEventListener('click', showHint);
document.getElementById('settingsButton').addEventListener('click', openSettings);
document.getElementById('closeSettingsButton').addEventListener('click', closeSettings);
settingsBackdropEl.addEventListener('click', closeSettings);
undoHotkeyButton.addEventListener('click', () => startListeningForHotkey('undo'));
hintHotkeyButton.addEventListener('click', () => startListeningForHotkey('hint'));
window.addEventListener('keydown', onGlobalKeyDown);
themeSelect.addEventListener('change', onThemeChange);
backgroundSelect.addEventListener('change', onBackgroundChange);
faceDeckSelect.addEventListener('change', onFaceDeckChange);
backSelect.addEventListener('change', onBackChange);
saveDefaultsButton.addEventListener('click', saveCurrentAsDefault);

// Column width and available height both depend on the viewport - recompute the overlap
// (not a full re-render) when it changes, e.g. rotating a phone or resizing a window.
let resizeFrameHandle = null;
function recomputeOverlapSoon() {
  if (resizeFrameHandle !== null) return;
  resizeFrameHandle = requestAnimationFrame(() => {
    resizeFrameHandle = null;
    applyDynamicOverlap(Array.from(boardEl.children));
  });
}
window.addEventListener('resize', recomputeOverlapSoon);
// Some mobile browsers report the OLD orientation's innerWidth/innerHeight for a brief
// moment right when "orientationchange" fires, before "resize" catches up - a short delay
// here is a defensive belt-and-suspenders on top of the resize listener above.
window.addEventListener('orientationchange', () => setTimeout(recomputeOverlapSoon, 150));

const savedDefaults = loadSavedDefaults();
if (savedDefaults) applySavedDefaults(savedDefaults);
populateAppearanceSelects();
applyTheme();
startNewGame();
