// Registry of every selectable card-BACK design. Mirrors assets/cardArt/backs/manifest.json
// (kept as plain JS rather than a JSON import so this works without relying on browsers'
// still-inconsistent support for JSON module-import attributes). "theme" is only a
// recommendation the Settings panel can use for sorting/labeling - any back can be paired
// with any face deck or app theme, nothing here restricts that pairing.
const BASE_DIR = 'assets/cardArt/backs';

export const CARD_BACKS = [
  { id: 'placeholder', name: 'Simple', theme: 'dark', file: null },
  { id: 'crimson-lattice', name: 'Crimson Lattice', theme: 'light', file: 'crimson-lattice.svg' },
  { id: 'blue-rosette', name: 'Blue Rosette', theme: 'light', file: 'blue-rosette.svg' },
  { id: 'spider-silk', name: 'Spider Silk', theme: 'light', file: 'spider-silk.svg' },
  { id: 'botanical', name: 'Botanical', theme: 'light', file: 'botanical.svg' },
  { id: 'art-deco', name: 'Art Deco', theme: 'light', file: 'art-deco.svg' },
  { id: 'charcoal-geometry', name: 'Charcoal Geometry', theme: 'dark', file: 'charcoal-geometry.svg' },
  { id: 'midnight-rosettes', name: 'Midnight Rosettes', theme: 'dark', file: 'midnight-rosettes.svg' },
  { id: 'amethyst', name: 'Amethyst', theme: 'dark', file: 'amethyst.svg' },
  { id: 'deep-jade', name: 'Deep Jade', theme: 'dark', file: 'deep-jade.svg' },
  { id: 'spider-silk-dark', name: 'Spider Silk Dark', theme: 'dark', file: 'spider-silk-dark.svg' },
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
