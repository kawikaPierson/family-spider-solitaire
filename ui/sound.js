// Thin sound-effect player.
// Exported so scripts/generate-sw-manifest.mjs can precache exactly these files without
// duplicating the list by hand.
export const SOUND_PATHS = {
  cardDrop: 'assets/audio/card_drop.mp3',
  cardFlip: 'assets/audio/card_flip.mp3',
  redeal: 'assets/audio/redeal.mp3',
  run: 'assets/audio/run.mp3',
};

const preloaded = {};

function getTemplate(name) {
  if (!preloaded[name]) {
    const audio = new Audio(SOUND_PATHS[name]);
    audio.preload = 'auto';
    preloaded[name] = audio;
  }
  return preloaded[name];
}

// Plays a named sound effect. Clones the underlying element each time so rapid repeated
// triggers (e.g. undoing several times quickly) don't cut each other off mid-playback.
// Failures (missing file, autoplay policy before any gesture) are swallowed - sound is
// never a gameplay dependency.
export function playSound(name) {
  const instance = getTemplate(name).cloneNode();
  instance.volume = 0.6;
  instance.play().catch(() => {});
}
