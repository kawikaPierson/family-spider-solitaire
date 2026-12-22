// Pure, dependency-free generators for the four suit glyphs as original vector shapes.
// Each shape is defined inside a local 0-100 x 0-100 box so callers can position/scale it
// anywhere on a card by wrapping the returned markup in a <g transform="...">.

// Diamond is just a rotated square - four points around the box center.
const diamondMarkup = (color) =>
  `<polygon points="50,4 92,50 50,96 8,50" fill="${color}" />`;

// Heart is two rounded lobes (drawn with cubic curves) that taper to a point at the bottom.
// Spade reuses this exact path, flipped vertically, so the two shapes stay visually consistent.
const heartPath =
  'M50,28 C50,12 32,2 20,12 C6,22 6,42 20,56 L50,84 L80,56 C94,42 94,22 80,12 C68,2 50,12 50,28 Z';

const heartMarkup = (color) => `<path d="${heartPath}" fill="${color}" />`;

// Spade = the heart's lobes, flipped vertically (point now at top, lobes at bottom), with
// a flared stem subpath appended directly into the same path's "d" string - one <path>
// element, two subpaths, rather than a separate shape layered on top. The flip is baked
// into these coordinates by hand (mapping each heartPath point (x,y) -> (x,100-y)) instead
// of applied via a wrapping transform, so the whole glyph stays a single element.
const spadeMarkup = (color) => `
  <path
    d="M50,72 C50,88 32,98 20,88 C6,78 6,58 20,44 L50,16 L80,44 C94,58 94,78 80,88 C68,98 50,88 50,72 Z
       M46,68 L54,68 L60,99 L40,99 Z"
    fill="${color}"
  />
`;

// Club = three overlapping circles (the three "leaves") plus a flared stem, all written as
// subpaths of one <path> element (each circle drawn as two arcs) rather than separate
// <circle>/<polygon> elements. Centers/radii are unchanged from the earlier fix, so every
// pair of leaves still genuinely overlaps and the stem still sits well inside the bottom two.
const clubMarkup = (color) => `
  <path
    d="M68,32 A18,18 0 1,1 32,32 A18,18 0 1,1 68,32 Z
       M52,58 A18,18 0 1,1 16,58 A18,18 0 1,1 52,58 Z
       M84,58 A18,18 0 1,1 48,58 A18,18 0 1,1 84,58 Z
       M44,60 L56,60 L60,98 L40,98 Z"
    fill="${color}"
  />
`;

const SHAPE_BUILDERS = {
  diamond: diamondMarkup,
  heart: heartMarkup,
  spade: spadeMarkup,
  club: clubMarkup,
};

// Returns raw SVG markup (no wrapping <svg> or <g>) for the named suit shape, filled
// with the given color, laid out in its own local 0-100 unit box.
export function suitShapeMarkup(shapeName, color) {
  const build = SHAPE_BUILDERS[shapeName];
  if (!build) {
    throw new Error(`Unknown suit shape: ${shapeName}`);
  }
  return build(color);
}
