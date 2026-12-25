// Deterministic score-to-slider mapping, cache-entry construction/verification, and
// difficulty-band selection. Storage-neutral (generic async get/put store adapter) - see
// engine/difficultyDealCache.js for this app's actual localStorage-backed pools. Deliberately
// omits the reference package's optional standalone IndexedDB store ("not tested in the
// deployed browser; prefer the existing cache" per its own README) - this app already has a
// working localStorage pattern to build on instead.
import {ANALYSIS_VERSION,measureSolution,scoreIdentity,measureOpeningProgress} from './complexityScreen.js';
const clone=x=>JSON.parse(JSON.stringify(x));
const stable=x=>Array.isArray(x)?'['+x.map(stable).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}':JSON.stringify(x);
export const CALIBRATION_VERSION='opening-adjusted-v2';
// Starter examples, NOT calibrated against humans or win rates. Anchors are
// raw strategic cost at slider values 0,25,50,75,100. Tune per suit/rule group.
export const DEFAULT_ANCHORS=Object.freeze({
  1:Object.freeze([3,6,10,15,32]),
  2:Object.freeze([15,32,45,62,95]),
  4:Object.freeze([55,82,99,116,150])
});
function anchorsFor(suitCount,anchors){
  const a=anchors??DEFAULT_ANCHORS[suitCount];
  if(!Array.isArray(a)||a.length!==5||a.some((x,i)=>!Number.isFinite(x)||x<0||(i>0&&x<=a[i-1])))throw Error('Expected five increasing score anchors');
  return a;
}
export function sliderToScore(slider,suitCount,anchors){
  const a=anchorsFor(suitCount,anchors);
  if(!Number.isFinite(slider)||slider<0||slider>100)throw Error('Slider must be 0–100');
  if(slider===100)return a[4];const i=Math.floor(slider/25);
  return a[i]+(a[i+1]-a[i])*(slider/25-i);
}
export function scoreToSlider(score,suitCount,anchors){
  const a=anchorsFor(suitCount,anchors);
  if(!Number.isFinite(score)||score<0)throw Error('Invalid complexity score');
  if(score<=a[0])return 0;if(score>=a[4])return 100;
  const i=a.findIndex((x,j)=>j>0&&score<=x)-1;
  return 25*(i+(score-a[i])/(a[i+1]-a[i]));
}
// These are selection heuristics, not estimates of a player's odds.
// Give the retained path a small, bounded adjustment for opening progress.
// The raw complexity and the verified proof remain independent of the slider.
export const OPENING_REFERENCE = Object.freeze({1:12, 2:13, 4:17});
export function effectiveScore(entry) {
  const successes = Number.isInteger(entry.verifiedSolutions) ? entry.verifiedSolutions : 1;
  const discount = Math.min(0.30, Math.max(0, successes - 1) * 0.03);
  const opening = entry.certificate?.openingProgress;
  const reference = OPENING_REFERENCE[entry.suitCount];
  let adjustment = 0;
  if (reference && opening?.hiddenAtStart > 0 && Number.isInteger(opening.cardsRevealed) &&
      opening.cardsRevealed >= 0 && opening.cardsRevealed <= opening.hiddenAtStart) {
    const equivalentReveals = 44 * opening.cardsRevealed / opening.hiddenAtStart;
    adjustment = Math.max(-0.10, Math.min(0.10, (reference - equivalentReveals) * 0.01));
  }
  return entry.complexity.score * (1 - discount) * (1 + adjustment);
}

export function makeCacheEntry(engine,result,{id}={}){
  if(result?.analysisVersion!==ANALYSIS_VERSION||result.status!=='proven-solvable'||!result.certificate||!result.complexity)throw Error('Expected verified portfolio result');
  if(!result.analysisComplete)throw Error('Portfolio is not finished');
  const cert=clone(result.certificate),complexity=measureSolution(engine,cert,result.complexity.weights);
  if(stable(complexity)!==stable(result.complexity)||complexity.scoreKey!==result.scoreKey)throw Error('Complexity does not match path');
  cert.openingProgress=measureOpeningProgress(engine,cert);
  const rules=cert.initialState.rules;
  if(!rules||rules.suitCount!==result.suitCount||![1,2,4].includes(rules.suitCount))throw Error('Missing or mismatched opening rules');
  const key=id??stable([cert.engineVersion,cert.generatorVersion,cert.initialKey]);
  if(typeof key!=='string'||!key.length)throw Error('Invalid deal ID');
  return {id:key,calibrationVersion:CALIBRATION_VERSION,analysisVersion:ANALYSIS_VERSION,analysisComplete:result.analysisComplete,
    suitCount:rules.suitCount,rules:clone(rules),dealSeed:cert.dealSeed,status:'proven-solvable',
    verifiedSolutions:result.verifiedSolutions,plannedAttempts:result.plannedAttempts,attempts:clone(result.attempts),
    source:clone(result.source),certificate:cert,complexity,scoreKey:complexity.scoreKey,savedAt:Date.now()};
}
export function verifyCacheEntry(engine,entry){
  try{
    if(entry?.status!=='proven-solvable'||entry.analysisVersion!==ANALYSIS_VERSION)return false;
    const cert=entry.certificate,scored=measureSolution(engine,cert,entry.complexity.weights);
    return scored.scoreKey===entry.scoreKey&&stable(scored)===stable(entry.complexity)&&
      stable(entry.rules)===stable(cert.initialState.rules)&&entry.suitCount===entry.rules.suitCount;
  }catch{return false;}
}
// Generic adapter to the existing cache, async get(id)/put(record). Use a
// single writer (or integrate compare-and-put in one catalog transaction).
export async function saveBest(engine,result,store,options={}){
  const entry=makeCacheEntry(engine,result,options);
  const old=await store.get(entry.id);
  if(old&&old.certificate.initialKey!==entry.certificate.initialKey)throw Error('Deal ID collision');
  if(old&&verifyCacheEntry(engine,old)&&old.scoreKey===entry.scoreKey){
    const a=old.complexity,b=entry.complexity;
    const oldBetter=a.scoreCents<b.scoreCents||a.scoreCents===b.scoreCents&&a.totalMoves<=b.totalMoves;
    // Never replace a simpler verified path with a more complex one.
    if(oldBetter&&old.analysisComplete)return old;
  }
  await store.put(entry);return entry;
}
export async function readBest(engine,store,id){
  const e=await store.get(id);if(!e)return null;
  if(!verifyCacheEntry(engine,e))throw Error('Invalid or outdated cache entry');
  return e;
}
// Return a randomly selected verified, completed, same-rules deal near the
// target. No silent downgrade when the desired band is empty. Caller must
// claim/remove the deal atomically in its own catalog, and exclude used deals.
export function selectDealForDifficulty(engine,entries,{rules,slider,weights={},anchors,tolerance=12,allowNearest=false,random=Math.random,excludeIds=[]}={}){
  const suitCount=rules?.suitCount;
  if(![1,2,4].includes(suitCount)||!Number.isFinite(tolerance)||tolerance<0||tolerance>100)throw Error('Invalid selection settings');
  const targetScore=sliderToScore(slider,suitCount,anchors),key=scoreIdentity(weights),excluded=new Set(excludeIds);
  const eligible=entries.filter(e=>e.analysisComplete&&e.scoreKey===key&&!excluded.has(e.id)&&stable(e.rules)===stable(rules)&&verifyCacheEntry(engine,e))
    .map(e=>{const actualSlider=scoreToSlider(effectiveScore(e),suitCount,anchors);return {entry:e,actualSlider,distance:Math.abs(actualSlider-slider)};});
  let pool=eligible.filter(x=>x.distance<=tolerance),fallback=false;
  if(!pool.length&&allowNearest&&eligible.length){
    const min=Math.min(...eligible.map(x=>x.distance));
    pool=eligible.filter(x=>x.distance===min);fallback=true;
  }
  if(!pool.length)return {entry:null,status:'need-more-deals',targetSlider:slider,targetScore,eligibleCount:eligible.length};
  const u=random();if(!Number.isFinite(u)||u<0||u>=1)throw Error('random must return [0,1)');
  const selected=pool[Math.floor(u*pool.length)];
  return {...selected,status:fallback?'nearest-fallback':'matched',targetSlider:slider,targetScore,eligibleCount:eligible.length,calibrationVersion:CALIBRATION_VERSION};
}
