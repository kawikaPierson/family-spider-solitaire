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

// Where a personalized J/Q/K photo goes on each deck's art, and how to put it there - see
// ui/facePhotos.js, which is the only consumer of this field. Every deck in a given `shape`
// group is pixel-identical in this one respect (same window, just different surrounding art/
// color), so the compositing cache keys on `shape`, not on the deck id, to avoid redoing the
// same crop twice for a light/dark pair.
// 'clipRect' decks (Simplified/Large) already carry a `clipPath id="portrait-clip"` rect in
// their own SVG source built for exactly this - the window is a plain axis-aligned rect in the
// deck's own viewBox units.
// 'clipPolygon' (Vector) has no such built-in window: its court art is one figure's path data,
// drawn once and then again inside a `rotate(180 55 86)` wrapper to form the mirrored other
// half (confirmed identical across every rank/suit sampled). `polygon` below is the exact union
// of that figure's own outer backdrop shape with its 180-degree mirror (derived by rotating the
// backdrop polygon's points 180 degrees about (55,86) and splicing the two where they already
// share a full edge) - so the photo fills precisely the card's own outlined figure silhouette,
// top half and bottom half together as one piece, no stretching or eyeballed box. The scepter
// (and its suit-symbol finial, visible at both corners) is a separate sub-group drawn after the
// backdrop in each half, and deliberately extends past the polygon on both ends - the photo
// layer sits on top of the whole backdrop (neither scepter is redrawn over it), and the finial
// still shows past the photo's edge at both corners purely because that part of the scepter was
// already outside the clipped region to begin with.
// 'clipRectApprox' (Classic) is a hand-authored 400KB+ illustration with no clean procedural
// structure to splice around - `rect` here is a measured (not eyeballed) bounding box of the
// actual illustrated content, found by rasterizing each court card and scanning for non-white
// pixels while excluding the card's outer margin (where the border and corner rank/suit indices
// live) - consistent across all three ranks.
const SIMPLIFIED_TALL_WINDOW = { shape: 'clipRect', rect: { x: 1.5, y: 47, width: 107, height: 124, rx: 4 } };
const SIMPLIFIED_SQUARE_WINDOW = { shape: 'clipRect', rect: { x: 1.5, y: 63, width: 107, height: 108, rx: 4 } };
const VECTOR_WINDOW = {
  shape: 'clipPolygon',
  // Widened 2 units to either side (4 total) from the figure's own exact backdrop silhouette
  // per later feedback - confirmed visually it still clears the card's own border/corner
  // indices on every rank.
  polygon: [[37,5],[73,5],[89,22],[89,86],[89,127],[73,167],[37,167],[21,150],[21,86],[21,45]],
};
// The first pass used the full non-white bounding box, which turned out to include the card's
// own decorative gold/black striped border running down both sides - visibly bleeding through
// at the edges once a photo (with no matching border of its own) filled it. Pulled in further
// on x so the window sits inside that border, confirmed by rendering and inspecting edge strips
// of the source art directly. Widened and shortened slightly from that first safe measurement
// per later feedback, re-checking against the same border strips each time - still comfortably
// inside the border at this width, confirmed visually. The left edge still left a visible
// sliver of the original illustration peeking in next to the inner border (the window wasn't
// symmetric relative to that border, only to the card's own outer edge) - extended left only,
// confirmed this closes the gap without crossing the border on that side either.
const CLASSIC_WINDOW = { shape: 'clipRectApprox', rect: { x: 21.6, y: 23, width: 122.8, height: 196, rx: 6 } };

export const FACE_DECKS = [
  {
    id: 'aiSimplified',
    label: 'Simplified',
    theme: 'light',
    baseDir: 'assets/cardArt/simplifiedDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
    photoWindow: SIMPLIFIED_TALL_WINDOW,
  },
  {
    id: 'aiSimplifiedLarge',
    label: 'Large',
    theme: 'light',
    baseDir: 'assets/cardArt/simplifiedDeckLarge',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
    photoWindow: SIMPLIFIED_SQUARE_WINDOW,
  },
  {
    id: 'aiClassic',
    label: 'Vector',
    theme: 'light',
    baseDir: 'assets/cardArt/vectorDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    photoWindow: VECTOR_WINDOW,
  },
  {
    id: 'aiDarkSimplified',
    label: 'Dark Simplified',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
    photoWindow: SIMPLIFIED_TALL_WINDOW,
  },
  {
    id: 'aiDarkSimplifiedLarge',
    label: 'Dark Large',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkSimplifiedDeckLarge',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    mobileCourtArt: true,
    photoWindow: SIMPLIFIED_SQUARE_WINDOW,
  },
  {
    id: 'aiDarkClassic',
    label: 'Dark Vector',
    theme: 'dark',
    baseDir: 'assets/cardArt/darkVectorDeck',
    filename: rankSuitFilename,
    artSize: { w: 110, h: 172 },
    photoWindow: VECTOR_WINDOW,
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
    photoWindow: CLASSIC_WINDOW,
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
