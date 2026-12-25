import assert from 'node:assert/strict';
import {createGame} from '../engine/spiderEngine.js';
import {adapterEngine as e,GENERATION_RULES} from '../engine/difficultyDealCache.js';
import {makeCacheEntry,verifyCacheEntry} from '../engine/difficultyCache.js';
import {evaluateCandidate,verifyCertificate,listStrategicIdeas,measureOpeningProgress,STRATEGIC_IDEAS} from '../engine/strategySearch.js';
import {defaultPlan,screenStrategicComplexity,measureSolution,createAnalysis,advanceAnalysis,finishAnalysis} from '../engine/complexityScreen.js';
import {groupSolution,listSolutionIdeas,sectionIndexForMove} from '../engine/strategicGroups.js';
let checked=0;
const test=(name,fn)=>{fn();console.log('PASS',name);checked++};
const board=(cols,stock=[])=>{
  let id=0;
  const card=c=>({id:id++,suit:c<0?'hearts':'spades',rank:Math.abs(c),faceUp:true});
  return {columns:Array.from({length:10},(_,i)=>(cols[i]??[13]).map(card)),
    rules:GENERATION_RULES(2),stock:stock.map(card),completedRuns:[]};
};
const list=s=>listStrategicIdeas(e,s);
const play=(s,moves)=>moves.reduce((a,m)=>e.apply(a,m),s);
const group=(s,moves,strategyTrace)=>groupSolution({apply:e.apply},{initialState:s,moves,strategyTrace});
const move=(from,to,cardIndex=0)=>({type:'move',from,to,cardIndex});
test('Three suit configurations; eight original passes and an independent ninth',()=>{
  for(const n of [1,2,4]){
    const p=defaultPlan(n);assert.equal(p.length,9);
    assert.deepEqual(p.slice(0,8),defaultPlan(n,'classic'));
    assert.equal(p[8].profile,'clear-space-first');
    assert.equal(defaultPlan(n,'clear-space-first').length,1);
  }
});
test('Clearing the column beats an unrelated suited join',()=>{
  const s=board([[7],[-8],[13,-5],[-6]]),a=list(s)[0];
  assert.equal(a.spaceGain,1);assert.equal(a.suitedJoins,0);
  assert.equal(a.strategyType,'free');
  assert.equal(play(s,a.steps).columns[0].length,0);
});
test('Suited join wins the tie, confirmed by replay',()=>{
  const s=board([[7],[-8],[3],[4]]),a=list(s)[0];
  assert.equal(a.suitedJoins,1);assert.equal(a.spaceGain,1);
  assert.deepEqual(a.steps,[move(2,3)]);
  assert.equal(group(s,a.steps,[{startIndex:0,endIndex:0,strategyType:'free'}])[0].strategyType,'free');
});
test('Save a Spot needs a competing join and a unique landing',()=>{
  const s=board([[7],[-8],[13,-7]]),a=list(s)[0];assert.equal(a.strategyType,'saveSpot');
  assert.equal(group(s,a.steps)[0].strategyType,'saveSpot');
  assert.notEqual(list(board([[7],[-8],[13,-7],[8]]))[0].strategyType,'saveSpot');
});
test('A split must make a longer run',()=>{
  const s=board([[7,6,5],[9,8,7,6]]),a=list(s)[0];
  assert.equal(a.strategyType,'splitRun');assert.equal(a.joinedLength,5);
  assert.equal(group(s,a.steps)[0].strategyType,'splitRun');
  assert.ok(!list(board([[7,6,5],[6]])).some(x=>x.strategyType==='splitRun'));
});
test('Borrow and return the same empty column, with two joins',()=>{
  const s=board([[9,-8],[10],[-9],[]]),a=list(s)[0];
  assert.equal(a.strategyType,'borrowSpace');assert.equal(a.suitedJoins,2);
  assert.equal(play(s,a.steps).columns[3].length,0);
  assert.equal(group(s,a.steps)[0].strategyType,'borrowSpace');
});
test('A completed run can free two columns at once',()=>{
  const s=board([[13,12,11,10,9,8,7,6,5,4,3,2],[1]]),a=list(s)[0];
  assert.equal(a.spaceGain,2);assert.equal(a.completions,1);
  const p=measureOpeningProgress(e,{initialState:s,moves:a.steps});
  assert.equal(p.firstDealIndex,null);assert.equal(p.runsCompleted,1);
  assert.equal(p.columnsFreed,2);assert.equal(p.suitedLinksGained,1);assert.equal(p.revealPercent,null);
});
test('Reopening must be observed, not guessed from an attractive setup',()=>{
  const s=board([[13,8],[],[9]], [12,7,9,10,10,10,10,10,10,10]);
  const moves=[move(0,1,1),{type:'deal'},move(1,2)];
  assert.equal(group(s,moves.slice(0,2))[0].strategyType,'prepareDeal');
  assert.equal(group(s,moves)[0].strategyType,'reopenSpace');
  assert.equal(group(s,moves)[1].strategyType,'deal');
  assert.throws(()=>e.apply(s,{type:'deal'}));
});
test('Opening ends before the deal even when the last empty was filled',()=>{
  const s=board([[7],[-8],[13,5]],Array(10).fill(3));s.columns[2][0].faceUp=false;
  const moves=[move(0,1),move(2,0,1),{type:'deal'}];
  const p=measureOpeningProgress(e,{initialState:s,moves});
  assert.equal(p.movesBeforeFirstDeal,2);assert.equal(p.cardsRevealed,1);
  assert.equal(p.peakEmptyColumns,1);assert.equal(p.emptyColumnsBeforeDeal,0);
  assert.equal(p.revealPercent,100);assert.equal(p.columnsFreed,1);
  assert.equal(measureOpeningProgress(e,{initialState:s,moves:[{type:'deal'}]}).movesBeforeFirstDeal,0);
});
test('All nine passes, including an independently verified clear-space win',()=>{
  const s=createGame('demo-3',GENERATION_RULES(1)),before=JSON.stringify(s);
  const plan=defaultPlan(1).map(p=>({...p,maxMs:10000,maxStates:2000,maxEdges:16000}));
  const r=screenStrategicComplexity(e,s,{dealSeed:3,plan});
  assert.equal(JSON.stringify(s),before);assert.equal(r.attempts.length,9);
  assert.equal(r.analysisComplete,true);assert.ok(verifyCertificate(e,r.certificate,s).ok);
  assert.equal(r.attempts[8].status,'proven-solvable');
  assert.equal(r.complexity.score,Math.min(...r.attempts.flatMap(x=>x.complexity?[x.complexity.score]:[])));
  assert.deepEqual(r.openingProgress,measureOpeningProgress(e,r.certificate));
  assert.equal(r.openingProgress.hiddenAtStart,44);
  assert.ok(r.strategyIdeas.length);
  const entry=JSON.parse(JSON.stringify(makeCacheEntry(e,r)));
  assert.ok(verifyCacheEntry(e,entry));
  assert.deepEqual(entry.certificate.openingProgress,r.openingProgress);
  assert.deepEqual(entry.certificate.strategyTrace,r.strategyTrace);
  const old=structuredClone(entry);delete old.certificate.openingProgress;delete old.certificate.strategyTrace;
  assert.ok(verifyCacheEntry(e,old));
  for(const trace of [r.strategyTrace,undefined,[{},null]]){
    const groups=group(s,r.winningPath,trace);
    const ideas=listSolutionIdeas(groups);
    assert.ok(ideas.every(x=>x.prompt&&x.examples.length));
    assert.equal(groups.reduce((sum,g)=>sum+g.runsCompleted,0),8);
    for(let i=0;i<r.winningPath.length;i++){
      const g=groups[sectionIndexForMove(groups,i)];
      assert.ok(g&&STRATEGIC_IDEAS[g.strategyType]);
      if(r.winningPath[i].type==='deal')assert.equal(g.startIndex,g.endIndex);
    }
    assert.equal(groups.reduce((sum,g)=>sum+g.endIndex+1-g.startIndex,0),r.winningPath.length);
  }
  const mutated=structuredClone(r.certificate);mutated.moves[0].to=mutated.moves[0].from;
  assert.ok(!verifyCertificate(e,mutated).ok);
});
test('Two-suit clear-space proof, JSON resume and separate score',()=>{
  const s=createGame('demo-10',GENERATION_RULES(2));
  const plan=defaultPlan(2,'clear-space-first').map(p=>({...p,maxMs:10000,maxStates:2000,maxEdges:16000}));
  const job=JSON.parse(JSON.stringify(createAnalysis(s,{dealSeed:10,plan})));
  const r=finishAnalysis(advanceAnalysis(e,job));assert.equal(r.status,'proven-solvable');
  assert.equal(r.source.profile,'clear-space-first');assert.equal(r.openingProgress.firstDealIndex,8);
  assert.equal(r.openingProgress.cardsRevealed,8);
  assert.equal(r.complexity.score,measureSolution(e,r.certificate).score);
  assert.ok(verifyCertificate(e,r.certificate,s).ok);
});
test('A bounded miss is inconclusive, not impossible',()=>{
  const s=createGame('demo-0',GENERATION_RULES(4));
  const r=evaluateCandidate(e,s,{profile:'clear-space-first',maxMs:1000,maxStates:1,maxEdges:1});
  assert.equal(r.status,'inconclusive');assert.equal(r.openingProgress,null);assert.equal(r.certificate,null);
});
console.log(checked+' checks passed.');
