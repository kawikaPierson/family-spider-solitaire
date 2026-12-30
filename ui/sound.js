// Thin sound-effect player.
// Exported so scripts/generate-sw-manifest.mjs can precache exactly these files without
// duplicating the list by hand (flattened there, since a couple of entries below are pools
// of several files rather than a single path - see CREDITS.txt for where these came from).
// cardDrop and run are pools: the same event sounds different each time it fires (several
// staggered deal-landings, or a run completing) rather than replaying one identical clip.
export const SOUND_PATHS = {
  cardDrop: [
    'assets/audio/card-slide-1.ogg',
    'assets/audio/card-slide-2.ogg',
    'assets/audio/card-slide-3.ogg',
    'assets/audio/card-slide-4.ogg',
    'assets/audio/card-slide-5.ogg',
  ],
  cardFlip: 'assets/audio/card_flip.mp3',
  redeal: 'assets/audio/card-fan-1.ogg',
  run: [
    'assets/audio/card-shove-1.ogg',
    'assets/audio/card-shove-2.ogg',
    'assets/audio/card-shove-3.ogg',
  ],
};

const preloaded = {};

// 0..1 fraction of the Settings > Personalization volume slider. Deliberately gates playSound
// below on the value itself, not just a lower gain - at 0 the point is to never call .play()
// at all, so this app never requests an audio session/focus that could interrupt whatever
// else the player is listening to (see playSound).
let volume = 1;

export function setVolume(fraction) {
  volume = Math.max(0, Math.min(1, fraction));
}

function pathFor(name, variant) {
  const entry = SOUND_PATHS[name];
  return Array.isArray(entry) ? entry[variant ?? 0] : entry;
}

function getTemplate(name, variant) {
  const key = Array.isArray(SOUND_PATHS[name]) ? `${name}:${variant ?? 0}` : name;
  if (!preloaded[key]) {
    const audio = new Audio(pathFor(name, variant));
    audio.preload = 'auto';
    preloaded[key] = audio;
  }
  return preloaded[key];
}

// Plays a named sound effect, or a specific file within a pooled one (`variant`, an index -
// see playDealSound in main.js, which plays through a pool in a fixed sequence rather than
// randomly). Clones the underlying element each time so rapid repeated triggers (e.g.
// undoing several times quickly) don't cut each other off mid-playback. Failures (missing
// file, autoplay policy before any gesture) are swallowed - sound is never a gameplay
// dependency.
export function playSound(name, variant) {
  if (volume <= 0) return;
  const instance = getTemplate(name, variant).cloneNode();
  instance.volume = 0.6 * volume;
  instance.play().catch(() => {});
}

// Picks a random file from a pooled sound rather than always the first one, so a repeated
// event (every run completion) doesn't sound identical every time. No-op-equivalent (always
// "variant 0") for a sound that isn't actually a pool.
export function playRandomSound(name) {
  const entry = SOUND_PATHS[name];
  const count = Array.isArray(entry) ? entry.length : 1;
  playSound(name, Math.floor(Math.random() * count));
}
