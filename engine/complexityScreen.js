// Portfolio of positive-solvability searches. Score each verified primitive
// path independently of how the searcher happened to group its actions.
import {STRATEGIC_IDEAS,evaluateCandidate,verifyCertificate,orderedDealKey,runStart} from './strategySearch.js';
export {verifyCertificate,replayCertificate,measureOpeningProgress,STRATEGIC_IDEAS,listStrategicIdeas} from './strategySearch.js';
export const ANALYSIS_VERSION='strategic-portfolio-v1';
export const SCORE_VERSION='primitive-strategy-cost-v1';
const clone=x=>JSON.parse(JSON.stringify(x));
const up=c=>Boolean(c.faceUp??c.up);
const idx=m=>m.start??m.cardIndex;
const same=(a,b)=>a.rank===b.rank&&a.suit===b.suit;
const stable=x=>Array.isArray(x)?'['+x.map(stable).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}':JSON.stringify(x);
// Integer centipoints keep comparisons deterministic. All terms are additive.
// Score is not probability, search time, nor a minimum over unsearched paths.
export const DEFAULT_WEIGHTS=Object.freeze({
  transfer:5,mixedPlacement:100,temporaryParking:100,uncoverJoin:200,
  exchange:400,threeRunRotation:600,splitRun:600
});
export function resolveWeights(overrides={}){
  const w={...DEFAULT_WEIGHTS,...overrides};
  if(Object.keys(w).some(k=>!(k in DEFAULT_WEIGHTS)))throw Error('Unknown strategic-complexity weight');
  for(const v of Object.values(w))if(!Number.isSafeInteger(v)||v<0||v>100000)throw Error('Weights must be nonnegative integer centipoints');
  return w;
}
export function scoreIdentity(weights={}){return SCORE_VERSION+':'+stable(resolveWeights(weights));}
export function measureSolution(engine,certificate,weights={}){
  const w=resolveWeights(weights),v=verifyCertificate(engine,certificate);
  if(!v.ok)throw Error('Unverified path: '+v.reason);
  const counts={transfers:0,stockDeals:0,suitedPlacements:0,mixedPlacements:0,emptyPlacements:0,
    temporaryParking:0,uncoverJoins:0,exchanges:0,threeRunRotations:0,splitRuns:0};
  let facts=[];let state=clone(certificate.initialState);
  // No reliance on solver macro labels or how paths were generated.
  for(const move of certificate.moves){
    const m=clone(move);
    if(m.type==='deal'){counts.stockDeals++;facts.push({type:'deal'});state=engine.apply(state,m);continue;}
    const i=idx(m),a=state.columns[m.from],b=state.columns[m.to],base=a[i-1],cards=a.slice(i);
    const kind=!b.length?'empty':b.at(-1).suit===a[i].suit?'suited':'mixed';
    const f={type:'move',from:m.from,to:m.to,kind,exposedVisible:!!base&&up(base),
      completeRun:i===runStart(a),cards:cards.map(c=>({rank:c.rank,suit:c.suit})),wholeColumn:i===0};
    counts.transfers++;counts[kind+'Placements']++;
    if(!f.completeRun)counts.splitRuns++;
    // Parking to an empty column without revealing a hidden card, or merely
    // relocating a whole column. Captures reversible overhead.
    if(kind==='empty'&&(f.exposedVisible||f.wholeColumn))counts.temporaryParking++;
    facts.push(f);state=engine.apply(state,m);
  }
  // For pattern detection only, collapse immediate relocation of a whole
  // just-parked run to another empty column. Still charge every actual move
  // above, so an extra parking shuffle cannot evade the same pattern.
  const normalized=[];
  for(const f of facts){
    const p=normalized.at(-1);
    if(p?.type==='move'&&p.kind==='empty'&&f.type==='move'&&f.kind==='empty'&&f.wholeColumn&&f.from===p.to&&f.cards.length===p.cards.length&&f.cards.every((c,j)=>same(c,p.cards[j]))){
      normalized[normalized.length-1]={...p,to:f.to};
    }else normalized.push(f);
  }
  facts=normalized;
  function rotation(i,n){
    const a=facts[i];if(a?.type!=='move'||a.kind!=='empty'||!a.exposedVisible||!a.completeRun)return false;
    const used=new Set([a.from,a.to]);let destination=a.from;
    for(let j=1;j<n;j++){
      const b=facts[i+j];if(b?.type!=='move'||b.to!==destination||b.kind!=='suited'||!b.exposedVisible||!b.completeRun||used.has(b.from))return false;
      used.add(b.from);destination=b.from;
    }
    const last=facts[i+n];
    return last?.type==='move'&&last.from===a.to&&last.to===destination&&last.kind==='suited'&&last.completeRun&&last.cards.length===a.cards.length&&last.cards.every((c,j)=>same(c,a.cards[j]));
  }
  // Greedy non-overlapping patterns, longest rotation first. Mixed and parking
  // counts remain separate base costs. Does not claim to infer human intent.
  for(let i=0;i<facts.length;i++){
    if(rotation(i,3)){counts.threeRunRotations++;i+=3;continue;}
    if(rotation(i,2)){counts.exchanges++;i+=2;continue;}
    const a=facts[i],b=facts[i+1];
    if(a?.type==='move'&&a.kind!=='suited'&&a.exposedVisible&&b?.type==='move'&&b.kind==='suited'&&b.to===a.from&&b.from!==a.to){
      counts.uncoverJoins++;i++;
    }
  }
  const cents=counts.transfers*w.transfer+counts.mixedPlacements*w.mixedPlacement+
    counts.temporaryParking*w.temporaryParking+counts.uncoverJoins*w.uncoverJoin+
    counts.exchanges*w.exchange+counts.threeRunRotations*w.threeRunRotation+counts.splitRuns*w.splitRun;
  return {scoreVersion:SCORE_VERSION,scoreKey:scoreIdentity(w),weights:w,scoreCents:cents,score:cents/100,
    totalMoves:certificate.moves.length,counts,advancedEvents:counts.uncoverJoins+counts.exchanges+counts.threeRunRotations};
}
function compare(a,b){
  return a.complexity.scoreCents-b.complexity.scoreCents||
    a.complexity.totalMoves-b.complexity.totalMoves||
    a.complexity.advancedEvents-b.complexity.advancedEvents||
    stable(a.certificate.moves).localeCompare(stable(b.certificate.moves));
}
// Score a winning path supplied by another trusted solver using the identical
// scoring rules, including the existing restrictive screen.
export function assessCertificate(engine,certificate,weights={},source=null){
  return {certificate:clone(certificate),complexity:measureSolution(engine,certificate,weights),source:clone(source)};
}
export function chooseSimplest(engine,certificates,{weights={}}={}){
  let best=null;const seen=new Set();
  for(const cert of certificates){const v=assessCertificate(engine,cert,weights);const k=stable(cert.moves);
    if(best&&cert.initialKey!==best.certificate.initialKey)throw Error('Cannot compare paths from different deals');
    if(seen.has(k))continue;seen.add(k);if(!best||compare(v,best)<0)best=v;
  }
  return best;
}
export function classicPlan(suitCount){
  if(![1,2,4].includes(suitCount))throw Error('Invalid suit count');
  // Background time guards, not production latency targets. Callers may extend
  // the plan, tune budget, or pause between attempts. No early success stop.
  const maxMs=suitCount===4?12000:suitCount===2?5000:2500,maxStates=suitCount===4?150000:60000,maxEdges=suitCount===4?1000000:400000;
  return [
    ['basic','space-first'],['direct','space-first'],['all','balanced'],['all','suited-first'],
    ['all','space-first'],['all','compound-first'],['all','grouped'],['all','balanced']
  ].map(([tier,profile],i)=>({tier,profile,seedOffset:i===7?0x9E3779B9:0,maxMs,maxStates,maxEdges}));
}
export function clearSpacePlan(suitCount){
  return [{...classicPlan(suitCount)[7],profile:'clear-space-first',seedOffset:0}];
}
export function defaultPlan(suitCount,mode='extended'){
  const classic=classicPlan(suitCount),clear=clearSpacePlan(suitCount);
  if(mode==='classic')return classic;
  if(mode==='clear-space-first')return clear;
  if(mode==='extended')return [...classic,...clear];
  if(mode==='mixed')return [...classic.slice(0,7),...clear];
  throw Error('Unknown search mode: '+mode);
}
function validPlan(plan){
  if(!Array.isArray(plan)||!plan.length)throw Error('Empty strategy plan');
  return clone(plan.map((p,i)=>{
    if(!['basic','direct','all'].includes(p.tier)||!['balanced','suited-first','space-first','compound-first','grouped','clear-space-first'].includes(p.profile))throw Error('Unknown policy at '+i);
    const q={...p,seedOffset:p.seedOffset??0};
    if(q.finishSuit!==undefined&&typeof q.finishSuit!=='boolean')throw Error('Invalid finishSuit at '+i);
    if(!Number.isSafeInteger(q.seedOffset))throw Error('Invalid seed offset');
    for(const k of ['maxMs','maxStates','maxEdges'])if(!Number.isSafeInteger(q[k])||q[k]<=0)throw Error('Invalid '+k+' at '+i);
    return q;
  }));
}
export function createAnalysis(root,{dealSeed=null,suitCount=root.rules?.suitCount,seed=Number.isInteger(dealSeed)?1000+dealSeed:123,weights={},mode='extended',plan=defaultPlan(suitCount,mode)}={}){
  if(![1,2,4].includes(suitCount)||root.rules?.suitCount!==suitCount)throw Error('Expected explicit matching suitCount in state rules');
  if(!Number.isSafeInteger(seed))throw Error('Invalid branch seed');
  return {analysisVersion:ANALYSIS_VERSION,root:clone(root),initialKey:orderedDealKey(root),dealSeed,suitCount,seed:seed>>>0,
    weights:resolveWeights(weights),plan:validPlan(plan),attempts:[],best:null};
}
// Runs exactly one independent search. Persist the JSON job to resume at the
// next policy. Call inside a Web Worker; cancellation can terminate the worker.
// No attempt resumes its internal DFS, but completed attempts are retained.
export function advanceAnalysis(engine,job){
  if(job.analysisVersion!==ANALYSIS_VERSION||orderedDealKey(job.root)!==job.initialKey)throw Error('Invalid analysis job');
  if(job.attempts.length>=job.plan.length)return job;
  if(job.best){
    if(job.best.certificate.initialKey!==job.initialKey)throw Error('Wrong deal in saved best path');
    const checked=assessCertificate(engine,job.best.certificate,job.weights,job.best.source);
    if(stable(checked.complexity)!==stable(job.best.complexity))throw Error('Stale or altered complexity');
  }
  const p=validPlan(job.plan)[job.attempts.length];
  const seed=(job.seed+p.seedOffset)>>>0,source={tier:p.tier,profile:p.profile,seed};
  const r=evaluateCandidate(engine,job.root,{...p,seed,dealSeed:job.dealSeed});
  if(r.finishSuit)source.finishSuit=true;
  else if(p.profile==='suited-first')source.finishSuit=false;
  let best=job.best;let complexity=null;
  if(r.status==='proven-solvable'){
    const candidate=assessCertificate(engine,r.certificate,job.weights,source);
    complexity=candidate.complexity;
    if(!best||compare(candidate,best)<0)best=candidate;
  }
  const attempt={...source,status:r.status,reason:r.reason,elapsedMs:r.elapsedMs,expanded:r.expanded,decisionEdges:r.decisionEdges,complexity,openingProgress:r.openingProgress};
  if(r.finishSuit)attempt.finishStats=r.finishSuit;
  return {...job,attempts:[...job.attempts,attempt],best};
}
export function finishAnalysis(job){
  const complete=job.attempts.length===job.plan.length;
  return {analysisVersion:ANALYSIS_VERSION,status:job.best?'proven-solvable':'inconclusive',
    analysisComplete:complete,dealSeed:job.dealSeed,suitCount:job.suitCount,scoreKey:scoreIdentity(job.weights),
    attempts:job.attempts,plannedAttempts:job.plan.length,verifiedSolutions:job.attempts.filter(x=>x.status==='proven-solvable').length,
    certificate:job.best?.certificate??null,winningPath:job.best?.certificate.moves??null,complexity:job.best?.complexity??null,
    source:job.best?.source??null,
    openingProgress:job.best?.certificate.openingProgress??null,
    strategyTrace:job.best?.certificate.strategyTrace??null,
    strategyIdeas:[...new Set((job.best?.certificate.strategyTrace??[]).map(x=>x.strategyType))].map(id=>STRATEGIC_IDEAS[id])};
}
export function screenStrategicComplexity(engine,root,opts={}){
  let job=createAnalysis(root,opts);
  while(job.attempts.length<job.plan.length)job=advanceAnalysis(engine,job);
  return finishAnalysis(job);
}
export function rescoreResult(engine,result,weights={}){
  // Only the retained winning path is regraded. To find the new best under
  // revised weights, replay all alternate certificates if available, or rerun.
  if(!result.certificate)throw Error('No verified result');
  const complexity=measureSolution(engine,result.certificate,weights);
  return {...result,complexity,scoreKey:complexity.scoreKey,analysisComplete:false,needsReanalysis:true};
}
