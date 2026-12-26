import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createGame, applyMove, canDeal, legalMoves, legalWholeRunMoves, stateKey, isWon} from '../engine/spiderEngine.js';
import {runStart, measureOpeningProgress} from '../engine/strategySearch.js';
import {adapterEngine, bandOf, seedFromStarterCatalog, takeVerifiedDeal, verifiedBandDepleted} from '../engine/difficultyDealCache.js';
import {effectiveScore, verifyCacheEntry} from '../engine/difficultyCache.js';
import {groupSolution} from '../engine/strategicGroups.js';
import {solutionFor, encodeSession, decodeSession} from '../engine/session.js';
import {gestureIntent, dropTarget, extendColumnRectsToRowHeight} from '../ui/gesture.js';
const catalog = JSON.parse(readFileSync(new URL('../assets/starterDifficultyDeals.json',import.meta.url)));
const rules = (suitCount, allowDealOnEmptyColumn=false) => ({suitCount,allowDealOnEmptyColumn});
const opening = (e, strict=false) => createGame(e.certificate.initialState.seed, rules(e.suitCount, !strict));

// Doesn't assume every suit count fills all 4 bands with exactly 3 each - some combinations
// (a genuinely hard one-suit deal, a genuinely easy four-suit one) are intrinsically rare and
// the starter catalog is best-effort (see scripts/generate-starter-deals.mjs), not guaranteed
// complete. What's actually required: at least one deal per suit count, no duplicates, no
// band over its cap of 3, and every entry that IS there replays to a real win both ways.
test('Verified deals (no duplicates, no band over its cap of 3) all replay to a win under both stock rules',()=>{
  for (const n of [1,2,4]) {
    const entries=catalog.verified[n];
    assert.ok(entries.length>0, `suitCount ${n} has no verified deals`);
    assert.equal(new Set(entries.map(e=>e.certificate.initialKey)).size,entries.length);
    for (const count of [0,1,2,3].map(b=>entries.filter(e=>bandOf(e)===b).length)) assert.ok(count<=3);
    for (const entry of entries) {
      assert.ok(verifyCacheEntry(adapterEngine,entry));
      assert.deepEqual(measureOpeningProgress(adapterEngine,entry.certificate),entry.certificate.openingProgress);
      const groups=groupSolution(adapterEngine,entry.certificate);
      let next=0;
      for(const group of groups) {assert.equal(group.startIndex,next);next=group.endIndex+1;}
      assert.equal(next,entry.certificate.moves.length);
      for(const strict of [true,false]) {
        let state=opening(entry,strict);
        const proof=solutionFor(state,entry.certificate);
        for(const move of proof.winningPath) {
          const legal=legalMoves(state);
          assert.equal(canDeal(state),legal.some(m=>m.type==='deal'));
          assert.deepEqual(legalWholeRunMoves(state), legal.filter(m=>m.type==='deal'||m.cardIndex===runStart(state.columns[m.from])));
          assert.ok(legal.some(m => m.type===move.type && m.from===move.from && m.to===move.to && m.cardIndex===move.cardIndex));
          const prev=state;
          state=applyMove(prev,move);
          if (move.type==='move') {
            for(let i=0;i<10;i++){
              if(i===move.from||i===move.to)assert.notEqual(state.columns[i],prev.columns[i]);
              else assert.equal(state.columns[i],prev.columns[i]);
            }
          }
        }
        assert.ok(isWon(state));
      }
    }
  }
});

test('Opening signal softens productive starts, caps influence and preserves raw score',()=>{
  const entry={suitCount:2,verifiedSolutions:3,complexity:{score:50},certificate:{}};
  const value = cardsRevealed => effectiveScore({...entry,certificate:{openingProgress:{cardsRevealed,hiddenAtStart:44}}});
  assert.equal(effectiveScore(entry),47);
  assert.equal(value(13),47);
  assert.ok(value(4)>value(13) && value(13)>value(20));
  assert.equal(value(0),value(3));
  assert.equal(value(44),value(23));
  assert.equal(entry.complexity.score,50);
  assert.equal(value(99),47);
});

test('A completed run can reveal a card on both stacks before the first deal',()=>{
  let id=0;
  const card = (rank,faceUp=true)=>({rank,suit:'spades',faceUp,id:id++});
  const columns=[[card(11,false),card(1)],[card(6,false),...Array.from({length:12},(_,i)=>card(13-i))],
    ...Array.from({length:8},()=>[card(4)])];
  const initialState={columns,rules:rules(1),stock:[],completedRuns:[]};
  const result=measureOpeningProgress(adapterEngine,{initialState,moves:[{type:'move',from:0,to:1,cardIndex:1},{type:'deal'}]});
  assert.equal(result.cardsRevealed,2);
  assert.equal(result.runsCompleted,1);
  assert.equal(result.firstDealIndex,1);
});

test('Old session migrates and copies stay separate from new moves; altered proofs are rejected',()=>{
  const entry=catalog.verified[2][3], root=opening(entry);
  const proof=solutionFor(root,entry.certificate);
  const original={gameState:applyMove(root,proof.winningPath[0]),history:[root],elapsedSeconds:7,knownSolution:proof};
  assert.deepEqual(decodeSession(JSON.stringify(original)).gameState,original.gameState);
  const restored=decodeSession(encodeSession(original));
  assert.deepEqual(restored.gameState,original.gameState);
  assert.deepEqual(restored.history,[root]);
  const bad=structuredClone(proof);
  bad.winningPath[0].to=bad.winningPath[0].from;
  assert.equal(solutionFor(root,bad),null);
  assert.equal(solutionFor(createGame('wrong-shuffle',root.rules),entry.certificate),null);
  const damaged=JSON.parse(encodeSession(original));
  damaged.position[0][0][0]=damaged.position[0][0][1];
  assert.equal(decodeSession(JSON.stringify(damaged)),null);
  assert.equal(decodeSession('corrupt'),null);
});

test('Replay never restores a previous attempt, even when the last step is a win',()=>{
  const entry=catalog.verified[4][0], root=opening(entry);
  const knownSolution=solutionFor(root,entry.certificate);
  for(const replayIndex of [0,1,19,knownSolution.winningPath.length]) {
    const expected=knownSolution.winningPath.slice(0,replayIndex).reduce(applyMove,root);
    const raw=encodeSession({gameState:expected,history:[root,root],knownSolution,replayIndex});
    const reloaded=decodeSession(raw);
    assert.equal(stateKey(reloaded.gameState),stateKey(expected));
    assert.equal(reloaded.replayIndex,replayIndex);
    assert.deepEqual(reloaded.history,[]);
    assert.equal(JSON.parse(raw).history,undefined);
  }
});

test('Catalog seeded once, no duplicates, regrades older saves and skips damaged proofs',()=>{
  const data=new Map();
  globalThis.localStorage = {getItem:k=>data.get(k), setItem:(k,v)=>data.set(k,v)};
  seedFromStarterCatalog(structuredClone(catalog));
  const key=[...data.keys()][0];
  const pools=JSON.parse(data.get(key));
  pools.verified[1][0].certificate.moves[0].to=99;
  data.set(key,JSON.stringify(pools));
  // One entry just got damaged above - draining every remaining valid one (whatever that
  // count actually is for suitCount 1, not a hardcoded number) should still hand back that
  // many distinct deals before the pool runs dry.
  const validCount=catalog.verified[1].length-1;
  const records=[];
  for(let i=0;i<validCount;i++){
    const deal=takeVerifiedDeal(1,{targetSlider:12});
    assert.ok(verifyCacheEntry(adapterEngine,deal));
    records.push(deal.id);
  }
  assert.equal(new Set(records).size,validCount);
  assert.ok(verifiedBandDepleted(1,0));
  seedFromStarterCatalog(catalog);
  assert.equal(takeVerifiedDeal(1),null);
});

test('Gesture thresholds and two-row drop targets',()=>{
  assert.equal(gestureIntent(4,1,'touch',true,false),'tap');
  assert.equal(gestureIntent(4,1,'touch',true,true),'peek');
  assert.equal(gestureIntent(15,0,'touch',true,true),'drag');
  assert.equal(gestureIntent(6,0,'mouse',true,false),'drag');
  assert.equal(gestureIntent(20,0,'touch',false,false),'browse');
  const rects=[0,1,2,3,4,5].map(i=>({left:(i%3)*80,right:(i%3)*80+75,top:i<3?0:200,bottom:i<3?180:380}));
  const card=(left,top,width=70,height=100)=>({left,top,right:left+width,bottom:top+height});
  // Mostly (5/7) over column 2, the rest spilling onto column 1 - the bigger share wins.
  assert.equal(dropTarget(card(140,20),rects,[1,2],0),2);
  // Mostly (5/7) over column 3 in the second row, spilling off the left edge of the board.
  assert.equal(dropTarget(card(-20,220),rects,[1,3],0),3);
  // Only grazes the bottom corners of columns 1 and 2 - under 5% of the card and under 3%
  // of either column either way - a real miss, not just below one threshold.
  assert.equal(dropTarget(card(150,175),rects,[1,2],0),null);
  // No overlap with either legal column at all (both hits land on the source column, which
  // is excluded) - nothing to steal the drop from zero.
  assert.equal(dropTarget(card(10,10),rects,[1,2],0),null);
  // A short column (e.g. a lone exposed card near the bottom of a row with nothing under
  // it) only gets a sliver (40/70 = 12%) of the card's own area, under the 15% card bar - but
  // that sliver is 53% of the short column's own small footprint, enough to still count.
  const shortColumn=[{left:30,right:105,top:50,bottom:71}];
  assert.equal(dropTarget(card(0,50),shortColumn,[0],-1),0);
  // extendColumnRectsToRowHeight stretches a short column down to its row's tallest sibling,
  // never into a different row (even one directly below it).
  const mixedRow=[{left:0,right:75,top:0,bottom:60},{left:80,right:155,top:0,bottom:180},{left:0,right:75,top:200,bottom:260}];
  const extended=extendColumnRectsToRowHeight(mixedRow);
  assert.equal(extended[0].bottom,180);
  assert.equal(extended[1].bottom,180);
  assert.equal(extended[2].bottom,260);
  // A drop into that recovered space below the short column's own last card (its un-extended
  // box stopped at y=60) still lands on it - this is the gap a real finger normally drops in.
  assert.equal(dropTarget(card(0,80),[extended[0],extended[1]],[0,1],-1),0);
});
