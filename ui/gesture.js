// Movement wins immediately. Holding is a separate action, never a delayed
// tap. CSS pixels, not device pixels, keep the bounds stable across screens.
export const PEEK_HOLD_MS = 320;
export function dragSlop(pointerType) {
  return pointerType === 'mouse' ? 5 : pointerType === 'pen' ? 8 : 13;
}
export function gestureIntent(dx, dy, pointerType, canMove, didPeek) {
  const distance = Math.hypot(dx, dy);
  if (distance >= dragSlop(pointerType)) return canMove ? 'drag' : 'browse';
  return didPeek ? 'peek' : 'tap';
}

// A column's own rect (from getBoundingClientRect) stops at the bottom of its last rendered
// card - columns have no min-height (see .column in styles.css), so a short column just isn't
// as tall a box as a long one. But every column in the same grid row still occupies the same
// visual lane down to that row's actual height (set by its tallest neighbor; align-items:
// start keeps shorter columns from stretching into it themselves) - and dropping into that
// open space below a short stack, rather than precisely atop its last card, is how players
// normally aim at it. Stretching each column's hit-rect down to its own row's tallest sibling
// (never further, so it can't bleed into the next row) recovers that space for hit-testing.
export function extendColumnRectsToRowHeight(rects) {
  const rowBottomByTop = new Map();
  for (const r of rects) {
    const key = Math.round(r.top);
    rowBottomByTop.set(key, Math.max(rowBottomByTop.get(key) ?? 0, r.bottom));
  }
  return rects.map(r => ({ left: r.left, right: r.right, top: r.top, bottom: rowBottomByTop.get(Math.round(r.top)) }));
}

// Matches by how much of the dragged card itself lands on a column, not by the raw pointer
// point - a column with few cards in it (columns have no min-height; see .column in
// styles.css) only has a hit-box as tall as its own content, so a point-based test could miss
// a drop that's clearly, visually, mostly on top of it. A column counts as hit if EITHER a
// real chunk of the dragged card lands on it, OR the card covers most of a (possibly much
// shorter/smaller) column's own small footprint - a short column can satisfy the latter from
// just a sliver of the card, which the former alone would unfairly reject. Among everything
// that clears one of the two bars, the column getting the larger share of the card wins; ties
// go to whichever is checked first.
const CARD_OVERLAP_THRESHOLD = 0.15;
const COLUMN_OVERLAP_THRESHOLD = 0.5;
export function dropTarget(cardRect, rectangles, legal, source) {
  const cardArea = (cardRect.right - cardRect.left) * (cardRect.bottom - cardRect.top);
  let best = null, bestFraction = 0;
  for (const i of legal) {
    if (i === source) continue;
    const r = rectangles[i];
    const overlapWidth = Math.max(0, Math.min(cardRect.right, r.right) - Math.max(cardRect.left, r.left));
    const overlapHeight = Math.max(0, Math.min(cardRect.bottom, r.bottom) - Math.max(cardRect.top, r.top));
    const overlapArea = overlapWidth * overlapHeight;
    const columnArea = (r.right - r.left) * (r.bottom - r.top);
    const cardFraction = overlapArea / cardArea;
    const hit = cardFraction >= CARD_OVERLAP_THRESHOLD ||
      (columnArea > 0 && overlapArea / columnArea >= COLUMN_OVERLAP_THRESHOLD);
    if (hit && cardFraction > bestFraction) { bestFraction = cardFraction; best = i; }
  }
  return best;
}
