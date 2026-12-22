// Programmatic playing-card face generator. Pure functions only (no DOM access), so this
// module can run in a browser preview, inside the app UI, or from a plain Node script to
// bake static .svg files - same pattern the design spec asks for in the engine code.
import { suitShapeMarkup } from './suitShapes.js';

export const CARD_WIDTH = 200;
export const CARD_HEIGHT = 280;

// One place that defines what each suit looks like: its glyph shape and its ink color.
// Shape carries the suit identity (so colorblind players can still tell suits apart);
// color is a secondary cue layered on top, per the spec's accessibility requirement.
export const SUITS = {
  spades: { shape: 'spade', color: '#1a1a1a' },
  clubs: { shape: 'club', color: '#1a1a1a' },
  hearts: { shape: 'heart', color: '#b3262a' },
  diamonds: { shape: 'diamond', color: '#b3262a' },
};

// Converts a numeric rank (1-13) into the label printed on the card.
function rankLabel(rank) {
  if (rank === 1) return 'A';
  if (rank === 11) return 'J';
  if (rank === 12) return 'Q';
  if (rank === 13) return 'K';
  return String(rank);
}

// Standard pip layouts for ranks 2-10, as fractional positions within the card's inner
// printable area (0,0 = top-left of that area, 1,1 = bottom-right). Pips below the
// vertical midline are rendered upside-down, matching real decks - handled later by
// buildPipMarkup rather than stored here, since it's purely a function of y.
const PIP_LAYOUTS = {
  2: [[0.5, 0.2], [0.5, 0.8]],
  3: [[0.5, 0.2], [0.5, 0.5], [0.5, 0.8]],
  4: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.8], [0.7, 0.8]],
  5: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.5], [0.3, 0.8], [0.7, 0.8]],
  6: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.5], [0.7, 0.5], [0.3, 0.8], [0.7, 0.8]],
  7: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.5], [0.7, 0.5], [0.3, 0.8], [0.7, 0.8], [0.5, 0.35]],
  8: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.5], [0.7, 0.5], [0.3, 0.8], [0.7, 0.8], [0.5, 0.35], [0.5, 0.65]],
  9: [[0.3, 0.18], [0.7, 0.18], [0.3, 0.38], [0.7, 0.38], [0.5, 0.5], [0.3, 0.62], [0.7, 0.62], [0.3, 0.82], [0.7, 0.82]],
  10: [[0.3, 0.18], [0.7, 0.18], [0.3, 0.38], [0.7, 0.38], [0.5, 0.28], [0.5, 0.72], [0.3, 0.62], [0.7, 0.62], [0.3, 0.82], [0.7, 0.82]],
};

// Builds the small rank+suit "index" stamped in a card corner (and, rotated 180 degrees,
// repeated in the opposite corner). This is the part of the card that must stay legible
// even when most of the face is covered by an overlapping card in the tableau.
function buildCornerIndex({ rank, suit, rotate }) {
  const label = rankLabel(rank);
  const { shape, color } = SUITS[suit];
  const transform = rotate ? 'translate(200,280) rotate(180) ' : '';
  return `
    <g transform="${transform}translate(10,10)">
      <text x="0" y="22" font-family="Georgia, 'Times New Roman', serif" font-size="26" font-weight="700" fill="${color}">${label}</text>
      <g transform="translate(0,28) scale(0.16)">${suitShapeMarkup(shape, color)}</g>
    </g>
  `;
}

// Renders the pip cluster for number cards 2-10, flipping each pip that falls in the
// bottom half of the card so it reads correctly right-side-up when the card itself is
// rotated 180 degrees (same convention real decks use).
function buildPipMarkup(rank, suit) {
  const { shape, color } = SUITS[suit];
  const positions = PIP_LAYOUTS[rank];
  const innerLeft = 36, innerTop = 46, innerWidth = CARD_WIDTH - 72, innerHeight = CARD_HEIGHT - 92;
  const pipSize = 34;

  return positions
    .map(([xFrac, yFrac]) => {
      const cx = innerLeft + xFrac * innerWidth;
      const cy = innerTop + yFrac * innerHeight;
      const scale = pipSize / 100;
      // Outer group positions and sizes the pip; inner group (still in the shape's own
      // 0-100 local coordinates) rotates it 180 degrees about its own center (50,50) when
      // it belongs in the bottom half - rotating about the shape's center, not the page
      // origin, is what keeps it from jumping off to one side.
      const rotate = yFrac > 0.5 ? 'rotate(180 50 50)' : '';
      return `
        <g transform="translate(${cx - pipSize / 2},${cy - pipSize / 2}) scale(${scale})">
          <g transform="${rotate}">
            ${suitShapeMarkup(shape, color)}
          </g>
        </g>
      `;
    })
    .join('');
}

// The ace is just one large centered pip rather than a position from the table above.
function buildAceMarkup(suit) {
  const { shape, color } = SUITS[suit];
  const size = 90;
  return `
    <g transform="translate(${CARD_WIDTH / 2 - size / 2},${CARD_HEIGHT / 2 - size / 2}) scale(${size / 100})">
      ${suitShapeMarkup(shape, color)}
    </g>
  `;
}

// Court cards (J/Q/K) get a large central letter over a faint watermark of the suit shape,
// framed by a simple double-line border - an original, fully geometric stand-in for
// illustrated court art, keeping every card procedurally generated rather than hand-drawn.
function buildCourtMarkup(rank, suit) {
  const { shape, color } = SUITS[suit];
  const label = rankLabel(rank);
  const watermarkSize = 120;
  return `
    <rect x="30" y="40" width="${CARD_WIDTH - 60}" height="${CARD_HEIGHT - 80}" fill="none" stroke="${color}" stroke-width="2" opacity="0.5" />
    <g transform="translate(${CARD_WIDTH / 2 - watermarkSize / 2},${CARD_HEIGHT / 2 - watermarkSize / 2}) scale(${watermarkSize / 100})" opacity="0.18">
      ${suitShapeMarkup(shape, color)}
    </g>
    <text x="${CARD_WIDTH / 2}" y="${CARD_HEIGHT / 2 + 34}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="88" font-weight="700" fill="${color}">${label}</text>
  `;
}

// Shared white rounded-rectangle card background used by both styles.
function buildBackgroundMarkup() {
  return `<rect x="1" y="1" width="${CARD_WIDTH - 2}" height="${CARD_HEIGHT - 2}" rx="14" fill="#fdfdfb" stroke="#cfcfcf" stroke-width="2" />`;
}

// Wraps a card's inner markup in a complete, self-contained <svg> document string.
function wrapSvg(innerMarkup) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">${innerMarkup}</svg>`;
}

// Traditional look: corner indices in both opposite corners, plus either a pip cluster
// (ace/2-10) or a lettered court design (J/Q/K) in the middle.
export function buildClassicCardSvg({ rank, suit }) {
  const centerMarkup = rank === 1 ? buildAceMarkup(suit) : rank >= 11 ? buildCourtMarkup(rank, suit) : buildPipMarkup(rank, suit);
  const inner = [
    buildBackgroundMarkup(),
    centerMarkup,
    buildCornerIndex({ rank, suit, rotate: false }),
    buildCornerIndex({ rank, suit, rotate: true }),
  ].join('');
  return wrapSvg(inner);
}

// Large-suit minimalist look: one big suit glyph dominating the face, and a large rank
// label in the top-left corner only - built for quick recognition on small screens.
export function buildMinimalCardSvg({ rank, suit }) {
  const { shape, color } = SUITS[suit];
  const label = rankLabel(rank);
  // Sized to fill most of the card - this style exists specifically for small-screen
  // readability, so the glyph and rank label are deliberately oversized, not dainty.
  const glyphSize = 184;
  const inner = [
    buildBackgroundMarkup(),
    `<g transform="translate(${CARD_WIDTH / 2 - glyphSize / 2},${CARD_HEIGHT / 2 - glyphSize / 2 + 14}) scale(${glyphSize / 100})">${suitShapeMarkup(shape, color)}</g>`,
    `<text x="10" y="66" font-family="Arial, Helvetica, sans-serif" font-size="74" font-weight="800" fill="${color}">${label}</text>`,
  ].join('');
  return wrapSvg(inner);
}

// Single entry point: builds a full SVG string for any rank/suit/style combination.
export function buildCardSvg({ rank, suit, style = 'classic' }) {
  if (!SUITS[suit]) throw new Error(`Unknown suit: ${suit}`);
  if (!(rank >= 1 && rank <= 13)) throw new Error(`Rank out of range: ${rank}`);
  if (style === 'minimal') return buildMinimalCardSvg({ rank, suit });
  return buildClassicCardSvg({ rank, suit });
}
