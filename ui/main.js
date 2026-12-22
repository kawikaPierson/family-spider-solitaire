// Wires the pure engine to the DOM: renders the board, and turns pointer input (mouse drag
// or a touch/click tap - both funnel through the same Pointer Events path) into engine
// moves. All game-session bookkeeping that ISN'T part of the rules themselves - undo
// history, which run is currently selected, drag state - lives here, not in the engine.
import { createGame, legalMoves, applyMove, dealStock, isWon } from '../engine/spiderEngine.js';
import { classicDeckFilename } from '../assets/cardArt/classicDeck/manifest.js';
import { buildCardBackSvg } from '../assets/cardArt/cardBack.js';

const DRAG_THRESHOLD_PX = 6;

// ---- Game session state. The engine itself is stateless; everything here is UI-session bookkeeping. ----
let gameState = null;
let history = [];
let selection = null; // { column, cardIndex } while a run is tap-selected and awaiting a destination tap
let pendingPointer = null; // tracks one pointerdown-to-pointerup gesture, tap or drag

const boardEl = document.getElementById('board');
const stockEl = document.getElementById('stock');
const statusEl = document.getElementById('status');
const undoButton = document.getElementById('undoButton');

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

function startNewGame() {
  const hasUnfinishedProgress = gameState && !isWon(gameState) && history.length > 0;
  if (hasUnfinishedProgress && !window.confirm('Start a new game? The current one will be closed (it stays in your history, not deleted).')) {
    return;
  }
  gameState = createGame(randomSeed(), currentRuleSelections());
  history = [];
  selection = null;
  render();
}

function restartGame() {
  if (!gameState) return;
  if (!window.confirm('Restart this deal from the very beginning?')) return;
  gameState = createGame(gameState.seed, gameState.rules);
  history = [];
  selection = null;
  render();
}

function undo() {
  if (history.length === 0) return;
  gameState = history.pop();
  selection = null;
  render();
}

// Applies a move (or stock deal) as one undoable transaction, then re-renders.
function commitMove(move) {
  history.push(gameState);
  gameState = move.type === 'deal' ? dealStock(gameState) : applyMove(gameState, move);
  selection = null;
  render();
}

// ---- Small query helpers over the current legal-move list ----

function findLegalMove(moves, from, cardIndex, to) {
  return moves.find((m) => m.type === 'move' && m.from === from && m.cardIndex === cardIndex && m.to === to);
}

function isLegalPickup(moves, column, cardIndex) {
  return moves.some((m) => m.type === 'move' && m.from === column && m.cardIndex === cardIndex);
}

// ---- Rendering ----

function cardFaceHtml(card) {
  return `<img class="cardArt" src="assets/cardArt/classicDeck/${classicDeckFilename(card.rank, card.suit)}" alt="${card.rank} of ${card.suit}" draggable="false" />`;
}

// Builds one card element (face-up art or placeholder back), tagged with the data it needs
// for click/drag handling and for the overlap styling rule (less overlap for a card whose
// predecessor is face-down, more for one whose predecessor is face-up).
function buildCardElement(card, column, cardIndex, previousCard) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.column = String(column);
  el.dataset.cardIndex = String(cardIndex);
  el.innerHTML = card.faceUp ? cardFaceHtml(card) : buildCardBackSvg();
  if (previousCard) {
    el.classList.add(previousCard.faceUp ? 'afterFaceUp' : 'afterFaceDown');
  }
  return el;
}

function render() {
  renderBoard();
  renderStock();
  renderStatus();
  undoButton.disabled = history.length === 0;
}

function renderBoard() {
  boardEl.innerHTML = '';
  const moves = legalMoves(gameState);
  const selectedRun = selection && new Set(
    Array.from({ length: gameState.columns[selection.column].length - selection.cardIndex }, (_, i) => selection.cardIndex + i)
  );

  gameState.columns.forEach((column, columnIndex) => {
    const columnEl = document.createElement('div');
    columnEl.className = 'column';
    columnEl.dataset.column = String(columnIndex);

    column.forEach((card, cardIndex) => {
      const cardEl = buildCardElement(card, columnIndex, cardIndex, column[cardIndex - 1]);
      if (selection && selection.column === columnIndex && selectedRun.has(cardIndex)) {
        cardEl.classList.add('selected');
      }
      columnEl.appendChild(cardEl);
    });

    columnEl.classList.toggle('validDestination', Boolean(selection) && (
      column.length === 0
        ? moves.some((m) => m.type === 'move' && m.from === selection.column && m.cardIndex === selection.cardIndex && m.to === columnIndex)
        : findLegalMove(moves, selection.column, selection.cardIndex, columnIndex) !== undefined
    ));

    boardEl.appendChild(columnEl);
  });
}

function renderStock() {
  stockEl.innerHTML = '';
  stockEl.classList.toggle('empty', gameState.stock.length === 0);
  if (gameState.stock.length > 0) {
    const backEl = document.createElement('div');
    backEl.className = 'card stockCard';
    backEl.innerHTML = buildCardBackSvg();
    stockEl.appendChild(backEl);
  }
  document.getElementById('stockCount').textContent = String(gameState.stock.length);
}

function renderStatus() {
  const completed = gameState.completedRuns;
  document.getElementById('completedCount').textContent = String(completed);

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

// ---- Turning a tap (as opposed to a drag) into a selection-or-move ----

function handleColumnTap(columnIndex, cardIndex) {
  const moves = legalMoves(gameState);

  if (selection) {
    const isReselectingSameSpot = selection.column === columnIndex && selection.cardIndex === cardIndex;
    if (isReselectingSameSpot) {
      selection = null;
      render();
      return;
    }
    const move = findLegalMove(moves, selection.column, selection.cardIndex, columnIndex);
    if (move) {
      commitMove(move);
      return;
    }
    // Not a valid destination for the current selection - fall through and try treating
    // this tap as picking a *new* run instead of silently failing.
  }

  if (cardIndex !== null && isLegalPickup(moves, columnIndex, cardIndex)) {
    selection = { column: columnIndex, cardIndex };
  } else {
    selection = null;
  }
  render();
}

function handleStockTap() {
  const moves = legalMoves(gameState);
  const dealMove = moves.find((m) => m.type === 'deal');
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
    // cloneNode copies classList too, including the overlap-margin class the card had in
    // its original column - strip both before deciding fresh, or the ghost's top card
    // would wrongly inherit a large negative margin from whatever preceded it back there.
    clone.classList.remove('selected', 'afterFaceDown', 'afterFaceUp');
    if (i > 0) clone.classList.add(el.classList.contains('afterFaceUp') ? 'afterFaceUp' : 'afterFaceDown');
    ghost.appendChild(clone);
  });
  document.body.appendChild(ghost);
  return { ghost, grabOffsetX: pointerEvent.clientX - firstRect.left, grabOffsetY: pointerEvent.clientY - firstRect.top };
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
    const moves = legalMoves(gameState);
    if (!isLegalPickup(moves, pending.column, pending.cardIndex)) return; // not pickable - stays a dead gesture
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
    pending.ghost.remove();
    const dropTarget = document.elementFromPoint(event.clientX, event.clientY);
    const dropColumnEl = dropTarget && dropTarget.closest('.column');
    const toColumn = dropColumnEl ? Number(dropColumnEl.dataset.column) : null;
    // findLegalMove already covers an empty destination column (legalMoves generates those
    // entries too), so there's no separate empty-column case to check here.
    const move = toColumn !== null ? findLegalMove(legalMoves(gameState), pending.column, pending.cardIndex, toColumn) : undefined;
    if (move) {
      commitMove(move);
    } else {
      render(); // snap back - re-rendering from the unchanged state un-hides the originals
    }
    return;
  }

  // No real drag happened (pointer never crossed the threshold) - treat it as a plain tap.
  handleColumnTap(pending.column, pending.cardIndex);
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

// ---- Wiring up the page ----

boardEl.addEventListener('pointerdown', onBoardPointerDown);
stockEl.addEventListener('click', handleStockTap);
document.getElementById('newGameButton').addEventListener('click', startNewGame);
document.getElementById('restartButton').addEventListener('click', restartGame);
undoButton.addEventListener('click', undo);

startNewGame();
