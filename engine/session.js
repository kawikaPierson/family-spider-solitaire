// Save physical card IDs, not 104 complete card objects for every undo.
// Negative IDs encode face-down cards; offset by one so card zero is safe.
import { createGame, applyMove, isWon, stateKey, GAME_STATE_VERSION } from './spiderEngine.js';
import { verifyCertificate, orderedDealKey } from './strategySearch.js';
import { adapterEngine } from './difficultyDealCache.js';

export function solutionFor(root, proof) {
  const moves = proof?.moves ?? proof?.winningPath;
  if (!Array.isArray(moves) || !moves.length || moves.length > 10000) return null;
  try {
    // Strict-rule winning paths are also valid with the relaxed deal rule.
    // Check the original shuffle and all primitive moves against live rules.
    if (proof.initialState) {
      const initial = { ...root, rules: proof.initialState.rules };
      if (!verifyCertificate(adapterEngine, proof, initial).ok) return null;
    }
    let state = root;
    for (const move of moves) {
      if (isWon(state)) return null;
      state = applyMove(state, move);
    }
    if (!isWon(state)) return null;
    return {
      winningPath: moves, strategyTrace: proof.strategyTrace ?? [], openingKey: orderedDealKey(root),
      openingProgress: proof.openingProgress ?? null, searchProfile: proof.searchProfile ?? proof.source?.profile ?? null,
    };
  } catch { return null; }
}

function pack(state) {
  const card = c => c.faceUp ? c.id + 1 : -c.id - 1;
  return [state.columns.map(col => col.map(card)), state.stock.map(card), state.completedRuns];
}

export function encodeSession({ gameState, history, elapsedSeconds, knownSolution, replayIndex, difficultyGame }) {
  const { seed, rules } = gameState;
  const replay = Number.isInteger(replayIndex);
  return JSON.stringify({
    format: 2, version: GAME_STATE_VERSION, seed, rules, elapsedSeconds, knownSolution, difficultyGame,
    ...(replay ? { replayIndex } : { position: pack(gameState), history: history.map(pack) })
  });
}

function restoreBoard(root, packed) {
  const [columns, stock, completedRuns] = packed;
  const cards = [...root.columns.flat(), ...root.stock];
  const byId = new Map(cards.map(c => [c.id, c]));
  const remaining = new Set(byId.keys());
  const read = id => {
    const key = Math.abs(id) - 1;
    if (!Number.isInteger(id) || !remaining.delete(key)) throw Error('Invalid card ID');
    return { ...byId.get(key), faceUp: id > 0 };
  };
  if (columns.length !== 10 || stock.length % 10 || stock.length > 50 ||
      !Array.isArray(completedRuns) || completedRuns.length > 8) throw Error('Bad position');
  const board = { ...root, columns: columns.map(col => col.map(read)), stock: stock.map(read), completedRuns };
  if (board.columns.some(col => col.length && !col[col.length - 1].faceUp) || board.stock.some(c => c.faceUp)) {
    throw Error('Unsettled position');
  }
  for (const suit of completedRuns) {
    for (let rank = 1; rank <= 13; rank++) {
      const id = cards.find(c => remaining.has(c.id) && c.suit === suit && c.rank === rank)?.id;
      if (!remaining.delete(id)) throw Error('Invalid completed run');
    }
  }
  if (remaining.size) throw Error('Missing cards');
  return board;
}

export function decodeSession(raw) {
  try {
    const data = JSON.parse(raw);
    const legacy = data.format === undefined;
    if ((legacy ? data.gameState?.version : data.version) !== GAME_STATE_VERSION) return null;
    const { seed, rules } = legacy ? data.gameState : data;
    if (typeof seed !== 'string' || ![1,2,4].includes(rules?.suitCount) ||
        typeof rules.allowDealOnEmptyColumn !== 'boolean') return null;
    const root = createGame(seed, rules);
    const knownSolution = solutionFor(root, data.knownSolution);
    const result = {
      knownSolution, elapsedSeconds: Math.max(0, Math.floor(Number(data.elapsedSeconds) || 0)),
      difficultyGame: Boolean(data.difficultyGame), history: []
    };
    if (!legacy && data.replayIndex !== undefined) {
      if (!knownSolution || !Number.isInteger(data.replayIndex) || data.replayIndex < 0 ||
          data.replayIndex > knownSolution.winningPath.length) return null;
      result.gameState = knownSolution.winningPath.slice(0, data.replayIndex).reduce(applyMove, root);
      result.replayIndex = data.replayIndex;
      return result;
    }
    if (!legacy && data.format !== 2) return null;
    const unpack = position => {
      const restored = restoreBoard(root, legacy ? pack(position) : position);
      if (legacy && stateKey(restored) !== stateKey({ ...position, rules })) throw Error('Invalid old save');
      return restored;
    };
    result.gameState = unpack(legacy ? data.gameState : data.position);
    // A damaged undo entry shouldn't cost a player the current board.
    try { result.history = data.history.map(unpack); } catch { result.history = []; }
    return result;
  } catch { return null; }
}
