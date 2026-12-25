// Registry of every selectable card-FACE deck. Different decks on disk use different
// filename conventions (the original public-domain deck spells out "ace_of_spades.svg";
// the newer original decks use short tokens like "AS.svg") - each entry carries its own
// `filename(rank, suit)` function so callers never need to know which convention applies.
import { classicFacesDeckFilename } from './classicDeck/manifest.js';

const RANK_TOKEN = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const SUIT_TOKEN = { spades: 'S', hearts: 'H', diamonds: 'D', clubs: 'C' };

// Builds the "AS.svg" / "10C.svg" style filename shared by every deck below - including the
// "Large" ones, which are a separate directory of the same art with bigger numerals, not a
// different naming convention.
function rankSuitFilename(rank, suit) {
  const rankPart = RANK_TOKEN[rank] || String(rank);
  return `${rankPart}${SUIT_TOKEN[suit]}.svg`;
}

export const FACE_DECKS = [
  {
    id: 'aiSimplified',
    label: 'Simplified',
    theme: 'light',
    baseDir: 'assets/cardArt/simplifiedDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
  },
  {
    id: 'aiSimplifiedLarge',
    label: 'Large',
    theme: 'light',
    baseDir: 'assets/cardArt/simplifiedDeckLarge',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
  },
  {
    id: 'aiClassic',
    label: 'Vector',
    theme: 'light',
    baseDir: 'assets/cardArt/vectorDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
  },
  {
    id: 'aiDarkSimplified',
    label: 'Dark Simplified',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
  },
  {
    id: 'aiDarkSimplifiedLarge',
    label: 'Dark Large',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeckLarge',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
  },
  {
    id: 'aiDarkClassic',
    label: 'Dark Vector',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkVectorDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
  },
  {
    id: 'classicFaces',
    label: 'Classic',
    theme: 'light',
    baseDir: 'assets/cardArt/classicDeck',
    filename: classicFacesDeckFilename,
    // This deck's own SVGs use a different native viewBox than every other deck's uniform
    // 110x172 - kept exact rather than rounded, since this feeds the fixed width percentage
    // that sizes the card's own shadow/corners (see ui/styles.css's .card .cardArt rule and
    // cardFaceHtml/faceDeckArtWidthPercent below).
    artSize: { w: 167.0869141, h: 242.6669922 },
    mobileCourtArt: true,
  },
];

// J/Q/K - the only ranks whose source art is large enough (multi-hundred-KB to multi-MB
// autotraced illustrations, vs. well under 1KB for every other rank) to need a smaller
// mobile replacement at all - see scripts/generate-mobile-court-art.mjs.
const COURT_RANKS = new Set([11, 12, 13]);

export function findFaceDeck(id) {
  return FACE_DECKS.find((deck) => deck.id === id) || FACE_DECKS[0];
}

// Full path to one card's art within the given deck. `preferMobile` (touch devices - see
// ui/main.js's isCoarsePointerDevice) swaps in the small pre-rendered WebP replacement for a
// court card's otherwise oversized SVG, for decks that have one (see mobileCourtArt above and
// scripts/generate-mobile-court-art.mjs) - desktop and every non-court rank are unaffected.
export function cardArtPath(deckId, rank, suit, { preferMobile = false } = {}) {
  const deck = findFaceDeck(deckId);
  const filename = deck.filename(rank, suit);
  if (preferMobile && deck.mobileCourtArt && COURT_RANKS.has(rank)) {
    return `${deck.baseDir}/mobile/${filename.replace(/\.svg$/, '.webp')}`;
  }
  return `${deck.baseDir}/${filename}`;
}

// The card slot itself (ui/styles.css's .card) is a fixed 200:280 box.
const CARD_SLOT_RATIO = 200 / 280;

// This deck's own art width, as a fixed percentage of the (height-filling) card slot - e.g.
// 110x172 art inside a 200:280 slot comes out to ~89.5%. Used by ui/main.js's cardFaceHtml as
// a plain `width: X%` inline style. Deliberately not CSS aspect-ratio or width:auto: both get
// silently overridden by an <img>'s own intrinsic ratio once it loads, which (since every move
// rebuilds the board with fresh <img> elements) causes a visible relayout/pop-in after the
// card's box and shadow have already rendered. A plain percentage is resolved once and never
// reconsidered against intrinsic size.
// Memoized by deckId - cardFaceHtml calls this once per face-up card, every one of which
// shares the same deckId (the player's current setting) on any given render, and every move
// rebuilds the whole board from scratch, so this would otherwise redo the same division for
// every card on every move. FACE_DECKS is a static table, so the result for a given deckId
// never changes within a session.
const artWidthPercentCache = new Map();
export function faceDeckArtWidthPercent(deckId) {
  if (artWidthPercentCache.has(deckId)) return artWidthPercentCache.get(deckId);
  const { w, h } = findFaceDeck(deckId).artSize;
  const percent = (((w / h) / CARD_SLOT_RATIO) * 100).toFixed(3);
  artWidthPercentCache.set(deckId, percent);
  return percent;
}
