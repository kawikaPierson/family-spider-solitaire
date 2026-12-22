// Maps a {rank, suit} pair onto the filename of the real public-domain card art living
// in this folder (Vector Playing Cards 1.3, public domain - see README.md in this folder).
// Kept separate from cardSvg.js because these are plain asset files, not generated markup.
const RANK_TOKENS = {
  1: 'ace', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'jack', 12: 'queen', 13: 'king',
};

// Returns the filename (no path) of the real card art for a given rank (1-13) and suit.
export function classicDeckFilename(rank, suit) {
  const rankToken = RANK_TOKENS[rank];
  if (!rankToken) throw new Error(`Unknown rank: ${rank}`);
  return `${rankToken}_of_${suit}.svg`;
}
