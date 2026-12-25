// Exercise the worker's real handlers with an in-memory Cache Storage adapter.
// This checks file coverage and failure handling without claiming a browser install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { FACE_DECKS, cardArtPath } from '../assets/cardArt/faceDeckRegistry.js';
import { CARD_BACKS, backArtPath } from '../assets/cardArt/backRegistry.js';
const file = path => new URL('../' + path, import.meta.url);
const read = path => readFileSync(file(path), 'utf8');
const scope = 'https://example.test/family-spider-solitaire/';
const handlers = {};
const self = { registration: { scope }, clients: { claim() {} },
  addEventListener(type, fn) { handlers[type] = fn; } };
const stores = new Map();
let fail = true;
const caches = {
  keys: () => [...stores.keys()],
  delete: name => stores.delete(name),
  open(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const data = stores.get(name);
    return {
      addAll(requests) {
        assert.ok(requests.length <= 8);
        for (const request of requests) {
          if (fail && data.size === 10) throw Error('network interrupted');
          data.set(request.url, request.url);
        }
      },
      match(request) { return data.get(request.url ?? request); }
    };
  }
};
const ctx = { URL, Request, self, caches, importScripts(path) { runInNewContext(read(path), ctx); } };
runInNewContext(read('service-worker.js'), ctx);
test('Precache includes every playable face, back, icon and module, relative to a subfolder', () => {
  const paths = new Set(self.PRECACHE_URLS);
  assert.equal(paths.size, self.PRECACHE_URLS.length);
  for (const path of paths) if (path !== './') assert.ok(statSync(file(path)).isFile());
  for (const deck of FACE_DECKS) for (const suit of ['spades','hearts','diamonds','clubs']) {
    for (let rank=1; rank<=13; rank++) assert.ok(paths.has('./'+cardArtPath(deck.id,rank,suit)));
  }
  for (const back of CARD_BACKS) assert.ok(paths.has('./'+backArtPath(back.id)));
  for (const icon of JSON.parse(read('manifest.webmanifest')).icons) assert.ok(paths.has('./'+icon.src));
  for (const path of ['./ui/main.js','./ui/solvabilityWorker.js','./assets/starterDifficultyDeals.json','./index.html']) {
    assert.ok(paths.has(path));
  }
});
test('An incomplete install preserves the previous cache; success serves only game assets', async () => {
  const old = 'spider-precache-0000000000000000';
  stores.set(old,new Map()); stores.set('other-app',new Map());
  let result;
  const event = {waitUntil: task => {result=task;}};
  handlers.install(event);
  await assert.rejects(result,/network interrupted/);
  assert.deepEqual(caches.keys(),[old,'other-app']);
  fail=false;
  handlers.install(event);
  await result;
  handlers.activate(event);
  await result;
  assert.ok(!stores.has(old) && stores.has('other-app'));
  const cached = (url, mode='same-origin') => {
    let response;
    handlers.fetch({request:{method:'GET',url,mode}, respondWith: value => {response=value;}});
    return response;
  };
  assert.equal(await cached(scope+'index.html?launch=1','navigate'),scope);
  assert.equal(await cached(scope+'ui/main.js'),scope+'ui/main.js');
  assert.equal(cached(scope+'other-page/','navigate'),undefined);
  assert.equal(cached(scope+'ui/main.js?random=1'),undefined);
});
