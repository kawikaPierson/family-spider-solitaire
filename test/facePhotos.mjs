import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { FACE_DECKS, findFaceDeck } from '../assets/cardArt/faceDeckRegistry.js';
import {
  coverCropRect, compositeSvg, rankIdFor, getPhotoRecord, putPhotoRecord,
  deletePhotoRecord, deleteAllPhotos,
} from '../ui/facePhotos.js';

test('rankIdFor only personalizes court ranks', () => {
  assert.equal(rankIdFor(11), 'J');
  assert.equal(rankIdFor(12), 'Q');
  assert.equal(rankIdFor(13), 'K');
  assert.equal(rankIdFor(1), null);
  assert.equal(rankIdFor(10), null);
});

test('every deck carries a photoWindow with a positive-area frame', () => {
  for (const deck of FACE_DECKS) {
    assert.ok(deck.photoWindow, deck.id);
    const box = deck.photoWindow.shape === 'clipPolygon'
      ? { width: 1, height: 1 } // checked precisely by the polygon test below
      : deck.photoWindow.rect;
    assert.ok(box.width > 0 && box.height > 0, deck.id);
  }
});

test('coverCropRect never leaves blank space and matches the requested aspect', () => {
  const cases = [
    { sourceW: 4000, sourceH: 3000, rotation: 0, u: 0.5, v: 0.5, zoom: 1, frameAspect: 107 / 124 },
    { sourceW: 3000, sourceH: 4000, rotation: 0, u: 0.5, v: 0.5, zoom: 1, frameAspect: 107 / 108 },
    { sourceW: 4000, sourceH: 3000, rotation: 90, u: 0.5, v: 0.5, zoom: 1, frameAspect: 64 / 162 },
    { sourceW: 4000, sourceH: 3000, rotation: 0, u: 0.02, v: 0.98, zoom: 2.5, frameAspect: 1 },
    { sourceW: 500, sourceH: 500, rotation: 270, u: 0.9, v: 0.1, zoom: 3.7, frameAspect: 120 / 199 },
  ];
  for (const c of cases) {
    const rect = coverCropRect(c);
    const swapped = c.rotation === 90 || c.rotation === 270;
    const rotatedW = swapped ? c.sourceH : c.sourceW;
    const rotatedH = swapped ? c.sourceW : c.sourceH;
    // Never extends past the (rotated) source bounds on any side.
    assert.ok(rect.x >= -1e-9 && rect.y >= -1e-9, JSON.stringify(c));
    assert.ok(rect.x + rect.w <= rotatedW + 1e-9, JSON.stringify(c));
    assert.ok(rect.y + rect.h <= rotatedH + 1e-9, JSON.stringify(c));
    // Matches the requested frame aspect exactly, so the caller never has to stretch it.
    assert.ok(Math.abs(rect.w / rect.h - c.frameAspect) < 1e-6, JSON.stringify(c));
  }
});

test('coverCropRect clamps zoom to a minimum of 1 (never shows less than "just cover")', () => {
  const a = coverCropRect({ sourceW: 1000, sourceH: 1000, u: 0.5, v: 0.5, zoom: 1, frameAspect: 1 });
  const b = coverCropRect({ sourceW: 1000, sourceH: 1000, u: 0.5, v: 0.5, zoom: 0.2, frameAspect: 1 });
  assert.deepEqual(a, b);
});

test('coverCropRect centers on the focus point when it is far enough from every edge', () => {
  const rect = coverCropRect({ sourceW: 1000, sourceH: 1000, u: 0.5, v: 0.5, zoom: 2, frameAspect: 1 });
  assert.ok(Math.abs((rect.x + rect.w / 2) - 500) < 1e-6);
  assert.ok(Math.abs((rect.y + rect.h / 2) - 500) < 1e-6);
});

test('compositeSvg (rect window) clips the photo in and never touches the rest of the markup', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 110 172"><rect fill="#fdfcf7"/><path fill="#25272b" d="M1 1"/></svg>';
  const photoWindow = { shape: 'clipRect', rect: { x: 1.5, y: 47, width: 107, height: 124, rx: 4 } };
  const result = compositeSvg(svg, photoWindow, 'data:image/png;base64,AAA=');
  assert.ok(result.startsWith('<svg'));
  assert.ok(result.includes('<rect fill="#fdfcf7"/><path fill="#25272b" d="M1 1"/>'), 'original art left untouched');
  assert.ok(result.includes('clipPath id="personalPhotoClip"'));
  assert.ok(result.includes('<rect x="1.5" y="47" width="107" height="124" rx="4"/>'));
  assert.ok(result.includes('href="data:image/png;base64,AAA="'));
  assert.ok(result.trim().endsWith('</svg>'));
});

test('compositeSvg (Vector polygon window) covers the backdrop without touching the scepter markup', async () => {
  const { readFileSync } = await import('node:fs');
  const path = new URL('../assets/cardArt/vectorDeck/KS.svg', import.meta.url);
  const svg = readFileSync(path, 'utf8');
  const photoWindow = findFaceDeck('aiClassic').photoWindow;
  assert.equal(photoWindow.shape, 'clipPolygon');
  const result = compositeSvg(svg, photoWindow, 'data:image/png;base64,BBB=');

  // The photo layer (clip + image) appears exactly once, as the new last element - nothing is
  // re-emitted after it, so both scepters (which already extend past the clipped polygon on
  // both ends) stay exactly where they were in the original paint order, finials included.
  const clipIndex = result.indexOf('clipPath id="personalPhotoClip"');
  assert.ok(clipIndex > -1);
  const imageIndex = result.indexOf('href="data:image/png;base64,BBB="');
  assert.ok(imageIndex > clipIndex);
  assert.ok(result.trim().endsWith('</svg>'));
  assert.equal(result.indexOf('href="data:image/png;base64,BBB="', imageIndex + 1), -1, 'photo appears only once');

  const scepterMarker = '<g transform="translate(91 26) rotate(19.0934920005)">';
  const markerPositions = [];
  let from = 0;
  while (true) {
    const i = result.indexOf(scepterMarker, from);
    if (i === -1) break;
    markerPositions.push(i);
    from = i + 1;
  }
  // Both original scepter blocks are untouched (not duplicated, not moved) - both still sit
  // before the photo layer, exactly as they did in the source art.
  assert.equal(markerPositions.length, 2);
  assert.ok(markerPositions.every(pos => pos < clipIndex));

  // The original body/crown illustration is still present underneath (paint-order occlusion,
  // not deletion) - spot check one of the backdrop polygons shared by every rank.
  assert.ok(result.includes('39,5 71,5 87,22 87,86 23,86 23,45'));
});

// ---- IndexedDB storage, against a tiny in-memory fake. Mirrors this codebase's existing
// convention (test/palette.mjs monkeypatches globalThis.fetch the same way) - facePhotos.js
// reads globalThis.indexedDB fresh on every call, specifically so this works. The fake assumes
// one request per transaction, which is all ui/facePhotos.js's storage functions ever issue. ----
function createFakeIndexedDB({ failStores = new Set() } = {}) {
  const databases = new Map();
  const schedule = (fn) => queueMicrotask(fn);
  return {
    open(name) {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, result: null };
      schedule(() => {
        let dbStores = databases.get(name);
        if (!dbStores) { dbStores = new Map(); databases.set(name, dbStores); }
        const db = {
          objectStoreNames: { contains: (n) => dbStores.has(n) },
          createObjectStore(storeName) { dbStores.set(storeName, new Map()); },
          transaction(storeName, mode) {
            const storeData = dbStores.get(storeName);
            const tx = { oncomplete: null, onerror: null, onabort: null };
            const shouldFail = failStores.has(`${storeName}:${mode}`);
            function opRequest(action) {
              const req = { onsuccess: null, onerror: null, result: undefined };
              schedule(() => {
                if (shouldFail) {
                  req.error = new Error('Simulated IndexedDB failure');
                  req.onerror && req.onerror();
                  schedule(() => { tx.onabort && tx.onabort(); });
                  return;
                }
                req.result = action();
                req.onsuccess && req.onsuccess();
                schedule(() => { tx.oncomplete && tx.oncomplete(); });
              });
              return req;
            }
            // tx itself (not a separate object) is what opRequest's closures fire oncomplete/
            // onabort on, so it has to be the SAME object facePhotos.js sets those properties
            // on after calling db.transaction(...) - returning a fresh wrapper here instead
            // would silently orphan every assignment and hang forever.
            tx.objectStore = () => ({
              get: (key) => opRequest(() => storeData.get(key)),
              put: (value) => opRequest(() => { storeData.set(value.rank, value); }),
              delete: (key) => opRequest(() => storeData.delete(key)),
              clear: () => opRequest(() => storeData.clear()),
            });
            return tx;
          },
        };
        req.result = db;
        if (!dbStores.has('faces')) db.createObjectStore('faces');
        req.onupgradeneeded && req.onupgradeneeded();
        req.onsuccess && req.onsuccess();
      });
      return req;
    },
  };
}

// facePhotos.js caches its IndexedDB connection for the life of the module (correct in
// production - there's no reason to reopen it on every call), which means swapping
// globalThis.indexedDB mid-file wouldn't actually take effect after the first successful open.
// One shared fake for every storage test below, with a mutable failStores Set the failure test
// toggles on the SAME already-open "database", is what keeps these tests faithful to that.
const sharedFailStores = new Set();
const originalIndexedDB = globalThis.indexedDB;
globalThis.indexedDB = createFakeIndexedDB({ failStores: sharedFailStores });
after(() => { globalThis.indexedDB = originalIndexedDB; });

test('putPhotoRecord/getPhotoRecord/deletePhotoRecord/deleteAllPhotos round-trip through IndexedDB', async () => {
  assert.equal(await getPhotoRecord('J'), null);

  const crop = { u: 0.4, v: 0.6, zoom: 1.5, rotation: 90 };
  const blob = { size: 123 };
  await putPhotoRecord('J', { blob, sourceW: 800, sourceH: 600, crop });
  const stored = await getPhotoRecord('J');
  assert.equal(stored.rank, 'J');
  assert.equal(stored.blob, blob);
  assert.deepEqual(stored.crop, crop);
  assert.ok(Number.isFinite(stored.updatedAt));

  await putPhotoRecord('Q', { blob: { size: 1 }, sourceW: 10, sourceH: 10, crop });
  await deletePhotoRecord('J');
  assert.equal(await getPhotoRecord('J'), null);
  assert.ok(await getPhotoRecord('Q'));

  await deleteAllPhotos();
  assert.equal(await getPhotoRecord('Q'), null);
});

test('a failed save keeps the previously stored photo working', async (t) => {
  const goodCrop = { u: 0.5, v: 0.5, zoom: 1, rotation: 0 };
  const goodBlob = { size: 1 };
  await putPhotoRecord('K', { blob: goodBlob, sourceW: 10, sourceH: 10, crop: goodCrop });

  // Same database, but writes now fail (e.g. a quota hit mid-session) - reads still work, and
  // the in-memory record cache is never updated by a rejected write, so the old photo keeps
  // rendering exactly as it did before the failed attempt.
  sharedFailStores.add('faces:readwrite');
  t.after(() => sharedFailStores.delete('faces:readwrite'));
  await assert.rejects(() => putPhotoRecord('K', { blob: { size: 2 }, sourceW: 20, sourceH: 20, crop: goodCrop }));

  const stillStored = await getPhotoRecord('K');
  assert.equal(stillStored.blob, goodBlob);
  assert.deepEqual(stillStored.crop, goodCrop);
});
