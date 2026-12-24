// Wires the pure engine to the DOM: renders the board, and turns pointer input (mouse drag
// or a touch/click tap - both funnel through the same Pointer Events path) into engine
// moves. All game-session bookkeeping that ISN'T part of the rules themselves - undo
// history, drag state, hotkeys - lives here, not in the engine.
import { createGame, legalMoves, applyMove, dealStock, isWon, isPickupStart, GAME_STATE_VERSION, CARDS_PER_SUIT } from '../engine/spiderEngine.js';
import { FACE_DECKS, cardArtPath, faceDeckArtWidthPercent } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath, randomizableBacks } from '../assets/cardArt/backRegistry.js';
import { buildCardBackSvg } from '../assets/cardArt/cardBack.js';
import { playSound, playRandomSound } from './sound.js';
import {
  pickDealForDifficulty,
  setDifficultyMode,
  initializeDifficultyPools,
  recordDifficultyOutcome,
  adjustedSliderValue,
  getReplenishStatus,
} from './solvableDealManager.js';
import { getPoolStats } from '../engine/difficultyDealCache.js';
import { hasProductiveMoveAvailable } from '../engine/progressCheck.js';
import { groupSolution, sectionIndexForMove } from '../engine/strategicGroups.js';

// Was 6px - too easy for incidental finger/mouse wobble during an intended tap to get
// misclassified as a drag, which then resolves its destination purely by screen geometry
// (resolveDropColumn) rather than the suit-aware scoring a tap-commit uses (pickBestMove) -
// reported as a 10 landing in a nearby empty "gap" column instead of a valid off-suit spot
// elsewhere on the board. 15px is closer to common touch-slop conventions.
const DRAG_THRESHOLD_PX = 15;

// ---- Game session state. The engine itself is stateless; everything here is UI-session bookkeeping. ----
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
let hotkeys = { undo: 'u', hint: 'h' };
// Whether New Game should draw from the difficulty pools instead of an ordinary random
// shuffle, and where on the 0-100 easy-hard slider - a deal-SELECTION preference, not an
// engine rule, so it's tracked separately from currentRuleSelections()/gameState.rules. See
// solvableDealManager.js.
let difficultyEnabled = false;
let difficultySliderValue = 50;
// A real winning path for the CURRENT deal, when it's known - only ever set when the deal
// came from the difficulty pools' VERIFIED side (see startNewGame); a deal drawn from the
// unverified side (the hardest end of the slider - see solvableDealManager.js) has no
// certificate and so no solution to show. { winningPath } or null. Cleared on a New Game to
// a different deal; preserved across Restart (same seed) and a page reload (see
// persistGameSession/loadSavedGameSession) - the path stays valid for as long as the deal
// itself (seed + rules) does. See maybeOfferNewDeal/playKnownSolution.
let knownSolution = null;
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
  back: 'spider-silk',
  handedness: 'right',
  portraitSingleRow: false, // default: split the portrait tableau into two rows of five
  reducedMotion: false,
  showTimer: false,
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
let hintCancelled = false; // set by cancelHintSequence; in-flight timers check this before continuing to the next move
let hintCleanupCurrent = null; // restores whatever the in-flight demo currently has mid-flight (ghost/hidden cards/flash classes)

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
const undoHotkeyButton = document.getElementById('undoHotkeyButton');
const hintHotkeyButton = document.getElementById('hintHotkeyButton');
const hotkeysSection = document.getElementById('hotkeysSection');
const backgroundSelect = document.getElementById('backgroundSelect');
const faceDeckSelect = document.getElementById('faceDeckSelect');
const backSelect = document.getElementById('backSelect');
const handednessSelect = document.getElementById('handednessSelect');
const suitCountSelect = document.getElementById('suitCountSelect');
const allowEmptyDealCheckbox = document.getElementById('allowEmptyDealCheckbox');
const difficultyEnabledCheckbox = document.getElementById('difficultyEnabledCheckbox');
const difficultySliderRow = document.getElementById('difficultySliderRow');
const difficultySlider = document.getElementById('difficultySlider');
const difficultyDecreaseButton = document.getElementById('difficultyDecreaseButton');
const difficultyIncreaseButton = document.getElementById('difficultyIncreaseButton');
const difficultyDebugCheckbox = document.getElementById('difficultyDebugCheckbox');
const portraitSingleRowCheckbox = document.getElementById('portraitSingleRowCheckbox');
const reducedMotionCheckbox = document.getElementById('reducedMotionCheckbox');
const showTimerCheckbox = document.getElementById('showTimerCheckbox');
const timerTextEl = document.getElementById('timerText');
const confirmDialogEl = document.getElementById('confirmDialog');
const confirmBackdropEl = document.getElementById('confirmBackdrop');
const confirmMessageEl = document.getElementById('confirmMessage');
const confirmOkButton = document.getElementById('confirmOkButton');
const confirmCancelButton = document.getElementById('confirmCancelButton');
const confirmThirdButton = document.getElementById('confirmThirdButton');
const saveDefaultsButton = document.getElementById('saveDefaultsButton');
const offlineStatusText = document.getElementById('offlineStatusText');
const buildVersionText = document.getElementById('buildVersionText');
const updateAvailableRow = document.getElementById('updateAvailableRow');
const updateNowButton = document.getElementById('updateNowButton');
const checkForUpdatesButton = document.getElementById('checkForUpdatesButton');
const installButton = document.getElementById('installButton');
const installInfoDialogEl = document.getElementById('installInfoDialog');
const installInfoBackdropEl = document.getElementById('installInfoBackdrop');
const installInfoCloseButton = document.getElementById('installInfoCloseButton');

// ---- A centered, in-page confirm dialog standing in for window.confirm(), which shows as
// a separate browser-chrome popup rather than anything styled like the rest of the app. ----

// Resolves to 'confirm' (OK), 'cancel' (the Cancel button - an explicit "no"), 'third' (the
// optional extra button - see showThirdButton), or 'dismiss' (the backdrop - the user just
// tapped away rather than actually answering). Most callers only care about confirm-vs-not
// and can treat cancel/dismiss the same; maybeOfferNewDeal is the one place the distinction
// matters, since only an explicit "no" should stop it from asking again later.
// The backdrop dismiss is guarded by createArmedAction (see flashNoMove's neighborhood below)
// rather than firing on the very first click - a hurried tap near the dialog's edge is easy
// to land there by accident, and losing in-progress state to that is worse than a tap doing
// nothing the first time.
function showConfirm(message, { showThirdButton = false } = {}) {
  return new Promise((resolve) => {
    confirmMessageEl.textContent = message;
    confirmDialogEl.hidden = false;
    confirmBackdropEl.hidden = false;
    confirmThirdButton.hidden = !showThirdButton;

    function settle(result) {
      confirmDialogEl.hidden = true;
      confirmBackdropEl.hidden = true;
      confirmOkButton.removeEventListener('click', onOk);
      confirmCancelButton.removeEventListener('click', onCancel);
      confirmThirdButton.removeEventListener('click', onThird);
      confirmBackdropEl.removeEventListener('click', onBackdropClick);
      resolve(result);
    }
    function onOk() { settle('confirm'); }
    function onCancel() { settle('cancel'); }
    function onThird() { settle('third'); }
    const onBackdropClick = createArmedAction(() => flashArmPulse(confirmDialogEl), () => settle('dismiss'));

    confirmOkButton.addEventListener('click', onOk);
    confirmCancelButton.addEventListener('click', onCancel);
    if (showThirdButton) confirmThirdButton.addEventListener('click', onThird);
    confirmBackdropEl.addEventListener('click', onBackdropClick);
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
    // Corrupt storage, private browsing, quota, etc. - localStorage failures throughout this
    // file all fail silently the same way, since nothing here is ever critical to gameplay.
    return null;
  }
}

// Applies a previously-saved settings object to the live UI state, before the first render.
function applySavedDefaults(saved) {
  if (saved.appearance) appearance = { ...appearance, ...saved.appearance };
  if (saved.hotkeys) hotkeys = { ...hotkeys, ...saved.hotkeys };
  if (saved.rules) {
    suitCountSelect.value = String(saved.rules.suitCount);
    allowEmptyDealCheckbox.checked = Boolean(saved.rules.allowDealOnEmptyColumn);
  }
  difficultyEnabled = Boolean(saved.difficultyEnabled);
  difficultyEnabledCheckbox.checked = difficultyEnabled;
  difficultySliderRow.hidden = !difficultyEnabled;
  if (Number.isFinite(saved.difficultySliderValue)) difficultySliderValue = saved.difficultySliderValue;
  difficultySlider.value = String(difficultySliderValue);
  updateDifficultySliderFill();
  undoHotkeyButton.textContent = hotkeys.undo.toUpperCase();
  hintHotkeyButton.textContent = hotkeys.hint.toUpperCase();
}

function saveCurrentAsDefault() {
  const saved = { appearance, hotkeys, rules: currentRuleSelections(), difficultyEnabled, difficultySliderValue };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
    const original = saveDefaultsButton.textContent;
    saveDefaultsButton.textContent = 'Saved!';
    setTimeout(() => { saveDefaultsButton.textContent = original; }, 1200);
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
// every past board in the game just to record one more second. See persistElapsedSeconds/
// maybeStartTimerTick for how often this actually gets written, and loadSavedGameSession for
// how a mismatched seed (an old game's clock next to a newer game's position) gets ignored
// instead of carried over.
const ELAPSED_STORAGE_KEY = 'spiderSolitaire.elapsedSeconds.v1';

// Full save: current position, the whole undo stack, and the known solution (if any) - called
// after every committed move, deal, undo, restart, new game, and rule change (anywhere render()
// already runs). Deliberately excludes elapsedSeconds; see ELAPSED_STORAGE_KEY above.
function persistGameSession() {
  try {
    localStorage.setItem(GAME_SESSION_STORAGE_KEY, JSON.stringify({ gameState, history, knownSolution }));
  } catch {
    // Same silent-fail reasoning as loadSavedDefaults above - resuming next time just won't
    // be possible.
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
    const raw = localStorage.getItem(GAME_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    // Minimal shape + version check - a corrupt, outdated-format, or pre-version entry is
    // treated as "nothing to resume" rather than risking handing a malformed or
    // differently-shaped state to the engine.
    if (!saved || !Array.isArray(saved.gameState?.columns) || !Array.isArray(saved.gameState?.stock)) return null;
    if (saved.gameState.version !== GAME_STATE_VERSION) return null;
    if (!Array.isArray(saved.history)) return null;
    // Lenient, unlike the checks above - a malformed/missing knownSolution just means no
    // solution to show if the player gets stuck, not a reason to discard the whole session.
    if (!Array.isArray(saved.knownSolution?.winningPath)) saved.knownSolution = null;
    saved.elapsedSeconds = 0;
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
  } catch {
    return null;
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
  const suitCount = Number(suitCountSelect.value);
  const allowDealOnEmptyColumn = allowEmptyDealCheckbox.checked;
  return { suitCount, allowDealOnEmptyColumn };
}

// Unlike suit count (which can't change without a whole new deck/shuffle, so it's New-Game
// only), this rule is just a permission check - safe to apply to the game already in
// progress immediately, the same way appearance settings do.
function onAllowEmptyDealChange() {
  if (!gameState) return;
  gameState = { ...gameState, rules: { ...gameState.rules, allowDealOnEmptyColumn: allowEmptyDealCheckbox.checked } };
  render();
}

// Only affects which deal New Game picks next, not the game already in progress. Turning it
// off stops the background worker outright (see setDifficultyMode); turning it on doesn't
// eagerly search anything itself - the next New Game's pickDealForDifficulty call is what
// actually discovers whether anything needs replacing.
function onDifficultyEnabledChange() {
  difficultyEnabled = difficultyEnabledCheckbox.checked;
  difficultySliderRow.hidden = !difficultyEnabled;
  setDifficultyMode(difficultyEnabled);
}

// ---- Difficulty pool debug overlay (Settings checkbox, or ?diffDebug=1 for a quick link) -
// pure introspection of engine/difficultyDealCache.js's pools/baseline and
// solvableDealManager.js's own live scheduling state (see getPoolStats/getReplenishStatus) -
// toggling this never changes what the background worker actually does, same as the old
// live-trainer debug overlay this one's modeled on (see Reference/Examples/
// Spider_Live_Trainer for that one's own fuller design). ----
let difficultyDebugFlag = new URLSearchParams(location.search).get('diffDebug') === '1';
let difficultyDebugEl = null;
let difficultyDebugIntervalHandle = null;

function ensureDifficultyDebugOverlay() {
  if (difficultyDebugEl) return difficultyDebugEl;
  const el = document.createElement('pre');
  el.id = 'difficultyDebugOverlay';
  Object.assign(el.style, {
    position: 'fixed', top: '0', left: '0', zIndex: '9999',
    margin: '0', padding: '0.5rem 0.75rem',
    maxWidth: '48ch', maxHeight: '100vh', overflowY: 'auto', overflowX: 'hidden',
    background: 'rgba(0, 0, 0, 0.7)', color: '#9fd3e3',
    font: '11px/1.4 ui-monospace, Menlo, Consolas, monospace',
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
    pointerEvents: 'none', // just a readout - never blocks interacting with the board under it
  });
  document.body.appendChild(el);
  difficultyDebugEl = el;
  return el;
}

function formatBand(label, band) {
  return band.excluded ? `${label} excluded` : `${label} ${band.count}/${band.target}`;
}

function renderDifficultyDebugOverlay() {
  ensureDifficultyDebugOverlay();
  const stats = getPoolStats();
  const status = getReplenishStatus();
  const lines = [
    'DIFFICULTY POOL DEBUG',
    `mode: ${status.difficultyModeOn ? 'on' : 'off'}   baseline: ${stats.hasBaseline ? 'recorded' : 'none yet (fallback floor)'}`,
    '',
  ];
  lines.push(status.currentAsk
    ? `asking: suit=${status.currentAsk.suitCount}  slider=${status.currentAsk.sliderValue}  (band ${Math.min(3, Math.floor(status.currentAsk.sliderValue / 25))})`
    : 'asking: nothing yet - no New Game taken under difficulty mode this session');
  if (status.searching) {
    lines.push(`worker: searching suit=${status.searching.suitCount}  (${(status.searching.elapsedMs / 1000).toFixed(1)}s so far)`);
  } else if (status.cooldownMsRemaining != null) {
    lines.push(`worker: cooling down - ${(status.cooldownMsRemaining / 1000).toFixed(1)}s until next check`);
  } else {
    lines.push('worker: idle');
  }
  lines.push('');
  for (const suitCount of [1, 2, 4]) {
    const s = stats.suitCounts[suitCount];
    lines.push(`suit ${suitCount}  ${s.verifiedBands.map((b, i) => formatBand(`b${i}`, b)).join('  ')}`);
    lines.push(`        unverified ${s.unverified.excluded ? 'excluded' : `${s.unverified.count}/${s.unverified.target}`}`);
  }
  difficultyDebugEl.textContent = lines.join('\n');
}

function onDifficultyDebugChange() {
  difficultyDebugFlag = difficultyDebugCheckbox.checked;
  if (!difficultyDebugFlag) {
    if (difficultyDebugIntervalHandle) clearInterval(difficultyDebugIntervalHandle);
    difficultyDebugIntervalHandle = null;
    difficultyDebugEl?.remove();
    difficultyDebugEl = null;
    return;
  }
  renderDifficultyDebugOverlay();
  difficultyDebugIntervalHandle = setInterval(renderDifficultyDebugOverlay, 500);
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

const DIFFICULTY_HARD_HEX = '#260638'; // keep in sync with --difficulty-hard in styles.css

// Paints the slider's own fill (left of the thumb) as one solid color that shifts from brass
// to deep purple as the value rises, rather than a fixed gradient sitting under the thumb -
// see the --fill-color/--fill-percent custom properties in styles.css. Square-rooting the
// 0-1 position biases the ramp so purple shows up well before the slider actually reaches its
// hard end, rather than only reading as purple right at the last stretch.
function updateDifficultySliderFill() {
  const percent = Number(difficultySlider.value);
  const brassHex = getComputedStyle(document.documentElement).getPropertyValue('--brass').trim();
  const t = Math.sqrt(percent / 100);
  difficultySlider.style.setProperty('--fill-color', mixHexColor(brassHex, DIFFICULTY_HARD_HEX, t));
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

// `skipConfirm` lets maybeOfferNewDeal start a fresh deal without asking "are you sure" twice -
// it's already the answer to a more specific question ("new deal, since you're stuck?").
async function startNewGame({ skipConfirm = false } = {}) {
  cancelSolutionReplay();
  flushPendingRunCompletion();
  const hasUnfinishedProgress = gameState && !isWon(gameState) && history.length > 0;
  if (hasUnfinishedProgress && !skipConfirm) {
    const answer = await showConfirm('Start a new game?\nThe current one will be closed.');
    if (answer !== 'confirm') return;
  }
  // The game being left just now is the one whose outcome calibrates the NEXT difficulty-mode
  // pick - record it before asking for that pick. Only when it was itself dealt under
  // difficulty mode; a plain random deal's outcome isn't a difficulty signal.
  if (difficultyEnabled && gameState) recordDifficultyOutcome(isWon(gameState));
  const rules = currentRuleSelections();
  // When on, try the difficulty pools first - a miss (nothing ready yet at this slider
  // position for this suit count) falls back to an ordinary random deal silently, same as if
  // the option were off; see solvableDealManager.js for how the pools get refilled in the
  // background, how the slider maps to a verified vs. unverified pick, and how
  // adjustedSliderValue quietly nudges the target by the player's recent win/loss streak
  // without ever changing the slider's own displayed value.
  const picked = difficultyEnabled ? pickDealForDifficulty(rules.suitCount, adjustedSliderValue(difficultySliderValue)) : null;
  // Unverified entries carry the real deck-shuffle seed as `seed` (see solvabilityWorker.js).
  // Verified entries don't - their own `dealSeed` is an unrelated integer (the search's own
  // branch-order RNG seed, not spiderEngine's shuffle seed); the real shuffle seed for those
  // only survives inside the certificate itself. Using the wrong one here deals a board that
  // doesn't match the certificate at all, breaking Show Solution for every verified pick.
  const pickedSeed = picked?.certificate ? picked.certificate.initialState.seed : picked?.seed;
  gameState = picked ? createGame(pickedSeed, rules) : createGame(randomSeed(), rules);
  // Only a VERIFIED pick carries a certificate - an unverified one (the hardest end of the
  // slider) was never actually solved, so there's genuinely no known solution to offer for it.
  knownSolution = picked?.certificate ? { winningPath: picked.certificate.moves } : null;
  history = [];
  suppressStuckPrompt = false;
  stopTimerTick();
  elapsedSeconds = 0;
  animateInitialDeal();
}

async function restartGame() {
  if (!gameState) return;
  cancelSolutionReplay();
  flushPendingRunCompletion();
  const answer = await showConfirm('Restart this deal from the very beginning?');
  if (answer !== 'confirm') return;
  gameState = createGame(gameState.seed, gameState.rules);
  // knownSolution deliberately untouched - same seed/rules, so any path already found for
  // this deal is still exactly as valid as it was before the restart.
  history = [];
  suppressStuckPrompt = false;
  stopTimerTick();
  elapsedSeconds = 0;
  animateInitialDeal();
}

// Surfaces the stuck state as an actual question rather than leaving it to the easy-to-miss
// status-bar text alone. Offers a fresh (differently-shuffled) deal rather than a replay of
// this exact one - Restart is still there in the toolbar for anyone who'd rather retry this
// same deal. Only ever asks once per game - an explicit "keep playing" (the Cancel button)
// holds until the next new game or restart (see suppressStuckPrompt). Just tapping away from
// the dialog (the backdrop) isn't that same explicit answer, though - it doesn't suppress
// anything, so the prompt comes back the next time something changes.
async function maybeOfferNewDeal() {
  if (suppressStuckPrompt || stuckPromptOpen) return;
  stuckPromptOpen = true;
  const answer = await showConfirm('No more productive moves or deals available.\nStart a new deal?', {
    showThirdButton: Boolean(knownSolution),
  });
  stuckPromptOpen = false;
  if (answer === 'confirm') {
    startNewGame({ skipConfirm: true });
  } else if (answer === 'cancel') {
    suppressStuckPrompt = true;
  } else if (answer === 'third') {
    playKnownSolution();
  }
}

// ---- "Show Solution": restarts the stuck deal and lets the player step through the real
// winning path the background solver already found for it (see
// knownSolution/solvableDealManager.js) with a play/pause/back/forward transport, grouped
// into human-sized, named strategic beats (engine/strategicGroups.js - "Build Runs",
// "Untangle Suits", etc.) rather than either a static preview (like Hint) or one long
// uncontrollable auto-play. ----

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
function playKnownSolution() {
  if (!knownSolution || solutionReplayState !== 'idle') return;
  flushPendingRunCompletion();
  gameState = createGame(gameState.seed, gameState.rules); // the exact deal the path was verified against
  history = [];
  suppressStuckPrompt = false;
  stopTimerTick();
  elapsedSeconds = 0;
  animateInitialDeal();
  knownSolutionSections = groupSolution(solutionSectionEngineAdapter, { initialState: gameState, moves: knownSolution.winningPath });
  solutionMoveIndex = 0;
  solutionReplayState = 'paused';
  showSolutionTransport();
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
    commitMove(knownSolution.winningPath[index]);
  } catch {
    // Defensive only - e.g. the empty-column-deal rule getting flipped mid-replay (everything
    // stays clickable during playback by design - see onBoardPointerDown) could in theory
    // invalidate a later step. Stop cleanly rather than throw out of a timer callback.
    finishSolutionReplay();
    return;
  }
  solutionMoveIndex = index + 1;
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
  if (solutionReplayState !== 'paused') return;
  solutionReplayState = 'playing';
  updateSolutionTransportUI();
  const delay = isSolutionSectionStart(solutionMoveIndex) ? SOLUTION_SECTION_PAUSE_MS : SOLUTION_REPLAY_STEP_MS;
  solutionReplayTimeoutHandle = setTimeout(() => advanceSolutionReplay(undefined), delay);
}

// The transport's center button, when currently showing "pause" - stops wherever playback
// currently is, same as any ordinary pause.
function pauseSolutionReplay() {
  if (solutionReplayState !== 'playing') return;
  solutionReplayState = 'paused';
  if (solutionReplayTimeoutHandle !== null) {
    clearTimeout(solutionReplayTimeoutHandle);
    solutionReplayTimeoutHandle = null;
  }
  updateSolutionTransportUI();
}

function toggleSolutionPlayPause() {
  if (solutionReplayState === 'playing') pauseSolutionReplay();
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
  solutionReplayState = 'idle';
  solutionReplayTimeoutHandle = null;
  hideSolutionTransport();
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
  hideSolutionTransport();
}

// Swaps Undo/Hint out for the transport the moment a replay starts (see playKnownSolution) -
// neither does anything useful while one's up.
function showSolutionTransport() {
  undoButton.hidden = true;
  hintButton.hidden = true;
  solutionTransportEl.hidden = false;
  updateSolutionTransportUI();
}

// And swaps them back whenever the replay goes idle, whichever way that happened
// (finished, cancelled, or errored).
function hideSolutionTransport() {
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
  const playing = solutionReplayState === 'playing';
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
  solutionBackButton.disabled = solutionReplayState !== 'paused' || atStart;
  solutionForwardButton.disabled = solutionReplayState !== 'paused' || atEnd;

  // Only Next carries a hint - what's about to play, only meaningful while paused (nothing
  // to "step to" mid-play). Play has none of its own since it would say the same thing Next
  // already does. Back doesn't get one either: Back doesn't DO its target group's strategy,
  // it just moves you to before it happened, so naming that group there read as a claim
  // about what pressing Back accomplishes rather than what's coming up next.
  const paused = solutionReplayState === 'paused';
  setSolutionHint(solutionForwardHintEl, paused ? describeSolutionSection(currentSolutionSectionIndex()) : '');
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
  cancelSolutionReplay();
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
function flipCardFromRect(el, fromRect, { durationMs = 200 } = {}) {
  const toRect = el.getBoundingClientRect();
  const dx = fromRect.left - toRect.left;
  const dy = fromRect.top - toRect.top;
  if (dx === 0 && dy === 0) return;
  el.style.visibility = '';
  el.style.zIndex = '30';
  el.style.transition = 'none';
  el.style.transform = `translate(${dx}px, ${dy}px)`;
  el.getBoundingClientRect(); // force a reflow so the "from" position actually paints...
  requestAnimationFrame(() => {
    // ...before this "to" change is what actually gets transitioned.
    el.style.transition = `transform ${durationMs}ms ease-out`;
    el.style.transform = 'translate(0px, 0px)';
  });
  el.addEventListener('transitionend', () => {
    el.style.transition = '';
    el.style.transform = '';
    el.style.zIndex = '';
  }, { once: true });
}

// Flies each just-dealt card in from the stock's position to wherever it actually landed,
// staggered one after another rather than all ten just appearing at once. The real state is
// already applied and interactive by the time this runs - this is purely a visual replay.
function animateDealArrival(dealtCardIds, originRect) {
  if (prefersReducedMotion()) return;
  dealtCardIds.forEach((id, i) => {
    const el = boardEl.querySelector(`.card[data-card-id="${id}"]`);
    if (!el) return; // e.g. it completed a run and was removed again immediately - nothing to animate
    el.style.visibility = 'hidden';
    setTimeout(() => flipCardFromRect(el, originRect, { durationMs: 220 }), i * DEAL_CARD_STAGGER_MS);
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
function animateCardTravel(movingCardIds, applyStateChange) {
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
    if (el) flipCardFromRect(el, oldRect);
  }
}

// ---- Picking the single best destination when a tap or an ambiguous drag must choose one ----

// How many cards long the same-suit, correctly-descending run sitting at a column's exposed
// end already is - counts backward from the last card while the chain stays face-up,
// same-suit, and descending by one (the same test the engine uses to find a movable run's
// start). Used to prefer stacking onto the longest existing suited run when multiple
// destinations would otherwise score the same tier (see scoreDestination).
function exposedSuitedRunLength(column) {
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
function scoreDestination(card, destination) {
  if (destination.length === 0) return 0;
  const runLength = exposedSuitedRunLength(destination);
  const sameSuit = destination[destination.length - 1].suit === card.suit;
  return sameSuit ? 200 + runLength : 100 - runLength;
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
  // Fixed width percentage from the deck's own art proportions (not every deck shares one -
  // see faceDeckRegistry.js), NOT a CSS aspect-ratio/width:auto - see styles.css for why
  // that distinction is what was causing the art to visibly pop in after its own box/shadow.
  const widthPercent = faceDeckArtWidthPercent(appearance.faceDeck);
  return `<img class="cardArt" src="${path}" alt="${card.rank} of ${card.suit}" draggable="false" style="width: ${widthPercent}%" />`;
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
  if (!path) return buildCardBackSvg();
  // Deliberately NOT class="cardArt" - that class is how drag-start tells a face-up (and
  // therefore pickable) card apart from a face-down one.
  return `<img class="cardBackArt" src="${path}" alt="" draggable="false" />`;
}

// Builds one card element (face-up art or back art), tagged with the data click/drag
// handling needs. Overlap spacing itself is applied separately, as an inline marginTop, by
// applyDynamicOverlap - not by anything here.
function buildCardElement(card, column, cardIndex) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.column = String(column);
  el.dataset.cardIndex = String(cardIndex);
  el.dataset.cardId = String(card.id); // stable across renders - how the travel animation finds "the same card" before and after a move
  el.innerHTML = card.faceUp ? cardFaceHtml(card) : cardBackHtml();
  // A face-up card that ISN'T a legal pickup (the suited descending run above it breaks
  // here) is visibly dimmed - purely from what's already on screen, no hidden information.
  if (card.faceUp && !isPickupStart(gameState, column, cardIndex)) {
    el.classList.add('notMovable');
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
// How often the clock itself gets written to disk while ticking - every 1s would mean
// 3600 localStorage writes an hour just to track time passing; losing up to this many
// seconds off the clock on an abrupt close (tab killed, battery dies) is a fine trade for
// that. The visible timerText still updates every second regardless - see renderTimerText
// below - only the disk write is throttled.
const ELAPSED_PERSIST_INTERVAL_S = 20;

function maybeStartTimerTick() {
  if (timerIntervalHandle || !gameState || isWon(gameState) || document.visibilityState !== 'visible') return;
  timerIntervalHandle = setInterval(() => {
    elapsedSeconds += 1;
    renderTimerText();
    if (elapsedSeconds % ELAPSED_PERSIST_INTERVAL_S === 0) persistElapsedSeconds();
  }, 1000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') maybeStartTimerTick();
  else {
    stopTimerTick();
    persistElapsedSeconds(); // capture whatever's accrued right now, rather than waiting for the next periodic tick that won't come while hidden
  }
});

function render() {
  renderBoard();
  renderStock();
  renderCompletedRow();
  const isStuck = renderStatus();
  undoButton.disabled = history.length === 0;
  renderTimerText();
  if (isWon(gameState)) stopTimerTick(); else maybeStartTimerTick();
  persistGameSession();
  if (isStuck) maybeOfferNewDeal();
}

function renderBoard() {
  discardPeekState(); // about to tear down every card element - any peek's elements would be stale/detached, and restoring a doomed element's margin would be pointless anyway
  boardEl.innerHTML = '';
  const columnEls = gameState.columns.map((column, columnIndex) => {
    const columnEl = document.createElement('div');
    columnEl.className = 'column';
    columnEl.dataset.column = String(columnIndex);
    column.forEach((card, cardIndex) => {
      columnEl.appendChild(buildCardElement(card, columnIndex, cardIndex));
    });
    boardEl.appendChild(columnEl);
    return columnEl;
  });
  applyDynamicOverlap(columnEls);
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
function movableRunStartIndex(columnIndex, column) {
  for (let i = 0; i < column.length; i++) {
    if (isPickupStart(gameState, columnIndex, i)) return i;
  }
  return column.length;
}

// A column's face-down cards are always a contiguous prefix (the invariant the engine
// itself maintains) - this just finds where that prefix ends. topGapCount is 0 when the
// movable run is just the one exposed card by itself - nothing covers it, so there's no
// "top of run" gap to protect at all.
function countStepTypes(column, runStartIndex) {
  const faceDownCount = column.findIndex((card) => card.faceUp);
  const fd = faceDownCount < 0 ? 0 : faceDownCount;
  const fu = Math.max(0, column.length - 1 - fd);
  const topGapCount = runStartIndex < column.length - 1 ? 1 : 0;
  const interiorFu = fu - topGapCount;
  return { fd, topGapCount, interiorFu };
}

// The priority cascade this column's spacing follows, in order:
// 1. At full default spacing for every kind of gap, does it already fit? Use that - a short
//    column with room to spare never shrinks anything, top-of-run gap included.
// 2. Keep every face-up gap at its default (maximize it) and let face-down absorb the
//    compression, down to (but not below) face-down's own minimum sliver - identity doesn't
//    matter on a hidden card, only that it's there, so it's the cheapest thing to compress.
// 3. Face-down is maxed out; shrink EVERY face-up gap together, uniformly - top-of-run and
//    interior cards getting the exact same size - down toward the top card's own floor.
//    Nothing is singled out yet: the whole run just gets gradually tighter as one.
// 4. Shrinking uniformly any further would push everything below the top card's floor -
//    hold the top-of-run gap there permanently from this point on, and let interior cards
//    keep absorbing compression alone, well below ordinary legibility (their identity is
//    implied by the run, unlike the top card's).
// 5. Only if even that doesn't fit: breach the top-of-run floor too, rather than let the
//    column run off the bottom of the screen - but never below a tiny absolute floor.
//    Everything else has already been squeezed to its own minimum first, so this should
//    practically never fire.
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
    const neededInterior = (remainingForFaceUp - faceUpTopMin) / interiorFu;
    if (neededInterior >= faceUpInteriorMin) {
      return { faceDownStep, faceUpTopStep: faceUpTopMin, faceUpInteriorStep: neededInterior };
    }
  }
  const faceUpInteriorStep = interiorFu > 0 ? faceUpInteriorMin : faceUpDefault;

  const neededTop = remainingForFaceUp - interiorFu * faceUpInteriorStep;
  return { faceDownStep, faceUpTopStep: Math.max(HARD_FLOOR_PX, neededTop), faceUpInteriorStep };
}

// True when the tableau is currently laid out as two rows of five (the portrait default) -
// in that case each column only has half the vertical space to itself, not the whole board.
function isPortraitTwoRowLayout() {
  return !appearance.portraitSingleRow && window.matchMedia('(orientation: portrait)').matches;
}

const BOARD_BOTTOM_MARGIN_PX = 16; // a little breathing room above the floating Undo/Hint row

// Applies computeColumnSteps()'s result to every column's actual card spacing. Deliberately
// computed per column: a long pile compresses on its own, but a short column next to it
// keeps its normal spacing rather than shrinking just because some other pile is tall.
function applyDynamicOverlap(columnEls) {
  const widthSample = columnEls.find((el) => el.children.length > 0) || columnEls[0];
  if (!widthSample) return;
  const columnWidth = widthSample.getBoundingClientRect().width;
  if (!columnWidth) return;
  const cardHeight = columnWidth * (280 / 200);

  const boardTop = boardEl.getBoundingClientRect().top;
  let availableHeight;
  if (isPortraitTwoRowLayout()) {
    // The row1/row2 boundary is a FIXED point - always exactly halfway between the top of
    // the tableau and the top of the floating Undo button - rather than wherever row 1's
    // own content happens to end. Setting the grid's row tracks to that same fixed height
    // (instead of leaving them to size themselves off content) is what locks it in place;
    // from there, only each row's own card compression (computeColumnSteps) adapts as its
    // stacks get longer, never the boundary itself.
    const undoTop = undoButton.getBoundingClientRect().top;
    const rowGapPx = parseFloat(getComputedStyle(boardEl).rowGap) || 0;
    const totalAvailable = undoTop - boardTop - BOARD_BOTTOM_MARGIN_PX;
    const half = Math.max(cardHeight, (totalAvailable - rowGapPx) / 2);
    boardEl.style.gridTemplateRows = `${half}px ${half}px`;
    availableHeight = half;
  } else {
    boardEl.style.gridTemplateRows = '';
    availableHeight = Math.max(cardHeight, window.innerHeight - boardTop - BOARD_BOTTOM_MARGIN_PX);
  }
  const availableExtra = availableHeight - cardHeight;

  columnLayoutMetrics = columnEls.map((columnEl, columnIndex) => {
    const column = gameState.columns[columnIndex];
    const runStartIndex = movableRunStartIndex(columnIndex, column);
    const { faceDownStep, faceUpTopStep, faceUpInteriorStep } = computeColumnSteps(column, cardHeight, availableExtra, runStartIndex);

    Array.from(columnEl.children).forEach((cardEl, cardIndex) => {
      if (cardIndex === 0) {
        cardEl.style.marginTop = '0px';
        return;
      }
      let step;
      if (!column[cardIndex - 1].faceUp) {
        step = faceDownStep;
      } else if (cardIndex === runStartIndex + 1) {
        step = faceUpTopStep; // the one gap that exposes the run's own top card
      } else {
        step = faceUpInteriorStep;
      }
      cardEl.style.marginTop = `${step - cardHeight}px`;
    });

    return faceUpTopStep;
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
  // #dealLabel's CSS pins its right edge to the stock's own (stable) right edge; its left
  // edge is pushed out here, per render, to match however far the fanned layers currently
  // extend - so the label is centered on the whole visible stack, not just the frontmost card.
  const fanWidth = Math.max(0, dealsRemaining - 1) * stepPx;
  dealLabelEl.style.left = `${-fanWidth}px`;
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
      slot.innerHTML = `<img src="${cardArtPath(appearance.faceDeck, 1, suit)}" alt="${suit} completed" />`;
    }
    completedRowEl.appendChild(slot);
  }
}

// Returns whether the game is stuck - render() uses this to decide whether to actively offer
// a restart, beyond just this passive status text. "Stuck" means no PRODUCTIVE move is
// reachable, not just "no legal move exists" - see hasProductiveMoveAvailable for why those
// two aren't the same thing (a closed cycle of legal-but-pointless moves, e.g. a jack endlessly
// shuffling between two queens, is just as stuck even though legalMoves(gameState) isn't empty).
function renderStatus() {
  if (isWon(gameState)) {
    statusEl.textContent = 'You win!';
    statusEl.className = 'status won';
    return false;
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

function handleCardTap(columnIndex, cardIndex) {
  if (cardIndex === null) return; // tapped empty space - nothing to pick up
  const tappedCard = gameState.columns[columnIndex][cardIndex];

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
    const moveIndex = (lastAutoMove.moveIndex + 1) % lastAutoMove.candidateMoves.length;
    history.pop(); // drop the move being cycled away from - commitMove below re-pushes the same pre-move state
    gameState = lastAutoMove.preMoveState;
    commitMove(lastAutoMove.candidateMoves[moveIndex]);
    lastAutoMove = { ...lastAutoMove, moveIndex };
    return;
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
    if (!cardHasPeekableCover(columnIndex, cardIndex)) {
      flashNoLegalMove(columnIndex, cardIndex);
    }
    return;
  }
  const preMoveState = gameState;
  const best = pickBestMove(gameState, candidateMoves);
  commitMove(best);
  lastAutoMove = { cardId: tappedCard.id, preMoveState, candidateMoves, moveIndex: candidateMoves.indexOf(best) };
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
  const dealMove = legalMoves(gameState).find((m) => m.type === 'deal');
  if (dealMove) {
    commitMove(dealMove);
  } else {
    // Most commonly: a column is empty and "allow dealing onto an empty column" is off -
    // the same shake as any other blocked tap, instead of silently doing nothing.
    flashNoMove(stockEl);
  }
}

// ---- "Peek": pressing any buried card - movable or not - temporarily opens up the gap
// before the card covering it to its default, uncompressed size - exactly as if the stack
// only had a few cards in it - rather than floating a scaled copy over whatever still covers
// it. Every card after that point shifts down with it, in normal flow, which also means the
// rest of the stack is briefly less compressed, making each of those easier to individually
// hover onto in turn. Holding and sliding across other such cards swaps the peek to follow
// the pointer, like a finger dragged across a hand of real cards to read them one at a time.
// A movable card's peek is only ever a "before the drag" moment, though: the instant the
// pointer actually crosses the drag threshold on one, onBoardPointerMove clears the peek and
// hands off to a real drag, whose own ghost already shows the card clearly. ----

const PEEK_LINGER_MS = 500; // how long a peek stays open after release - long enough for a quick tap's peek to actually be read, not just flash

let peekState = null; // { peekedEl, coveringEl, originalMarginTop } - null whenever nothing's being peeked
let peekLingerTimeout = null;

// Whether a peek could ever do anything useful here: face-up, with another card actually
// covering it. Deliberately NOT restricted to not-currently-movable cards - a genuinely
// movable card gets the exact same "let me see it" moment during the hold before the drag
// threshold is crossed (see onBoardPointerMove, which already clears the peek and hands off
// to a real drag the instant one actually starts). The exposed/last card of a column has
// nothing covering it - there'd be no gap for a peek to open - so it's excluded here too,
// the same as a tap on it with nowhere to go still falls through to the ordinary shake.
function cardHasPeekableCover(columnIndex, cardIndex) {
  const column = gameState.columns[columnIndex];
  const card = column?.[cardIndex];
  if (!(card && card.faceUp && cardIndex + 1 < column.length)) return false;
  // See peekWouldOpenRoom (defined below, but hoisting makes it safe to call here): a cover
  // that's already revealed at least as much as a peek would open it up to has nothing left
  // for a peek to usefully do.
  return peekWouldOpenRoom(columnIndex, cardIndex);
}

function isPeekableCard(cardEl, columnIndex, cardIndex) {
  if (!cardEl || columnIndex === null || cardIndex === null || Number.isNaN(cardIndex)) return false;
  return cardHasPeekableCover(columnIndex, cardIndex);
}

// The gap a card of this type would get at full, uncompressed default spacing (the same
// fractions computeColumnSteps falls back from, not whatever compressed value it actually
// landed on) - this is what "a few cards on the stack" spacing looks like.
const PEEK_EXPANSION_FACTOR = 1; // how much of the way to the full, uncompressed default gap a peek actually opens to

function defaultOverlapMarginTopPx(cardEl, faceUp) {
  // Measured from the .column's own box, not cardEl's - same reference applyDynamicOverlap
  // uses for every other margin-top on the board. cardEl itself is 10% bigger on screen
  // (".column .card" in styles.css), so measuring it directly would judge "is this worth
  // opening further?" on a different ruler than the one that set the current margin in the
  // first place - the two margins being compared need to come from the same ruler, or
  // comparing them at all doesn't mean anything, regardless of which ruler either used.
  const columnWidth = cardEl.closest('.column').getBoundingClientRect().width;
  const cardHeight = columnWidth * (280 / 200);
  const fraction = (faceUp ? FACE_UP_DEFAULT_FRACTION : FACE_DOWN_DEFAULT_FRACTION) * PEEK_EXPANSION_FACTOR;
  return cardHeight * fraction - cardHeight;
}

// A peek is only useful if it would actually open up MORE room than the covering card
// already has. applyDynamicOverlap only ever compresses a card BELOW its own uncompressed
// default (never past it - see computeColumnSteps's priority cascade, which only shrinks a
// gap when the column doesn't fit at full spacing) - so a card already sitting at or beyond
// the peek's own (smaller, 75%-of-default) target gets no benefit from "opening up to" that
// target. Applying it anyway would shrink an already-more-open gap down to the peek's
// target, visibly scrunching the card instead of revealing more of it. Margins here are
// negative (more negative = more overlap/less revealed), so "already revealed enough" means
// the current margin is already greater than (less negative than) the peek's target.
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

// Undoes whatever peekState is currently holding open, restoring the covering card's actual
// (possibly still-compressed) spacing - the normal end of a peek. Doesn't touch the DOM at
// all if nothing's open, so it's always safe to call speculatively.
function clearPeek() {
  if (!peekState) return;
  peekState.coveringEl.style.marginTop = peekState.originalMarginTop;
  peekState.coveringEl.classList.remove('peekMakingRoom');
  peekState = null;
}

// Discards any peek state without trying to restore it - for when the cards themselves are
// about to be torn down anyway (a fresh renderBoard), where restoring a soon-to-be-deleted
// element's margin would be pointless and the elements may already be stale.
function discardPeekState() {
  if (peekLingerTimeout) {
    clearTimeout(peekLingerTimeout);
    peekLingerTimeout = null;
  }
  peekState = null;
}

// Swaps the peek to the given card (or clears it entirely for `null`) - immediately, no
// lingering, since this is only ever called while the pointer is still actively down and
// moving. `columnIndex`/`cardIndex` are only needed when opening a new peek.
function setPeekingElement(cardEl, columnIndex, cardIndex) {
  if (peekLingerTimeout) {
    clearTimeout(peekLingerTimeout);
    peekLingerTimeout = null;
  }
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
  peekLingerTimeout = setTimeout(() => {
    clearPeek();
    peekLingerTimeout = null;
  }, PEEK_LINGER_MS);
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

const HINT_TRAVEL_MS = 160;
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
  hintAnimating = false;
  hintCleanupCurrent?.();
  hintCleanupCurrent = null;
}

// Demonstrates one move (there and back), then calls onDone - the caller chains these to
// play a whole list in sequence.
function animateHintMove(move, onDone) {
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
      if (hintCancelled) return;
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

  requestAnimationFrame(() => {
    if (hintCancelled) return;
    ghost.style.transition = `left ${HINT_TRAVEL_MS}ms ease-in-out, top ${HINT_TRAVEL_MS}ms ease-in-out`;
    ghost.style.left = `${target.left}px`;
    ghost.style.top = `${target.top}px`;
  });
  setTimeout(() => {
    if (hintCancelled) return;
    ghost.style.left = `${startRect.left}px`;
    ghost.style.top = `${startRect.top}px`;
    setTimeout(() => {
      if (hintCancelled) return;
      hintCleanupCurrent();
      hintCleanupCurrent = null;
      onDone();
    }, HINT_TRAVEL_MS);
  }, HINT_TRAVEL_MS + HINT_HOLD_MS);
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

function showHint() {
  if (hintAnimating) return; // a sequence is already playing - let it finish
  const moves = filterHintMoves(legalMoves(gameState).filter((m) => m.type === 'move'));
  if (moves.length === 0) {
    flashNoMove(document.getElementById('hintButton'));
    return; // genuinely nothing to demonstrate right now
  }
  hintAnimating = true;
  hintCancelled = false;
  playHintSequence(moves, 0);
}

// x = column's horizontal center (column widths are uniform, so this is stable); y = the
// column's top edge rather than its vertical center, since content height (card count)
// varies column to column but every column in the same grid row shares the same top - a
// clean row discriminator in the two-row portrait layout.
function columnPosition(columnIndex) {
  const columnEl = boardEl.querySelector(`.column[data-column="${columnIndex}"]`);
  const rect = columnEl.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top, rect };
}

// Picks a legal destination the dragged card has moved MORE than halfway toward - i.e. its
// current position is closer to that column's position than to the origin column's - OR
// it's simply overlapping that column at all (covers adjacent columns, where "more than
// halfway" can be a bigger ask than it should be even though the intent is obvious). Among
// everything that clears either bar, the nearest one wins. Explicitly: "it's easy to undo
// a bad guess, so default to moving it somewhere" rather than snapping back on anything
// short of fully landed.
function resolveDropColumn(ghostEl, fromColumn, candidateColumns) {
  const ghostRect = ghostEl.getBoundingClientRect();
  const ghostX = ghostRect.left + ghostRect.width / 2;
  const ghostY = ghostRect.top;
  const origin = columnPosition(fromColumn);
  const distanceToOrigin = Math.hypot(ghostX - origin.x, ghostY - origin.y);

  let best = null;
  let bestDistance = Infinity;
  for (const columnIndex of candidateColumns) {
    const dest = columnPosition(columnIndex);
    const distanceToDestination = Math.hypot(ghostX - dest.x, ghostY - dest.y);
    const pastTheHalfwayPoint = distanceToDestination < distanceToOrigin;
    const overlapsDestination = ghostRect.left < dest.rect.right && ghostRect.right > dest.rect.left
      && ghostRect.top < dest.rect.bottom && ghostRect.bottom > dest.rect.top;
    if ((pastTheHalfwayPoint || overlapsDestination) && distanceToDestination < bestDistance) {
      bestDistance = distanceToDestination;
      best = columnIndex;
    }
  }
  return best;
}

function onBoardPointerDown(event) {
  // Deliberately NOT an armed/two-tap affordance like the dialog backdrops below - a couple
  // of stray taps on the board while watching a replay (easy to do while thinking you're
  // tapping a transport button) must never be able to cancel it on their own. The only way
  // out of a replay is an explicit action elsewhere (New Game, Restart, letting it finish).
  if (solutionReplayState !== 'idle') return; // a replay is up (playing, paused, or stepping) - the board is fully inert
  if (runCompletionAnimating) return; // showing a transient, not-yet-committed board - too brief a window to need the arm/cancel treatment above

  const cardEl = event.target.closest('.card');
  const columnEl = event.target.closest('.column');
  if (!columnEl) return;

  cancelHintSequence(); // the player is interacting with the board now - the demo's done its job

  const column = Number(columnEl.dataset.column);
  const cardIndex = cardEl ? Number(cardEl.dataset.cardIndex) : null;
  // Only a face-up card (never empty space on a non-empty column, never a face-down card)
  // can start a drag; tapping empty space is still handled, just with no drag possible.
  const dragCandidateEl = cardEl && cardEl.querySelector('.cardArt') ? cardEl : null;

  if (isPeekableCard(cardEl, column, cardIndex)) setPeekingElement(cardEl, column, cardIndex);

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
    // Tracks whichever card is currently hovered, and where the pointer was the moment it
    // started hovering THAT one specifically - see onBoardPointerMove's horizontal-dominance
    // check, which measures from here rather than from startX/startY. Sliding down a column
    // to reach a card already spends plenty of vertical distance from the original press;
    // measuring from the original press would mean that descent counts against a later
    // sideways move forever, even once the pointer isn't going anywhere but sideways anymore.
    hoveredEl: cardEl,
    hoverOriginX: event.clientX,
    hoverOriginY: event.clientY,
  };
  pendingPointer.captureEl.setPointerCapture(event.pointerId);
  pendingPointer.captureEl.addEventListener('pointermove', onBoardPointerMove);
  pendingPointer.captureEl.addEventListener('pointerup', onBoardPointerUp);
  pendingPointer.captureEl.addEventListener('pointercancel', onBoardPointerCancel);
}

// Actually starts a real drag for the given pickup, building the ghost and hiding the
// originals - shared by both ways a drag can begin (pressed directly on a movable card, or
// slid from an invalid one onto a movable one - see onBoardPointerMove). Updates
// pending.column/cardIndex to match, since the second case picks up a different card than
// whatever was originally pressed. Deliberately doesn't touch any open peek: the gap it
// opened stays open for the whole drag rather than snapping shut right as it starts; a
// successful drop re-renders everything fresh anyway (discardPeekState in renderBoard), and a
// failed one explicitly closes it back up in animateGhostReturn, once the original cards are
// actually visible again to close it against.
function beginDrag(pending, column, cardIndex, event) {
  pending.column = column;
  pending.cardIndex = cardIndex;
  const columnEl = boardEl.querySelector(`.column[data-column="${column}"]`);
  const cardElements = cardRunCardElements(columnEl, cardIndex);
  const originRect = cardElements[0].getBoundingClientRect(); // remembered so an invalid drop can animate smoothly back to it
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
  if (!pending || !pending.dragCandidateEl) return;

  const dx = event.clientX - pending.startX;
  const dy = event.clientY - pending.startY;

  if (!pending.dragging) {
    // Follows the pointer across whatever not-currently-movable card is under it right now,
    // independent of the drag-threshold check below - a held-down press can slide across
    // several such cards, each one taking its turn being expanded, without ever moving far
    // enough (or onto a genuinely movable card) to trigger a real drag.
    const hoveredCardEl = document.elementFromPoint(event.clientX, event.clientY)?.closest('.card');
    let hoveredColumn = null;
    let hoveredCardIndex = null;
    if (hoveredCardEl) {
      const hoveredColumnEl = hoveredCardEl.closest('.column');
      hoveredColumn = hoveredColumnEl ? Number(hoveredColumnEl.dataset.column) : null;
      hoveredCardIndex = Number(hoveredCardEl.dataset.cardIndex);
      if (isPeekableCard(hoveredCardEl, hoveredColumn, hoveredCardIndex)) setPeekingElement(hoveredCardEl, hoveredColumn, hoveredCardIndex);
    }
    // Resets the "how far has the pointer moved horizontally" reference every time what's
    // actually under it changes - see the comment on hoveredEl/hoverOriginX/Y in
    // onBoardPointerDown for why this has to be separate from startX/startY.
    if (hoveredCardEl !== pending.hoveredEl) {
      pending.hoveredEl = hoveredCardEl;
      pending.hoverOriginX = event.clientX;
      pending.hoverOriginY = event.clientY;
    }

    // Any valid run can be picked up and dragged, even if nothing currently accepts it -
    // it'll just snap back on drop. Refusing to even start the drag felt like nothing
    // happened at all, which is worse than letting the player try and see it bounce back.
    if (isPickupStart(gameState, pending.column, pending.cardIndex)) {
      // Pressed directly on a movable card - the classic, simple feel: any sufficiently far
      // move in any direction is a drag, exactly as it always was.
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      beginDrag(pending, pending.column, pending.cardIndex, event);
    } else if (
      hoveredCardEl
      && hoveredColumn !== null
      && isPickupStart(gameState, hoveredColumn, hoveredCardIndex)
      && Math.abs(event.clientX - pending.hoverOriginX) >= DRAG_THRESHOLD_PX
      && Math.abs(event.clientX - pending.hoverOriginX) >= Math.abs(event.clientY - pending.hoverOriginY)
    ) {
      // Started on a card that couldn't be picked up at all - the only way this becomes a
      // real drag is by sliding onto a DIFFERENT, genuinely movable card nearby (continuing
      // the peek-hop) and then moving clearly sideways FROM THERE, which reads as "actually,
      // drag THIS one" rather than "just scrubbing down the pile to look at things".
      beginDrag(pending, hoveredColumn, hoveredCardIndex, event);
    } else {
      return;
    }
  }

  pending.ghost.style.left = `${event.clientX - pending.grabOffsetX}px`;
  pending.ghost.style.top = `${event.clientY - pending.grabOffsetY}px`;
}

// Shared by both ways a pointer gesture can end (a normal up, or the browser cancelling it
// outright) - releasing capture is wrapped defensively since a cancelled pointer may already
// be invalid by the time this runs.
function detachPointerListeners(pending) {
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
  if (!pending) return;
  detachPointerListeners(pending);
  pendingPointer = null;

  if (pending.dragging) {
    const candidateMoves = legalMoves(gameState).filter(
      (m) => m.type === 'move' && m.from === pending.column && m.cardIndex === pending.cardIndex
    );
    const toColumn = resolveDropColumn(pending.ghost, pending.column, candidateMoves.map((m) => m.to));
    const move = toColumn !== null ? candidateMoves.find((m) => m.to === toColumn) : undefined;
    if (move) {
      pending.ghost.remove();
      commitMove(move, { animate: false });
    } else {
      animateGhostReturn(pending);
    }
    return;
  }

  // Let a peek in progress (if any) linger a moment rather than vanish the instant the
  // finger lifts - even a quick tap should give a real chance to read the card.
  schedulePeekDismiss();
  // No real drag happened (pointer never crossed the threshold) - treat it as a plain tap.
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
}

function onBoardPointerCancel() {
  const pending = pendingPointer;
  if (!pending) return;
  detachPointerListeners(pending);
  if (pending.ghost) pending.ghost.remove();
  pendingPointer = null;
  schedulePeekDismiss();
  render(); // restores visibility on any cards hidden mid-drag
}

// ---- Settings panel + hotkeys ----

function openSettings() {
  settingsPanelEl.hidden = false;
  settingsBackdropEl.hidden = false;
  settingsButton.setAttribute('aria-expanded', 'true');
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
// and the button that should reflect it - generalized so Undo and Hint (and future
// actions) share one listening/rebinding mechanism instead of each duplicating it.
let listeningForHotkeyAction = null;
const HOTKEY_BUTTONS = { undo: undoHotkeyButton, hint: hintHotkeyButton };
const HOTKEY_ACTIONS = { undo, hint: showHint };

function closeSettings() {
  settingsPanelEl.hidden = true;
  settingsBackdropEl.hidden = true;
  settingsButton.setAttribute('aria-expanded', 'false');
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
  backSelect.value = appearance.back;
  handednessSelect.value = appearance.handedness;
  portraitSingleRowCheckbox.checked = appearance.portraitSingleRow;
  reducedMotionCheckbox.checked = appearance.reducedMotion;
  showTimerCheckbox.checked = appearance.showTimer;
}

// Syncs every appearance choice that's expressed as a root data-attribute (rather than
// reflowing card art) onto <html> - background colors, which hand is "primary", and whether
// portrait splits into two rows. Called on load and whenever any of those change.
function applyRootAttributes() {
  document.documentElement.dataset.background = appearance.background;
  document.documentElement.dataset.handedness = appearance.handedness;
  document.documentElement.dataset.portraitLayout = appearance.portraitSingleRow ? 'single' : 'split';
  timerTextEl.hidden = !appearance.showTimer;
}

function onBackgroundChange() {
  appearance = { ...appearance, background: backgroundSelect.value };
  applyRootAttributes();
}

function onFaceDeckChange() {
  appearance = { ...appearance, faceDeck: faceDeckSelect.value };
  render();
}

function onBackChange() {
  appearance = { ...appearance, back: backSelect.value };
  render();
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
}

function closeInstallInfo() {
  installInfoDialogEl.hidden = true;
  installInfoBackdropEl.hidden = true;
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

// Asks the service worker that's ACTUALLY in control right now what version it is, rather
// than trusting window.PRECACHE_VERSION (this page's own script tag - frozen at whatever
// moment this exact page loaded it, which can go stale if the controller later changes
// without this page itself reloading, e.g. clients.claim() grabbing a second open tab) -
// the one honest way to verify what's really running, instead of inferring it from a
// value that isn't guaranteed to track the live controller.
function queryControllerVersion() {
  return new Promise((resolve) => {
    if (!navigator.serviceWorker.controller) {
      resolve(null);
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => resolve(event.data?.version ?? null);
    navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    setTimeout(() => resolve(null), 1000); // an old/unresponsive worker shouldn't hang this forever
  });
}

async function refreshBuildVersion() {
  if (!('serviceWorker' in navigator)) {
    buildVersionText.textContent = '';
    return;
  }
  const version = await queryControllerVersion();
  buildVersionText.textContent = version ? `Build: ${version}` : '';
}

// True only once the exact set of files the ACTIVE controller precached is actually sitting
// in Cache Storage - not merely "a service worker is active" (install, the step that
// populates the cache, and activate are separate lifecycle events), and keyed off the live
// controller's own version (see queryControllerVersion above) rather than this page's
// possibly-stale window.PRECACHE_VERSION, which would check a cache name that doesn't match
// reality and report "not ready" forever.
async function checkOfflineReady() {
  if (!('caches' in window)) return false;
  try {
    const version = await queryControllerVersion();
    if (!version) return false;
    const cache = await caches.open(`spider-precache-${version}`);
    const keys = await cache.keys();
    return window.PRECACHE_URLS ? keys.length >= window.PRECACHE_URLS.length : keys.length > 0;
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
      if (Date.now() > deadline) return;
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
  await Promise.all([swRegistration.update().catch(() => {}), refreshOfflineStatus()]);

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

  const installing = swRegistration.installing;
  if (!installing) {
    // Nothing started installing - genuinely nothing new to report, but still worth a short
    // pause so "Checking…" doesn't flash by instantly.
    setTimeout(reportUpToDate, MANUAL_UPDATE_CHECK_SETTLE_MS);
    return;
  }
  // update() found a new worker and it's now installing (fetching/caching every asset) -
  // that can genuinely take longer than a couple of seconds on a real network, so wait for
  // it to actually finish (or fail) rather than declaring "up to date" on a fixed timer that
  // can fire while the install is still quietly in progress. 'installed' here is also exactly
  // what the updatefound/statechange listener in registerServiceWorker reacts to by calling
  // showUpdateAvailable - by the time this fires, that's already hidden the button.
  let settled = false;
  const finishOnce = () => {
    if (settled) return;
    settled = true;
    reportUpToDate();
  };
  installing.addEventListener('statechange', () => {
    if (installing.state === 'installed' || installing.state === 'redundant') finishOnce();
  });
  setTimeout(finishOnce, MANUAL_UPDATE_INSTALL_TIMEOUT_MS);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  navigator.serviceWorker.addEventListener('controllerchange', reloadForUpdate);

  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('./service-worker.js');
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
document.getElementById('newGameButton').addEventListener('click', startNewGame);
document.getElementById('restartButton').addEventListener('click', restartGame);
undoButton.addEventListener('click', undo);
solutionBackButton.addEventListener('click', stepSolutionBackward);
solutionPlayPauseButton.addEventListener('click', toggleSolutionPlayPause);
solutionForwardButton.addEventListener('click', stepSolutionForward);
document.getElementById('hintButton').addEventListener('click', showHint);
settingsButton.addEventListener('click', openSettings);
document.getElementById('closeSettingsButton').addEventListener('click', closeSettings);
settingsBackdropEl.addEventListener('click', createArmedAction(() => flashArmPulse(settingsPanelEl), closeSettings));
undoHotkeyButton.addEventListener('click', () => startListeningForHotkey('undo'));
hintHotkeyButton.addEventListener('click', () => startListeningForHotkey('hint'));
window.addEventListener('keydown', onGlobalKeyDown);
backgroundSelect.addEventListener('change', onBackgroundChange);
faceDeckSelect.addEventListener('change', onFaceDeckChange);
backSelect.addEventListener('change', onBackChange);
handednessSelect.addEventListener('change', onHandednessChange);
allowEmptyDealCheckbox.addEventListener('change', onAllowEmptyDealChange);
difficultyEnabledCheckbox.addEventListener('change', onDifficultyEnabledChange);
difficultySlider.addEventListener('input', onDifficultySliderChange);
difficultyDecreaseButton.addEventListener('click', () => nudgeDifficultySlider(-1));
difficultyIncreaseButton.addEventListener('click', () => nudgeDifficultySlider(1));
difficultyDebugCheckbox.addEventListener('change', onDifficultyDebugChange);
difficultyDebugCheckbox.checked = difficultyDebugFlag; // reflects ?diffDebug=1; never saved/restored otherwise
portraitSingleRowCheckbox.addEventListener('change', onPortraitSingleRowChange);
reducedMotionCheckbox.addEventListener('change', onReducedMotionChange);
showTimerCheckbox.addEventListener('change', onShowTimerChange);
saveDefaultsButton.addEventListener('click', saveCurrentAsDefault);
installButton.addEventListener('click', onInstallButtonClick);
installInfoCloseButton.addEventListener('click', closeInstallInfo);
installInfoBackdropEl.addEventListener('click', createArmedAction(() => flashArmPulse(installInfoDialogEl), closeInstallInfo));
updateNowButton.addEventListener('click', onUpdateNowClick);
checkForUpdatesButton.addEventListener('click', onCheckForUpdatesClick);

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
else updateDifficultySliderFill(); // applySavedDefaults does this itself when there's something to load
populateAppearanceSelects();
applyRootAttributes();
// Syncs the manager's own on/off flag with whatever difficultyEnabled just came out of
// applySavedDefaults (or the hardcoded default, on a fresh install) - otherwise a saved
// "on" from a previous session would leave the manager thinking it's off until the player
// next touches the checkbox.
setDifficultyMode(difficultyEnabled);
// Seeds the difficulty pools from the bundled starter catalog on a brand-new install - the
// one-time baseline everything else measures "has this been used up" against. Doesn't
// search for anything itself; see solvableDealManager.js's own demand-driven replenishment.
initializeDifficultyPools();
if (difficultyDebugFlag) onDifficultyDebugChange(); // ?diffDebug=1 - the checkbox's own 'change' listener above only fires on an actual click

// ---- Temporary debug scenarios (?debugScenario=<name> in the URL) - hand-crafted boards for
// reproducing a specific reported interaction without hunting for it in a real shuffled deal.
// Throwaway dev aid, not a real feature - fine to delete once no longer needed. ----
function buildDebugScenario(name) {
  if (name !== 'offsuit') return null;
  const card = (id, rank, suit) => ({ id, rank, suit, faceUp: true });
  // Column 0: pick up the 10 of hearts. Column 1: the empty "gap" sitting geometrically
  // between the source and the off-suit landing spot - exactly the layout reported to cause
  // a misclassified micro-drag to land in the gap instead of on the jack of diamonds.
  // Column 2: off-suit landing (jack of diamonds). Column 3: same-suit landing (jack of
  // hearts), included too so the same-suit > off-suit > empty tiering can all be compared.
  const columns = [
    [card(0, 10, 'hearts')],
    [],
    [card(1, 11, 'diamonds')],
    [card(2, 11, 'hearts')],
    [card(3, 5, 'spades')],
    [card(4, 7, 'clubs')],
    [card(5, 3, 'diamonds')],
    [card(6, 9, 'spades')],
    [card(7, 6, 'clubs')],
    [card(8, 4, 'hearts')],
  ];
  return {
    version: GAME_STATE_VERSION,
    seed: 'debug-offsuit-vs-empty',
    rules: { suitCount: 4, allowDealOnEmptyColumn: true },
    columns,
    stock: [],
    completedRuns: [],
  };
}

const debugScenarioName = new URLSearchParams(location.search).get('debugScenario');
const debugScenario = buildDebugScenario(debugScenarioName);
if (debugScenarioName === 'showSolution') {
  // Drops straight into the Show Solution transport using a real, already-verified 4-suit
  // certificate from the bundled starter catalog (assets/starterDifficultyDeals.json) -
  // lets this UI be tested without first reaching a genuinely stuck game. Fetched rather
  // than embedded inline so this dev aid doesn't bloat main.js with ~146 moves of JSON, and
  // stays correct automatically if the catalog is ever regenerated.
  fetch('assets/starterDifficultyDeals.json').then((r) => r.json()).then((catalog) => {
    const entry = catalog.verified['4'][0];
    gameState = entry.certificate.initialState;
    history = [];
    elapsedSeconds = 0;
    knownSolution = { winningPath: entry.certificate.moves };
    playKnownSolution();
  });
} else if (debugScenario) {
  gameState = debugScenario;
  history = [];
  elapsedSeconds = 0;
  render();
} else {
  const savedSession = loadSavedGameSession();
  if (savedSession) {
    // Resume exactly where play left off - no fresh deal, no animation, undo stack intact.
    gameState = savedSession.gameState;
    history = savedSession.history;
    elapsedSeconds = Number(savedSession.elapsedSeconds) || 0; // already resolved against the saved clock's own seed check - see loadSavedGameSession
    knownSolution = savedSession.knownSolution ?? null; // same - absent in sessions saved before this feature existed
    render();
  } else {
    startNewGame();
  }
}
registerServiceWorker();
