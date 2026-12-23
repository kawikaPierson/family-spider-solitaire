// Registry of every selectable card-BACK design. Mirrors assets/cardArt/backs/manifest.json
// (kept as plain JS rather than a JSON import so this works without relying on browsers'
// still-inconsistent support for JSON module-import attributes). "theme" is only a
// recommendation the Settings panel can use for sorting/labeling - any back can be paired
// with any face deck or app theme, nothing here restricts that pairing.
const BASE_DIR = 'assets/cardArt/backs';

// Ordered by dominant color, roughly rainbow (red -> orange -> yellow -> green -> blue ->
// violet) - the Settings dropdown is plain text with no color swatch, but a browsing player
// scanning for "something bluish" still benefits from similar designs sitting together.
// 'placeholder' is first and exempt from that ordering - it has no real color to place.
export const CARD_BACKS = [
  { id: 'placeholder', name: 'Simple', theme: 'dark', file: null },
  { id: 'crimson-lattice', name: 'Crimson Lattice', theme: 'light', file: 'crimson-lattice.svg' }, // red
  { id: 'art-deco', name: 'Art Deco', theme: 'light', file: 'art-deco.svg' }, // deep red/maroon
  { id: 'hibiscus', name: 'Hibiscus', theme: 'light', file: 'hibiscus.svg' }, // coral/pink
  { id: 'copper-contours', name: 'Copper Contours', theme: 'light', file: 'copper-contours.svg' }, // orange
  { id: 'walnut', name: 'Walnut', theme: 'dark', file: 'walnut.svg' }, // brown (a desaturated orange)
  { id: 'honeycomb', name: 'Honeycomb', theme: 'light', file: 'honeycomb.svg' }, // yellow/gold
  { id: 'charcoal-geometry', name: 'Charcoal Geometry', theme: 'dark', file: 'charcoal-geometry.svg' }, // gold accent, dark ground
  { id: 'botanical', name: 'Botanical', theme: 'light', file: 'botanical.svg' }, // green
  { id: 'deep-jade', name: 'Deep Jade', theme: 'dark', file: 'deep-jade.svg' }, // green
  { id: 'lagoon', name: 'Lagoon', theme: 'light', file: 'lagoon.svg' }, // teal/cyan - green-to-blue bridge
  { id: 'porcelain', name: 'Porcelain', theme: 'light', file: 'porcelain.svg' }, // blue
  { id: 'midnight-rosettes', name: 'Midnight Rosettes', theme: 'dark', file: 'midnight-rosettes.svg' }, // blue
  { id: 'spider-silk', name: 'Spider Silk', theme: 'light', file: 'spider-silk.svg' }, // pale blue
  { id: 'spider-silk-dark', name: 'Spider Silk Dark', theme: 'dark', file: 'spider-silk-dark.svg' }, // pale blue, dark ground
  { id: 'amethyst', name: 'Amethyst', theme: 'dark', file: 'amethyst.svg' }, // violet
  { id: 'vineyard', name: 'Vineyard', theme: 'dark', file: 'vineyard.svg' }, // deep grape violet
];

export function findBack(id) {
  return CARD_BACKS.find((back) => back.id === id) || CARD_BACKS[0];
}

// Full path to a back's art, or null for the built-in placeholder (which is drawn in code,
// not loaded from a file - see cardBack.js).
export function backArtPath(id) {
  const back = findBack(id);
  return back.file ? `${BASE_DIR}/${back.file}` : null;
}

// Every ACTUAL decorative design a "Random" setting is allowed to land on - excludes the
// plain drawn placeholder (no `file`), which isn't one of the real designs. "Random" itself
// is deliberately not a row in CARD_BACKS - it's a Settings-level sentinel value resolved
// against this list elsewhere (see resolveBackId in ui/main.js), so this registry can keep
// being edited freely (add/remove/rename a back, swap its file) without anything else
// needing to change.
export function randomizableBacks() {
  return CARD_BACKS.filter((back) => back.file);
}
