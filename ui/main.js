// Wires the pure engine to the DOM: renders the board, and turns pointer input (mouse drag
// or a touch/click tap - both funnel through the same Pointer Events path) into engine
// moves. All game-session bookkeeping that ISN'T part of the rules themselves - undo
// history, drag state, hotkeys - lives here, not in the engine.
import { createGame, canDeal, legalMoves, applyMove, dealStock, isWon, isPickupStart, CARDS_PER_SUIT } from '../engine/spiderEngine.js';
import { FACE_DECKS, findFaceDeck, cardArtPath, faceDeckArtWidthPercent } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath, randomizableBacks } from '../assets/cardArt/backRegistry.js';
import { selectPalette, applySuitInk } from './suitPalette.js';
import {
  rankIdFor, getPhotoRecord, putPhotoRecord, deletePhotoRecord,
  defaultCrop, coverCropRect, frameAspectFor, prepareSourceImage, getPersonalFaceUrl,
  getPersonalFaceUrlSync, warmPersonalFaceCache,
  getSlotThumbnailUrl, renderPreviewSvgText, rotateBitmapToCanvas, getPhotosVersion,
} from './facePhotos.js';
import { encodeSession, decodeSession, solutionFor } from '../engine/session.js';
import { playSound, playRandomSound, setVolume } from './audioAdapter.js';
import {
  pickDealForDifficulty,
  setDifficultyMode, suspendReplenishment,
  initializeDifficultyPools,
  recordDifficultyOutcome,
  adjustedSliderValue,
} from './solvableDealManager.js';
import { hasProductiveMoveAvailable } from '../engine/progressCheck.js';
import { groupSolution, sectionIndexForMove } from '../engine/strategicGroups.js';

import { PEEK_HOLD_MS, gestureIntent, dragSlop, dropTarget, extendColumnRectsToRowHeight } from './gesture.js';
import { runStart } from '../engine/strategySearch.js';
import { rankDestinations, scoreDestination } from './movePrioritizer.js';

let gameState = null;
let history = [];
let pendingPointer = null; // tracks one pointerdown-to-pointerup gesture, tap or drag
// A "keep playing" answer to the stuck-game prompt (see maybeOfferNewDeal) holds for the
// rest of this game - reset whenever a fresh deal starts, in startNewGame/restartGame.
let suppressStuckPrompt = false;
let stuckPromptOpen = false; // guards against a second prompt opening while one's already up
// Lets a repeated tap on the card a tap-move just placed cycle through its other legal
// destinations instead of re-landing on the same "best" one every time. null whenever the
// last thing that happened wasn't an auto-committed tap move. See handleCardTap.
let lastAutoMove = null; // { cardId, preMoveState, candidateMoves, moveIndex }
// selectUp/selectDown/selectLeft/selectRight/move only do anything while keyboard mode is on
// (see keyboardModeActive below) - undo/hint work regardless, same as always.
let hotkeys = { undo: 'u', hint: 'h', selectLeft: 'a', selectRight: 'd', selectUp: 'w', selectDown: 's', move: 'enter' };

// A saved undo/hint binding predates the select/move actions - it could already be sitting
// on one of their hardcoded defaults (a/d/w/s/enter) purely by coincidence, since those
// weren't reserved keys when it was chosen. undo/hint keep whatever they were loaded as; the
// select/move action falls back to its own arrow-key equivalent instead of silently sharing
// the same key as an unrelated action. Run once, right after loading saved hotkeys.
function resolveHotkeyConflicts() {
  const fallbacks = { selectLeft: 'arrowleft', selectRight: 'arrowright', selectUp: 'arrowup', selectDown: 'arrowdown', move: 'enter' };
  const reserved = new Set([hotkeys.undo, hotkeys.hint]);
  for (const action of ['selectLeft', 'selectRight', 'selectUp', 'selectDown', 'move']) {
    if (reserved.has(hotkeys[action])) hotkeys[action] = fallbacks[action];
    reserved.add(hotkeys[action]);
  }
}
// Whether New Game should draw from the difficulty pools instead of an ordinary random
// shuffle, and where on the 0-100 easy-hard slider - a deal-SELECTION preference, not an
// engine rule, so it's tracked separately from currentRuleSelections()/gameState.rules. See
// solvableDealManager.js.
let difficultyEnabled = true; // new installs only - loadSavedDefaults overrides for everyone else
let difficultySliderValue = 35; // ~1/3 of the easy-hard range
// Only verified solutions are replayable. They come from the catalog or an
// explicit search, and survive a restart or reload of the same deal.
let knownSolution = null;
let difficultyGame = false;
let startingGame = false;
let solving = false;
let solutionJob = null;
// A non-blocking solve of the CURRENT random deal (no catalog certificate, so knownSolution
// started out null) - see startBackgroundSolve. Separate from solving/solutionJob, which
// track the explicit, dialog-blocking "Show Solution" request; this one runs quietly while
// the player keeps playing normally, so an explicit ask later often finds the answer already
// waiting instead of starting the search from scratch.
let backgroundSolve = null; // { seed, cancel, promise } or null
// Appearance is purely cosmetic and independent of game rules - changing it re-renders the
// current game immediately rather than waiting for the next new game.
let appearance = {
  background: 'green-felt',
  // A brand-new install (no saved settings yet - see loadSavedDefaults below) starts a
  // touch-primary device on the large-numeral deck instead of the regular one: a real,
  // persisted, changeable choice from here on, just a more phone-appropriate starting point
  // than what a mouse-driven desktop gets. isCoarsePointerDevice is declared below as a
  // function declaration, so it's hoisted and already callable here.
  faceDeck: isCoarsePointerDevice() ? 'aiSimplifiedLarge' : 'aiSimplified',
  // On by default so a player who's never touched this setting still gets four-color suits
  // the first time they land on a 4-suit deal, rather than having to discover and opt into
  // it themselves. Only matters once suitCount is 4 (see updateFourColorVisibility) - clubs
  // and diamonds don't exist at 1 or 2 suits.
  fourColor: true,
  // Off by default - the photos themselves live in IndexedDB (see ui/facePhotos.js), not here,
  // so turning this off never discards them, it just stops rendering them.
  personalPhotosEnabled: false,
  back: 'spider-silk',
  handedness: 'right',
  portraitSingleRow: false, // default: split the portrait tableau into two rows of five
  reducedMotion: false,
  showTimer: false,
  dimInvalidCards: true, // default: dim/desaturate a face-up card that isn't currently movable
  keyboardMode: false, // opt-in arrow-key/Enter card selection - see keyboardModeActive below
  soundVolume: 50, // 0-100; 0 is a real mute, not just inaudible - see setVolume/sound.js
};

// True if EITHER the OS-level prefers-reduced-motion is set, OR the player has explicitly
// turned motion off in Settings - not everyone who wants this knows how (or is able) to
// change it at the OS level, so the in-app toggle is a first-class option, not a workaround.
function prefersReducedMotion() {
  return appearance.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// `pointer: coarse` (the device's primary pointer, not just whether it happens to support
// touch at all) is the standard way to detect a touch-primary device without guessing from a
// user-agent string - also used below to hide the hotkeys section (rebindable keyboard
// shortcuts make no sense without a physical keyboard).
function isCoarsePointerDevice() {
  return window.matchMedia('(pointer: coarse)').matches;
}
let columnLayoutMetrics = []; // per-column faceUpTopStep, refreshed each render; hints reuse it to land precisely
let hintAnimating = false; // true while a Hint sequence is playing through its moves
let hintVersion = 0;
let hintCancelled = false; // set by cancelHintSequence; in-flight timers check this before continuing to the next move
// Successive Hint presses cycle through the rest of the current qualifying move list
// instead of re-showing the same first three every time - reset the moment the board
// actually changes (a new gameState object), since the old list no longer applies.
let hintCycleState = null;
let hintCycleOffset = 0;
let hintCleanupCurrent = null; // restores whatever the in-flight demo currently has mid-flight (ghost/hidden cards/flash classes)

const restartButton = document.getElementById('restartButton');
const newGameButton = document.getElementById('newGameButton');
const boardEl = document.getElementById('board');
const stockEl = document.getElementById('stock');
const stockRowEl = document.getElementById('stockRow');
const dealLabelEl = document.getElementById('dealLabel');
const statusEl = document.getElementById('status');
const undoButton = document.getElementById('undoButton');
const hintButton = document.getElementById('hintButton');
const solutionTransportEl = document.getElementById('solutionTransport');
const solutionBackButton = document.getElementById('solutionBackButton');
const solutionPlayPauseButton = document.getElementById('solutionPlayPauseButton');
const solutionForwardButton = document.getElementById('solutionForwardButton');
const solutionPlayIcon = solutionPlayPauseButton.querySelector('.solutionPlayIcon');
const solutionPauseIcon = solutionPlayPauseButton.querySelector('.solutionPauseIcon');
const solutionForwardHintEl = document.getElementById('solutionForwardHint');
const completedRowEl = document.getElementById('completedRow');
const settingsButton = document.getElementById('settingsButton');
const settingsPanelEl = document.getElementById('settingsPanel');
const settingsBackdropEl = document.getElementById('settingsBackdrop');
const settingsTabGameButton = document.getElementById('settingsTabGame');
const settingsTabFeelButton = document.getElementById('settingsTabFeel');
const settingsTabPanelGameEl = document.getElementById('settingsTabPanelGame');
const settingsTabPanelFeelEl = document.getElementById('settingsTabPanelFeel');
const undoHotkeyButton = document.getElementById('undoHotkeyButton');
const hintHotkeyButton = document.getElementById('hintHotkeyButton');
const selectLeftHotkeyButton = document.getElementById('selectLeftHotkeyButton');
const selectRightHotkeyButton = document.getElementById('selectRightHotkeyButton');
const selectUpHotkeyButton = document.getElementById('selectUpHotkeyButton');
const selectDownHotkeyButton = document.getElementById('selectDownHotkeyButton');
const moveHotkeyButton = document.getElementById('moveHotkeyButton');
const hotkeysSection = document.getElementById('hotkeysSection');
const keyboardModeCheckbox = document.getElementById('keyboardModeCheckbox');
const keyboardModeHotkeysEl = document.getElementById('keyboardModeHotkeys');
const soundMuteButton = document.getElementById('soundMuteButton');
const soundWaveIcon = document.getElementById('soundWaveIcon');
const soundMuteSlashIcon = document.getElementById('soundMuteSlashIcon');
const soundVolumeDecreaseButton = document.getElementById('soundVolumeDecreaseButton');
const soundVolumeIncreaseButton = document.getElementById('soundVolumeIncreaseButton');
const soundVolumeSlider = document.getElementById('soundVolumeSlider');
const backgroundSelect = document.getElementById('backgroundSelect');
const faceDeckSelect = document.getElementById('faceDeckSelect');
const fourColorCheckbox = document.getElementById('fourColorCheckbox');
const fourColorRow = document.getElementById('fourColorRow');
const personalPhotosCheckbox = document.getElementById('personalPhotosCheckbox');
const personalPhotosPanel = document.getElementById('personalPhotosPanel');
const photoSlotsErrorEl = document.getElementById('photoSlotsError');
const photoFileInput = document.getElementById('photoFileInput');
const photoCropDialogEl = document.getElementById('photoCropDialog');
const photoCropBackdropEl = document.getElementById('photoCropBackdrop');
const photoCropCanvas = document.getElementById('photoCropCanvas');
const photoCropZoomSlider = document.getElementById('photoCropZoom');
const photoCropRotateButton = document.getElementById('photoCropRotateButton');
const photoCropResetButton = document.getElementById('photoCropResetButton');
const photoCropCancelButton = document.getElementById('photoCropCancelButton');
const photoCropUseButton = document.getElementById('photoCropUseButton');
const photoCropPreviewEl = document.getElementById('photoCropPreview');
const photoCropErrorEl = document.getElementById('photoCropError');
const backSelect = document.getElementById('backSelect');
const handednessSelect = document.getElementById('handednessSelect');
const suitCountSelect = document.getElementById('suitCountSelect');
const allowEmptyDealCheckbox = document.getElementById('allowEmptyDealCheckbox');
const difficultyEnabledCheckbox = document.getElementById('difficultyEnabledCheckbox');
const difficultySliderRow = document.getElementById('difficultySliderRow');
const difficultySlider = document.getElementById('difficultySlider');
const difficultyDecreaseButton = document.getElementById('difficultyDecreaseButton');
const difficultyIncreaseButton = document.getElementById('difficultyIncreaseButton');
const portraitSingleRowCheckbox = document.getElementById('portraitSingleRowCheckbox');
const reducedMotionCheckbox = document.getElementById('reducedMotionCheckbox');
const dimInvalidCardsCheckbox = document.getElementById('dimInvalidCardsCheckbox');
const showTimerCheckbox = document.getElementById('showTimerCheckbox');
const timerTextEl = document.getElementById('timerText');
const confirmDialogEl = document.getElementById('confirmDialog');
const confirmBackdropEl = document.getElementById('confirmBackdrop');
const confirmMessageEl = document.getElementById('confirmMessage');
const confirmOkButton = document.getElementById('confirmOkButton');
const confirmCancelButton = document.getElementById('confirmCancelButton');
const confirmThirdButton = document.getElementById('confirmThirdButton');
const offlineStatusText = document.getElementById('offlineStatusText');
const buildVersionText = document.getElementById('buildVersionText');
const updateAvailableRow = document.getElementById('updateAvailableRow');
const updateNowButton = document.getElementById('updateNowButton');
const checkForUpdatesButton = document.getElementById('checkForUpdatesButton');
const copyBugReportButton = document.getElementById('copyBugReportButton');
const installButton = document.getElementById('installButton');
const installInfoDialogEl = document.getElementById('installInfoDialog');
const installInfoBackdropEl = document.getElementById('installInfoBackdrop');
const installInfoCloseButton = document.getElementById('installInfoCloseButton');

// All choices are explicit. Opening this dialog never gives up a deal.
// The same dialog hosts the cancellable search, with only Cancel available.
function showConfirm(message, { gameChoices = false, searching = false, cancelLabel } = {}) {
  return new Promise(resolve => {
    const previousFocus = document.activeElement;
    confirmMessageEl.textContent = message;
    confirmMessageEl.hidden = !message;
    confirmDialogEl.hidden = false;
    confirmBackdropEl.hidden = false;
    confirmOkButton.hidden = searching;
    confirmOkButton.textContent = gameChoices ? 'New Game' : 'OK';
    confirmCancelButton.textContent = cancelLabel ?? (searching ? 'Cancel search' : 'Cancel');
    restartButton.hidden = !gameChoices || (solutionReplayState === 'idle' && !history.length && !isWon(gameState));
    confirmThirdButton.hidden = !gameChoices || solutionReplayState !== 'idle';
    confirmThirdButton.textContent = isWon(gameState) ? 'Suggested Solution' : 'Show Solution';
    confirmDialogEl.classList.toggle('gameChoices', gameChoices);
    confirmCancelButton.focus({preventScroll:true});

    const choices = [
      [confirmOkButton,'confirm'], [restartButton,'restart'],
      [confirmThirdButton,'third'], [confirmCancelButton,'cancel']
    ];
    const listeners = [];
    function settle(result) {
      confirmDialogEl.hidden = true;
      confirmBackdropEl.hidden = true;
      for (const [el, handler] of listeners) el.removeEventListener('click', handler);
      confirmBackdropEl.removeEventListener('click', onBackdropClick);
      previousFocus?.focus?.({preventScroll:true});
      resolve(result);
    }
    const onBackdropClick = createArmedAction(() => flashArmPulse(confirmDialogEl), () => settle('dismiss'));
    for (const [el, result] of choices) {
      if (el.hidden) continue;
      const handler = () => settle(result);
      listeners.push([el, handler]);
      el.addEventListener('click', handler);
    }
    confirmBackdropEl.addEventListener('click', onBackdropClick);
  });
}

// ---- Saved default settings: every appearance/rules/hotkey change persists immediately
// (see persistSettingsAsDefault, called from each control's listener below), so every future
// session (and every "New Game") starts from whatever was last set rather than the hardcoded
// defaults above. Lives in localStorage - this device only, nothing remote. ----
const SETTINGS_STORAGE_KEY = 'spiderSolitaire.savedSettings.v1';

function loadSavedDefaults() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    // Corrupt storage, private browsing, quota, etc. - localStorage failures throughout this
    // file all fail silently the same way, since nothing here is ever critical to gameplay.
    return null;
  }
}

// Applies a previously-saved settings object to the live UI state, before the first render.
function applySavedDefaults(saved) {
  if (saved.appearance) appearance = { ...appearance, ...saved.appearance };
  if (['fourColor','fourColorDark'].includes(appearance.faceDeck)) {
    appearance.fourColor = true;
    appearance.faceDeck = appearance.faceDeck === 'fourColorDark' ? 'aiSimplifiedLargeDark' : 'aiSimplifiedLarge';
  }
  if (!FACE_DECKS.some(d => d.id === appearance.faceDeck)) appearance.faceDeck = 'aiSimplified';
  if (appearance.back !== 'random' && !CARD_BACKS.some(d => d.id === appearance.back)) appearance.back = 'spider-silk';
  for (const action of Object.keys(hotkeys)) if (typeof saved.hotkeys?.[action] === 'string') hotkeys[action] = saved.hotkeys[action];
  resolveHotkeyConflicts();
  if ([1,2,4].includes(saved.rules?.suitCount)) {
    suitCountSelect.value = String(saved.rules.suitCount);
    allowEmptyDealCheckbox.checked = Boolean(saved.rules.allowDealOnEmptyColumn);
  }
  difficultyEnabled = Boolean(saved.difficultyEnabled);
  if (Number.isFinite(saved.difficultySliderValue)) difficultySliderValue = Math.max(0, Math.min(100, saved.difficultySliderValue));
  for (const action of Object.keys(hotkeys)) HOTKEY_BUTTONS[action].textContent = hotkeyLabel(hotkeys[action]);
}

function persistSettingsAsDefault() {
  const saved = { appearance, hotkeys, rules: currentRuleSelections(), difficultyEnabled, difficultySliderValue };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // See loadSavedDefaults above - same silent-fail reasoning.
  }
}

// ---- The in-progress game itself (position AND undo history): persisted so a reload - a
// service-worker update applying, an accidental refresh, closing and reopening the browser -
// resumes exactly where play left off, Undo included, instead of silently discarding it and
// dealing a new one. ----
const GAME_SESSION_STORAGE_KEY = 'spiderSolitaire.gameSession.v1';
// The clock lives under its own key, deliberately NOT inside the blob above - that blob
// carries the full undo history, so rewriting it on every tick would mean re-serializing
// every past move in the game just to record one more second (measured on a 178-move
// four-suit win: ~72KB per tick instead of 43 bytes). See persistElapsedSeconds/
// maybeStartTimerTick for how often this actually gets written, and loadSavedGameSession
// for how a mismatched seed (an old game's clock next to a newer game's position) gets
// ignored instead of carried over.
const ELAPSED_STORAGE_KEY = 'spiderSolitaire.elapsedSeconds.v1';

// Full save: current position, undo history, and the known solution (if any) - called
// after every committed move, deal, undo, restart, new game, and rule change (anywhere
// render() already runs). Deliberately excludes elapsedSeconds; see ELAPSED_STORAGE_KEY.
function persistGameSession() {
  if (!gameState || runCompletionAnimating) return;
  const replayIndex = solutionReplayState === 'idle' ? undefined : solutionMoveIndex;
  const session = { gameState, history, knownSolution, replayIndex, difficultyGame };
  try {
    localStorage.setItem(GAME_SESSION_STORAGE_KEY, encodeSession(session));
  } catch {
    // Don't allow an older, abandoned attempt to reappear after a replay.
    try {
      localStorage.setItem(GAME_SESSION_STORAGE_KEY, encodeSession({ ...session, history: [] }));
    } catch {
      try { localStorage.removeItem(GAME_SESSION_STORAGE_KEY); } catch {}
    }
  }
}

// Tagged with the CURRENT game's own seed, so a value left over from a previous deal is
// never mistaken for this one's elapsed time - see loadSavedGameSession's seed check below.
function persistElapsedSeconds() {
  try {
    localStorage.setItem(ELAPSED_STORAGE_KEY, JSON.stringify({ seed: gameState?.seed ?? null, elapsedSeconds }));
  } catch {
    // Same silent-fail reasoning as elsewhere - resuming just won't recover the exact count.
  }
}

function loadSavedGameSession() {
  try {
    const saved = decodeSession(localStorage.getItem(GAME_SESSION_STORAGE_KEY));
    if (!saved) return null;
    try {
      const rawElapsed = localStorage.getItem(ELAPSED_STORAGE_KEY);
      const elapsed = rawElapsed ? JSON.parse(rawElapsed) : null;
      // Only trust it for THIS exact deal - otherwise a stale clock from whatever game was
      // playing before this one would silently carry over onto this one's fresh position.
      if (elapsed && elapsed.seed === saved.gameState.seed && Number.isFinite(elapsed.elapsedSeconds)) {
        saved.elapsedSeconds = elapsed.elapsedSeconds;
      }
    } catch {
      // Corrupt elapsed-time entry - the position itself still resumes fine, just at 0:00.
    }
    return saved;
  } catch { return null; }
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
  const suitCount = Number(suitCountSelect.value);
  const allowDealOnEmptyColumn = allowEmptyDealCheckbox.checked;
  return { suitCount, allowDealOnEmptyColumn };
}

// Unlike suit count (which can't change without a whole new deck/shuffle, so it's New-Game
// only), this rule is just a permission check - safe to apply to the game already in
// progress immediately, the same way appearance settings do.
function onAllowEmptyDealChange() {
  if (!gameState || solutionReplayState !== 'idle' || solving) return;
  flushPendingRunCompletion();
  history = history.map(state => ({ ...state, rules: { ...state.rules, allowDealOnEmptyColumn: allowEmptyDealCheckbox.checked } }));
  gameState = { ...gameState, rules: { ...gameState.rules, allowDealOnEmptyColumn: allowEmptyDealCheckbox.checked } };
  knownSolution = solutionFor(createGame(gameState.seed,gameState.rules), knownSolution);
  render();
}

// Only affects which deal New Game picks next, not the game already in progress - turning
// it on immediately kicks off background filling instead of waiting for the next New Game.
function onDifficultyEnabledChange() {
  difficultyEnabled = difficultyEnabledCheckbox.checked;
  difficultySliderRow.hidden = !difficultyEnabled;
  setDifficultyMode(difficultyEnabled);
}

// Interpolates #rrggbb hex colors in plain RGB space - good enough for this one UI accent,
// not meant as a general color-math utility.
function mixHexColor(fromHex, toHex, t) {
  const from = Number.parseInt(fromHex.replace('#', ''), 16);
  const to = Number.parseInt(toHex.replace('#', ''), 16);
  const mixChannel = (shift) => {
    const a = (from >> shift) & 0xff;
    const b = (to >> shift) & 0xff;
    return Math.round(a + (b - a) * t);
  };
  return `rgb(${mixChannel(16)}, ${mixChannel(8)}, ${mixChannel(0)})`;
}

// Paints the slider's own fill (left of the thumb) as one solid color that shifts from brass
// to the player's own chosen background color as the value rises, rather than a fixed
// gradient sitting under the thumb - see the --fill-color/--fill-percent custom properties in
// styles.css. Reading --felt-dark live (rather than a hardcoded hex) is what makes the "hard"
// end track whichever background the player has picked (Settings > Appearance), instead of a
// fixed color unrelated to the rest of their chosen theme. Square-rooting the 0-1 position
// biases the ramp so that color shows up well before the slider actually reaches its hard
// end, rather than only reading as different right at the last stretch.
function updateDifficultySliderFill() {
  const percent = Number(difficultySlider.value);
  const rootStyle = getComputedStyle(document.documentElement);
  const brassHex = rootStyle.getPropertyValue('--brass').trim();
  const hardHex = rootStyle.getPropertyValue('--felt-dark').trim();
  const t = Math.sqrt(percent / 100);
  difficultySlider.style.setProperty('--fill-color', mixHexColor(brassHex, hardHex, t));
  difficultySlider.style.setProperty('--fill-percent', `${percent}%`);
}

function onDifficultySliderChange() {
  difficultySliderValue = Number(difficultySlider.value);
  updateDifficultySliderFill();
}

const DIFFICULTY_SLIDER_STEP = 5;

// Mobile-friendly fine adjustment alongside the drag handle - nudges by exactly one
// discrete step, same as dragging the slider by its own notch.
function nudgeDifficultySlider(direction) {
  const next = Math.min(100, Math.max(0, difficultySliderValue + direction * DIFFICULTY_SLIDER_STEP));
  difficultySlider.value = String(next);
  difficultySliderValue = next;
  updateDifficultySliderFill();
}

// ---- Sound volume: the slider's own fill reuses the difficulty slider's track styling, but
// at a fixed brass fill (--fill-color stays at its CSS default) rather than one that shifts
// color with position, so only --fill-percent needs setting here. ----

function updateSoundVolumeSliderFill() {
  soundVolumeSlider.style.setProperty('--fill-percent', `${soundVolumeSlider.value}%`);
}

function updateSoundMuteIcon() {
  const muted = Number(soundVolumeSlider.value) === 0;
  soundMuteButton.setAttribute('aria-pressed', String(muted));
  soundMuteButton.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  soundMuteButton.classList.toggle('muted', muted);
  soundWaveIcon.hidden = muted;
  soundMuteSlashIcon.hidden = !muted;
}

let lastVolumePreviewAt = 0;

// An audible sample of the level just set - the card-fan/redeal clip, reused rather than
// adding a dedicated asset. Throttled so a fast drag across the whole range doesn't pile up
// overlapping plays; silent on its own at volume 0, since playSound already skips calling
// .play() at all there (see sound.js).
function previewSoundVolume() {
  const now = performance.now();
  if (now - lastVolumePreviewAt < 150) return;
  lastVolumePreviewAt = now;
  playSound('redeal');
}

function applySoundVolume() {
  appearance = { ...appearance, soundVolume: Number(soundVolumeSlider.value) };
  setVolume(appearance.soundVolume / 100);
  updateSoundVolumeSliderFill();
  updateSoundMuteIcon();
  previewSoundVolume();
}

function onSoundVolumeSliderChange() {
  applySoundVolume();
}

const SOUND_VOLUME_STEP = 5;

function nudgeSoundVolume(direction) {
  soundVolumeSlider.value = String(Math.min(100, Math.max(0, Number(soundVolumeSlider.value) + direction * SOUND_VOLUME_STEP)));
  applySoundVolume();
}

// Remembers the level to restore on un-mute, since the slider itself gets driven to 0 while
// muted and can't also hold "what it was before" - a fresh session with nothing muted yet
// falls back to full rather than to 0.
let soundVolumeBeforeMute = 100;

function onSoundMuteToggle() {
  if (Number(soundVolumeSlider.value) > 0) {
    soundVolumeBeforeMute = Number(soundVolumeSlider.value);
    soundVolumeSlider.value = '0';
  } else {
    soundVolumeSlider.value = String(soundVolumeBeforeMute);
  }
  applySoundVolume();
}

async function openGameChoices(stuck = false) {
  if (!gameState || startingGame || solving || !confirmDialogEl.hidden || !settingsPanelEl.hidden) return;
  pauseSolutionReplay();
  flushPendingRunCompletion();
  cancelHintSequence();
  onBoardPointerCancel();
  const message = stuck ? 'No productive moves or deals remain. Choose what to do next.' :
    solutionReplayState !== 'idle' ? 'Leave the solution replay?' :
    '';
  const answer = await showConfirm(message, { gameChoices:true, cancelLabel: stuck ? 'Keep Trying' : undefined });
  if (answer === 'confirm') return startNewGame();
  if (answer === 'restart') return restartGame();
  if (answer === 'third') return requestSolution();
  if (stuck && answer === 'cancel') suppressStuckPrompt = true;
}

async function startNewGame() {
  if (startingGame || solving || !confirmDialogEl.hidden) return;
  onBoardPointerCancel();
  cancelHintSequence();
  startingGame = true;
  try {
    pauseSolutionReplay();
    flushPendingRunCompletion();
    const playing = solutionReplayState === 'idle';
    const rules = currentRuleSelections();
    if (difficultyEnabled) await initializeDifficultyPools();
    if (playing && difficultyGame && gameState && (history.length || isWon(gameState))) {
      recordDifficultyOutcome(isWon(gameState));
    }
    cancelSolutionReplay();
    cancelBackgroundSolve(); // the game it was searching for is about to be replaced
    const picked = difficultyEnabled ? pickDealForDifficulty(rules.suitCount, adjustedSliderValue(difficultySliderValue)) : null;
    const seed = picked?.certificate?.initialState.seed ?? picked?.seed ?? randomSeed();
    gameState = createGame(seed, rules);
    knownSolution = solutionFor(gameState, picked?.certificate);
    difficultyGame = Boolean(picked);
    // A difficulty-pool pick already came with its own certificate above; only a genuinely
    // unsolved deal (random, or difficulty mode on but the pool came up empty) is worth
    // searching for quietly - see startBackgroundSolve.
    if (!knownSolution) startBackgroundSolve(gameState);
    resetAttempt();
  } finally { startingGame = false; }
}

function resetAttempt() {
  history = [];
  lastAutoMove = null;
  suppressStuckPrompt = false;
  stopTimerTick();
  elapsedSeconds = 0;
  resetCardSizingHighWaterMark();
  animateInitialDeal();
}

function restartGame() {
  if (!gameState || solving || startingGame || !confirmDialogEl.hidden) return;
  cancelSolutionReplay();
  gameState = createGame(gameState.seed, gameState.rules);
  resetAttempt();
}

async function maybeOfferNewDeal() {
  if (suppressStuckPrompt || stuckPromptOpen || solving || startingGame || !settingsPanelEl.hidden || !confirmDialogEl.hidden) return;
  stuckPromptOpen = true;
  try { await openGameChoices(true); } finally { stuckPromptOpen = false; }
}

// Runs the solver worker for one seed/rules pair, independent of any UI - shared by the
// explicit "Show Solution" request below and the quiet background solve a new random deal
// kicks off (see startBackgroundSolve). Resolves the returned promise to a raw certificate
// (possibly null, if no pass found one in time), 'error', or 'cancelled' - never does the
// solutionFor(root, ...) verification/wrapping itself, since a background caller needs to
// check knownSolution/gameState.seed again right before doing that (both can have moved on
// by the time this settles), while the explicit caller doesn't.
function runSolverWorker(seed, rules) {
  let worker, timeout, settled = false, resolvePromise;
  const progressListeners = new Set();
  const promise = new Promise(resolve => { resolvePromise = resolve; });
  function finish(result) {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    worker?.terminate();
    resolvePromise(result);
  }
  try {
    const worker_ = worker = new Worker(new URL('./solvabilityWorker.js', import.meta.url), { type: 'module' });
    worker_.onmessage = ({ data }) => {
      if (data.type === 'progress') progressListeners.forEach(listener => listener(data.count));
      else if (data.type === 'solution') finish(data.certificate);
      else finish('error');
    };
    worker_.onerror = worker_.onmessageerror = () => finish('error');
    timeout = setTimeout(() => finish(null), 18000);
    worker_.postMessage({ type: 'solve', seed, rules });
  } catch { finish('error'); }
  return { promise, cancel: () => finish('cancelled'), onProgress: (listener) => progressListeners.add(listener) };
}

// Quietly starts the same search a random deal's "Show Solution" would otherwise only start
// once asked - a difficulty-pool pick already comes with its own certificate (see
// startNewGame), so this only ever runs for a genuinely unsolved random deal. No dialog, no
// `solving` flag: the player keeps playing normally while it churns, and an explicit ask
// later either finds knownSolution already filled in or adopts this same in-flight job (see
// findSolutionForGame) instead of starting a redundant second search. Mirrors
// suspendReplenishment's own "don't keep a mobile device awake for speculative work" concern
// - this is one bounded (max 18s) search per deal, not a repeating loop like the difficulty
// pool's own refill, but still skipped outright while the tab is hidden, same as that is.
function startBackgroundSolve(root) {
  if (document.hidden) return;
  suspendReplenishment(true);
  const job = runSolverWorker(root.seed, root.rules);
  backgroundSolve = { seed: root.seed, ...job };
  job.promise.then(result => {
    if (backgroundSolve?.seed === root.seed) backgroundSolve = null;
    suspendReplenishment(false);
    if (result && result !== 'error' && result !== 'cancelled' && !solving &&
        gameState?.seed === root.seed && !knownSolution) {
      // Re-derive from the CURRENT gameState.rules, not root's own (possibly stale by now -
      // e.g. onAllowEmptyDealChange can flip a rule mid-search without changing the seed) -
      // solutionFor's own verification then catches a certificate that's no longer legal
      // under whatever rule changed, same safety net onAllowEmptyDealChange relies on itself.
      knownSolution = solutionFor(createGame(gameState.seed, gameState.rules), result);
      persistGameSession();
    }
  });
}

function cancelBackgroundSolve() {
  backgroundSolve?.cancel();
  backgroundSolve = null;
}

// The replay is a separate, read-only walkthrough of the solver's path.
// A missing proof starts a bounded, cancelable search from the original deal,
// never from the player's potentially blocked position.
function findSolutionForGame(root) {
  solving = true;
  const dialog = showConfirm('Looking for a solution from the opening deal…', { searching:true });
  // Adopt startBackgroundSolve's own in-flight job for this exact deal, if there is one,
  // rather than paying for a second redundant search - it's already suspended replenishment
  // and started its own worker, so only a fresh one needs either of those.
  const adopted = backgroundSolve?.seed === root.seed ? backgroundSolve : null;
  if (adopted) backgroundSolve = null; else suspendReplenishment(true);
  const job = adopted ?? runSolverWorker(root.seed, root.rules);
  job.onProgress(count => { confirmMessageEl.textContent = 'Looking for a solution… ' + count + ' of 9 searches checked.'; });
  let settled = false;
  dialog.then(() => { if (!settled) job.cancel(); });
  return job.promise.then(result => {
    settled = true;
    solving = false;
    if (!confirmDialogEl.hidden) confirmCancelButton.click();
    suspendReplenishment(false);
    return result === 'cancelled' || result === 'error' ? result : solutionFor(root, result);
  });
}

async function requestSolution() {
  if (!gameState || startingGame || !confirmDialogEl.hidden || solutionReplayState !== 'idle') return;
  flushPendingRunCompletion();
  cancelHintSequence();
  const root = createGame(gameState.seed, gameState.rules);
  if (!knownSolution) {
    const result = await findSolutionForGame(root);
    if (result === 'cancelled') return renderStatus();
    if (result === 'error') return announce('The solver could not start. Your game is unchanged.');
    if (!result) return announce('No solution found within the search limit. You can keep playing.');
    knownSolution = result;
  }
  playKnownSolution();
}

function announce(text) {
  statusEl.className = 'status notice';
  statusEl.textContent = text;
}

// 'idle' (no replay active - the normal game, transport hidden), 'paused' (a replay is set
// up and the board reflects solutionMoveIndex, but nothing is advancing), 'playing'
// (auto-advancing indefinitely - the Play button, now showing Pause), 'stepping' (Next's own
// bounded auto-advance through one whole group - mechanically identical to 'playing' for
// advanceSolutionReplay's purposes, see its guard below, but deliberately a DIFFERENT value
// so the Play button's own icon/label stay showing "Play" rather than flipping to Pause for
// an advance the player didn't actually start via Play).
let solutionReplayState = 'idle';
let solutionMoveIndex = 0; // next move in knownSolution.winningPath to commit
let knownSolutionSections = null; // [{startIndex, endIndex, caption, ...}, ...], set fresh each time a replay starts
let solutionReplayTimeoutHandle = null;
const SOLUTION_REPLAY_STEP_MS = 450; // normal pace between moves within the same group
const SOLUTION_SECTION_PAUSE_MS = 1400; // longer beat right before a new group starts, so a change in strategy actually registers
const solutionSectionEngineAdapter = { apply: applyMove };

function isSolutionSectionStart(moveIndex) {
  if (moveIndex === 0) return false;
  return sectionIndexForMove(knownSolutionSections, moveIndex) !== sectionIndexForMove(knownSolutionSections, moveIndex - 1);
}

// Restarts the deal and sets up the replay PAUSED, sitting at move 0 - the player presses
// the transport's own Play button to actually start anything (see resumeSolutionReplay).
function playKnownSolution(index = 0) {
  if (!knownSolution || solutionReplayState !== 'idle') return;
  flushPendingRunCompletion();
  const initialState = createGame(gameState.seed, gameState.rules);
  knownSolutionSections = groupSolution(solutionSectionEngineAdapter, {
    initialState, moves: knownSolution.winningPath, strategyTrace: knownSolution.strategyTrace
  });
  solutionMoveIndex = index;
  solutionReplayState = 'paused';
  lastColumns = [];
  gameState = knownSolution.winningPath.slice(0,index).reduce(applyMove, initialState);
  history = [];
  lastAutoMove = null;
  difficultyGame = false;
  stopTimerTick();
  elapsedSeconds = 0;
  showSolutionTransport();
  render();
  solutionForwardButton.focus({preventScroll:true});
}

// The one place a move actually gets committed during a replay - shared by ordinary
// play/resume and by "forward" (which is the same loop, just told to stop after a given
// index instead of running indefinitely). Not used by "back", which jumps instead of
// animating - see stepSolutionBackward.
function advanceSolutionReplay(stopAtIndex) {
  solutionReplayTimeoutHandle = null;
  // 'playing' (Play) or 'stepping' (Next) both keep this going - anything else (paused,
  // cancelled, finished) means whatever scheduled this call is no longer current.
  if (solutionReplayState !== 'playing' && solutionReplayState !== 'stepping') return;
  const index = solutionMoveIndex;
  try {
    const move = knownSolution.winningPath[index];
    const previous = gameState;
    gameState = applyMove(gameState, move);
    solutionMoveIndex++;
    const moving = move.type === 'move' ? previous.columns[move.from].slice(move.cardIndex).map(c=>c.id) : [];
    animateCardTravel(moving, render, { speedBased: true });
  } catch {
    // Defensive only - e.g. the empty-column-deal rule getting flipped mid-replay (everything
    // stays clickable during playback by design - see onBoardPointerDown) could in theory
    // invalidate a later step. Stop cleanly rather than throw out of a timer callback.
    solutionReplayState = 'paused';
    updateSolutionTransportUI();
    announce('Replay stopped. Restart or start a new game.');
    return;
  }

  if (solutionMoveIndex >= knownSolution.winningPath.length) {
    finishSolutionReplay();
    return;
  }
  if (stopAtIndex !== undefined && index >= stopAtIndex) {
    // Finished exactly the one section "forward" asked for - pause here rather than rolling
    // on into the next one.
    solutionReplayState = 'paused';
    updateSolutionTransportUI();
    return;
  }
  const delay = isSolutionSectionStart(solutionMoveIndex) ? SOLUTION_SECTION_PAUSE_MS : SOLUTION_REPLAY_STEP_MS;
  solutionReplayTimeoutHandle = setTimeout(() => advanceSolutionReplay(stopAtIndex), delay);
}

// The transport's center button, when currently showing "play."
function resumeSolutionReplay() {
  if (solutionReplayState !== 'paused' || solutionMoveIndex >= knownSolution.winningPath.length) return;
  solutionReplayState = 'playing';
  updateSolutionTransportUI();
  const delay = isSolutionSectionStart(solutionMoveIndex) ? SOLUTION_SECTION_PAUSE_MS : SOLUTION_REPLAY_STEP_MS;
  solutionReplayTimeoutHandle = setTimeout(() => advanceSolutionReplay(undefined), delay);
}

// The transport's center button, when currently showing "pause" - stops wherever playback
// currently is, same as any ordinary pause.
function pauseSolutionReplay() {
  if (solutionReplayState !== 'playing' && solutionReplayState !== 'stepping') return;
  solutionReplayState = 'paused';
  if (solutionReplayTimeoutHandle !== null) {
    clearTimeout(solutionReplayTimeoutHandle);
    solutionReplayTimeoutHandle = null;
  }
  updateSolutionTransportUI();
}

function toggleSolutionPlayPause() {
  if (solutionReplayState === 'playing' || solutionReplayState === 'stepping') pauseSolutionReplay();
  else resumeSolutionReplay();
}

// The section solutionMoveIndex currently sits in (or -1 once the whole path is done) -
// shared by stepSolutionForward and its own preview hint.
function currentSolutionSectionIndex() {
  if (!knownSolution || solutionMoveIndex >= knownSolution.winningPath.length) return -1;
  return sectionIndexForMove(knownSolutionSections, solutionMoveIndex);
}

// Which section "Back" would actually jump to from here - if we're sitting exactly at the
// start of our own current section (nothing of it played yet), that means the PREVIOUS
// section, not a no-op reset of this same one. Shared by stepSolutionBackward and its hint.
function targetSolutionSectionIndexForBack() {
  if (!knownSolution || !knownSolutionSections.length) return -1;
  const clampedIndex = Math.min(solutionMoveIndex, knownSolution.winningPath.length - 1);
  const sectionIndex = sectionIndexForMove(knownSolutionSections, clampedIndex);
  const atOwnSectionStart = solutionMoveIndex === knownSolutionSections[sectionIndex].startIndex;
  return atOwnSectionStart ? sectionIndex - 1 : sectionIndex;
}

// Only meaningful while paused: plays through the rest of whichever section solutionMoveIndex
// currently sits in (its first move fires immediately, not on the usual delay, so the button
// press itself reads as the thing that moved it), then pauses again right at that section's
// end - "all of the suited stacks happen with one forward."
function stepSolutionForward() {
  if (solutionReplayState !== 'paused' || !knownSolution) return;
  const sectionIndex = currentSolutionSectionIndex();
  if (sectionIndex < 0) return;
  solutionReplayState = 'stepping'; // not 'playing' - see the comment up top; keeps Play showing "Play"
  updateSolutionTransportUI();
  advanceSolutionReplay(knownSolutionSections[sectionIndex].endIndex);
}

// Only meaningful while paused: jumps straight (no animation) to the start of the section
// targetSolutionSectionIndexForBack identifies.
function stepSolutionBackward() {
  if (solutionReplayState !== 'paused' || !knownSolution) return;
  const targetSectionIndex = targetSolutionSectionIndexForBack();
  if (targetSectionIndex < 0) return; // already at the very first section - nothing before it
  jumpSolutionReplayTo(knownSolutionSections[targetSectionIndex].startIndex);
}

// Rebuilds the board at exactly `targetMoveIndex` by replaying from the deal's own real
// initial state (always reconstructable from gameState.seed/rules, since the deal itself
// never changes during a replay) - no per-move animation, just one render() at the end.
function jumpSolutionReplayTo(targetMoveIndex) {
  let state = createGame(gameState.seed, gameState.rules);
  for (let i = 0; i < targetMoveIndex; i++) state = applyMove(state, knownSolution.winningPath[i]);
  gameState = state;
  solutionMoveIndex = targetMoveIndex;
  render();
  updateSolutionTransportUI();
}

function finishSolutionReplay() {
  solutionReplayState = 'paused';
  solutionReplayTimeoutHandle = null;
  updateSolutionTransportUI();
}

// Safe to call unconditionally any time something else is about to make the running replay's
// assumptions stale (a new deal, a restart, an undo) - a no-op if nothing's actually playing
// or paused.
function cancelSolutionReplay() {
  if (solutionReplayState === 'idle') return;
  if (solutionReplayTimeoutHandle !== null) {
    clearTimeout(solutionReplayTimeoutHandle);
    solutionReplayTimeoutHandle = null;
  }
  solutionReplayState = 'idle';
  lastColumns = [];
  hideSolutionTransport();
}

// Swaps Undo/Hint out for the transport the moment a replay starts (see playKnownSolution) -
// neither does anything useful while one's up.
function showSolutionTransport() {
  allowEmptyDealCheckbox.disabled = true;
  undoButton.hidden = true;
  hintButton.hidden = true;
  solutionTransportEl.hidden = false;
  updateSolutionTransportUI();
}

// And swaps them back whenever the replay goes idle, whichever way that happened
// (finished, cancelled, or errored).
function hideSolutionTransport() {
  allowEmptyDealCheckbox.disabled = false;
  undoButton.hidden = false;
  hintButton.hidden = false;
  solutionTransportEl.hidden = true;
}

function describeSolutionSection(sectionIndex) {
  if (sectionIndex < 0 || sectionIndex >= knownSolutionSections.length) return '';
  return knownSolutionSections[sectionIndex].caption;
}

function setSolutionHint(el, text) {
  el.textContent = text;
  el.hidden = !text;
}

// Syncs the play/pause icon+label, the back/forward enabled state, and all three preview
// bubbles to the current replay state - called after every transition (resume, pause, a step
// landing, playKnownSolution's initial paused setup).
function updateSolutionTransportUI() {
  const playing = solutionReplayState === 'playing' || solutionReplayState === 'stepping';
  // toggleAttribute, not the bare .hidden property - these two are <svg> elements, and
  // unlike plain HTML elements, SVGElement doesn't reliably support the .hidden IDL
  // property reflecting onto the actual attribute. toggleAttribute lives on the base
  // Element interface, so it works identically here.
  solutionPlayIcon.toggleAttribute('hidden', playing);
  solutionPauseIcon.toggleAttribute('hidden', !playing);
  const label = playing ? 'Pause' : 'Play';
  solutionPlayPauseButton.querySelector('.label').textContent = label;
  solutionPlayPauseButton.title = label;
  const atStart = solutionMoveIndex === 0;
  const atEnd = !knownSolution || solutionMoveIndex >= knownSolution.winningPath.length;
  solutionPlayPauseButton.disabled = atEnd;
  solutionBackButton.disabled = solutionReplayState !== 'paused' || atStart;
  solutionForwardButton.disabled = solutionReplayState !== 'paused' || atEnd;

  // Only Next carries a hint - what's about to play, only meaningful while paused (nothing
  // to "step to" mid-play). Play has none of its own since it would say the same thing Next
  // already does. Back doesn't get one either: Back doesn't DO its target group's strategy,
  // it just moves you to before it happened, so naming that group there read as a claim
  // about what pressing Back accomplishes rather than what's coming up next.
  const paused = solutionReplayState === 'paused';
  setSolutionHint(solutionForwardHintEl, paused && !atEnd ? describeSolutionSection(currentSolutionSectionIndex()) : '');
  if (atEnd) announce('Solution complete. Restart or start a new game.');
  else announce('Solution · ' + solutionMoveIndex + ' of ' + knownSolution.winningPath.length + ' moves');
}

const UNDO_TRAVEL_MS = 140; // a little snappier than a committed move's 200ms travel - reversing should read as quick
const UNDO_STOCK_RETURN_MS = 160; // likewise faster than a deal's 220ms arrival

// True only during the brief sequenced window (see commitMove) between a run-completing
// move's card landing in the tableau and that completed run actually sweeping up to its
// slot - the board is showing a transient, not-yet-committed state then, so input is
// swallowed entirely rather than let the player act on it (mirrors solutionReplayState's own
// guard in onBoardPointerDown, just with nothing to arm/cancel - this window is too short to
// need that).
let runCompletionAnimating = false;
const MOVE_TRAVEL_MS = 200; // matches flipCardFromRect's own default duration
const RUN_LAND_HOLD_MS = 220; // a beat to actually register the completed run sitting there before it sweeps away
// { timeoutHandle, commit() } while a run-completion is pending, else null - see
// flushPendingRunCompletion.
let pendingRunCompletion = null;

// id -> column index, for every face-up-or-not card currently in the tableau. Comparing this
// map between two states (rather than trusting a stored move object, which history doesn't
// keep) is enough to tell what an undo should visibly fly: a card whose column index changed
// moved within the tableau; a card that's in `current` but missing entirely from `previous`'s
// tableau came from the stock (a deal being reversed). A card missing from `current` instead
// (reappearing, e.g. a completed run being un-completed) has nothing on screen to fly from, so
// it's left to the normal re-render.
function cardColumnLocations(state) {
  const locations = new Map();
  state.columns.forEach((column, columnIndex) => {
    column.forEach((card) => locations.set(card.id, columnIndex));
  });
  return locations;
}

function diffForUndo(current, previous) {
  const currentLocations = cardColumnLocations(current);
  const previousLocations = cardColumnLocations(previous);
  const tableauIds = [];
  const stockReturnIds = [];
  for (const [id, fromColumn] of currentLocations) {
    const toColumn = previousLocations.get(id);
    if (toColumn === undefined) stockReturnIds.push(id);
    else if (toColumn !== fromColumn) tableauIds.push(id);
  }
  return { tableauIds, stockReturnIds };
}

// Mirrors animateStockDeparture, but in reverse and from an arbitrary tableau position: flies
// an already-detached clone of a just-undealt card from where it sat in the tableau back
// toward the stock, shrinking and fading out rather than landing - the stock pile only shows
// as a layer count, so there's no real per-card destination to land ON.
function animateStockReturnCard(clonedEl, fromRect) {
  const toRect = stockEl.getBoundingClientRect();
  Object.assign(clonedEl.style, {
    position: 'fixed',
    left: `${fromRect.left}px`,
    top: `${fromRect.top}px`,
    width: `${fromRect.width}px`,
    height: `${fromRect.height}px`,
    margin: '0',
    transform: 'none',
    transition: 'none',
    zIndex: '45',
    pointerEvents: 'none',
  });
  document.body.appendChild(clonedEl);
  const dx = toRect.left - fromRect.left;
  const dy = toRect.top - fromRect.top;
  requestAnimationFrame(() => {
    clonedEl.style.transition = `transform ${UNDO_STOCK_RETURN_MS}ms ease-in, opacity ${UNDO_STOCK_RETURN_MS}ms ease-in`;
    clonedEl.style.transform = `translate(${dx}px, ${dy}px) scale(0.6)`;
    clonedEl.style.opacity = '0';
  });
  setTimeout(() => clonedEl.remove(), UNDO_STOCK_RETURN_MS + 40);
}

function undo() {
  if (solutionReplayState !== 'idle' || solving || startingGame || !gameState) return;
  flushPendingRunCompletion(); // a pending completion hasn't pushed to history yet - flush first so the length check below (and "current"/"previous" themselves) reflect the real committed state
  if (history.length === 0) return;
  const current = gameState;
  const previous = history[history.length - 1];

  if (prefersReducedMotion()) {
    history.pop();
    gameState = previous;
    render();
    return;
  }

  const { tableauIds, stockReturnIds } = diffForUndo(current, previous);
  const tableauOldRects = new Map();
  for (const id of tableauIds) {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (el) tableauOldRects.set(id, el.getBoundingClientRect());
  }
  // Clone (and capture the rect of) each returning-to-stock card now, while it still exists
  // in the tableau DOM - after render() below it won't be there to find anymore.
  const stockReturns = [];
  for (const id of stockReturnIds) {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (el) stockReturns.push({ clone: el.cloneNode(true), rect: el.getBoundingClientRect() });
  }

  history.pop();
  gameState = previous;
  render();

  for (const [id, oldRect] of tableauOldRects) {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (el) flipCardFromRect(el, oldRect, { durationMs: UNDO_TRAVEL_MS });
  }
  stockReturns.forEach(({ clone, rect }) => animateStockReturnCard(clone, rect));
}

// Applies a move (or stock deal) as one undoable transaction, then re-renders. For a
// tap-committed move, animates the run's travel from its old screen position to its new
// one (a "FLIP": capture First position, Last position after the DOM updates, Invert into
// a transform, then Play the transition back to identity). Drag-committed moves skip this -
// the drag itself already showed the card traveling under the pointer, so replaying a FLIP
// from the card's original pre-drag position would just repeat that motion a second time.
function commitMove(move, { animate = true } = {}) {
  // Defensive: a prior call's run-completion (see below) should always have resolved via its
  // own timer well before any legitimate next move could land, but flushing any leftover here
  // guarantees this move is built on the real committed state rather than a stale one, no
  // matter what called commitMove or how.
  flushPendingRunCompletion();
  const completedRunsBefore = gameState.completedRuns.length;

  if (move.type === 'deal') {
    // A deal has no "old board position" to FLIP from - the cards are coming from the
    // stock, off the tableau entirely - so it gets its own path rather than reusing
    // animateCardTravel: apply the state change immediately (it's already correct and
    // interactive), then fly each newly-dealt card in from the stock afterward.
    animateStockDeparture();
    playDealSound();
    const dealtCardIds = gameState.stock.slice(0, gameState.columns.length).map((c) => c.id);
    const stockRect = stockEl.getBoundingClientRect();
    history.push(gameState);
    gameState = dealStock(gameState);
    render();
    animateDealArrival(dealtCardIds, stockRect);
    // A run completing is its own moment, regardless of what move triggered it (a card
    // placement or a stock deal both can) - its own sound, right as it lands up top.
    if (gameState.completedRuns.length > completedRunsBefore) playRandomSound('run');
    return;
  }

  playSound('cardFlip');
  const movingCardIds = animate ? gameState.columns[move.from].slice(move.cardIndex).map((c) => c.id) : [];
  const preMoveState = gameState;
  const finalState = applyMove(preMoveState, move);
  const justCompleted = finalState.completedRuns.length > completedRunsBefore;

  if (!justCompleted || prefersReducedMotion()) {
    animateCardTravel(movingCardIds, () => {
      history.push(preMoveState);
      gameState = finalState;
      render();
      if (justCompleted) playRandomSound('run');
    });
    return;
  }

  // A run completes: let the moved card actually travel to and land in the stack first - the
  // same FLIP any ordinary move gets - so the completed run is genuinely visible sitting in
  // the tableau for a beat, THEN sweep it up to its slot. Previously both animations fired in
  // the same tick, which made the moved card look like it skipped straight from the source
  // column to the completed-run tray without ever landing (its clone for the sweep was
  // captured from its pre-move position, since render() had already torn down the "landed"
  // DOM before the sweep even started).
  const prospectiveDestination = preMoveState.columns[move.to].concat(preMoveState.columns[move.from].slice(move.cardIndex));
  const landedColumns = preMoveState.columns.slice();
  landedColumns[move.from] = finalState.columns[move.from]; // already reveals whatever this move exposes on the source side
  landedColumns[move.to] = prospectiveDestination; // the completed run, still sitting in the tableau for now
  const landedState = { ...preMoveState, columns: landedColumns };

  runCompletionAnimating = true;
  animateCardTravel(movingCardIds, () => {
    gameState = landedState; // transient visual only - not pushed to history, not committed yet
    render();
  });

  // commitCompletion is what actually makes finalState real (history + gameState + render) -
  // normally only reached once, after the hold, with the sweep flourish playing. But the
  // board being transient for this long a window (420ms) means something else could still
  // reach in from outside onBoardPointerDown's guard - the toolbar's own Undo/New
  // Game/Restart buttons aren't blocked by runCompletionAnimating. flushPendingRunCompletion
  // (called at the top of each of those) commits early, skipping the flourish, so the
  // engine-level move is never left half-applied for whatever happens next to build on.
  function commitCompletion(withSweep) {
    pendingRunCompletion = null;
    runCompletionAnimating = false;
    history.push(preMoveState);
    gameState = finalState;
    if (!withSweep) { render(); return; }
    const completedRunEntries = captureCompletedRunEntries(prospectiveDestination);
    render();
    playRandomSound('run');
    animateCompletedRunToSlot(completedRunEntries, completedRunsBefore);
  }
  const timeoutHandle = setTimeout(() => commitCompletion(true), MOVE_TRAVEL_MS + RUN_LAND_HOLD_MS);
  pendingRunCompletion = { timeoutHandle, commit: () => commitCompletion(false) };
}

// Called at the top of anything that's about to read/replace gameState or history outside
// the normal flow (New Game, Restart, Undo) - see commitMove's commitCompletion above for
// why a half-finished run-completion can't just be left to resolve on its own schedule once
// one of those has already moved on. A no-op the overwhelming majority of the time (nothing
// pending).
function flushPendingRunCompletion() {
  if (!pendingRunCompletion) return;
  clearTimeout(pendingRunCompletion.timeoutHandle);
  pendingRunCompletion.commit();
}

// Clones (and captures the current on-screen rect of) each of a just-completed run's 13
// cards, while their elements still exist in the board - called after applyMove but before
// render(), the one window where that's true.
function captureCompletedRunEntries(prospectiveColumn) {
  const completedCards = prospectiveColumn.slice(prospectiveColumn.length - CARDS_PER_SUIT);
  return completedCards
    .map((card) => {
      const el = boardEl.querySelector(`.card[data-card-id="${card.id}"]`);
      return el ? { clone: el.cloneNode(true), rect: el.getBoundingClientRect() } : null;
    })
    .filter(Boolean);
}

const COMPLETED_RUN_TRAVEL_MS = 260;
const COMPLETED_RUN_STAGGER_MS = 18; // each card in the run leaves a beat after the last, reading as a little cascade rather than one teleporting block

// Flies each captured card of a just-completed run from wherever it sat in the tableau up to
// its new completed-run slot, shrinking and fading rather than landing - the slot already
// shows the real result (one ace) by the time this runs, so these are purely a flourish.
function animateCompletedRunToSlot(entries, slotIndex) {
  const slotEl = completedRowEl.children[slotIndex];
  if (!slotEl || entries.length === 0) return;
  const toRect = slotEl.getBoundingClientRect();
  entries.forEach(({ clone, rect }, i) => {
    Object.assign(clone.style, {
      position: 'fixed',
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: '0',
      transform: 'none',
      transition: 'none',
      zIndex: '46',
      pointerEvents: 'none',
    });
    document.body.appendChild(clone);
    const dx = toRect.left - rect.left;
    const dy = toRect.top - rect.top;
    const delay = i * COMPLETED_RUN_STAGGER_MS;
    setTimeout(() => {
      clone.style.transition = `transform ${COMPLETED_RUN_TRAVEL_MS}ms ease-in, opacity ${COMPLETED_RUN_TRAVEL_MS}ms ease-in`;
      clone.style.transform = `translate(${dx}px, ${dy}px) scale(0.3)`;
      clone.style.opacity = '0';
    }, delay);
    setTimeout(() => clone.remove(), delay + COMPLETED_RUN_TRAVEL_MS + 40);
  });
}

// Deal sends a card to every column at once - a few staggered plays reads better than one
// single sound for ten simultaneous cards landing. Plays through all five slide variants in
// a fixed sequence (not randomly) - each deal sounds the same little cascade, rather than
// risking the same clip landing twice in a row.
function playDealSound() {
  playSound('cardDrop', 0);
  setTimeout(() => playSound('cardDrop', 1), 140);
  setTimeout(() => playSound('cardDrop', 2), 280);
  setTimeout(() => playSound('cardDrop', 3), 420);
  setTimeout(() => playSound('cardDrop', 4), 560);
}

const DEAL_CARD_STAGGER_MS = 45; // gap between each successively-dealt card starting its flight in

// Shared FLIP technique (capture-invert-play) for every card-travel animation in the app:
// committed moves, hints, and dealt cards. `fromRect` is either the card's own previous
// board position (a committed move) or a synthetic one - the stock pile - for a card that
// never had a real previous position.
// A second move or a resize can interrupt the dealing animation. Cancel pending
// arrivals and settle all transforms, including when no transitionend fires.
const arrivals = new Set();
function settleArrivals() {
  for (const finish of arrivals) finish();
}

// Every tableau card reads 10% bigger than its grid slot via a stylesheet rule (.column
// .card { transform: scale(1.1) }, see styles.css) - an inline style.transform, set below to
// drive the translate, overrides that rule outright regardless of selector specificity, so
// the scale has to be re-stated in every inline transform this function sets or the card
// would visibly shrink to its true 1:1 size for the whole flight and pop back to 1.1x the
// instant the inline style is cleared at the end. Matches styles.css's own 1.1 literal -
// keep the two in sync if that ever changes.
const TABLEAU_CARD_SCALE = 'scale(1.1)';

// Distance-based "constant speed" travel timing, shared by Hints and solution replay - a move
// covering more board distance takes proportionally longer to read, instead of a fixed
// duration making far moves blur by. Committed player moves don't use this: they keep
// flipCardFromRect's own fixed default (MOVE_TRAVEL_MS), which stays deliberately snappy
// regardless of distance since the player already knows what they just did.
const CARD_TRAVEL_SPEED_PX_PER_MS = 1;
const CARD_TRAVEL_MIN_MS = 150;
const CARD_TRAVEL_MAX_MS = 350;
function cardTravelDurationMs(fromRect, toRect) {
  const dx = toRect.left - fromRect.left;
  const dy = toRect.top - fromRect.top;
  const distance = Math.hypot(dx, dy);
  return Math.min(CARD_TRAVEL_MAX_MS, Math.max(CARD_TRAVEL_MIN_MS, distance / CARD_TRAVEL_SPEED_PX_PER_MS));
}

function flipCardFromRect(el, fromRect, { durationMs = 200, delay = 0, speedBased = false } = {}) {
  let timer;
  const finish = () => {
    if (!arrivals.delete(finish)) return;
    clearTimeout(timer);
    el.removeEventListener('transitionend', finish);
    el.style.visibility = '';
    el.style.transition = '';
    el.style.transform = '';
    el.style.zIndex = '';
  };
  arrivals.add(finish);
  const travel = () => {
    if (!el.isConnected) return finish();
    const toRect = el.getBoundingClientRect();
    const dx = fromRect.left - toRect.left;
    const dy = fromRect.top - toRect.top;
    if (dx === 0 && dy === 0) return finish();
    const duration = speedBased ? cardTravelDurationMs(fromRect, toRect) : durationMs;
    el.style.visibility = '';
    el.style.zIndex = '30';
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px) ${TABLEAU_CARD_SCALE}`;
    el.getBoundingClientRect();
    requestAnimationFrame(() => {
      if (!arrivals.has(finish)) return;
      el.addEventListener('transitionend', finish, { once: true });
      el.style.transition = `transform ${duration}ms ease-out`;
      el.style.transform = `translate(0px, 0px) ${TABLEAU_CARD_SCALE}`;
      timer = setTimeout(finish, duration + 80);
    });
  };
  if (delay > 0) {
    el.style.visibility = 'hidden';
    timer = setTimeout(travel, delay);
  } else travel();
}

// Flies each just-dealt card in from the stock's position to wherever it actually landed,
// staggered one after another rather than all ten just appearing at once. The real state is
// already applied and interactive by the time this runs - this is purely a visual replay.
function animateDealArrival(dealtCardIds, originRect) {
  if (prefersReducedMotion()) return;
  dealtCardIds.forEach((id, i) => {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (!el) return; // e.g. it completed a run and was removed again immediately - nothing to animate
    flipCardFromRect(el, originRect, { durationMs: 220, delay: i * DEAL_CARD_STAGGER_MS });
  });
}

// Reconstructs the order the engine dealt the initial tableau in - row by row, column 0
// through 9 - purely so the UI can replay that order visually; the engine has already
// decided the real, final layout, this just walks it back out.
function initialDealOrder(columns) {
  const maxLength = Math.max(...columns.map((column) => column.length));
  const order = [];
  for (let row = 0; row < maxLength; row++) {
    for (let col = 0; col < columns.length; col++) {
      if (columns[col][row]) order.push(columns[col][row]);
    }
  }
  return order;
}

// Replays the initial deal (New Game / Restart) the way a person actually deals it: one
// card at a time to every column in turn, each flying in from the stock - rather than the
// whole board just appearing at once. The state is already final and fully interactive the
// instant this returns; only the visual arrival is staggered after that.
function animateInitialDeal() {
  render();
  playSound('redeal');
  if (prefersReducedMotion()) return;
  const stockRect = stockEl.getBoundingClientRect();
  const dealtCardIds = initialDealOrder(gameState.columns).map((card) => card.id);
  animateDealArrival(dealtCardIds, stockRect);
}

// Runs `applyStateChange` (which re-renders the board) and, for every card id in
// `movingCardIds`, animates that card's element from where it was on screen before the
// change to where it ended up after - a few genuinely interpolated frames of travel rather
// than an instant jump. Skips the animation entirely under prefers-reduced-motion.
function animateCardTravel(movingCardIds, applyStateChange, { speedBased = false } = {}) {
  const reduceMotion = prefersReducedMotion();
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
    if (el) flipCardFromRect(el, oldRect, { speedBased });
  }
}

// ---- Rendering ----

function faceImage(rank, suit, alt) {
  const img = document.createElement('img');
  const personalizing = appearance.personalPhotosEnabled && rankIdFor(rank);
  // Court cards' source art is the one case heavy enough (multi-hundred-KB to multi-MB
  // autotraced illustrations) to need a smaller pre-rendered replacement on touch devices -
  // see faceDeckRegistry.js's cardArtPath preferMobile option. Four colors needs the real SVG
  // to recolor, and a personalized photo needs it to splice the portrait window into, so both
  // always win over the mobile swap, on every device.
  const preferMobile = isCoarsePointerDevice() && !appearance.fourColor && !personalizing;
  const path = cardArtPath(appearance.faceDeck, rank, suit, { preferMobile });
  img.className = 'cardArt';
  img.draggable = false;
  img.alt = alt;
  img.style.width = faceDeckArtWidthPercent(appearance.faceDeck) + '%';
  // getPersonalFaceUrl already applies Four colors' own recoloring internally when it
  // composites a photo in, so this replaces the applySuitInk call below rather than stacking
  // with it. A personalized rank's composite is warmed into a synchronous cache right when its
  // photo is saved (see warmPersonalFaceCache), so the common case sets img.src to its final
  // value immediately below, with no intermediate paint of the plain art - every move/undo
  // rebuilds this element from scratch, and that intermediate frame is what used to flash.
  const syncUrl = personalizing && getPersonalFaceUrlSync(appearance.faceDeck, rank, suit, appearance.fourColor);
  img.src = syncUrl || path;
  if (personalizing && !syncUrl) {
    // Not warmed yet (a photo saved before this rank/deck/four-color combination was ever
    // displayed, or the cache was just cleared) - fall back to the plain art above, then swap
    // in once the async composite resolves. Resolves to null when there's no stored photo for
    // this rank, which is what makes a missing photo show the original illustration.
    getPersonalFaceUrl(appearance.faceDeck, rank, suit, appearance.fourColor).then(url => {
      if (url && img.isConnected) img.src = url;
    });
  } else if (!personalizing && appearance.fourColor) {
    const deck = FACE_DECKS.find(d => d.id === appearance.faceDeck);
    applySuitInk(img, path, suit, deck?.theme === 'dark');
  }
  return img;
}

const RANDOM_BACK_ID = 'random'; // the Settings dropdown's sentinel value - see resolveBackId below

// A tiny, deterministic string hash (not cryptographic - just needs to spread seeds evenly
// across however many backs exist right now) - this is what makes "Random" give the SAME
// back every time this exact deal (gameState.seed) renders, rather than flickering to a
// different one on every re-render, while still landing on a different back for the next
// New Game's different seed. No extra state to persist: the seed already is this game's
// identity, so deriving from it survives Restart/reload for free.
function hashSeedToIndex(seed, modulus) {
  let hash = 0;
  const text = String(seed);
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash % modulus;
}

// Resolves the Settings panel's chosen back - either a specific id as-is, or (for "Random")
// one concrete back picked deterministically from whatever real designs
// assets/cardArt/backRegistry.js currently lists, for this exact game.
function resolveBackId(backSetting, seed) {
  if (backSetting !== RANDOM_BACK_ID) return backSetting;
  const pool = randomizableBacks();
  return pool[hashSeedToIndex(seed, pool.length)].id;
}

// The selected real back art - no longer a selectable option itself, but
// buildCardBackSvg()'s drawn placeholder stays as a defensive fallback for a corrupted or
// pre-removal saved back id that backArtPath/findBack can't resolve to anything real.
function cardBackHtml() {
  const path = backArtPath(resolveBackId(appearance.back, gameState.seed));
  
  // Deliberately NOT class="cardArt" - that class is how drag-start tells a face-up (and
  // therefore pickable) card apart from a face-down one.
  return `<img class="cardBackArt" src="${path}" alt="" draggable="false" />`;
}

// Builds one card element (face-up art or back art), tagged with the data click/drag
// handling needs. Overlap spacing itself is applied separately, as an inline marginTop, by
// applyDynamicOverlap - not by anything here.
function buildCardElement(card, column, cardIndex, start) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.column = String(column);
  el.dataset.cardIndex = String(cardIndex);
  el.dataset.cardId = String(card.id); // stable across renders - how the travel animation finds "the same card" before and after a move
  if (card.faceUp) el.appendChild(faceImage(card.rank,card.suit,card.rank + ' of ' + card.suit));
  else el.innerHTML = cardBackHtml();
  // A face-up card that ISN'T a legal pickup (the suited descending run above it breaks
  // here) is visibly dimmed - purely from what's already on screen, no hidden information.
  if (card.faceUp && !(cardIndex >= start)) {
    el.classList.add('notMovable');
  }
  if (keyboardSelection && keyboardSelection.column === column && keyboardSelection.cardIndex === cardIndex) {
    el.classList.add('keyboardSelected');
  }
  return el;
}

// ---- Elapsed-time timer for the current deal - tracked independently of gameState/history
// (so undo never rewinds it), persisted alongside the game session so it resumes from the
// same total next time rather than running on wall-clock time while the app was closed. ----
let elapsedSeconds = 0;
let timerIntervalHandle = null;

function formatElapsed(totalSeconds) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function renderTimerText() {
  timerTextEl.textContent = formatElapsed(elapsedSeconds);
}

function stopTimerTick() {
  if (!timerIntervalHandle) return;
  clearInterval(timerIntervalHandle);
  timerIntervalHandle = null;
}

// Ticks once a second while the tab is actually visible and there's an unfinished game to
// time - pausing (rather than trying to catch up afterward) whenever the tab is hidden or
// the deal's already won, so the total only ever reflects time actually spent looking at an
// unfinished game, not wall-clock time while the app was closed or backgrounded. Runs
// regardless of whether the timer is currently displayed - see onShowTimerChange.
function maybeStartTimerTick() {
  if (solutionReplayState !== 'idle' || timerIntervalHandle || !gameState || isWon(gameState) || document.visibilityState !== 'visible') return;
  timerIntervalHandle = setInterval(() => {
    elapsedSeconds += 1;
    renderTimerText();
    if (elapsedSeconds % 15 === 0) persistElapsedSeconds();
  }, 1000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') maybeStartTimerTick();
  else {
    pauseSolutionReplay();
    stopTimerTick();
    onBoardPointerCancel();
    cancelHintSequence();
    flushPendingRunCompletion();
    persistGameSession();
    persistElapsedSeconds(); // capture whatever's accrued right now, rather than waiting for the next periodic tick that won't come while hidden
    cancelBackgroundSolve(); // don't keep searching while nobody's even looking at the tab - same concern as suspendReplenishment's own hidden-tab check
  }
});
window.addEventListener('pagehide', () => {
  pauseSolutionReplay();
  flushPendingRunCompletion();
  persistGameSession();
  persistElapsedSeconds();
});

function render() {
  settleArrivals();
  onBoardPointerCancel();
  cancelHintSequence();
  updateFourColorVisibility();
  const dealCount = gameState.stock.length / 10;
  stockRowEl.disabled = solutionReplayState !== 'idle' || dealCount === 0;
  boardEl.inert = solutionReplayState !== 'idle';
  stockRowEl.setAttribute('aria-label', 'Deal from stock. ' + dealCount + ' deals left.');
  dealLabelEl.textContent = dealCount ? 'Deal' : '';
  const stockKey = [dealCount, appearance.back, gameState.seed].join(':');
  if (stockKey !== stockEl.dataset.key) {
    renderStock();
    stockEl.dataset.key = stockKey;
  }
  selectPalette(appearance.faceDeck, appearance.fourColor);
  const completedKey = [appearance.faceDeck, appearance.fourColor, ...gameState.completedRuns].join(':');
  if (completedKey !== completedRowEl.dataset.key) {
    renderCompletedRow();
    completedRowEl.dataset.key = completedKey;
  }
  const isStuck = solutionReplayState === 'idle' && !runCompletionAnimating && renderStatus();
  if (solutionReplayState !== 'idle') updateSolutionTransportUI();
  sanitizeKeyboardSelection(); // before renderBoard, which itself forces a rebuild of whatever column(s) the selection touches
  renderBoard();
  undoButton.disabled = history.length === 0;
  renderTimerText();
  if (isWon(gameState)) stopTimerTick(); else maybeStartTimerTick();
  persistGameSession();
  if (isStuck && !startingGame) maybeOfferNewDeal();
}

// Immutable column arrays make it possible to leave unchanged stacks alone.
// Only the source and destination normally need new card elements.
let lastColumns = [];
let lastStyle = '';
// keyboardSelection as of the last renderBoard() call, as a "column:cardIndex" key (or null)
// - compared against the CURRENT selection below so a pure selection change (nothing in
// gameState itself) still forces a rebuild, including an Up/Down move that stays within the
// same column (a bare column-index comparison alone would miss that - same column, different
// card). Tracked alongside lastColumns/lastStyle, not patched into the DOM separately from
// them, so there's one single cache to keep consistent rather than two that can drift apart.
let lastKeyboardSelectionKey = null;
function renderBoard() {
  // About to tear down every card element - any peek's elements would be stale/detached,
  // and restoring a doomed element's margin would be pointless anyway.
  discardPeekState();
  // personalPhotosEnabled/getPhotosVersion() ride along here (rather than a separate check)
  // so a photo edit, removal, or the toggle itself invalidates this memoization exactly like
  // any other appearance change already does - without it, renderBoard() would only ever pick
  // up a photo change on a full reload, since nothing else in `style` or gameState moves.
  const style = appearance.faceDeck + ':' + appearance.fourColor + ':' + resolveBackId(appearance.back, gameState.seed) +
    ':' + appearance.personalPhotosEnabled + ':' + getPhotosVersion();
  const columns = gameState.columns;
  if (!boardEl.children.length) {
    columns.forEach((_, index) => {
      const el = document.createElement('div');
      el.className = 'column';
      el.dataset.column = String(index);
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', 'Column ' + (index + 1));
      boardEl.appendChild(el);
    });
  }
  const keyboardSelectionKey = keyboardSelection ? `${keyboardSelection.column}:${keyboardSelection.cardIndex}` : null;
  const lastSelectionColumn = lastKeyboardSelectionKey == null ? null : Number(lastKeyboardSelectionKey.split(':')[0]);
  const selectionChanged = keyboardSelectionKey !== lastKeyboardSelectionKey;
  columns.forEach((column, index) => {
    const el = boardEl.children[index];
    // The model is immutable, but DOM animation and drag state are not. A
    // missing card or an unfinished visual effect invalidates this stack.
    const clean = el.children.length === column.length && !el.querySelector('[style*="visibility: hidden"]');
    const touchedBySelection = selectionChanged && (index === keyboardSelection?.column || index === lastSelectionColumn);
    if (column === lastColumns[index] && lastStyle === style && clean && !touchedBySelection) return;
    const start = runStart(column);
    delete el.dataset.layout;
    el.replaceChildren(...column.map((card, cardIndex) => buildCardElement(card, index, cardIndex, start)));
    el.classList.toggle('vacant', column.length === 0);
  });
  lastColumns = columns;
  lastStyle = style;
  lastKeyboardSelectionKey = keyboardSelectionKey;
  applyDynamicOverlap(Array.from(boardEl.children));
}

// Default ("natural"/uncompressed) overlap, as a fraction of card height, for a card whose
// predecessor is face-down vs. face-up. FACE_UP_DEFAULT doubles as the "maximize" ceiling -
// there's no reason to spread face-up cards out any further even if space allows it.
const FACE_DOWN_DEFAULT_FRACTION = 0.157;
const FACE_UP_DEFAULT_FRACTION = 0.343;
// Floor for the run's own top card - the one you actually need to read to know what you'd
// be picking up. Two-thirds of the default is still enough room for even the widest common
// label ("Q"), checked by eye. See the cascade below for when this actually gets reached.
const FACE_UP_TOP_MIN_FRACTION = FACE_UP_DEFAULT_FRACTION * (2 / 3);
const FACE_UP_INTERIOR_MIN_FRACTION = 0.08; // cards between the run's top and its exposed bottom card don't individually need to stay legible - their identity is implied by the run - so they can compress much further
const FACE_DOWN_MIN_FRACTION = 0.05; // identity doesn't matter face-down - just presence/count
const HARD_FLOOR_PX = 5; // absolute last resort, only to dodge literal offscreen overflow

// The index of the first card in a column's actual movable run - distinct from just "the
// first face-up card", since face-up cards higher up can be stranded above a broken
// sequence and aren't part of what you could actually pick up (see the "notMovable" dimming
// in buildCardElement, which uses this same check). Every suffix of the real run is itself
// a valid pickup, so the first index isPickupStart agrees with is the run's own top card.
//
// "topGapCount" covers every face-up gap from the first stranded card (if any) down through
// the one that exposes the run's own top card - every one of THOSE needs to stay individually
// legible, because nothing else implies their identity. Only gaps strictly inside the
// movable run itself (interiorFu) can compress hard, since once you can read the run's own
// top card and suit, every card below it is implied by straight descending order - a stranded
// card enjoys no such guarantee, and neither does any other stranded card above it.
function countStepTypes(column, runStartIndex) {
  const faceDownCount = column.findIndex((card) => card.faceUp);
  const fd = faceDownCount < 0 ? 0 : faceDownCount;
  const fu = Math.max(0, column.length - 1 - fd);
  const protectedCount = Math.max(0, runStartIndex - fd) + (runStartIndex < column.length - 1 ? 1 : 0);
  const topGapCount = Math.min(protectedCount, fu);
  const interiorFu = fu - topGapCount;
  return { fd, topGapCount, interiorFu };
}

// The priority cascade this column's spacing follows, in order:
// 1. At full default spacing for every kind of gap, does it already fit? Use that - a short
//    column with room to spare never shrinks anything, top-of-run gap included.
// 2. Keep every face-up gap at its default (maximize it) and let face-down absorb the
//    compression, down to (but not below) face-down's own minimum sliver - identity doesn't
//    matter on a hidden card, only that it's there, so it's the cheapest thing to compress.
// 3. Face-down is maxed out; shrink EVERY face-up gap together, uniformly - protected
//    (stranded + run-top) and interior cards getting the exact same size - down toward the
//    protected tier's own floor. Nothing is singled out yet: the whole run just gets
//    gradually tighter as one.
// 4. Shrinking uniformly any further would push every protected card below its own floor -
//    hold all of those there permanently from this point on, and let interior cards keep
//    absorbing compression alone, well below ordinary legibility (their identity is implied
//    by the run, unlike any protected card's).
// 5. Only if even that doesn't fit: breach the protected floor too, rather than let the
//    column run off the bottom of the screen - split evenly across every protected gap,
//    never below a tiny absolute floor. Everything else has already been squeezed to its
//    own minimum first, so this should practically never fire.
function computeColumnSteps(column, cardHeight, availableExtra, runStartIndex) {
  const { fd, topGapCount, interiorFu } = countStepTypes(column, runStartIndex);
  const faceDownDefault = cardHeight * FACE_DOWN_DEFAULT_FRACTION;
  const faceUpDefault = cardHeight * FACE_UP_DEFAULT_FRACTION;
  const faceUpInteriorMin = cardHeight * FACE_UP_INTERIOR_MIN_FRACTION;
  const faceUpTopMin = cardHeight * FACE_UP_TOP_MIN_FRACTION;
  const faceDownMin = cardHeight * FACE_DOWN_MIN_FRACTION;
  const totalFaceUp = topGapCount + interiorFu;

  if (fd * faceDownDefault + totalFaceUp * faceUpDefault <= availableExtra) {
    return { faceDownStep: faceDownDefault, faceUpTopStep: faceUpDefault, faceUpInteriorStep: faceUpDefault };
  }

  if (fd > 0) {
    const neededFaceDown = (availableExtra - totalFaceUp * faceUpDefault) / fd;
    if (neededFaceDown >= faceDownMin) {
      return { faceDownStep: neededFaceDown, faceUpTopStep: faceUpDefault, faceUpInteriorStep: faceUpDefault };
    }
  }
  const faceDownStep = fd > 0 ? faceDownMin : 0;
  const remainingForFaceUp = availableExtra - fd * faceDownStep;

  // A run with nothing to protect (no movable run at all, just a lone exposed card possibly
  // under some non-movable face-up cards) has no top-of-run floor to respect - just keep
  // everything uniform all the way down to the looser interior floor instead.
  const uniformFloor = topGapCount > 0 ? faceUpTopMin : faceUpInteriorMin;
  if (totalFaceUp > 0) {
    const neededUniform = remainingForFaceUp / totalFaceUp;
    if (neededUniform >= uniformFloor) {
      return { faceDownStep, faceUpTopStep: neededUniform, faceUpInteriorStep: neededUniform };
    }
  }

  if (topGapCount === 0) {
    const neededInterior = interiorFu > 0 ? remainingForFaceUp / interiorFu : faceUpDefault;
    return { faceDownStep, faceUpTopStep: faceUpDefault, faceUpInteriorStep: Math.max(HARD_FLOOR_PX, neededInterior) };
  }

  if (interiorFu > 0) {
    const neededInterior = (remainingForFaceUp - faceUpTopMin * topGapCount) / interiorFu;
    if (neededInterior >= faceUpInteriorMin) {
      return { faceDownStep, faceUpTopStep: faceUpTopMin, faceUpInteriorStep: neededInterior };
    }
  }
  const faceUpInteriorStep = interiorFu > 0 ? faceUpInteriorMin : faceUpDefault;

  // Split whatever's left for the protected gaps evenly across all of them, not just one -
  // see countStepTypes' doc for why every stranded card gets equal billing with the run's own
  // top card here. A truly pathological column (far more cards than could ever fit even at
  // every floor at once) can drive this below HARD_FLOOR_PX on its own - floored against
  // faceUpInteriorStep too, not just the hard floor, so a protected card never ends up WORSE
  // off than an interior one once things are already this far past any realistic limit.
  const neededTopTotal = remainingForFaceUp - interiorFu * faceUpInteriorStep;
  const faceUpTopStep = Math.max(HARD_FLOOR_PX, faceUpInteriorStep, neededTopTotal / topGapCount);
  return { faceDownStep, faceUpTopStep, faceUpInteriorStep };
}

// True when the tableau is currently laid out as two rows of five (the portrait default) -
// in that case each column only has half the vertical space to itself, not the whole board.
function isPortraitTwoRowLayout() {
  return !appearance.portraitSingleRow && window.matchMedia('(orientation: portrait)').matches;
}

const BOARD_BOTTOM_MARGIN_PX = 16; // a little breathing room above the floating Undo/Hint row

// The longest any column has been so far THIS game/viewport - see its use in
// applyDynamicOverlap below. Reset wherever a resize would actually be warranted.
let longestSeenForSizing = 0;
function resetCardSizingHighWaterMark() {
  longestSeenForSizing = 0;
}

// Applies computeColumnSteps()'s result to every column's actual card spacing. Deliberately
// computed per column: a long pile compresses on its own, but a short column next to it
// keeps its normal spacing rather than shrinking just because some other pile is tall.
function applyDynamicOverlap(columnEls) {
  const widthSample = columnEls.find((el) => el.children.length > 0) || columnEls[0];
  if (!widthSample) return;
  const columnWidth = widthSample.getBoundingClientRect().width;
  if (!columnWidth) return;
  // Measure the actual controls, including the replay transport and safe
  // areas. Reserve the footer on landscape too, not just split portrait.

  const boardTop = boardEl.getBoundingClientRect().top + parseFloat(getComputedStyle(boardEl).paddingTop);
  const isSplit = isPortraitTwoRowLayout();
  const footer = solutionTransportEl.hidden ? undoButton : solutionTransportEl;
  const bottom = footer.getBoundingClientRect().top;
  const rowGapPx = isSplit ? parseFloat(getComputedStyle(boardEl).rowGap) || 0 : 0;
  const room = bottom - boardTop - BOARD_BOTTOM_MARGIN_PX - rowGapPx - (isSplit && !solutionTransportEl.hidden ? 32 : 0);
  const availableHeight = Math.max(65, room / (isSplit ? 2 : 1));
  // On a wide, short display preserve space for a stack, not just one giant
  // card. When even the hard floor would overflow, scale the board down.
  // A high-water mark, not the live value: using the live "longest column right now" directly
  // means EVERY move anywhere on the board - including ones that only shorten the longest
  // column, like moving cards off it, or dealing into a column that happens to overtake it
  // briefly - changes the single global card size every other column also shares, making the
  // whole board subtly resize on moves that have nothing to do with needing more room. Only
  // ever tightening (never loosening) this within a game keeps cards sized for the worst case
  // seen so far and otherwise visually stationary - reset on an actual viewport change or a
  // fresh deal (see resetCardSizingHighWaterMark), where a resize is actually warranted.
  longestSeenForSizing = Math.max(longestSeenForSizing, ...gameState.columns.map(c => c.length));
  const maxCardHeight = Math.max(45, Math.min(availableHeight * .65,
    availableHeight - 5 * Math.max(0, longestSeenForSizing - 1)));
  const gridStyle = getComputedStyle(boardEl);
  const side = parseFloat(gridStyle.paddingLeft) + parseFloat(gridStyle.paddingRight);
  const count = isSplit ? 5 : 10;
  const gap = parseFloat(gridStyle.columnGap) || 0;
  const maxWidth = Math.ceil(count * maxCardHeight / 1.4 + gap * (count - 1) + side);
  const targetWidth = maxWidth + 'px';
  if (boardEl.style.maxWidth !== targetWidth) boardEl.style.maxWidth = targetWidth;
  const width = widthSample.getBoundingClientRect().width;
  const cardHeight = width * 1.4;
  const rows = isSplit ? `${availableHeight}px ${availableHeight}px` : '';
  if (boardEl.style.gridTemplateRows !== rows) boardEl.style.gridTemplateRows = rows;
  const availableExtra = Math.max(0, availableHeight - cardHeight);

  columnLayoutMetrics = columnEls.map((columnEl, columnIndex) => {
    const column = gameState.columns[columnIndex];
    const runStartIndex = runStart(column);
    const layoutKey = [width, availableHeight, runStartIndex, column.length, column.findIndex(c => c.faceUp)].join(':');
    if (columnEl.dataset.layout === layoutKey && columnEl.firstElementChild?.style.marginTop) {
      return columnLayoutMetrics[columnIndex];
    }
    columnEl.dataset.layout = layoutKey;
    const { faceDownStep, faceUpTopStep, faceUpInteriorStep } = computeColumnSteps(column, cardHeight, availableExtra, runStartIndex);
    const { fd, topGapCount, interiorFu } = countStepTypes(column, runStartIndex);
    const needed = fd * faceDownStep + topGapCount * faceUpTopStep + interiorFu * faceUpInteriorStep;
    const fit = needed > availableExtra ? availableExtra / needed : 1;

    Array.from(columnEl.children).forEach((cardEl, cardIndex) => {
      if (cardIndex === 0) {
        cardEl.style.marginTop = '0px';
        return;
      }
      let step;
      if (!column[cardIndex - 1].faceUp) {
        step = faceDownStep;
      } else if (cardIndex <= runStartIndex + 1) {
        step = faceUpTopStep; // exposes either a stranded card or the run's own top card - see countStepTypes
      } else {
        step = faceUpInteriorStep;
      }
      cardEl.style.marginTop = `${step * fit - cardHeight}px`;
    });

    return faceUpTopStep * fit;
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

  for (let i = dealsRemaining - 1; i >= 0; i--) {
    const layerEl = document.createElement('span');
    layerEl.className = 'card stockLayer';
    layerEl.style.transform = `translateX(${-i * STOCK_LAYER_WIDTH_FRACTION * 100}%)`;
    layerEl.innerHTML = cardBackHtml();
    stockEl.appendChild(layerEl);
  }
  // #dealLabel's CSS pins its right edge to the stock's own (stable) right edge; its left
  // edge is pushed out here, per render, to match however far the fanned layers currently
  // extend - so the label is centered on the whole visible stack, not just the frontmost card.
  dealLabelEl.style.left = "0";
}

// Fires just before a deal actually commits: clones the current frontmost stock layer into
// a floating copy and slides it down and out, so dealing reads as "that card left the pile"
// rather than the stack just silently getting one layer shorter.
function animateStockDeparture() {
  if (prefersReducedMotion()) return;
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
      slot.appendChild(faceImage(1, suit, suit + ' completed'));
    }
    completedRowEl.appendChild(slot);
  }
}

// Settles from the fresh-moment "You win!" to the past-tense "You won!" after it's been
// sitting on screen a while untouched - cleared the instant the game stops being won (Undo
// back out of the final move, or a new deal), so it never fires against a later win.
let wonStatusSettleTimeout = null;

// Returns whether the game is stuck - render() uses this to decide whether to actively offer
// a restart, beyond just this passive status text. "Stuck" means no PRODUCTIVE move is
// reachable, not just "no legal move exists" - see hasProductiveMoveAvailable for why those
// two aren't the same thing (a closed cycle of legal-but-pointless moves, e.g. a jack endlessly
// shuffling between two queens, is just as stuck even though legalMoves(gameState) isn't empty).
function renderStatus() {
  if (isWon(gameState)) {
    if (!wonStatusSettleTimeout) {
      statusEl.textContent = 'You win!';
      wonStatusSettleTimeout = setTimeout(() => {
        wonStatusSettleTimeout = null;
        if (isWon(gameState)) statusEl.textContent = 'You won!';
      }, 60000);
      // Node has no window to close, so an un-ref'd timer is the only thing that would
      // otherwise keep a test run alive for the full minute (browsers ignore unref entirely).
      wonStatusSettleTimeout.unref?.();
    }
    statusEl.className = 'status won';
    return false;
  }
  if (wonStatusSettleTimeout) {
    clearTimeout(wonStatusSettleTimeout);
    wonStatusSettleTimeout = null;
  }
  if (!hasProductiveMoveAvailable(gameState)) {
    statusEl.textContent = 'No more productive moves or deals available. Undo or restart to keep going.';
    statusEl.className = 'status stuck';
    return true;
  }
  statusEl.textContent = '';
  statusEl.className = 'status';
  return false;
}

// ---- Tapping a card immediately commits to whatever the best legal destination is, if one
// exists. ----

// A re-tap that lands within this long after the first auto-move isn't a deliberate "try the
// next one" - it's noise: an unsteady touch landing twice, or a touch/mouse event pair firing
// for what was physically one tap. Cycling (or worse, re-evaluating from the card's new
// column - see below) on that would silently walk the card somewhere the player never chose.
const RETAP_CYCLE_MIN_DELAY_MS = 500;

// Returns the move it committed (or undefined if nothing happened) - keyboard mode's "move
// selected card" (see below) needs to know synchronously where the card is headed, since the
// actual state update can land a moment later behind a travel animation.
function handleCardTap(columnIndex, cardIndex) {
  if (cardIndex === null || solutionReplayState !== 'idle' || solving || startingGame || runCompletionAnimating || !gameState) return undefined; // tapped empty space - nothing to pick up
  const tappedCard = gameState.columns[columnIndex]?.[cardIndex];
  if (!tappedCard?.faceUp) return undefined;

  // Re-tapping the exact card a tap-move just placed, when it had more than one legal
  // destination at the time it was picked up, advances to the next one rather than
  // re-landing on the same "best" spot every time. The history-top check is what keeps this
  // from misfiring after anything else happened in between (a drag, a deal, an undo, a new
  // game) - any of those replace what's on top of history with a different object.
  if (
    lastAutoMove &&
    tappedCard.id === lastAutoMove.cardId &&
    history[history.length - 1] === lastAutoMove.preMoveState &&
    lastAutoMove.candidateMoves.length > 1
  ) {
    if (Date.now() - lastAutoMove.committedAt < RETAP_CYCLE_MIN_DELAY_MS) return undefined; // debounce - see above
    const moveIndex = (lastAutoMove.moveIndex + 1) % lastAutoMove.candidateMoves.length;
    history.pop(); // drop the move being cycled away from - commitMove below re-pushes the same pre-move state
    gameState = lastAutoMove.preMoveState;
    const cycledMove = lastAutoMove.candidateMoves[moveIndex];
    commitMove(cycledMove);
    lastAutoMove = { ...lastAutoMove, moveIndex, committedAt: Date.now() };
    return cycledMove;
  }

  const candidateMoves = legalMoves(gameState).filter(
    (m) => m.type === 'move' && m.from === columnIndex && m.cardIndex === cardIndex
  );
  if (candidateMoves.length === 0) {
    // A card with something covering it already got its "let me see it" moment from the peek
    // (see cardHasPeekableCover/onBoardPointerDown), movable or not - shaking it too would be
    // redundant and visually busy. A face-down tap, or the one exposed/last card with
    // genuinely nowhere to go (nothing covers it, so peek never had anything to open up
    // there), has no peek to show instead, so it still needs the shake as its only feedback.
    flashNoLegalMove(columnIndex, cardIndex);
    return undefined;
  }
  // A tap always commits to the single best legal destination when one exists - it never
  // silently refuses just because the card's current spot also "scores well." Whether staying
  // put is secretly the better move is exactly the kind of judgment call that's the player's
  // to make, not the UI's to preempt - they tapped specifically to ask for a move, and Undo is
  // right there if it turns out they'd rather not have made it. A previous version tried to
  // detect and block "already optimally placed" taps; that heuristic kept tying with - and so
  // refusing - the only real legal move a card had (reported: a run vacating a column left
  // nothing able to tap onto the newly blank spot; separately, a 10 sitting on an off-suit
  // Jack refused to tap-move onto a different Jack at all), so it's gone outright rather than
  // patched again.
  const preMoveState = gameState;
  const ranked = rankDestinations(gameState, candidateMoves);
  commitMove(ranked[0]);
  lastAutoMove = { cardId: tappedCard.id, preMoveState, candidateMoves: ranked, moveIndex: 0, committedAt: Date.now() };
  return ranked[0];
}

// ---- Keyboard mode: an opt-in (Settings > Controls), PC-only alternative to drag/tap.
// Rebindable keys (default WASD + Space, see hotkeys above) move a selection cursor between
// pickable cards - left/right between columns, up/down within one - and "move" commits
// whatever's selected via the exact same ranking/cycling logic a tap uses (handleCardTap
// above). Entirely inert unless appearance.keyboardMode is on AND the device isn't
// touch-primary (isCoarsePointerDevice) - the selection state below is never populated
// otherwise, so there's no "partially on" state to account for anywhere else. ----

let keyboardSelection = null; // { column, cardIndex, cardId } - only ever set while keyboard mode is active

function keyboardModeActive() {
  return appearance.keyboardMode && !isCoarsePointerDevice();
}

function isSelectableCard(column, cardIndex) {
  return Boolean(gameState) && isPickupStart(gameState, column, cardIndex);
}

function findCardPosition(state, cardId) {
  for (let column = 0; column < state.columns.length; column++) {
    const cardIndex = state.columns[column].findIndex((c) => c.id === cardId);
    if (cardIndex !== -1) return { column, cardIndex };
  }
  return null;
}

// The nearest column at or after `from` (stepping by `direction`, +1/-1) with a pickable
// card - skips empty columns and ones sitting entirely face-down, since neither has anything
// a selection could ever land on. Null if no such column exists that way.
function nearestSelectableColumn(from, direction) {
  for (let column = from; column >= 0 && column < gameState.columns.length; column += direction) {
    const lastIndex = gameState.columns[column].length - 1;
    if (lastIndex >= 0 && isSelectableCard(column, lastIndex)) return column;
  }
  return null;
}

// The default landing spot within a column: the TOP of its movable run (runStart), not its
// exposed bottom card - that's the longest legal pickup, the most useful starting point when
// arriving at a column fresh (an Up/Down press can still narrow it down from there).
function topOfRunSelection(column, columnIndex) {
  const cardIndex = runStart(column);
  return { column: columnIndex, cardIndex, cardId: column[cardIndex].id };
}

// Keeps the selection valid across anything that changes the board (a move, undo, deal, new
// game, restart, a run completing). Prefers following the exact same physical card (by id)
// to wherever it currently sits - covers a tap-cycle, a committed move, AND an undo that
// restores it to a completely different column - over abandoning the selection just because
// its old column/cardIndex no longer point at it. Only falls back to the first selectable
// column (top of its run) when that exact card is genuinely gone (e.g. it just completed a
// run) or there was no selection yet. Cleared entirely if nothing anywhere is pickable (e.g.
// the game was just won) or keyboard mode itself isn't active.
function sanitizeKeyboardSelection() {
  if (!keyboardModeActive() || !gameState) { keyboardSelection = null; return; }
  if (keyboardSelection) {
    const pos = findCardPosition(gameState, keyboardSelection.cardId);
    if (pos && isSelectableCard(pos.column, pos.cardIndex)) {
      keyboardSelection = { ...pos, cardId: keyboardSelection.cardId };
      return;
    }
  }
  const column = nearestSelectableColumn(0, 1);
  keyboardSelection = column == null ? null : topOfRunSelection(gameState.columns[column], column);
}

// Arrow-key (or whatever selectUp/Down/Left/Right are bound to) navigation - purely a
// selection change, no game state involved, so a direct renderBoard() (which itself forces a
// rebuild of whatever column(s) the selection touches - see lastKeyboardSelectionKey there)
// is enough; the rest of render()'s bookkeeping (status text, timer, persistence) has
// nothing new to say about a cursor move.
function onKeyboardArrow(direction) {
  sanitizeKeyboardSelection();
  if (keyboardSelection) {
    const { column, cardIndex } = keyboardSelection;
    if (direction === 'ArrowUp' || direction === 'ArrowDown') {
      const start = runStart(gameState.columns[column]);
      const next = direction === 'ArrowUp' ? Math.max(start, cardIndex - 1) : Math.min(gameState.columns[column].length - 1, cardIndex + 1);
      keyboardSelection = { column, cardIndex: next, cardId: gameState.columns[column][next].id };
    } else {
      const step = direction === 'ArrowLeft' ? -1 : 1;
      const nextColumn = nearestSelectableColumn(column + step, step);
      if (nextColumn != null) keyboardSelection = topOfRunSelection(gameState.columns[nextColumn], nextColumn);
    }
  }
  renderBoard();
}

// Commits whatever's selected, same as a tap on that card - including the same re-press-to-
// cycle-the-next-candidate behavior (see handleCardTap/lastAutoMove above). Deliberately
// doesn't compute the card's new position itself: commitMove's own render() (whenever it
// actually lands, possibly deferred behind a travel animation) calls sanitizeKeyboardSelection
// above, which re-finds this exact card by id wherever it ends up - the same mechanism an
// undo restoring it elsewhere relies on, so this doesn't need its own separate prediction.
function onKeyboardMoveSelected() {
  if (!keyboardSelection || !gameState) return;
  handleCardTap(keyboardSelection.column, keyboardSelection.cardIndex);
}

// Brief, subtle feedback for a tap that can't go anywhere - a small shake under normal
// motion, or just a quick outline flash under prefers-reduced-motion. Shared by any element
// that can report "nothing happened", not just tableau cards - see handleStockTap below.
function flashNoMove(el) {
  if (!el) return;
  const feedbackClass = prefersReducedMotion() ? 'noMoveFlash' : 'noMoveShake';
  el.classList.add(feedbackClass);
  setTimeout(() => el.classList.remove(feedbackClass), 350);
}

// Quiet "noticed, but didn't act" feedback for the FIRST of two clicks/taps required by
// createArmedAction below - deliberately not the shake above, which reads as "that was
// invalid"; this is just "try again" on something that was actually fine, on purpose.
function flashArmPulse(el) {
  if (!el) return;
  el.classList.add('armPulse');
  setTimeout(() => el.classList.remove('armPulse'), 300);
}

const ARM_WINDOW_MS = 2500; // how long a first click/tap stays "armed" for a confirming second one

// Guards an easy-to-trigger-by-accident dismiss/cancel - a backdrop click meant for some
// button nearby, or (see onBoardPointerDown) a board touch meant to resume play but landing
// mid solution-replay. Returns an event handler that runs `action` on the SECOND call within
// the window and just plays `armFeedback()` on the first - e.g. losing an in-progress game to
// one stray tap on a dialog's backdrop is worse than that tap doing nothing the first time.
function createArmedAction(armFeedback, action) {
  let armedUntil = 0;
  return () => {
    const now = Date.now();
    if (now < armedUntil) {
      armedUntil = 0;
      action();
    } else {
      armedUntil = now + ARM_WINDOW_MS;
      armFeedback();
    }
  };
}

function flashNoLegalMove(columnIndex, cardIndex) {
  const columnEl = boardEl.querySelector(`.column[data-column="${columnIndex}"]`);
  const cardEl = columnEl && columnEl.querySelector(`.card[data-card-index="${cardIndex}"]`);
  flashNoMove(cardEl);
}

function handleStockTap() {
  if (solutionReplayState !== 'idle' || solving || startingGame || runCompletionAnimating || !gameState) return;
  cancelHintSequence();
  const dealMove = canDeal(gameState) ? {type:'deal'} : null;
  if (dealMove) {
    commitMove(dealMove);
  } else {
    // Most commonly: a column is empty and "allow dealing onto an empty column" is off -
    // the same shake as any other blocked tap, instead of silently doing nothing.
    flashNoMove(stockEl);
    announce(gameState.stock.length ? 'Fill every empty column before dealing.' : 'No stock deals left.');
  }
}

// "Peek": pressing any buried card - movable or not - temporarily opens up real room for it,
// rather than floating a scaled copy over whatever still covers it - the card directly below
// it gets its default, uncompressed gap (see applyDynamicOverlap) instead of its current
// compressed one, exactly as if the stack only had a few cards in it. Every card after that
// one shifts down with it, in normal flow, with no transform/z-index trick needed - which
// also means the rest of the stack keeps its own normal spacing for as long as the peek is
// open, making each of those easier to individually hover onto in turn. Deliberately doesn't
// touch coloration at all - a not-currently-movable card stays just as dimmed through a peek
// as it was before one, since the point is only to make room to see it, not to also make it
// look like something it isn't (legally movable).
function cardHasPeekableCover(columnIndex, cardIndex) {
  const column = gameState.columns[columnIndex];
  const card = column?.[cardIndex];
  if (!(card && card.faceUp && cardIndex + 1 < column.length)) return false;
  // A cover that's already revealed at least as much as a peek would open it up to has
  // nothing left for a peek to usefully do - see peekWouldOpenRoom below.
  return peekWouldOpenRoom(columnIndex, cardIndex);
}

function isPeekableCard(cardEl, columnIndex, cardIndex) {
  if (!cardEl || columnIndex === null || cardIndex === null || Number.isNaN(cardIndex)) return false;
  return cardHasPeekableCover(columnIndex, cardIndex);
}

// The gap a card of this type would get at full, uncompressed default spacing - this is
// what "a few cards on the stack" spacing looks like.
function defaultOverlapMarginTopPx(cardEl, faceUp) {
  // Measured from the .column's own box, not cardEl's - same reference applyDynamicOverlap
  // uses for every other margin-top on the board. cardEl itself is 10% bigger on screen
  // (".column .card" in styles.css), so measuring it directly would judge "is this worth
  // opening further?" on a different ruler than the one that set the current margin in the
  // first place.
  const columnWidth = cardEl.closest('.column').getBoundingClientRect().width;
  const cardHeight = columnWidth * (280 / 200);
  const fraction = faceUp ? FACE_UP_DEFAULT_FRACTION : FACE_DOWN_DEFAULT_FRACTION;
  return cardHeight * fraction - cardHeight;
}

// A peek is only useful if it would actually open up MORE room than the covering card
// already has. Margins here are negative (more negative = more overlap/less revealed), so
// "already revealed enough" means the current margin is already greater than (less negative
// than) the peek's own target.
const PEEK_EPSILON_PX = 0.5; // guards against float rounding making an already-equal gap look "smaller"
function peekWouldOpenRoom(columnIndex, cardIndex) {
  const columnEl = boardEl.querySelector(`.column[data-column="${columnIndex}"]`);
  const coveringEl = columnEl?.querySelector(`.card[data-card-index="${cardIndex + 1}"]`);
  if (!coveringEl) return false;
  const coveringCard = gameState.columns[columnIndex][cardIndex + 1];
  const currentMarginTop = parseFloat(coveringEl.style.marginTop) || 0;
  const targetMarginTop = defaultOverlapMarginTopPx(coveringEl, coveringCard.faceUp);
  return currentMarginTop < targetMarginTop - PEEK_EPSILON_PX;
}

const PEEK_LINGER_MS = 500; // how long a peek stays open after release - long enough for a quick tap's peek to actually be read, not just flash
let peekState = null; // { peekedEl, coveringEl, originalMarginTop } - null whenever nothing's being peeked
let peekLingerTimeout = null;

// Undoes whatever peekState is currently holding open, restoring the covering card's actual
// (possibly still-compressed) spacing - the normal end of a peek. Doesn't touch the DOM at
// all if nothing's open, so it's always safe to call speculatively.
function clearPeek() {
  clearTimeout(peekLingerTimeout);
  peekLingerTimeout = null;
  if (!peekState) return;
  peekState.coveringEl.style.marginTop = peekState.originalMarginTop;
  peekState.coveringEl.classList.remove('peekMakingRoom');
  peekState = null;
}

// Discards any peek state without trying to restore it - for when the cards themselves are
// about to be torn down anyway (a fresh renderBoard), where restoring a soon-to-be-deleted
// element's margin would be pointless and the elements may already be stale.
function discardPeekState() {
  clearTimeout(peekLingerTimeout);
  peekLingerTimeout = null;
  peekState = null;
}

// Swaps the peek to the given card (or clears it entirely for `null`) - immediately, no
// lingering, since this is only ever called while the pointer is still actively down and
// moving. `columnIndex`/`cardIndex` are only needed when opening a new peek.
function setPeekingElement(cardEl, columnIndex, cardIndex) {
  clearTimeout(peekLingerTimeout);
  peekLingerTimeout = null;
  if (peekState && peekState.peekedEl === cardEl) return;
  clearPeek();
  if (!cardEl) return;
  // isPeekableCard already guarantees this card isn't the exposed/last one, so a covering
  // card at cardIndex + 1 always exists.
  const columnEl = cardEl.closest('.column');
  const coveringEl = columnEl?.querySelector(`.card[data-card-index="${cardIndex + 1}"]`);
  if (!coveringEl) return;
  const coveringCard = gameState.columns[columnIndex][cardIndex + 1];
  const originalMarginTop = coveringEl.style.marginTop;
  coveringEl.classList.add('peekMakingRoom');
  coveringEl.style.marginTop = `${defaultOverlapMarginTopPx(coveringEl, coveringCard.faceUp)}px`;
  peekState = { peekedEl: cardEl, coveringEl, originalMarginTop };
}

// Called once the pointer's gone up or been cancelled - lets an open peek stay open a little
// longer instead of snapping shut the instant the finger lifts, so even a quick tap (no hold
// at all) still gives a real moment to read the card.
function schedulePeekDismiss() {
  if (!peekState || peekLingerTimeout) return;
  peekLingerTimeout = setTimeout(() => { clearPeek(); }, PEEK_LINGER_MS);
}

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
    // ...except the very next one: a card's OWN margin-top controls how much of the card
    // BEFORE it gets revealed, not itself (see computeColumnSteps' faceUpTopStep - "the one
    // gap that exposes the run's own top card"), so it's this card's margin, not the run's
    // top card's own, that has to open up to actually reveal the run's top (highest-ranked,
    // least-exposed) card. Floating free in the ghost, it isn't held to the column's height
    // budget anymore - show it at its full, uncompressed spacing rather than whatever the
    // column had it compressed down to. el (not clone) is used for the column-width lookup
    // below - clone isn't attached to a .column yet (it's about to go into the ghost
    // instead), but el still is.
    else if (i === 1) clone.style.marginTop = `${defaultOverlapMarginTopPx(el, true)}px`;
    ghost.appendChild(clone);
  });
  document.body.appendChild(ghost);
  return { ghost, grabOffsetX: pointerEvent.clientX - firstRect.left, grabOffsetY: pointerEvent.clientY - firstRect.top };
}

// ---- Hints: one click plays through EVERY legal move in turn, demonstrating each by
// animating the card(s) to their destination and back - never touching gameState or
// history, since this is purely a "here's a thing you could do" demonstration. Every
// distinct destination gets its own turn, not just one representative per source card.
// Travel speed is the same distance-based constant speed as solution replay - see
// cardTravelDurationMs above. ----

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
  return { left: lastCardRect.left, top: lastCardRect.top + columnLayoutMetrics[toColumn] };
}

// Stops a Hint sequence the instant the player starts interacting with the board (see
// onBoardPointerDown) - immediately restores whatever the in-flight demo currently has
// mid-flight (a ghost, hidden cards, a flash class), rather than leaving it to its own
// timers, and flags hintCancelled so those timers no-op instead of continuing the chain.
function cancelHintSequence() {
  if (!hintAnimating) return;
  hintCancelled = true;
  hintVersion++;
  hintAnimating = false;
  hintCleanupCurrent?.();
  hintCleanupCurrent = null;
}

// Demonstrates one move (there and back), then calls onDone - the caller chains these to
// play a whole list in sequence.
function animateHintMove(move, onDone) {
  const version = hintVersion;
  const columnEl = boardEl.querySelector(`.column[data-column="${move.from}"]`);
  const cardElements = cardRunCardElements(columnEl, move.cardIndex);
  const startRect = cardElements[0].getBoundingClientRect();

  if (prefersReducedMotion()) {
    // No motion: just flash the source cards and destination column instead of traveling.
    const destColumnEl = boardEl.querySelector(`.column[data-column="${move.to}"]`);
    cardElements.forEach((el) => el.classList.add('hintFlash'));
    destColumnEl.classList.add('hintFlash');
    hintCleanupCurrent = () => {
      cardElements.forEach((el) => el.classList.remove('hintFlash'));
      destColumnEl.classList.remove('hintFlash');
    };
    setTimeout(() => {
      if (hintCancelled || version !== hintVersion) return;
      hintCleanupCurrent();
      hintCleanupCurrent = null;
      onDone();
    }, HINT_REDUCED_MOTION_FLASH_MS);
    return;
  }

  const { ghost } = buildDragGhost(cardElements, { clientX: startRect.left, clientY: startRect.top });
  cardElements.forEach((el) => { el.style.visibility = 'hidden'; });
  hintCleanupCurrent = () => {
    ghost.remove();
    cardElements.forEach((el) => { el.style.visibility = ''; });
  };
  ghost.style.left = `${startRect.left}px`;
  ghost.style.top = `${startRect.top}px`;
  ghost.getBoundingClientRect(); // force the "from" position to commit before the transition starts below
  const target = computeHintTargetPosition(move.to);
  const travelMs = cardTravelDurationMs(startRect, target);

  requestAnimationFrame(() => {
    if (hintCancelled || version !== hintVersion) return;
    ghost.style.transition = `left ${travelMs}ms ease-in-out, top ${travelMs}ms ease-in-out`;
    ghost.style.left = `${target.left}px`;
    ghost.style.top = `${target.top}px`;
  });
  setTimeout(() => {
    if (hintCancelled || version !== hintVersion) return;
    ghost.style.left = `${startRect.left}px`;
    ghost.style.top = `${startRect.top}px`;
    setTimeout(() => {
      if (hintCancelled || version !== hintVersion) return;
      hintCleanupCurrent();
      hintCleanupCurrent = null;
      onDone();
    }, travelMs);
  }, travelMs + HINT_HOLD_MS);
}

function playHintSequence(moves, index) {
  if (hintCancelled) return;
  if (index >= moves.length) {
    hintAnimating = false;
    return;
  }
  animateHintMove(moves[index], () => playHintSequence(moves, index + 1));
}

// Only demonstrates the top of a run - picking up a shorter suffix would split an already-
// correct run apart, which nobody wants shown, even if the full run has nowhere to go. Also
// drops moves onto an empty column - almost any card can go there, so it's rarely the
// insightful suggestion a hint should be, and showing it for every pickup would crowd out the
// destinations that actually matter. Different non-empty destinations for the same cardIndex
// are a real choice, not a split, so all of those are kept.
function filterHintMoves(moves) {
  return moves.filter(
    (move) => (move.cardIndex === 0 || !isPickupStart(gameState, move.from, move.cardIndex - 1))
      && gameState.columns[move.to].length > 0
  );
}

// Same destination scoring a tap commits to (scoreDestination) - the best move leads the
// cycle instead of whatever order legalMoves happened to enumerate. Unlike rankDestinations,
// this doesn't dedupe same-scoring empty-column moves away: that dedup only makes sense for
// one card's own interchangeable empty slots, not across the distinct cards a hint spans.
function rankHintMoves(moves) {
  return moves
    .map((move) => ({ move, score: scoreDestination(gameState.columns[move.from][move.cardIndex], gameState.columns[move.to]) }))
    .sort((a, b) => b.score - a.score) // stable - ties keep enumeration order
    .map(({ move }) => move);
}

function showHint() {
  if (solutionReplayState !== 'idle' || solving || startingGame || runCompletionAnimating || !gameState) return;
  if (hintAnimating) return; // a sequence is already playing - let it finish
  const transfers = legalMoves(gameState).filter(m => m.type === 'move');
  const preferred = filterHintMoves(transfers);
  const moves = rankHintMoves(preferred.length ? preferred : transfers.filter(m => gameState.columns[m.to].length || m.cardIndex));
  if (!moves.length && canDeal(gameState)) {
    stockRowEl.classList.add('hintFlash');
    setTimeout(() => stockRowEl.classList.remove('hintFlash'), 1000);
    announce('Try dealing the next row.');
    return;
  }
  if (moves.length === 0) {
    flashNoMove(document.getElementById('hintButton'));
    return; // genuinely nothing to demonstrate right now
  }
  if (gameState !== hintCycleState) {
    hintCycleState = gameState;
    hintCycleOffset = 0;
  }
  const shown = moves.slice(hintCycleOffset, hintCycleOffset + 3);
  hintCycleOffset += shown.length;
  if (hintCycleOffset >= moves.length) hintCycleOffset = 0; // next press starts a fresh cycle
  hintAnimating = true;
  hintVersion++;
  hintCancelled = false;
  playHintSequence(shown, 0);
}

// How far the pointer has to actually move before onBoardPointerMove re-examines what's
// hovered - see its own use/comment below. Comfortably above ordinary sub-pixel jitter from a
// "held still" mouse or finger, well below dragSlop (an intentional scrub to a new card).
const HOVER_RECHECK_EPSILON_PX = 3;

// x = column's horizontal center (column widths are uniform, so this is stable); y = the
// column's top edge rather than its vertical center, since content height (card count)
// varies column to column but every column in the same grid row shares the same top - a
// clean row discriminator in the two-row portrait layout.
function onBoardPointerDown(event) {
  if (!gameState || pendingPointer || event.isPrimary === false || event.button !== 0 ||
      solving || startingGame || solutionReplayState !== 'idle' || runCompletionAnimating) return;
  const el = event.target.closest('.card');
  if (!el?.querySelector('.cardArt')) return;
  settleArrivals();
  cancelHintSequence();
  clearPeek();
  const column = Number(el.dataset.column);
  const cardIndex = Number(el.dataset.cardIndex);
  const pending = {
    column, cardIndex, startX: event.clientX, startY: event.clientY,
    pointerId: event.pointerId, pointerType: event.pointerType, captureEl: boardEl,
    dragging: false, ghost: null, hiddenEls: [], didPeek: false, browsing: false,
    hoveredEl: el, hoveredCardIndex: cardIndex, hoverOriginX: event.clientX, hoverOriginY: event.clientY,
    lastHoverCheckX: event.clientX, lastHoverCheckY: event.clientY,
  };
  pendingPointer = pending;
  if (isPeekableCard(el, column, cardIndex)) {
    pending.hold = setTimeout(() => {
      if (pendingPointer === pending && !pending.dragging) {
        setPeekingElement(el, column, cardIndex);
        pending.didPeek = true;
      }
    }, PEEK_HOLD_MS);
  }
  try { boardEl.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
  boardEl.addEventListener('pointermove', onBoardPointerMove);
  boardEl.addEventListener('pointerup', onBoardPointerUp);
  boardEl.addEventListener('pointercancel', onBoardPointerCancel);
  boardEl.addEventListener('lostpointercapture', onBoardPointerCancel);
}

function beginDrag(pending, column, cardIndex, event) {
  pending.column = column;
  pending.cardIndex = cardIndex;
  const columnEl = boardEl.children[column];
  const cardElements = cardRunCardElements(columnEl, cardIndex);
  const originRect = cardElements[0].getBoundingClientRect(); // remembered so an invalid drop can animate smoothly back to it
  // The CURRENT event, not pending.startX/Y - a drag that began out of a peek-hop can start
  // well after (and well away from) the original press, once horizontal movement finally
  // confirms it; grabbing the offset from the stale original point would make the ghost
  // jump to line up with a press position the drag never actually started from.
  const { ghost, grabOffsetX, grabOffsetY } = buildDragGhost(cardElements, event);
  pending.dragging = true;
  pending.ghost = ghost;
  pending.grabOffsetX = grabOffsetX;
  pending.grabOffsetY = grabOffsetY;
  pending.originLeft = originRect.left;
  pending.originTop = originRect.top;
  pending.hiddenEls = cardElements;
  cardElements.forEach((el) => { el.style.visibility = 'hidden'; });
}

function onBoardPointerMove(event) {
  const pending = pendingPointer;
  if (!pending || event.pointerId !== pending.pointerId) return;
  const dx = event.clientX - pending.startX;
  const dy = event.clientY - pending.startY;
  if (!pending.dragging) {
    // A peek that has actually opened (didPeek true) needs the stricter sideways-move
    // check below before it can turn into a drag, same as any other hover-hop - otherwise
    // scrubbing down a run to look at it would yank the run up on the first small wobble.
    // Nothing has opened yet - a quick, ordinary flick off a movable card - still drags on
    // the first sufficiently-far move in any direction, exactly as it always has.
    const canMove = !pending.didPeek && isPickupStart(gameState, pending.column, pending.cardIndex);
    const intent = gestureIntent(dx, dy, pending.pointerType, canMove, pending.didPeek);
    if (intent === 'tap' || intent === 'peek') return;
    clearTimeout(pending.hold);
    if (intent === 'drag') {
      beginDrag(pending, pending.column, pending.cardIndex, event);
      pending.ghost.style.left = (event.clientX - pending.grabOffsetX) + 'px';
      pending.ghost.style.top = (event.clientY - pending.grabOffsetY) + 'px';
      return;
    }
    pending.browsing = true;
    // Only re-examine what's under the pointer once it's actually moved a meaningful amount
    // since the last time this ran - not on every single pointermove event. A heavily
    // compressed column (lots of cards) can expose a sliver just a couple of pixels tall per
    // card, and opening a peek moves its covering card by a lot (back out to full, uncompressed
    // spacing) - so re-running elementFromPoint unconditionally would pick up either ordinary
    // sub-pixel pointer jitter OR the peek's own layout change as if the user had scrubbed to a
    // new card, re-triggering setPeekingElement/clearPeek on an unmoving pointer and producing
    // a visible shake as it flips back and forth. Real scrubbing to a new card is a much bigger
    // movement than this, so the guard costs it nothing.
    const movedEnoughToRecheckHover = Math.abs(event.clientX - pending.lastHoverCheckX) > HOVER_RECHECK_EPSILON_PX ||
      Math.abs(event.clientY - pending.lastHoverCheckY) > HOVER_RECHECK_EPSILON_PX;
    if (movedEnoughToRecheckHover) {
      pending.lastHoverCheckX = event.clientX;
      pending.lastHoverCheckY = event.clientY;
      // Only the column the press started in ever gets peeked or picked up for the rest of
      // this gesture - a pointer position outside it (even briefly, mid-flick, or jumping
      // straight to a far-off drop target in one event) is ignored entirely rather than
      // letting elementFromPoint hand the gesture a card in a neighboring column.
      const pressedColumnEl = boardEl.children[pending.column];
      const hoveredRaw = document.elementFromPoint(event.clientX, event.clientY)?.closest('.card');
      const hovered = hoveredRaw && hoveredRaw.closest('.column') === pressedColumnEl ? hoveredRaw : null;
      // Resets the "how far has the pointer moved horizontally" reference every time what's
      // actually under it changes - a held-down press can slide across several cards in this
      // same column, each taking its turn being peeked, without that continuing to count
      // against the next one's own horizontal-move check below. A hover result outside the
      // column leaves the last in-column target (initially the pressed card itself) in place.
      if (hovered && hovered !== pending.hoveredEl) {
        pending.hoveredEl = hovered;
        pending.hoverOriginX = event.clientX;
        pending.hoverOriginY = event.clientY;
        pending.hoveredCardIndex = Number(hovered.dataset.cardIndex);
        if (isPeekableCard(hovered, pending.column, pending.hoveredCardIndex)) {
          setPeekingElement(hovered, pending.column, pending.hoveredCardIndex);
          pending.didPeek = true;
        } else {
          clearPeek();
        }
      }
    }
    const hdx = event.clientX - pending.hoverOriginX;
    const hdy = event.clientY - pending.hoverOriginY;
    // The only way this becomes a real drag is a clearly sideways move (horizontal
    // dominant over vertical) off of whichever card in this column is currently hovered,
    // which reads as "actually, drag THIS one" rather than "just scrubbing down the pile
    // to look at things" - same threshold as a direct press, just measured from here.
    if (!isPickupStart(gameState, pending.column, pending.hoveredCardIndex) ||
        Math.abs(hdx) < dragSlop(pending.pointerType) || Math.abs(hdx) < Math.abs(hdy)) {
      return;
    }
    clearPeek();
    beginDrag(pending, pending.column, pending.hoveredCardIndex, event);
  }
  pending.ghost.style.left = (event.clientX - pending.grabOffsetX) + 'px';
  pending.ghost.style.top = (event.clientY - pending.grabOffsetY) + 'px';
}

function detachPointerListeners(pending) {
  clearTimeout(pending.hold);
  pending.captureEl.removeEventListener('lostpointercapture', onBoardPointerCancel);
  try {
    pending.captureEl.releasePointerCapture(pending.pointerId);
  } catch {
    // Already released/invalid - nothing left to clean up on the capture side.
  }
  pending.captureEl.removeEventListener('pointermove', onBoardPointerMove);
  pending.captureEl.removeEventListener('pointerup', onBoardPointerUp);
  pending.captureEl.removeEventListener('pointercancel', onBoardPointerCancel);
}

function onBoardPointerUp(event) {
  const pending = pendingPointer;
  if (!pending || event.pointerId !== pending.pointerId) return;
  onBoardPointerMove(event);
  detachPointerListeners(pending);
  pendingPointer = null;

  if (pending.dragging) {
    const candidateMoves = legalMoves(gameState).filter(
      (m) => m.type === 'move' && m.from === pending.column && m.cardIndex === pending.cardIndex
    );
    const rects = extendColumnRectsToRowHeight(Array.from(boardEl.children, el => el.getBoundingClientRect()));
    // Only the ghost's own top (landing) card's footprint, not its full multi-card height,
    // is what should have to land on the destination - otherwise a long dragged run would
    // get an oversized, unfair hit-box reaching well past wherever its own top card actually is.
    const cardRect = pending.ghost.children[0].getBoundingClientRect();
    const toColumn = dropTarget(cardRect, rects, candidateMoves.map(m => m.to), pending.column);
    const move = toColumn !== null ? candidateMoves.find((m) => m.to === toColumn) : undefined;
    if (move) {
      pending.ghost.remove();
      commitMove(move, { animate: false });
    } else {
      animateGhostReturn(pending);
    }
    return;
  }

  if (pending.didPeek || pending.browsing) {
    schedulePeekDismiss();
    return;
  }
  handleCardTap(pending.column, pending.cardIndex);
}

// An invalid drop: smoothly slides the ghost back to exactly where it started, rather than
// just snapping the real board back into view instantly. Nothing in gameState changed, so
// once the ghost is gone and the originals are un-hidden, the board is already correct -
// no render() needed.
function animateGhostReturn(pending) {
  const ghost = pending.ghost;
  const cleanup = () => {
    ghost.remove();
    pending.hiddenEls.forEach((el) => { el.style.visibility = ''; });
    clearPeek(); // any gap left open through the drag closes back up now that the original cards are visible again to close it against
  };

  const currentLeft = parseFloat(ghost.style.left) || 0;
  const currentTop = parseFloat(ghost.style.top) || 0;
  const alreadyHome = Math.abs(currentLeft - pending.originLeft) < 1 && Math.abs(currentTop - pending.originTop) < 1;
  const reduceMotion = prefersReducedMotion();
  // No position change means no transition ever fires - and reduced-motion skips the
  // animation outright - so both cases clean up immediately instead of waiting forever.
  if (alreadyHome || reduceMotion) {
    cleanup();
    return;
  }

  ghost.style.transition = 'left 180ms ease-out, top 180ms ease-out';
  ghost.getBoundingClientRect(); // force a reflow so the transition above is committed before the position change below actually animates, instead of both landing in the same style recalculation
  ghost.style.left = `${pending.originLeft}px`;
  ghost.style.top = `${pending.originTop}px`;
  ghost.addEventListener('transitionend', cleanup, { once: true });
  setTimeout(cleanup, 250);
}

function onBoardPointerCancel(event) {
  const pending = pendingPointer;
  if (!pending || (event?.pointerId != null && event.pointerId !== pending.pointerId)) return;
  pendingPointer = null;
  detachPointerListeners(pending);
  pending.ghost?.remove();
  pending.hiddenEls.forEach(el => { el.style.visibility = ''; });
  clearPeek();
}
window.addEventListener('blur', () => { onBoardPointerCancel(); clearPeek(); pauseSolutionReplay(); });
boardEl.addEventListener('contextmenu', e => e.preventDefault());

// ---- Settings panel + hotkeys ----

// Which of the two tabs is showing persists across sessions (own localStorage key, separate
// from the settings blob above) - so reopening Settings later lands back on whichever one was
// last in view instead of always resetting to Game.
const SETTINGS_TAB_STORAGE_KEY = 'spiderSolitaire.settingsTab.v1';
const SETTINGS_TABS = {
  game: { button: settingsTabGameButton, panel: settingsTabPanelGameEl },
  feel: { button: settingsTabFeelButton, panel: settingsTabPanelFeelEl },
};
let activeSettingsTab = 'game';

function switchSettingsTab(tab) {
  if (!SETTINGS_TABS[tab]) tab = 'game';
  activeSettingsTab = tab;
  for (const [id, { button, panel }] of Object.entries(SETTINGS_TABS)) {
    const active = id === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
  }
  try {
    localStorage.setItem(SETTINGS_TAB_STORAGE_KEY, tab);
  } catch {
    // See loadSavedDefaults above - same silent-fail reasoning.
  }
}

function loadSettingsTab() {
  try {
    return localStorage.getItem(SETTINGS_TAB_STORAGE_KEY);
  } catch {
    return null;
  }
}

settingsTabGameButton.addEventListener('click', () => switchSettingsTab('game'));
settingsTabFeelButton.addEventListener('click', () => switchSettingsTab('feel'));
switchSettingsTab(loadSettingsTab() || 'game');

function openSettings() {
  pauseSolutionReplay();
  cancelHintSequence();
  onBoardPointerCancel();
  if (solving || startingGame) return;
  settingsPanelEl.hidden = false;
  settingsBackdropEl.hidden = false;
  settingsButton.setAttribute('aria-expanded', 'true');
  SETTINGS_TABS[activeSettingsTab].button.focus({preventScroll:true});
  // Cheap to recheck all three, and this is the one place a player actually looks for any
  // of them - refreshUpdateStatus in particular is what hides a stale "update available"
  // row rather than leaving it sitting there forever once first shown.
  refreshOfflineStatus();
  refreshUpdateStatus();
  refreshBuildVersion();
}

// Rebindable hotkeys make no sense on a touch-primary device - there's no physical keyboard
// to press "U" or "H" on.
if (isCoarsePointerDevice()) hotkeysSection.hidden = true;

// Which hotkey action (if any) is currently waiting for its next keypress to rebind to,
// and the button that should reflect it - generalized so every action below shares one
// listening/rebinding mechanism instead of each duplicating it.
let listeningForHotkeyAction = null;
const HOTKEY_BUTTONS = {
  undo: undoHotkeyButton, hint: hintHotkeyButton,
  selectLeft: selectLeftHotkeyButton, selectRight: selectRightHotkeyButton,
  selectUp: selectUpHotkeyButton, selectDown: selectDownHotkeyButton, move: moveHotkeyButton,
};
// Only the always-on actions - selectLeft/Right/Up/Down and move are handled separately in
// onGlobalKeyDown (gated by keyboardModeActive(), and exempt from the "ignore a focused
// button" guard that these two rely on; see there).
const HOTKEY_ACTIONS = { undo, hint: showHint };
const DIRECTION_HOTKEY_ACTIONS = { selectLeft: 'ArrowLeft', selectRight: 'ArrowRight', selectUp: 'ArrowUp', selectDown: 'ArrowDown' };

// A stored hotkey value is always event.key.toLowerCase() - a single printable character for
// undo/hint (unchanged), or a named key (an arrow, "enter", " ") for the select/move actions,
// since those need keys .toUpperCase() wouldn't render sensibly for a button label.
const HOTKEY_DISPLAY_NAMES = { arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', ' ': 'Space', enter: 'Enter', escape: 'Esc', tab: 'Tab' };
function hotkeyLabel(key) {
  return HOTKEY_DISPLAY_NAMES[key] ?? key.toUpperCase();
}

function closeSettings() {
  settingsPanelEl.hidden = true;
  settingsBackdropEl.hidden = true;
  settingsButton.setAttribute('aria-expanded', 'false');
  settingsButton.focus({preventScroll:true});
  stopListeningForHotkey();
}

function stopListeningForHotkey() {
  if (listeningForHotkeyAction) {
    HOTKEY_BUTTONS[listeningForHotkeyAction].classList.remove('listening');
    HOTKEY_BUTTONS[listeningForHotkeyAction].textContent = hotkeyLabel(hotkeys[listeningForHotkeyAction]);
  }
  listeningForHotkeyAction = null;
}

function startListeningForHotkey(action) {
  stopListeningForHotkey();
  listeningForHotkeyAction = action;
  HOTKEY_BUTTONS[action].classList.add('listening');
  HOTKEY_BUTTONS[action].textContent = '...';
}

function onGlobalKeyDown(event) {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
      event.key.toLowerCase() === 'z' && settingsPanelEl.hidden && confirmDialogEl.hidden && solutionReplayState === 'idle') {
    event.preventDefault();
    undo();
    return;
  }
  if (event.key === 'Escape') {
    if (listeningForHotkeyAction) stopListeningForHotkey();
    else if (!confirmDialogEl.hidden) confirmCancelButton.click();
    else if (!installInfoDialogEl.hidden) closeInstallInfo();
    else if (!photoCropDialogEl.hidden) onPhotoCropCancel();
    else if (!settingsPanelEl.hidden) closeSettings();
    else { pauseSolutionReplay(); cancelHintSequence(); onBoardPointerCancel(); }
    return;
  }
  if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
  const modal = [confirmDialogEl, installInfoDialogEl, photoCropDialogEl, settingsPanelEl].find(el => !el.hidden);
  if (modal && event.key === 'Tab') {
    const controls = Array.from(modal.querySelectorAll('button, input, select')).filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls[controls.length-1];
    if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
    return;
  }
  if (listeningForHotkeyAction) {
    event.preventDefault();
    const action = listeningForHotkeyAction;
    const newKey = event.key.toLowerCase();
    const previousKey = hotkeys[action];
    // Whichever OTHER action (if any) already owns the key just pressed gets swapped onto
    // this action's old key, rather than ending up with no key bound to anything.
    const conflicting = Object.keys(hotkeys).find((other) => other !== action && hotkeys[other] === newKey);
    if (conflicting) {
      hotkeys[conflicting] = previousKey;
      HOTKEY_BUTTONS[conflicting].textContent = hotkeyLabel(previousKey);
    }
    hotkeys[action] = newKey;
    HOTKEY_BUTTONS[action].textContent = hotkeyLabel(newKey);
    HOTKEY_BUTTONS[action].classList.remove('listening');
    listeningForHotkeyAction = null;
    persistSettingsAsDefault();
    return;
  }
  // Deliberately NOT excluded by focus sitting on a <button> (unlike the hotkey guard just
  // below) - closing any dialog in this app returns focus to whatever button opened it
  // (closeSettings, settle() in showConfirm, etc.), so excluding buttons here would make
  // select/move stop working the instant any dialog had ever been opened. select/input are
  // still excluded - a bound key could easily be one with real native meaning there (moving
  // within a dropdown, caret movement in a text field) that this shouldn't hijack.
  // preventDefault here also stops the browser's own "Enter/Space activates the focused
  // button" default action from ALSO firing alongside onKeyboardMoveSelected below, in case
  // either one is ever rebound onto Enter or Space while a button happens to have focus.
  if (
    !modal && !event.repeat && !event.target.closest?.('select, input') &&
    keyboardModeActive() && gameState && solutionReplayState === 'idle' &&
    !solving && !startingGame && !runCompletionAnimating
  ) {
    const pressedKey = event.key.toLowerCase();
    const direction = Object.keys(DIRECTION_HOTKEY_ACTIONS).find((action) => hotkeys[action] === pressedKey);
    if (direction) {
      event.preventDefault();
      onKeyboardArrow(DIRECTION_HOTKEY_ACTIONS[direction]);
      return;
    }
    if (hotkeys.move === pressedKey) {
      event.preventDefault();
      onKeyboardMoveSelected();
      return;
    }
  }
  // Ignore hotkeys while any other control might legitimately want the keystroke. NOT
  // excluded by focus merely sitting on a <button> (plain buttons have no native behavior
  // for an arbitrary letter key, unlike Enter/Space) - closing any dialog in this app returns
  // focus to whatever button opened it, so excluding buttons here would silently break U/H
  // the instant any dialog had ever been opened, same issue the select/move guard above
  // avoids for the same reason.
  if (modal || event.repeat || event.target.closest?.('select, input')) return;
  const key = event.key.toLowerCase();
  for (const action in HOTKEY_ACTIONS) {
    if (hotkeys[action] === key) {
      event.preventDefault();
      HOTKEY_ACTIONS[action]();
      return;
    }
  }
}

// ---- Appearance: face deck, card back, and background - fully independent choices (any
// face deck with any back with any background). There used to also be a light/dark "theme"
// shortcut that re-pointed all three at a matching preset in one click, but with enough real
// options in each of the three lists now, picking them directly needs no shortcut - removed
// rather than kept as a fourth, now-redundant way to set the same three things.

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
  // Last in the list, deliberately - a different real back (see resolveBackId) every game
  // rather than one more fixed design to scroll past on the way to it.
  const randomOption = document.createElement('option');
  randomOption.value = RANDOM_BACK_ID;
  randomOption.textContent = 'Random';
  backSelect.appendChild(randomOption);
  backgroundSelect.value = appearance.background;
  faceDeckSelect.value = appearance.faceDeck;
  fourColorCheckbox.checked = appearance.fourColor;
  personalPhotosCheckbox.checked = appearance.personalPhotosEnabled;
  personalPhotosPanel.hidden = !appearance.personalPhotosEnabled;
  if (appearance.personalPhotosEnabled) refreshPhotoSlots();
  backSelect.value = appearance.back;
  handednessSelect.value = appearance.handedness;
  portraitSingleRowCheckbox.checked = appearance.portraitSingleRow;
  reducedMotionCheckbox.checked = appearance.reducedMotion;
  showTimerCheckbox.checked = appearance.showTimer;
  dimInvalidCardsCheckbox.checked = appearance.dimInvalidCards;
  keyboardModeCheckbox.checked = appearance.keyboardMode;
  keyboardModeHotkeysEl.hidden = !appearance.keyboardMode;
  soundVolumeSlider.value = String(appearance.soundVolume);
  updateSoundVolumeSliderFill();
  updateSoundMuteIcon();
  difficultyEnabledCheckbox.checked = difficultyEnabled;
  difficultySliderRow.hidden = !difficultyEnabled;
  difficultySlider.value = String(difficultySliderValue);
  setVolume(appearance.soundVolume / 100);
}

// Syncs every appearance choice that's expressed as a root data-attribute (rather than
// reflowing card art) onto <html> - background colors, which hand is "primary", and whether
// portrait splits into two rows. Called on load and whenever any of those change.
function applyRootAttributes() {
  document.documentElement.dataset.background = appearance.background;
  document.documentElement.dataset.handedness = appearance.handedness;
  document.documentElement.dataset.portraitLayout = appearance.portraitSingleRow ? 'single' : 'split';
  document.documentElement.dataset.dimInvalid = appearance.dimInvalidCards ? 'on' : 'off';
  timerTextEl.hidden = !appearance.showTimer;
}

function onBackgroundChange() {
  appearance = { ...appearance, background: backgroundSelect.value };
  applyRootAttributes();
  updateDifficultySliderFill(); // the "hard" end tracks --felt-dark (see there) - refresh it the instant the background actually changes
}

function onFaceDeckChange() {
  appearance = { ...appearance, faceDeck: faceDeckSelect.value, fourColor: fourColorCheckbox.checked };
  // The slot thumbnails' own cutout shape/crop previews the CURRENT deck's window - keep them
  // in sync with a style switch made while Settings is still open.
  if (appearance.personalPhotosEnabled) refreshPhotoSlots();
  render();
}

// Four colors only changes anything with all four suits in play - clubs/diamonds don't
// appear at 1 or 2 suits, so the option is hidden rather than offered as a no-op. Still
// shown for a currently-active 4-suit game even after the selector's been changed in
// preparation for a different next game - otherwise there'd be no way to toggle it for
// the game actually on screen.
function updateFourColorVisibility() {
  fourColorRow.hidden = suitCountSelect.value !== '4' && gameState?.rules.suitCount !== 4;
}

function onBackChange() {
  appearance = { ...appearance, back: backSelect.value };
  render();
}

// ---- Personal J/Q/K photos: the toggle/thumbnail slots live here; actual storage, crop math
// and per-deck compositing all live in ui/facePhotos.js. ----
const RANK_LABELS = { J: 'Jack', Q: 'Queen', K: 'King' };
const RANK_ID_TO_NUMBER = { J: 11, Q: 12, K: 13 };
const PREVIEW_SUIT = 'spades'; // the crop dialog's live preview just needs one representative suit

// One explicit id per slot element (matching every other interactive element in index.html)
// rather than a class-based query - the project's own lightweight test harness
// (test/ui.mjs) only ever resolves elements by id.
const PHOTO_RANK_IDS = ['J', 'Q', 'K'];
const photoSlotRefs = Object.fromEntries(PHOTO_RANK_IDS.map(rankId => [rankId, {
  thumb: document.getElementById('photoSlotThumb' + rankId),
  img: document.getElementById('photoSlotImg' + rankId),
  placeholder: document.getElementById('photoSlotPlaceholder' + rankId),
  replace: document.getElementById('photoSlotReplace' + rankId),
  delete: document.getElementById('photoSlotDelete' + rankId),
}]));

function onPersonalPhotosToggleChange() {
  appearance = { ...appearance, personalPhotosEnabled: personalPhotosCheckbox.checked };
  personalPhotosPanel.hidden = !appearance.personalPhotosEnabled;
  if (appearance.personalPhotosEnabled) {
    refreshPhotoSlots();
    for (const rankId of PHOTO_RANK_IDS) warmPersonalFaceCache(rankId);
  }
  render();
}

function showPhotoSlotsMessage(message) {
  photoSlotsErrorEl.textContent = message;
  photoSlotsErrorEl.hidden = false;
}
function clearPhotoSlotsMessage() {
  photoSlotsErrorEl.hidden = true;
}

// A CSS clip-path tracing the CURRENT deck's own photo window, normalized to fill the slot's
// box (0-100% in both axes - conveying the shape, e.g. Vector's hourglass, rather than its
// exact real aspect ratio, which a small square preview has no room to also show accurately).
// Rect-shaped windows (every deck but Vector) just keep the slot's own plain rounded-rect
// styling - the clip-path machinery exists for the one shape that's actually irregular.
function cssClipPathForWindow(photoWindow) {
  if (photoWindow.shape !== 'clipPolygon') return null;
  const xs = photoWindow.polygon.map(p => p[0]);
  const ys = photoWindow.polygon.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const w = maxX - minX, h = maxY - minY;
  const points = photoWindow.polygon
    .map(([x, y]) => `${((x - minX) / w * 100).toFixed(2)}% ${((y - minY) / h * 100).toFixed(2)}%`)
    .join(', ');
  return `polygon(${points})`;
}

function applyPhotoWindowShape(el, photoWindow) {
  const clip = cssClipPathForWindow(photoWindow);
  el.style.clipPath = clip || '';
  el.style.borderRadius = clip ? '0' : '';
}

async function refreshPhotoSlots() {
  const deck = findFaceDeck(appearance.faceDeck);
  for (const rankId of PHOTO_RANK_IDS) {
    const refs = photoSlotRefs[rankId];
    applyPhotoWindowShape(refs.thumb, deck.photoWindow);
    const record = await getPhotoRecord(rankId);
    if (record) {
      const url = await getSlotThumbnailUrl(rankId, deck.photoWindow);
      if (url) { refs.img.src = url; refs.img.hidden = false; refs.placeholder.hidden = true; }
    } else {
      refs.img.hidden = true;
      refs.img.removeAttribute('src');
      refs.placeholder.hidden = false;
    }
    refs.replace.hidden = !record;
    refs.delete.hidden = !record;
  }
}

let pendingPhotoRankId = null; // which slot the one shared file input is currently picking for
function triggerPhotoFilePicker(rankId) {
  pendingPhotoRankId = rankId;
  photoFileInput.value = '';
  photoFileInput.click();
}

async function onPhotoFileChosen() {
  const file = photoFileInput.files?.[0];
  const rankId = pendingPhotoRankId;
  photoFileInput.value = '';
  if (!file || !rankId) return;
  try {
    const { blob, width, height } = await prepareSourceImage(file);
    const bitmap = await createImageBitmap(blob);
    openCropDialog(rankId, bitmap, width, height, defaultCrop(), true, blob);
  } catch (err) {
    showPhotoSlotsMessage(err?.message || 'Couldn’t read that photo.');
  }
}

// Tapping an already-filled slot reopens the cropper on the stored photo to re-frame it, with
// no new file picker involved - Replace (on the slot) picks a new file; the trash icon
// overlaid on the thumb's own corner (see onPhotoSlotDeleteClick) deletes it directly.
async function onPhotoSlotThumbClick(rankId) {
  const record = await getPhotoRecord(rankId);
  if (!record) { triggerPhotoFilePicker(rankId); return; }
  try {
    const bitmap = await createImageBitmap(record.blob);
    openCropDialog(rankId, bitmap, record.sourceW, record.sourceH, { ...record.crop }, false, null);
  } catch {
    showPhotoSlotsMessage('Couldn’t open that photo to re-frame it.');
  }
}

async function onPhotoSlotDeleteClick(rankId) {
  const answer = await showConfirm(`Remove this photo from the ${RANK_LABELS[rankId]}?`);
  if (answer !== 'confirm') return;
  try {
    await deletePhotoRecord(rankId);
    await refreshPhotoSlots();
    render();
  } catch {
    showPhotoSlotsMessage('Couldn’t remove that photo - try again.');
  }
}

function initPhotoSlotHandlers() {
  for (const rankId of PHOTO_RANK_IDS) {
    const refs = photoSlotRefs[rankId];
    refs.thumb.addEventListener('click', () => { clearPhotoSlotsMessage(); onPhotoSlotThumbClick(rankId); });
    refs.replace.addEventListener('click', () => { clearPhotoSlotsMessage(); triggerPhotoFilePicker(rankId); });
    refs.delete.addEventListener('click', () => { clearPhotoSlotsMessage(); onPhotoSlotDeleteClick(rankId); });
  }
}

// ---- The crop dialog: positioning a photo in a fixed frame shaped like the CURRENT face
// deck's own portrait window (see faceDeckRegistry.js's photoWindow/frameAspectFor). Framing
// is stored as a focus point + zoom (see coverCropRect in facePhotos.js), not a fixed-aspect
// rect, specifically so the same framing survives a later switch to a different-shaped style.
let cropper = null; // see openCropDialog for shape
const CROP_STAGE_SIZE = 300;
const CROP_STAGE_PAD = 18;
const CROP_MIN_ZOOM = 1, CROP_MAX_ZOOM = 4;
const clamp01 = v => Math.max(0, Math.min(1, v));
const clampZoom = z => Math.max(CROP_MIN_ZOOM, Math.min(CROP_MAX_ZOOM, z));

function setupCropCanvasDpi() {
  const dpr = window.devicePixelRatio || 1;
  photoCropCanvas.width = CROP_STAGE_SIZE * dpr;
  photoCropCanvas.height = CROP_STAGE_SIZE * dpr;
  photoCropCanvas.style.width = CROP_STAGE_SIZE + 'px';
  photoCropCanvas.style.height = CROP_STAGE_SIZE + 'px';
  photoCropCanvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}

// The frame window inscribed in the dialog's square stage, shaped like whatever face deck is
// currently active in Settings - so the player frames their photo against the actual window
// it's about to fill, not a generic box.
function computeCropFrameRect() {
  const deck = findFaceDeck(appearance.faceDeck);
  const aspect = frameAspectFor(deck.photoWindow);
  const availW = CROP_STAGE_SIZE - CROP_STAGE_PAD * 2;
  const availH = CROP_STAGE_SIZE - CROP_STAGE_PAD * 2;
  let w, h;
  if (aspect >= availW / availH) { w = availW; h = w / aspect; }
  else { h = availH; w = h * aspect; }
  return { x: (CROP_STAGE_SIZE - w) / 2, y: (CROP_STAGE_SIZE - h) / 2, width: w, height: h };
}

function ensureRotatedCanvas() {
  if (cropper.rotatedCanvas && cropper.rotatedCanvasRotation === cropper.rotation) return cropper.rotatedCanvas;
  cropper.rotatedCanvas = rotateBitmapToCanvas(cropper.bitmap, cropper.rotation);
  cropper.rotatedCanvasRotation = cropper.rotation;
  return cropper.rotatedCanvas;
}

function drawCropper() {
  if (!cropper) return;
  try {
    const ctx = photoCropCanvas.getContext('2d');
    ctx.clearRect(0, 0, CROP_STAGE_SIZE, CROP_STAGE_SIZE);
    const frame = computeCropFrameRect();
    const frameAspect = frame.width / frame.height;
    const cropRect = coverCropRect({
      sourceW: cropper.sourceW, sourceH: cropper.sourceH, rotation: cropper.rotation,
      u: cropper.u, v: cropper.v, zoom: cropper.zoom, frameAspect,
    });
    const rotatedCanvas = ensureRotatedCanvas();
    const scale = frame.width / cropRect.w; // === frame.height/cropRect.h - crop aspect already matches the frame's
    cropper.lastScale = scale;
    const drawW = rotatedCanvas.width * scale, drawH = rotatedCanvas.height * scale;
    const drawX = frame.x - cropRect.x * scale;
    const drawY = frame.y - cropRect.y * scale;
    ctx.drawImage(rotatedCanvas, drawX, drawY, drawW, drawH);
    // Dim everything outside the frame, then a crisp border around it.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, CROP_STAGE_SIZE, CROP_STAGE_SIZE);
    ctx.rect(frame.x, frame.y, frame.width, frame.height);
    ctx.fillStyle = 'rgba(10,10,20,0.62)';
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(frame.x + 0.75, frame.y + 0.75, frame.width - 1.5, frame.height - 1.5);
    ctx.restore();
    photoCropErrorEl.hidden = true;
  } catch (err) {
    // A silent black canvas (the frame's own CSS background, nothing ever drawn onto it)
    // gives the player nothing to act on - surface whatever actually went wrong instead.
    photoCropErrorEl.textContent = 'Couldn’t show that photo (' + (err?.message || err) + '). Try Cancel and picking it again.';
    photoCropErrorEl.hidden = false;
  }
}

async function updateLivePreview() {
  const active = cropper;
  if (!active) return;
  const rankNum = RANK_ID_TO_NUMBER[active.rankId];
  const svgText = await renderPreviewSvgText(
    { bitmap: active.bitmap, sourceW: active.sourceW, sourceH: active.sourceH,
      crop: { u: active.u, v: active.v, zoom: active.zoom, rotation: active.rotation } },
    appearance.faceDeck, rankNum, PREVIEW_SUIT, appearance.fourColor,
  );
  if (cropper !== active) return; // dialog moved on while this was in flight
  if (active.previewUrl) URL.revokeObjectURL(active.previewUrl);
  if (!svgText) { active.previewUrl = null; photoCropPreviewEl.innerHTML = ''; return; }
  const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
  active.previewUrl = url;
  const widthPercent = faceDeckArtWidthPercent(appearance.faceDeck);
  photoCropPreviewEl.innerHTML =
    `<div class="card"><img class="cardArt" style="width:${widthPercent}%" alt=""></div>`;
  photoCropPreviewEl.querySelector('img').src = url;
}

function openCropDialog(rankId, bitmap, sourceW, sourceH, crop, isNewFile, newBlob) {
  cropper = {
    rankId, bitmap, sourceW, sourceH, isNewFile, newBlob,
    u: crop.u, v: crop.v, zoom: crop.zoom, rotation: crop.rotation,
    previewUrl: null, lastScale: null, rotatedCanvas: null, rotatedCanvasRotation: null,
  };
  photoCropErrorEl.hidden = true;
  photoCropZoomSlider.value = String(crop.zoom);
  photoCropDialogEl.hidden = false;
  photoCropBackdropEl.hidden = false;
  setupCropCanvasDpi();
  drawCropper();
  updateLivePreview();
  photoCropUseButton.focus({ preventScroll: true });
}

function closeCropDialog() {
  if (cropper?.previewUrl) URL.revokeObjectURL(cropper.previewUrl);
  cropper?.bitmap?.close?.();
  cropper = null;
  photoCropDialogEl.hidden = true;
  photoCropBackdropEl.hidden = true;
}

function onPhotoCropCancel() {
  closeCropDialog();
}

async function onPhotoCropUse() {
  if (!cropper) return;
  const { rankId, isNewFile, newBlob, sourceW, sourceH, u, v, zoom, rotation } = cropper;
  photoCropUseButton.disabled = true;
  try {
    let blob = newBlob;
    if (!isNewFile) blob = (await getPhotoRecord(rankId))?.blob;
    if (!blob) throw new Error('That photo is no longer available.');
    await putPhotoRecord(rankId, { blob, sourceW, sourceH, crop: { u, v, zoom, rotation } });
    closeCropDialog();
    // Warmed before render() rebuilds the board, so the very first redraw after saving already
    // has a synchronous composite ready - no flash back to the plain art for this edit either.
    await warmPersonalFaceCache(rankId);
    await refreshPhotoSlots();
    render();
  } catch {
    photoCropErrorEl.textContent = 'Couldn’t save that photo - your previous one is unchanged.';
    photoCropErrorEl.hidden = false;
  } finally {
    photoCropUseButton.disabled = false;
  }
}

function rotateCropperStep() {
  if (!cropper) return;
  cropper.rotation = (cropper.rotation + 90) % 360;
  drawCropper();
  updateLivePreview();
}

function resetCropperFraming() {
  if (!cropper) return;
  cropper.u = 0.5; cropper.v = 0.5; cropper.zoom = 1; cropper.rotation = 0;
  photoCropZoomSlider.value = '1';
  drawCropper();
  updateLivePreview();
}

function onCropZoomInput() {
  if (!cropper) return;
  cropper.zoom = clampZoom(parseFloat(photoCropZoomSlider.value));
  drawCropper();
}

function panCropper(dxCss, dyCss) {
  if (!cropper.lastScale) return;
  const swapped = cropper.rotation === 90 || cropper.rotation === 270;
  const rotatedW = swapped ? cropper.sourceH : cropper.sourceW;
  const rotatedH = swapped ? cropper.sourceW : cropper.sourceH;
  cropper.u = clamp01(cropper.u - (dxCss / cropper.lastScale) / rotatedW);
  cropper.v = clamp01(cropper.v - (dyCss / cropper.lastScale) / rotatedH);
}

function cropperPointerPos(event) {
  const rect = photoCropCanvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

// One pointer pans; two pinch-zoom (feeding the same `zoom` state the slider uses, so touch
// and mouse/slider share one code path). The live preview only rebuilds once the gesture ends
// (pointer count back to zero) - every intermediate frame just redraws the cheap crop canvas.
const cropPointers = new Map();
let pinchStartDist = null, pinchStartZoom = null;

function onCropPointerDown(event) {
  if (!cropper) return;
  photoCropCanvas.setPointerCapture(event.pointerId);
  cropPointers.set(event.pointerId, cropperPointerPos(event));
  if (cropPointers.size === 2) {
    const [a, b] = Array.from(cropPointers.values());
    pinchStartDist = Math.hypot(a.x - b.x, a.y - b.y);
    pinchStartZoom = cropper.zoom;
  }
}

function onCropPointerMove(event) {
  if (!cropper || !cropPointers.has(event.pointerId)) return;
  const prev = cropPointers.get(event.pointerId);
  const pos = cropperPointerPos(event);
  cropPointers.set(event.pointerId, pos);
  if (cropPointers.size >= 2) {
    const [a, b] = Array.from(cropPointers.values());
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchStartDist) {
      cropper.zoom = clampZoom(pinchStartZoom * (dist / pinchStartDist));
      photoCropZoomSlider.value = String(cropper.zoom);
    }
  } else {
    panCropper(pos.x - prev.x, pos.y - prev.y);
  }
  drawCropper();
}

function onCropPointerUp(event) {
  cropPointers.delete(event.pointerId);
  if (cropPointers.size < 2) { pinchStartDist = null; pinchStartZoom = null; }
  if (cropPointers.size === 0 && cropper) updateLivePreview();
}

function onHandednessChange() {
  appearance = { ...appearance, handedness: handednessSelect.value };
  applyRootAttributes();
}

function onPortraitSingleRowChange() {
  appearance = { ...appearance, portraitSingleRow: portraitSingleRowCheckbox.checked };
  applyRootAttributes();
  recomputeOverlapSoon();
}

function onReducedMotionChange() {
  appearance = { ...appearance, reducedMotion: reducedMotionCheckbox.checked };
}

function onDimInvalidCardsChange() {
  appearance = { ...appearance, dimInvalidCards: dimInvalidCardsCheckbox.checked };
  applyRootAttributes();
}

function onKeyboardModeChange() {
  appearance = { ...appearance, keyboardMode: keyboardModeCheckbox.checked };
  keyboardModeHotkeysEl.hidden = !appearance.keyboardMode;
  sanitizeKeyboardSelection(); // establishes a starting selection immediately on turning on, or clears it on turning off
  if (gameState) renderBoard();
}

// Only controls whether the timer is DISPLAYED - the elapsed count itself (see
// maybeStartTimerTick below) keeps running regardless, so turning this on mid-game shows an
// already-accurate total rather than starting over from 0:00.
function onShowTimerChange() {
  appearance = { ...appearance, showTimer: showTimerCheckbox.checked };
  applyRootAttributes();
}

// ---- Install & offline (PWA) ----
// Everything here is best-effort scaffolding around the real game, never a dependency of
// it: a browser with no service-worker support, or one that blocks registration, just plays
// normally online, same as before any of this existed.

function openInstallInfo() {
  installInfoDialogEl.hidden = false;
  installInfoBackdropEl.hidden = false;
  installInfoCloseButton.focus();
}

function closeInstallInfo() {
  installInfoDialogEl.hidden = true;
  installInfoBackdropEl.hidden = true;
  installButton.focus();
}

// True once already running as the installed app itself - standalone display mode (set by
// the manifest) on most platforms, or the older `navigator.standalone` flag on iOS Safari.
// There's nothing left to install at that point, so the button would just be confusing.
function isRunningStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
if (isRunningStandalone()) installButton.hidden = true;

// Chromium browsers (desktop Chrome/Edge, Android Chrome) fire this when the page qualifies
// for installation and hold off their own native prompt until it's replayed - capturing it
// lets our own "Install App" button trigger that same native prompt on demand instead of
// waiting for the browser to show its own UI unprompted.
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  installButton.hidden = true;
});

async function onInstallButtonClick() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    return;
  }
  // No native prompt available - either this browser doesn't offer one at all (iOS Safari,
  // Firefox), it already fired and was used, or the app is already installed. Either way,
  // walking the player through their own platform's manual steps is the only option left.
  openInstallInfo();
}

// Asks the service worker that's ACTUALLY in control right now what version (and URL
// manifest) it's running, rather than trusting window.PRECACHE_VERSION/PRECACHE_URLS - this
// page's own script tags, frozen at whatever moment this exact page loaded them, which can
// go stale if the controller later changes without this page itself reloading (e.g.
// clients.claim() grabbing a second open tab/window on an update triggered elsewhere) - the
// one honest way to find out what's really running, instead of inferring it from values that
// aren't guaranteed to track the live controller.
function queryController() {
  return new Promise((resolve) => {
    if (!navigator.serviceWorker.controller) {
      resolve(null);
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => resolve(event.data ?? null);
    navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    setTimeout(() => resolve(null), 1000); // an old/unresponsive worker shouldn't hang this forever
  });
}

async function refreshBuildVersion() {
  if (!('serviceWorker' in navigator)) {
    buildVersionText.textContent = '';
    return;
  }
  const info = await queryController();
  buildVersionText.textContent = info?.version ? `Build: ${info.version}` : '';
}

// True only once the exact set of files the ACTIVE controller precached is actually sitting
// in Cache Storage - not merely "a service worker is active" (install, the step that
// populates the cache, and activate are separate lifecycle events). Both the version (the
// cache name) and the URL list checked against it come from that SAME live query
// (queryController above), rather than this page's own possibly-stale window.PRECACHE_* -
// using the page's copy for either one risks comparing a live cache against the wrong
// manifest (a real, different version's URL set) and reporting "not ready" forever even
// though the actual live cache is complete.
async function checkOfflineReady() {
  if (!('caches' in window)) return false;
  try {
    const info = await queryController();
    if (!info?.version || !info.urls) return false;
    const cache = await caches.open(`spider-precache-${info.version}`);
    const keys = await cache.keys();
    const cached = new Set(keys.map(key => key.url));
    return info.urls.every(url => cached.has(new URL(url, document.baseURI).href));
  } catch {
    return false;
  }
}

const OFFLINE_READY_RETRY_MS = 2000;
const OFFLINE_READY_RETRY_LIMIT_MS = 20000; // generous - install/activate/claim usually finish in well under this

let offlineStatusCheckInFlight = false; // avoids stacking a second multi-second retry loop if this is called again (e.g. reopening Settings) while one's already polling

// A single check can come back "not ready" for reasons that resolve themselves within a few
// seconds - most commonly, THIS page not being controlled yet (the service worker can finish
// installing and still not control the page that registered it until the next navigation;
// iOS Safari in particular doesn't always fire the controllerchange that's supposed to grab
// it right away either). Rather than reporting "preparing" once and leaving it stale, this
// quietly keeps retrying in the background for a while before settling on that message.
async function refreshOfflineStatus() {
  if (!('serviceWorker' in navigator)) {
    offlineStatusText.textContent = 'Offline play isn’t supported in this browser.';
    return;
  }
  if (offlineStatusCheckInFlight) return;
  offlineStatusCheckInFlight = true;
  try {
    const deadline = Date.now() + OFFLINE_READY_RETRY_LIMIT_MS;
    for (;;) {
      const ready = await checkOfflineReady();
      if (ready) {
        offlineStatusText.textContent = 'Offline-ready.';
        return;
      }
      offlineStatusText.textContent = 'Preparing for offline play… (stay online a moment longer)';
      if (Date.now() > deadline) {
      offlineStatusText.textContent = 'Offline copy not ready. Check for updates when connected.';
      return;
    }
      await new Promise((resolve) => setTimeout(resolve, OFFLINE_READY_RETRY_MS));
    }
  } finally {
    offlineStatusCheckInFlight = false;
  }
}

// A new worker installs and sits WAITING rather than activating immediately (see
// service-worker.js) - the player decides when to reload, via Update Now, so an update can
// never interrupt a game in progress. Two independent signals can notice the handover
// actually completed - the browser's controllerchange event, and a polling backstop below
// (iOS Safari in particular doesn't always fire controllerchange reliably) - guarded by one
// shared flag so whichever notices first wins and the other is a no-op. The update row's
// visibility is always re-verified fresh (refreshUpdateStatus), never just trusted from
// whenever it last fired an event, so a stale "update available" state can't sit there with
// nothing real for its button to do.

async function refreshUpdateStatus() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
  if (registration?.waiting) {
    showUpdateAvailable(registration.waiting);
  } else {
    waitingWorker = null;
    setUpdateAvailable(false);
  }
}

let waitingWorker = null;
let swRegistration = null; // set once registerServiceWorker obtains it - lets a manual "Check for Updates" click force a fresh check rather than waiting for the periodic/visibility-triggered one

// Keeps updateAvailableRow and checkForUpdatesButton complementary - once an update is
// actually waiting, Update Now takes over and offering a manual check alongside it would
// just be confusing (what would there be left to check for?).
function setUpdateAvailable(available) {
  updateAvailableRow.hidden = !available;
  checkForUpdatesButton.hidden = available;
}

function showUpdateAvailable(worker) {
  waitingWorker = worker;
  setUpdateAvailable(true);
}

let reloadedForUpdate = false;
function reloadForUpdate() {
  if (reloadedForUpdate) return;
  reloadedForUpdate = true;
  updateAvailableRow.hidden = true;
  window.location.reload();
}

async function onUpdateNowClick() {
  const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
  const worker = registration?.waiting || waitingWorker;
  if (!worker) return;
  updateNowButton.disabled = true;
  updateNowButton.textContent = 'Updating…'; // visible proof the click did something, even before the reload lands
  const controllerBeforeUpdate = navigator.serviceWorker.controller;
  worker.postMessage({ type: 'SKIP_WAITING' });

  const deadline = Date.now() + 8000;
  const pollHandle = setInterval(() => {
    if (reloadedForUpdate) {
      clearInterval(pollHandle);
      return;
    }
    if (navigator.serviceWorker.controller && navigator.serviceWorker.controller !== controllerBeforeUpdate) {
      clearInterval(pollHandle);
      reloadForUpdate();
      return;
    }
    if (Date.now() > deadline) {
      clearInterval(pollHandle);
      updateNowButton.disabled = false;
      updateNowButton.textContent = 'Update Now';
      offlineStatusText.textContent = 'Update didn’t finish - try closing and reopening the app.';
      refreshUpdateStatus(); // in case it actually did finish and only the detection missed it
    }
  }, 250);
}

const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000; // periodic background check while the app sits open
const MANUAL_UPDATE_CHECK_SETTLE_MS = 2000; // nothing started installing - just a short pause so "Checking…" doesn't flash by instantly
const MANUAL_UPDATE_UP_TO_DATE_MS = 2000; // how long "You're up to date" stays up before reverting to the button's normal label

// Forces a check against the real server rather than waiting for the periodic/visibility
// one - for players who don't yet see an update and don't want to just sit and wait for it.
// Only ever clickable while checkForUpdatesButton is actually visible, i.e. no update is
// already waiting (see setUpdateAvailable) - so there's never a question of what this would
// even mean if one were. Also re-kicks the offline-readiness check - the other state that can
// be left looking "stuck" (see refreshOfflineStatus) - since this is the one button a player
// stuck on either message actually has to hand.
const MANUAL_UPDATE_INSTALL_TIMEOUT_MS = 20000; // backstop only - installing should reach a final state well before this

async function onCheckForUpdatesClick() {
  if (!swRegistration) return;
  checkForUpdatesButton.disabled = true;
  checkForUpdatesButton.textContent = 'Checking…';

  let settled = false;
  let settleTimer = null;

  const reportUpToDate = () => {
    checkForUpdatesButton.disabled = false;
    // If an update WAS found, the install below already hid this button (setUpdateAvailable)
    // and the "An update has downloaded" row took over - this label is moot in that case.
    if (checkForUpdatesButton.hidden) return;
    checkForUpdatesButton.textContent = 'You’re up to date';
    setTimeout(() => {
      checkForUpdatesButton.textContent = 'Check for Updates';
    }, MANUAL_UPDATE_UP_TO_DATE_MS);
  };

  const finishOnce = () => {
    if (settled) return;
    settled = true;
    swRegistration.removeEventListener('updatefound', onUpdateFound);
    if (settleTimer) clearTimeout(settleTimer);
    reportUpToDate();
  };

  // update() found a new worker and it's now installing (fetching/caching every asset) -
  // that can genuinely take longer than a couple of seconds on a real network, so wait for
  // it to actually finish (or fail) rather than declaring "up to date" on a fixed timer that
  // can fire while the install is still quietly in progress - including one that was ALREADY
  // underway (from an earlier background check) before this click even happened, so the
  // player isn't told "up to date" while a download is actively running. 'installed' here is
  // also exactly what the updatefound/statechange listener in registerServiceWorker reacts to
  // by calling showUpdateAvailable - by the time this fires, that's already hidden the button,
  // and reportUpToDate above notices (checkForUpdatesButton.hidden) and stays quiet.
  const watchInstalling = (installing) => {
    swRegistration.removeEventListener('updatefound', onUpdateFound);
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
    checkForUpdatesButton.textContent = 'Downloading…';
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' || installing.state === 'redundant') finishOnce();
    });
    // Safety net only, for the rare case the statechange listener above never fires (missed
    // event, browser quirk) - re-checks the worker's actual state rather than assuming it's
    // done. A real download can legitimately take longer than this on a slow connection, and
    // we know for certain an update exists at this point, so if it's still installing this
    // must NOT fall through to reportUpToDate ("up to date" would be a flat lie here) - it just
    // leaves "Downloading…" up and keeps waiting on the statechange listener to finish the job.
    setTimeout(() => {
      if (installing.state === 'installed' || installing.state === 'redundant') finishOnce();
    }, MANUAL_UPDATE_INSTALL_TIMEOUT_MS);
  };

  // update() resolving does NOT guarantee .installing is already populated by the time the
  // synchronous checks below run - the browser can take a moment to actually start the
  // install after update() settles. Without this, a download that was genuinely about to
  // start (or had just started) could still get waved through as "up to date" by the
  // no-installing branch below, firing its fixed settle timer before .installing ever caught
  // up. The registration's own updatefound event is the race-free signal for "an install
  // genuinely just began", so it's wired up before calling update() to catch that case.
  const onUpdateFound = () => {
    if (settled || !swRegistration.installing) return;
    watchInstalling(swRegistration.installing);
  };
  swRegistration.addEventListener('updatefound', onUpdateFound);

  await Promise.all([swRegistration.update().catch(() => {}), refreshOfflineStatus()]);

  // A worker that already finished installing (found by an earlier background check, or one
  // that completed in the moment between the update() call above and here) moves to .waiting,
  // not .installing - checking only .installing would miss it and wrongly report "up to date"
  // on an update that's actually already sitting there ready to go.
  if (swRegistration.waiting) {
    showUpdateAvailable(swRegistration.waiting); // hides checkForUpdatesButton before finishOnce's reportUpToDate can check it
    finishOnce();
    return;
  }

  if (swRegistration.installing) {
    watchInstalling(swRegistration.installing);
    return;
  }

  // Nothing installing yet by this point - genuinely nothing new to report, most of the
  // time. But updatefound (above) can still land a moment later than this, so this is a
  // wait-and-see timer, not an immediate verdict - watchInstalling cancels it the instant an
  // install actually shows up, same as finishOnce does for its own settle pause.
  settleTimer = setTimeout(finishOnce, MANUAL_UPDATE_CHECK_SETTLE_MS);
}

// Bundles everything needed to reproduce a reported bug - the exact saved board (the same
// blob persistGameSession writes, decodable with decodeSession from a seed alone, so no card
// is ever actually a secret - it's just IDs plus face-up/down bits), plus settings and basic
// environment info - into one copyable blob. A phone has no devtools to go pull this out of
// localStorage by hand, so this is the only practical way a player can hand it over at all.
async function onCopyBugReportClick() {
  const report = {
    generatedAt: new Date().toISOString(),
    buildVersion: buildVersionText.textContent || null,
    offlineStatus: offlineStatusText.textContent || null,
    userAgent: navigator.userAgent,
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
    gameSession: localStorage.getItem(GAME_SESSION_STORAGE_KEY) || null,
    settings: localStorage.getItem(SETTINGS_STORAGE_KEY) || null,
    elapsedSeconds: localStorage.getItem(ELAPSED_STORAGE_KEY) || null,
  };
  const text = JSON.stringify(report, null, 2);

  copyBugReportButton.disabled = true;
  const originalLabel = copyBugReportButton.textContent;
  try {
    await navigator.clipboard.writeText(text);
    copyBugReportButton.textContent = 'Copied!';
  } catch {
    // No Clipboard API (e.g. a non-secure-context dev server reached by LAN IP - see
    // PWA-TESTING.md's "Known limitations") - a prompt's text field is still selectable and
    // copyable by hand on every platform, including a phone with no devtools at all.
    prompt('Copy this bug report:', text);
    copyBugReportButton.textContent = originalLabel;
    copyBugReportButton.disabled = false;
    return;
  }
  setTimeout(() => {
    copyBugReportButton.textContent = originalLabel;
    copyBugReportButton.disabled = false;
  }, 2000);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  // Initial installation claims the page, but shouldn't reload a game
  // in progress. Reload only for an explicit update or a replaced worker.
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController || updateNowButton.disabled) reloadForUpdate();
    hadController = true;
  });

  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' });
      swRegistration = registration;
      refreshUpdateStatus(); // catches a worker that was already waiting (e.g. a second tab)
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateAvailable(installing);
          }
        });
      });

      // The browser only checks for a new service-worker.js on its own roughly once a day -
      // too rare for a session that stays open longer. Re-checking periodically, and
      // whenever the tab regains focus, is what surfaces a real update without waiting for
      // the next full page load.
      const checkForUpdate = () => registration.update().catch(() => {});
      setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
    } catch {
      // Registration failed (unsupported context, blocked, etc.) - offline play and
      // installability just aren't available this session.
    } finally {
      refreshOfflineStatus();
      refreshBuildVersion();
    }
  });
}

// ---- Wiring up the page ----

boardEl.addEventListener('pointerdown', onBoardPointerDown);
stockRowEl.addEventListener('click', handleStockTap);
newGameButton.addEventListener('click', () => openGameChoices());
undoButton.addEventListener('click', undo);
solutionBackButton.addEventListener('click', stepSolutionBackward);
solutionPlayPauseButton.addEventListener('click', toggleSolutionPlayPause);
solutionForwardButton.addEventListener('click', stepSolutionForward);
document.getElementById('hintButton').addEventListener('click', showHint);
settingsButton.addEventListener('click', openSettings);
document.getElementById('closeSettingsButton').addEventListener('click', closeSettings);
settingsBackdropEl.addEventListener('click', createArmedAction(() => flashArmPulse(settingsPanelEl), closeSettings));
for (const action of Object.keys(HOTKEY_BUTTONS)) {
  HOTKEY_BUTTONS[action].addEventListener('click', () => startListeningForHotkey(action));
}
window.addEventListener('keydown', onGlobalKeyDown);
suitCountSelect.addEventListener('change', () => { updateFourColorVisibility(); persistSettingsAsDefault(); });
backgroundSelect.addEventListener('change', () => { onBackgroundChange(); persistSettingsAsDefault(); });
faceDeckSelect.addEventListener('change', () => { onFaceDeckChange(); persistSettingsAsDefault(); });
fourColorCheckbox.addEventListener('change', () => { onFaceDeckChange(); persistSettingsAsDefault(); });
personalPhotosCheckbox.addEventListener('change', () => { onPersonalPhotosToggleChange(); persistSettingsAsDefault(); });
initPhotoSlotHandlers();
photoFileInput.addEventListener('change', onPhotoFileChosen);
photoCropCanvas.addEventListener('pointerdown', onCropPointerDown);
photoCropCanvas.addEventListener('pointermove', onCropPointerMove);
photoCropCanvas.addEventListener('pointerup', onCropPointerUp);
photoCropCanvas.addEventListener('pointercancel', onCropPointerUp);
photoCropZoomSlider.addEventListener('input', onCropZoomInput);
photoCropZoomSlider.addEventListener('change', updateLivePreview);
photoCropRotateButton.addEventListener('click', rotateCropperStep);
photoCropResetButton.addEventListener('click', resetCropperFraming);
photoCropCancelButton.addEventListener('click', onPhotoCropCancel);
photoCropUseButton.addEventListener('click', onPhotoCropUse);
photoCropBackdropEl.addEventListener('click', createArmedAction(() => flashArmPulse(photoCropDialogEl), onPhotoCropCancel));
backSelect.addEventListener('change', () => { onBackChange(); persistSettingsAsDefault(); });
handednessSelect.addEventListener('change', () => { onHandednessChange(); persistSettingsAsDefault(); });
allowEmptyDealCheckbox.addEventListener('change', () => { onAllowEmptyDealChange(); persistSettingsAsDefault(); });
difficultyEnabledCheckbox.addEventListener('change', () => { onDifficultyEnabledChange(); persistSettingsAsDefault(); });
difficultySlider.addEventListener('input', onDifficultySliderChange);
difficultySlider.addEventListener('change', persistSettingsAsDefault);
difficultyDecreaseButton.addEventListener('click', () => { nudgeDifficultySlider(-1); persistSettingsAsDefault(); });
difficultyIncreaseButton.addEventListener('click', () => { nudgeDifficultySlider(1); persistSettingsAsDefault(); });
soundVolumeSlider.addEventListener('input', onSoundVolumeSliderChange);
soundVolumeSlider.addEventListener('change', persistSettingsAsDefault);
soundMuteButton.addEventListener('click', () => { onSoundMuteToggle(); persistSettingsAsDefault(); });
soundVolumeDecreaseButton.addEventListener('click', () => { nudgeSoundVolume(-1); persistSettingsAsDefault(); });
soundVolumeIncreaseButton.addEventListener('click', () => { nudgeSoundVolume(1); persistSettingsAsDefault(); });
portraitSingleRowCheckbox.addEventListener('change', () => { onPortraitSingleRowChange(); persistSettingsAsDefault(); });
reducedMotionCheckbox.addEventListener('change', () => { onReducedMotionChange(); persistSettingsAsDefault(); });
dimInvalidCardsCheckbox.addEventListener('change', () => { onDimInvalidCardsChange(); persistSettingsAsDefault(); });
keyboardModeCheckbox.addEventListener('change', () => { onKeyboardModeChange(); persistSettingsAsDefault(); });
showTimerCheckbox.addEventListener('change', () => { onShowTimerChange(); persistSettingsAsDefault(); });
installButton.addEventListener('click', onInstallButtonClick);
installInfoCloseButton.addEventListener('click', closeInstallInfo);
installInfoBackdropEl.addEventListener('click', createArmedAction(() => flashArmPulse(installInfoDialogEl), closeInstallInfo));
updateNowButton.addEventListener('click', onUpdateNowClick);
checkForUpdatesButton.addEventListener('click', onCheckForUpdatesClick);
copyBugReportButton.addEventListener('click', onCopyBugReportClick);

// Column width and available height both depend on the viewport - recompute the overlap
// (not a full re-render) when it changes, e.g. rotating a phone or resizing a window.
let resizeFrameHandle = null;
function recomputeOverlapSoon() {
  if (resizeFrameHandle !== null || !gameState) return;
  settleArrivals();
  onBoardPointerCancel();
  clearPeek();
  // An actual viewport change (not just a move/undo shuffling column lengths around) is
  // exactly the case where resizing cards back up is warranted - see
  // resetCardSizingHighWaterMark's own doc.
  resetCardSizingHighWaterMark();
  resizeFrameHandle = requestAnimationFrame(() => {
    resizeFrameHandle = null;
    applyDynamicOverlap(Array.from(boardEl.children));
  });
}
window.addEventListener('resize', recomputeOverlapSoon);
window.visualViewport?.addEventListener('resize', recomputeOverlapSoon);
// Some mobile browsers report the OLD orientation's innerWidth/innerHeight for a brief
// moment right when "orientationchange" fires, before "resize" catches up - a short delay
// here is a defensive belt-and-suspenders on top of the resize listener above.
window.addEventListener('orientationchange', () => setTimeout(recomputeOverlapSoon, 150));

const savedDefaults = loadSavedDefaults();
if (savedDefaults) applySavedDefaults(savedDefaults);
populateAppearanceSelects();
updateFourColorVisibility();
applyRootAttributes();
// Must run after applyRootAttributes - its "hard" end reads --felt-dark live, which isn't
// the chosen background's actual value until data-background is applied to <html>.
updateDifficultySliderFill();
if (appearance.personalPhotosEnabled) for (const rankId of PHOTO_RANK_IDS) warmPersonalFaceCache(rankId);
// Load the bundled catalog once. No background search until a rated deal is used.
initializeDifficultyPools();

setDifficultyMode(difficultyEnabled);
const savedSession = loadSavedGameSession();
if (savedSession) {
  ({ gameState, history, elapsedSeconds, knownSolution, difficultyGame } = savedSession);
  if (Number.isInteger(savedSession.replayIndex)) playKnownSolution(savedSession.replayIndex);
  else render();
} else {
  startNewGame();
}
registerServiceWorker();
