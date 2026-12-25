// The live project can keep its own sound module and recordings. The standalone
// build has no audio dependencies and makes no requests for absent files.
let sounds;
if (globalThis.PRECACHE_URLS?.includes('./ui/sound.js')) {
  import('./sound.js').then(api => { sounds = api; }).catch(() => {});
}
export function playSound(...args) { sounds?.playSound?.(...args); }
export function playRandomSound(...args) { sounds?.playRandomSound?.(...args); }
