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
  },
  {
    id: 'aiSimplifiedLarge',
    label: 'Large',
    theme: 'light',
    baseDir: 'assets/cardArt/simplifiedDeckLarge',
    filename: rankSuitFilename,
  },
  {
    id: 'aiClassic',
    label: 'Vector',
    theme: 'light',
    baseDir: 'assets/cardArt/vectorDeck',
    filename: rankSuitFilename,
  },
  {
    id: 'aiDarkSimplified',
    label: 'Dark Simplified',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeck',
    filename: rankSuitFilename,
  },
  {
    id: 'aiDarkSimplifiedLarge',
    label: 'Dark large',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeckLarge',
    filename: rankSuitFilename,
  },
  {
    id: 'aiDarkClassic',
    label: 'Dark Vector',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkVectorDeck',
    filename: rankSuitFilename,
  },
  {
    id: 'classicFaces',
    label: 'Classic',
    theme: 'light',
    baseDir: 'assets/cardArt/classicDeck',
    filename: classicFacesDeckFilename,
  },
];

export function findFaceDeck(id) {
  return FACE_DECKS.find((deck) => deck.id === id) || FACE_DECKS[0];
}

// Full path to one card's art within the given deck.
export function cardArtPath(deckId, rank, suit) {
  const deck = findFaceDeck(deckId);
  return `${deck.baseDir}/${deck.filename(rank, suit)}`;
}
