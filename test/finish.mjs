import assert from 'node:assert/strict';
import {createGame} from '../engine/spiderEngine.js';
import {adapterEngine as e,GENERATION_RULES} from '../engine/difficultyDealCache.js';
import {verifyCertificate,evaluateCandidate} from '../engine/strategySearch.js';
import {defaultPlan,screenStrategicComplexity} from '../engine/complexityScreen.js';
import {groupSolution} from '../engine/strategicGroups.js';
import {makeCacheEntry,verifyCacheEntry} from '../engine/difficultyCache.js';
const root=createGame('ideas-0',GENERATION_RULES(2));
const plan=defaultPlan(2);
assert.equal(plan.length,9);
assert.equal(plan.filter(p=>p.profile==='suited-first').length,1);
const p=plan[3];
const opts={...p,seed:17000,maxMs:15000,maxStates:3000,maxEdges:24000};
const result=evaluateCandidate(e,root,opts);
assert.ok(result.finishSuit?.used>0);
assert.ok(verifyCertificate(e,result.certificate,root).ok);
const {certificate}=result;
const groups=groupSolution({apply:e.apply},certificate);
const finishes=certificate.strategyTrace.filter(g=>g.strategyType==='finishSuit'&&g.suit!==undefined);
assert.equal(finishes.length,result.finishSuit.used);
let current=root;
for(const a of result.winningActions){
  if(a.kind==='finish-suit'){
    assert.ok(a.steps.length<=12);
    assert.ok(a.steps.every(m=>m.type==='move'));
    assert.equal(new Set(current.columns.flat().filter(c=>c.faceUp&&c.suit===a.suit).map(c=>c.rank)).size,13);
    const previous=current.completedRuns.filter(x=>x===a.suit).length;
    for(const [i,m] of a.steps.entries()){
      current=e.apply(current,m);
      assert.equal(current.completedRuns.filter(x=>x===a.suit).length,previous+Number(i===a.steps.length-1));
    }
  }else for(const m of a.steps??[a])current=e.apply(current,m);
}
assert.ok(e.isWon(current));
for(const t of finishes){
  assert.ok(t.endIndex-t.startIndex+1<=12);
  assert.ok(groups.some(g=>g.endIndex===t.endIndex&&g.runsCompleted===1));
}
assert.equal(groups.reduce((n,g)=>n+g.runsCompleted,0),8);
assert.equal(groups.reduce((n,g)=>n+g.endIndex-g.startIndex+1,0),certificate.moves.length);
assert.equal(evaluateCandidate(e,root,{...opts,finishSuit:false,maxStates:1}).finishSuit,null);
const analysis=screenStrategicComplexity(e,root,{seed:17000,plan:[opts]});
assert.equal(analysis.source.finishSuit,true);
assert.ok(analysis.attempts[0].finishStats.used>0);
const cached=JSON.parse(JSON.stringify(makeCacheEntry(e,analysis)));
assert.ok(verifyCacheEntry(e,cached));
assert.deepEqual(cached.certificate.strategyTrace,analysis.strategyTrace);
const fake={...certificate,strategyTrace:[{startIndex:0,endIndex:1,strategyType:'finishSuit',suit:'invalid'}]};
assert.ok(!groupSolution({apply:e.apply},fake).some(g=>g.startIndex===0&&g.endIndex===1&&g.strategyType==='finishSuit'&&!g.runsCompleted));
console.log('PASS suited-first default, proof, visible ranks, stopping rule, replay and cache',result.finishSuit);
