// The live project can keep its own sound module and recordings. The standalone
// build has no audio dependencies and makes no requests for absent files.
let sounds;
// setVolume can be called (from applying saved settings) before the dynamic import above
// resolves - remembered here and flushed once sounds is actually available, so the volume
// in effect for the very first sound played matches the player's saved slider position.
let pendingVolume;
if (globalThis.PRECACHE_URLS?.includes('./ui/sound.js')) {
  import('./sound.js').then(api => {
    sounds = api;
    if (pendingVolume !== undefined) sounds.setVolume(pendingVolume);
  }).catch(() => {});
}
export function playSound(...args) { sounds?.playSound?.(...args); }
export function playRandomSound(...args) { sounds?.playRandomSound?.(...args); }
export function setVolume(fraction) {
  pendingVolume = fraction;
  sounds?.setVolume?.(fraction);
}
