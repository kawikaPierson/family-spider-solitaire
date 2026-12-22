// Seeded random number generation and shuffling, kept separate from game rules so the
// same deal can be reproduced later from just its seed (never use Math.random() for this -
// it can't be replayed). Pure functions only, so this runs identically in the browser, a
// Web Worker, or plain Node.

// Turns an arbitrary string seed into a 32-bit integer, so players can type any seed text
// (not just numbers) and still get a reproducible deal. FNV-1a: simple, fast, good enough
// spread for a hash seed (not a cryptographic use).
function hashSeedToInt(seedText) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// Normalizes any seed (number or string) down to the 32-bit integer the generator needs.
function normalizeSeed(seed) {
  if (typeof seed === 'number') return seed >>> 0;
  return hashSeedToInt(String(seed));
}

// mulberry32: a small, fast, deterministic PRNG. Given the same integer seed it always
// produces the same sequence of floats in [0, 1) - that reproducibility is the entire
// point of seeding a deal.
function createRandomFloatGenerator(seed) {
  let state = normalizeSeed(seed);
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates shuffle, driven by the seeded generator above. Returns a new array -
// never mutates the one passed in, so callers can't accidentally corrupt a canonical deck.
export function seededShuffle(items, seed) {
  const nextFloat = createRandomFloatGenerator(seed);
  const shuffled = items.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(nextFloat() * (i + 1));
    const temp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = temp;
  }
  return shuffled;
}
