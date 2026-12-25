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

// Only the column under the pointer gets first refusal. Never let a nearby
// empty column steal a drop on an occupied column, including between rows.
export function dropTarget(x, y, rectangles, legal, source) {
  const inside = rectangles.findIndex(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  if (inside >= 0) return legal.includes(inside) ? inside : null;
  let best = null, distance = 9;
  for (const i of legal) {
    const r = rectangles[i];
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const d = Math.hypot(dx, dy);
    if (d < distance && i !== source) { best = i; distance = d; }
  }
  return best;
}
