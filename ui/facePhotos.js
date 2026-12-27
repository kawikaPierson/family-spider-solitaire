// Personal J/Q/K photos: IndexedDB storage, cover-fit crop math, and per-deck-style
// compositing. Mirrors ui/suitPalette.js's own "fetch an SVG's text, string-splice it, hand
// back a blob URL" pipeline so the two compose instead of fighting - a personalized face still
// ends up going through that same recolorSvg for Four colors, just with the portrait swapped
// first. Nothing in this file ever touches gameState/history - this is a rendering-layer
// concern only, same as suitPalette.js.
import { FACE_DECKS, findFaceDeck, cardArtPath } from '../assets/cardArt/faceDeckRegistry.js';
import { recolorSvg } from './suitPalette.js';

const DB_NAME = 'spiderSolitaire.photos';
const DB_VERSION = 1;
const STORE = 'faces';
// Longest edge kept for the stored source image - generous enough to recrop later without
// visible quality loss, small enough to keep IndexedDB and the compositing canvas cheap.
const MAX_SOURCE_EDGE = 1600;
// Devices pixel-double routinely; render the composited window at a few times its own viewBox
// units so it still looks crisp zoomed in, without going so large it's slow to draw.
const PX_PER_UNIT = 3;
const RANK_IDS = { 11: 'J', 12: 'Q', 13: 'K' };
const RANK_NUMBERS = { J: 11, Q: 12, K: 13 };
const ALL_SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

export function rankIdFor(rank) {
  return RANK_IDS[rank] || null;
}

// ---- IndexedDB (raw) - every access goes through globalThis.indexedDB, not a hardcoded
// import, so tests can swap in a tiny in-memory fake the same way test/palette.mjs
// monkeypatches globalThis.fetch. ----
let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const idb = globalThis.indexedDB;
      if (!idb) { reject(new Error('IndexedDB unavailable')); return; }
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'rank' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB blocked'));
    });
    // A transient failure (private browsing, quota, a blocked upgrade) shouldn't be cached
    // forever - let the next call try opening again.
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

async function readRecord(rankId) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readonly');
  const result = await reqToPromise(tx.objectStore(STORE).get(rankId));
  return result || null;
}

// Resolves only after the transaction actually commits - a rejected/aborted transaction never
// reaches here, so the in-memory record cache below is never updated on a failed save, which is
// what keeps a failed save from clobbering a working photo.
function writeRecord(record) {
  return new Promise(async (resolve, reject) => {
    let db;
    try { db = await openDb(); } catch (err) { reject(err); return; }
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB save failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB save aborted'));
  });
}

function deleteRecord(rankId) {
  return new Promise(async (resolve, reject) => {
    let db;
    try { db = await openDb(); } catch (err) { reject(err); return; }
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(rankId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB delete aborted'));
  });
}

function clearAllRecords() {
  return new Promise(async (resolve, reject) => {
    let db;
    try { db = await openDb(); } catch (err) { reject(err); return; }
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB clear failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB clear aborted'));
  });
}

// ---- Public storage API: a small cache-aside layer in front of the raw IndexedDB calls above,
// so the hot render path (getPersonalFaceUrl, called for every face-up J/Q/K card on every
// render) only hits IndexedDB once per rank until something actually changes. ----
const recordCache = new Map(); // rankId -> record|null

export async function getPhotoRecord(rankId) {
  if (recordCache.has(rankId)) return recordCache.get(rankId);
  const record = await readRecord(rankId);
  recordCache.set(rankId, record);
  return record;
}

export function defaultCrop() {
  return { u: 0.5, v: 0.5, zoom: 1, rotation: 0 };
}

// ui/main.js's renderBoard() only rebuilds a column's card elements when its own memoized
// `style` key (face deck + four colors + back) changes - a photo edit touches none of those,
// so without this, the board would only ever pick up a new/removed photo on a full reload.
// Bumped on every put/delete/deleteAll below; main.js folds the current value into that same
// style key so a photo change invalidates the memoization exactly like any other appearance
// change does.
let photosVersion = 0;
export function getPhotosVersion() {
  return photosVersion;
}

// Only updates the in-memory cache (and therefore only invalidates every composite built from
// it) after the write has actually committed - see writeRecord above.
export async function putPhotoRecord(rankId, { blob, sourceW, sourceH, crop }) {
  const record = { rank: rankId, blob, sourceW, sourceH, crop, updatedAt: Date.now() };
  await writeRecord(record);
  recordCache.set(rankId, record);
  invalidateRank(rankId);
  photosVersion++;
  return record;
}

export async function deletePhotoRecord(rankId) {
  await deleteRecord(rankId);
  recordCache.set(rankId, null);
  invalidateRank(rankId);
  photosVersion++;
}

export async function deleteAllPhotos() {
  await clearAllRecords();
  for (const rankId of Object.values(RANK_IDS)) {
    recordCache.set(rankId, null);
    invalidateRank(rankId);
  }
  photosVersion++;
}

// ---- Cover-fit crop math (pure - no DOM, fully unit-testable). ----
// Framing is stored as a focus center + zoom rather than a fixed-aspect rect, specifically so
// the same saved crop can be reprojected onto any deck style's own window aspect later without
// stretching: each style asks for its own frameAspect and gets the biggest box of that shape,
// centered on the same point, clamped to source bounds. Clamping is what guarantees no blank
// space ever shows inside the frame, at any zoom/pan/rotation.
export function coverCropRect({ sourceW, sourceH, rotation = 0, u = 0.5, v = 0.5, zoom = 1, frameAspect }) {
  const swapped = rotation === 90 || rotation === 270;
  const rotatedW = swapped ? sourceH : sourceW;
  const rotatedH = swapped ? sourceW : sourceH;
  const z = Math.max(1, zoom);
  let cropW, cropH;
  if (rotatedW / rotatedH > frameAspect) {
    cropH = Math.min(rotatedH, rotatedH / z);
    cropW = cropH * frameAspect;
  } else {
    cropW = Math.min(rotatedW, rotatedW / z);
    cropH = cropW / frameAspect;
  }
  let x = u * rotatedW - cropW / 2;
  let y = v * rotatedH - cropH / 2;
  x = Math.max(0, Math.min(rotatedW - cropW, x));
  y = Math.max(0, Math.min(rotatedH - cropH, y));
  return { x, y, w: cropW, h: cropH };
}

// ---- Image intake: file -> a normalized, storable source image. ----
// createImageBitmap's imageOrientation:'from-image' both decodes and corrects EXIF rotation in
// one step (handles a sideways photo); the subsequent canvas round-trip is what strips all
// metadata (EXIF/GPS) by construction, and there is no network call anywhere in this module, so
// "never upload it" holds structurally rather than as a separate rule to remember.
export async function prepareSourceImage(file) {
  if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
    throw new Error('That file isn’t a photo.');
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Couldn’t read that photo.');
  }
  try {
    const scale = Math.min(1, MAX_SOURCE_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Couldn’t process that photo.')), 'image/jpeg', 0.9);
    });
    return { blob, width, height };
  } finally {
    bitmap.close?.();
  }
}

// ---- Compositing ----

function polygonBBox(polygon) {
  const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function frameBoxFor(photoWindow) {
  return photoWindow.shape === 'clipPolygon' ? polygonBBox(photoWindow.polygon) : photoWindow.rect;
}

export function frameAspectFor(photoWindow) {
  const box = frameBoxFor(photoWindow);
  return box.width / box.height;
}

// Draws `bitmap` rotated by `rotation` degrees into a same-rotated-size canvas - a separate
// pass from cropping below so coverCropRect's math (which already works in rotated-source
// pixel space) can read straight off this canvas's own width/height.
export function rotateBitmapToCanvas(bitmap, rotation) {
  const swapped = rotation === 90 || rotation === 270;
  const w = swapped ? bitmap.height : bitmap.width;
  const h = swapped ? bitmap.width : bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.translate(w / 2, h / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  return canvas;
}

function renderWindowImage(bitmap, rotation, cropRect, outW, outH) {
  const rotated = rotateBitmapToCanvas(bitmap, rotation);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(rotated, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, outW, outH);
  return canvas.toDataURL('image/png');
}

// rankId -> Promise<{bitmap, record}|null>, deduped by record.updatedAt so concurrent callers
// (several face-up cards of the same rank rendering at once) share one decode.
const bitmapCache = new Map();
async function getBitmapEntry(rankId) {
  const record = await getPhotoRecord(rankId);
  if (!record) { bitmapCache.delete(rankId); return null; }
  const cached = bitmapCache.get(rankId);
  if (cached) {
    const resolved = await cached.catch(() => null);
    if (resolved && resolved.record.updatedAt === record.updatedAt) return resolved;
  }
  const promise = createImageBitmap(record.blob).then(bitmap => ({ bitmap, record }));
  bitmapCache.set(rankId, promise);
  return promise;
}

// rankId -> { updatedAt, byShapeKey: Map(shapeKey -> dataUrl) } - one rendered window image per
// distinct window SHAPE (not per deck id), so a light/dark pair sharing the same window never
// gets cropped twice.
// Shared by the storage-backed path below and the cropper's own live (unsaved) preview -
// takes the crop/bitmap directly rather than reading from the record cache.
function renderCropToDataUrl(bitmap, sourceW, sourceH, crop, photoWindow) {
  const box = frameBoxFor(photoWindow);
  const frameAspect = box.width / box.height;
  const cropRect = coverCropRect({ sourceW, sourceH, rotation: crop.rotation, u: crop.u, v: crop.v, zoom: crop.zoom, frameAspect });
  const outW = Math.max(1, Math.round(box.width * PX_PER_UNIT));
  const outH = Math.max(1, Math.round(box.height * PX_PER_UNIT));
  return renderWindowImage(bitmap, crop.rotation, cropRect, outW, outH);
}

const windowImageCache = new Map();
async function getWindowImageDataUrl(rankId, photoWindow) {
  const entry = await getBitmapEntry(rankId);
  if (!entry) return null;
  const shapeKey = JSON.stringify(photoWindow);
  let slot = windowImageCache.get(rankId);
  if (!slot || slot.updatedAt !== entry.record.updatedAt) {
    slot = { updatedAt: entry.record.updatedAt, byShapeKey: new Map() };
    windowImageCache.set(rankId, slot);
  }
  if (slot.byShapeKey.has(shapeKey)) return slot.byShapeKey.get(shapeKey);
  const dataUrl = renderCropToDataUrl(entry.bitmap, entry.record.sourceW, entry.record.sourceH, entry.record.crop, photoWindow);
  slot.byShapeKey.set(shapeKey, dataUrl);
  return dataUrl;
}

// Simplified/Large and Classic: a plain clipped rect, appended as the SVG's last element so it
// occludes every illustration path already behind it in paint order. See faceDeckRegistry.js's
// `photoWindow` doc for how each rect was chosen.
function compositeRectSvg(svgText, rect, dataUrl) {
  const layer =
    `<defs><clipPath id="personalPhotoClip"><rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="${rect.rx || 0}"/></clipPath></defs>` +
    `<g clip-path="url(#personalPhotoClip)"><image href="${dataUrl}" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="none"/></g>`;
  return svgText.replace(/<\/svg>\s*$/, layer + '</svg>');
}

// Vector: the court figure's own body/crown silhouette is covered by the photo, clipped to the
// combined two-half polygon derived in faceDeckRegistry.js's VECTOR_WINDOW. Neither half's
// scepter is re-emitted on top - the scepter art already extends past the polygon on both ends
// (that's deliberate in the source art, not an artifact), so its suit-symbol finial keeps
// showing past the photo's edge at both corners without needing to redraw anything in front of
// the photo itself.
function compositeVectorSvg(svgText, photoWindow, dataUrl) {
  const { polygon } = photoWindow;
  const box = polygonBBox(polygon);
  const pointsAttr = polygon.map(p => p.join(',')).join(' ');
  const layer =
    `<defs><clipPath id="personalPhotoClip"><polygon points="${pointsAttr}"/></clipPath></defs>` +
    `<g clip-path="url(#personalPhotoClip)"><image href="${dataUrl}" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" preserveAspectRatio="none"/></g>`;
  return svgText.replace(/<\/svg>\s*$/, layer + '</svg>');
}

export function compositeSvg(svgText, photoWindow, dataUrl) {
  return photoWindow.shape === 'clipPolygon'
    ? compositeVectorSvg(svgText, photoWindow, dataUrl)
    : compositeRectSvg(svgText, photoWindow.rect, dataUrl);
}

// The base deck SVG rarely changes mid-session - cache its text by path so repeated composites
// (every face-up card of a personalized rank, plus every live preview frame in the cropper)
// don't each refetch the same static asset.
const baseSvgTextCache = new Map(); // path -> Promise<string|null>
function fetchBaseSvgText(deckId, rank, suit) {
  const path = cardArtPath(deckId, rank, suit, { preferMobile: false });
  if (!baseSvgTextCache.has(path)) {
    baseSvgTextCache.set(path, fetch(path).then(r => (r.ok ? r.text() : null)).catch(() => null));
  }
  return baseSvgTextCache.get(path);
}

async function composeFace(dataUrl, deck, rank, suit, fourColorOn) {
  const baseSvg = await fetchBaseSvgText(deck.id, rank, suit);
  if (!baseSvg) return null;
  let composed = compositeSvg(baseSvg, deck.photoWindow, dataUrl);
  if (fourColorOn) composed = recolorSvg(composed, suit, deck.theme === 'dark');
  return composed;
}

// Final per-(deck, rank, suit, four-color) composited face, cached and reused for both copies
// of the card - keyed off the stored record's own updatedAt, so an edit or delete invalidates
// every cache entry it should just by no longer matching any key built from the new value (see
// invalidateRank, which also explicitly revokes the stale blob URLs rather than leaking them).
const compositeCache = new Map(); // key -> blobUrl
const compositeKeysByRank = new Map(); // rankId -> Set(key)

// A second, synchronous-only index onto the exact same blob URLs, keyed without the record's
// updatedAt (so a caller that doesn't know it yet can still look one up). getPersonalFaceUrl
// always goes through IndexedDB first (an async record read) even on a full cache hit, which is
// enough of a delay that a card's <img> briefly paints the plain, unpersonalized art first on
// every single move/undo before the swap lands - see getPersonalFaceUrlSync and
// warmPersonalFaceCache below, which exist specifically to let ui/main.js's faceImage() skip
// that round trip entirely once a rank's photo has been warmed.
const syncFaceCache = new Map(); // "deckId:rankId:suit:fourColorOn" -> blobUrl
function syncKey(deckId, rankId, suit, fourColorOn) {
  return `${deckId}:${rankId}:${suit}:${fourColorOn}`;
}

export async function getPersonalFaceUrl(deckId, rank, suit, fourColorOn) {
  const rankId = rankIdFor(rank);
  if (!rankId) return null;
  const deck = findFaceDeck(deckId);
  if (!deck?.photoWindow) return null;
  const record = await getPhotoRecord(rankId);
  if (!record) return null;
  const key = `${deckId}:${rankId}:${suit}:${fourColorOn}:${record.updatedAt}`;
  let blobUrl = compositeCache.get(key);
  if (!blobUrl) {
    const dataUrl = await getWindowImageDataUrl(rankId, deck.photoWindow);
    if (!dataUrl) return null;
    const composed = await composeFace(dataUrl, deck, rank, suit, fourColorOn);
    if (!composed) return null;
    blobUrl = URL.createObjectURL(new Blob([composed], { type: 'image/svg+xml' }));
    compositeCache.set(key, blobUrl);
    if (!compositeKeysByRank.has(rankId)) compositeKeysByRank.set(rankId, new Set());
    compositeKeysByRank.get(rankId).add(key);
  }
  syncFaceCache.set(syncKey(deckId, rankId, suit, fourColorOn), blobUrl);
  return blobUrl;
}

// Synchronous counterpart to getPersonalFaceUrl - returns the already-warmed blob URL, or null
// if that exact combination hasn't been composited yet (a brand new photo before its first
// warmPersonalFaceCache call, or a style/four-color combination never actually displayed). The
// caller (faceImage) falls back to the plain art + the async path above in that case, same as
// before this existed - this is purely a fast path for the overwhelmingly common case where the
// photo was already warmed at save time.
export function getPersonalFaceUrlSync(deckId, rank, suit, fourColorOn) {
  const rankId = rankIdFor(rank);
  if (!rankId) return null;
  return syncFaceCache.get(syncKey(deckId, rankId, suit, fourColorOn)) || null;
}

// Composites every (deck, suit, four-color) combination for one rank up front - called right
// after a photo is saved/deleted (and once at startup for any rank that already has one), so
// every move/undo afterward can go straight through getPersonalFaceUrlSync with no IndexedDB
// round trip and therefore no flash back to the plain art. Cheap in practice: the per-shape
// cropped photo and each deck's base SVG text are both already cached (see getWindowImageDataUrl/
// fetchBaseSvgText), so this is just string-splicing, not re-decoding or re-fetching anything.
export async function warmPersonalFaceCache(rankId) {
  const rank = RANK_NUMBERS[rankId];
  if (!rank) return;
  const record = await getPhotoRecord(rankId);
  if (!record) return;
  await Promise.all(
    FACE_DECKS.flatMap(deck =>
      ALL_SUITS.flatMap(suit => [false, true].map(fourColorOn =>
        getPersonalFaceUrl(deck.id, rank, suit, fourColorOn)
      ))
    )
  );
}

// The cropper's own live preview, while the player is still dragging/zooming/rotating and
// nothing has been saved yet - shares compositing with the storage-backed path above, just
// fed a crop/bitmap straight from the in-dialog state instead of a stored record. Returns raw
// SVG text (not a blob URL/cached) since the crop is actively changing from call to call; the
// caller owns wrapping and revoking its own short-lived blob URL.
export async function renderPreviewSvgText({ bitmap, sourceW, sourceH, crop }, deckId, rank, suit, fourColorOn) {
  const deck = findFaceDeck(deckId);
  if (!deck?.photoWindow) return null;
  const dataUrl = renderCropToDataUrl(bitmap, sourceW, sourceH, crop, deck.photoWindow);
  return composeFace(dataUrl, deck, rank, suit, fourColorOn);
}

// The Settings slot thumbnail itself - cropped to the GIVEN deck's own window shape (so the
// slot previews exactly what the player will see on the actual card), falling back to a plain
// square if no deck/window is given.
export async function getSlotThumbnailUrl(rankId, photoWindow) {
  return getWindowImageDataUrl(rankId, photoWindow || { shape: 'clipRect', rect: { x: 0, y: 0, width: 64, height: 64 } });
}

export function invalidateRank(rankId) {
  bitmapCache.delete(rankId);
  windowImageCache.delete(rankId);
  const keys = compositeKeysByRank.get(rankId);
  if (keys) {
    for (const key of keys) {
      const url = compositeCache.get(key);
      if (url) URL.revokeObjectURL(url);
      compositeCache.delete(key);
    }
    compositeKeysByRank.delete(rankId);
  }
  // Stale sync entries would otherwise keep serving a just-deleted/just-replaced photo's old
  // composite - cheap to just sweep every (deck, suit, four-color) combination for this rank.
  for (const deck of FACE_DECKS) {
    for (const suit of ALL_SUITS) {
      for (const fourColorOn of [false, true]) syncFaceCache.delete(syncKey(deck.id, rankId, suit, fourColorOn));
    }
  }
}

export function invalidateAll() {
  for (const rankId of Object.values(RANK_IDS)) invalidateRank(rankId);
}
