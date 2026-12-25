// Exercise the project's existing module worker under Node using a Web Worker
// message adapter. This is not a browser or service-worker test.
import {verifyCacheEntry,makeCacheEntry} from '../engine/difficultyCache.js';
import {adapterEngine as engine} from '../engine/difficultyDealCache.js';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
const url=new URL('../ui/solvabilityWorker.js',import.meta.url);
const script=`
import { parentPort } from 'node:worker_threads';
globalThis.self={ postMessage: value=>parentPort.postMessage(value) };
Object.defineProperty(globalThis,'crypto',{value:{randomUUID:()=> 'demo-3'}});
Math.random=()=>.000000003;
await import('${url}');
parentPort.on('message',data=>self.onmessage({data}));`;
const worker=new Worker(script,{eval:true});
const timer=setTimeout(()=>{worker.terminate();throw Error('Timeout waiting for worker result')},35000);
worker.on('message',({type,result})=>{
  clearTimeout(timer);worker.terminate();
  assert.equal(type,'result');assert.equal(result.plannedAttempts,9);
  assert.equal(result.status,'proven-solvable');assert.ok(result.openingProgress);
  assert.ok(result.strategyTrace.length);
  const entry=makeCacheEntry(engine,result);
  assert.ok(verifyCacheEntry(engine,entry));
  assert.deepEqual(entry.certificate.openingProgress,result.openingProgress);
  console.log('Worker -> result -> cache passed',result.source,result.openingProgress);
});
worker.postMessage({type:'fill',suitCount:1});
