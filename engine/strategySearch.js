// Standalone positive-certificate screen. No training scores or UI dependencies.
// Pure engine adapter: legalMoves(state), apply(state, move), isWon(state),
// optionally applyKnownLegal(state, move), legalWholeRunMoves(state).
export const POLICY_VERSION='strategic-portfolio-search-v1';
export const CERTIFICATE_VERSION=1;
const up=c=>Boolean(c.faceUp??c.up);
const startOf=m=>m.start??m.cardIndex;
const clone=x=>JSON.parse(JSON.stringify(x));
const now=()=>performance.now();
function stable(x){
  if(Array.isArray(x))return '['+x.map(stable).join(',')+']';
  if(x&&typeof x==='object')return '{'+Object.keys(x).filter(k=>x[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';
  return JSON.stringify(x);
}
function cardKey(c){return [c.rank,c.suit,up(c)];}
export function orderedDealKey(s){
  // A proof is attached to the exact original column order, NOT the canonical search key.
  return stable([s.rules??{},s.completed??s.completedRuns?.length,
    s.columns.map(c=>c.map(cardKey)),s.stock.map(cardKey)]);
}
function makeKeyer(root){
  const suits=new Map();for(const c of [...root.columns.flat(),...root.stock])if(!suits.has(c.suit))suits.set(c.suit,suits.size);
  const enc=c=>String.fromCharCode(256+c.rank-1+13*suits.get(c.suit)+(up(c)?52:0));
  // Immutable columns are shared across sibling positions. A weak cache
  // avoids re-encoding unchanged cards without retaining discarded boards.
  const columns=new WeakMap();
  const stocks=new WeakMap();
  return s=>{
    const n=s.columns.length;
    let lanes=stocks.get(s.stock);
    if(!lanes){
      lanes=Array(n).fill('');
      for(let i=0;i<s.stock.length;i++)lanes[i%n]+=enc(s.stock[i]);
      stocks.set(s.stock,lanes);
    }
    const t=s.columns.map((col,i)=>{
      let k=columns.get(col);
      if(k===undefined){k=col.map(enc).join('')+'!';columns.set(col,k);}
      return k+lanes[i];
    });
    return (s.completed??s.completedRuns?.length)+'|'+t.sort().join('|');
  };
}
function rngOf(seed){
  let x=seed>>>0;
  return ()=>{x=(x+0x6D2B79F5)|0;let t=Math.imul(x^(x>>>15),1|x);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296;};
}
export function runStart(a){
  let i=a.length-1;if(i<0||!up(a[i]))return a.length;
  while(i>0&&up(a[i-1])&&a[i-1].suit===a[i].suit&&a[i-1].rank===a[i].rank+1)i--;
  return i;
}
function suffixLength(a,bySuit){
  if(!a.length||!up(a.at(-1)))return 0;
  let i=a.length-1;while(i>0&&up(a[i-1])&&a[i-1].rank===a[i].rank+1&&(!bySuit||a[i-1].suit===a[i].suit))i--;
  return a.length-i;
}
function wholeMoves(engine,s){
  if(engine.legalWholeRunMoves)return engine.legalWholeRunMoves(s);
  const starts=s.columns.map(runStart);
  return engine.legalMoves(s).filter(m=>m.type==='deal'||(m.type==='move'&&startOf(m)===starts[m.from]));
}
const isJoin=(s,m)=>m.type==='move'&&s.columns[m.to].length&&s.columns[m.to].at(-1).suit===s.columns[m.from][startOf(m)].suit;
function findTransfer(engine,s,from,to){
  return wholeMoves(engine,s).find(m=>m.type==='move'&&m.from===from&&m.to===to);
}
function applySequence(engine,s,steps,checked=false){
  const apply=checked?engine.apply:(engine.applyKnownLegal??engine.apply);
  for(const m of steps)s=apply(s,m);
  return s;
}
function rotationMoves(engine,s,empty){
  if(empty<0)return [];
  const eligible=s.columns.map((a,i)=>({i,start:runStart(a)})).filter(({i,start})=>start>0&&start<s.columns[i].length&&up(s.columns[i][start-1]));
  const byId=new Map(eligible.map(x=>[x.i,x.start]));
  const links=(from,to)=>{
    const c=s.columns[from][byId.get(from)],d=s.columns[to][byId.get(to)-1];
    return c.suit===d.suit&&c.rank+1===d.rank;
  };
  const out=[];
  function emit(ids){
    let p=s,steps=[];
    function transfer(from,to){
      const m=findTransfer(engine,p,from,to);if(!m)return false;
      steps.push(m);p=applySequence(engine,p,[m]);return true;
    }
    if(!transfer(ids[0],empty))return;
    for(let j=1;j<ids.length;j++)if(!transfer(ids[j],ids[j-1]))return;
    if(!transfer(empty,ids.at(-1))||p.columns[empty].length)return;
    out.push({type:'macro',kind:'rotate',steps});
  }
  for(const {i:a} of eligible)for(const {i:b} of eligible){
    if(b<=a||!links(b,a))continue;
    if(links(a,b))emit([a,b]);
    for(const {i:c} of eligible)if(c>a&&c!==b&&links(c,b)&&links(a,c))emit([a,b,c]);
  }
  return out;
}
export function strategicMoves(engine,s,tier="all"){
  const all=wholeMoves(engine,s),empty=s.columns.findIndex(c=>!c.length),
    nEmpty=s.columns.filter(c=>!c.length).length,out=[];
  for(const m of all){
    if(m.type==='deal'){out.push(m);continue;}
    const a=s.columns[m.from],b=s.columns[m.to],i=startOf(m);
    if(isJoin(s,m)||(i===0&&b.length)||(i>0&&!up(a[i-1]))){out.push(m);continue;}
    if(i===0&&!b.length)continue;
    const base=a[i-1];if(!base||!up(base))continue;
    let p;
    const after=()=>p??=applySequence(engine,s,[m]);
    for(let j=0;j<s.columns.length;j++){
      if(j===m.from||j===m.to)continue;
      const c=s.columns[j],k=runStart(c);
      if(k===c.length||c[k].suit!==base.suit||c[k].rank+1!==base.rank)continue;
      const second=findTransfer(engine,after(),j,m.from);
      if(second&&isJoin(after(),second))out.push({type:'macro',kind:'uncover-join',steps:[m,second]});
    }
    if(!b.length&&nEmpty===1&&s.stock.length>=s.columns.length){
      const deal=wholeMoves(engine,after()).find(x=>x.type==='deal');
      if(deal)out.push({type:'macro',kind:'prepare-deal',steps:[m,deal]});
    }
  }
  if(tier==='all')out.push(...rotationMoves(engine,s,empty));
  // The lower-tier policies deliberately omit strategies, not proofs of impossibility.
  let allowed=out;
  if(tier!=='all'){
    allowed=out.flatMap(m=>{
      if(m.type==='macro')return m.kind==='prepare-deal'?[m.steps[0]]:[];
      if(tier==='basic'&&m.type==='move'&&s.columns[m.to].length&&!isJoin(s,m))return [];
      return [m];
    });
  }
  const productive=allowed.filter(m=>m.type!=='deal'&&m.kind!=='prepare-deal');
  return productive.length?productive:allowed; // DELAY stock until no productive move
}
function automatic(s,moves,profile){
  if(moves.length===1)return moves[0];
  const joins=moves.filter(m=>isJoin(s,m));
  // Same uncontested-join rule as the experimental search. Not a dominance proof.
  const forced=joins.find(m=>!joins.some(o=>o!==m&&(o.from===m.from||o.from===m.to||o.to===m.from||o.to===m.to)));
  if(forced)return forced;
  if(profile!=='grouped')return null;
  const touches=m=>m.type==='deal'||(m.type==='macro'&&m.steps.some(x=>x.type==='deal'))?new Set(Array.from({length:10},(_,i)=>i)):new Set((m.type==='macro'?m.steps:[m]).flatMap(x=>[x.from,x.to]));
  const sets=moves.map(touches);
  const idx=moves.findIndex((m,i)=>m.type==='move'&&moves.every((o,j)=>j===i||![...sets[i]].some(c=>sets[j].has(c))));
  return idx<0?null:moves[idx];
}
function baseWeight(s,m){
  if(m.type==='macro')return m.kind==='rotate'?120:m.kind==='uncover-join'?55:4;
  if(m.type==='deal')return 2;
  const a=s.columns[m.from],b=s.columns[m.to],i=startOf(m),n=a.length-i;
  const same=isJoin(s,m);let w=1;
  if(i>0&&!up(a[i-1]))w*=(!b.length||same)?2.5:1.25;
  if(i===0&&b.length)w*=8;
  if(!b.length)return w*(i===0?0.12:1.4);
  if(same){const joined=suffixLength(b,true)+n;return w*(4+0.6*joined*joined)*(joined===13?4:1);}
  return w*(0.7+0.12*Math.min(suffixLength(b,false)+n,13))/(1+0.45*suffixLength(b,true)**2);
}
function weight(s,m,profile){
  let w=baseWeight(s,m);
  if(profile==='balanced'||profile==='grouped')return w;
  if(m.type==='deal'||m.kind==='prepare-deal')return w;
  if(m.type==='macro')return w*(profile==='compound-first'?12:profile==='suited-first'?3:0.75);
  const a=s.columns[m.from],b=s.columns[m.to],i=startOf(m),same=isJoin(s,m),reveal=i>0&&!up(a[i-1]);
  if(profile==='suited-first'){
    if(same)w*=9;
    if(!same&&b.length)w*=0.55;
  }else if(profile==='space-first'){
    if(i===0&&b.length)w*=12;
    if(!b.length)w*=0.45;
    if(reveal&&same)w*=2;
  }else if(profile==='compound-first'){
    if(same)w*=1.5;
  }else throw Error('unknown profile');
  return w;
}
const steps=m=>m.type==='macro'?m.steps:[m];
// Shared vocabulary for search and replay. Prompts describe a goal, not a
// promise that the goal is optimal, or that a particular card will turn up.
export const STRATEGIC_IDEAS=Object.freeze(Object.fromEntries([
  ['build','Build Runs','Which cards can you join in the same suit?'],
  ['reveal','Reveal Cards','Which move turns over a hidden card?'],
  ['free','Free Column','Can you empty a column and keep a suited run together?'],
  ['space','Use Space','Which run could you move into the open column?'],
  ['unblock','Unblock Cards','Can you uncover a card you can use for a suited join?'],
  ['reorganize','Reorganize Runs','Where can you move this run to make room for another?'],
  ['untangle','Untangle Suits','Can you separate the suits in this stack?'],
  ['complete','Complete Run','Can you finish a king-to-ace run in one suit?'],
  ['prepareDeal','Prepare Deal','Which cards could you move into the last open column?'],
  ['deal','Deal Cards','What new moves will the next row open up?'],
  ['saveSpot','Save a Spot','Which other run needs that landing card first?'],
  ['splitRun','Split a Run','Can part of this run make a longer suited run elsewhere?'],
  ['borrowSpace','Borrow Space','Can you park a run, make a join and get the space back?'],
  ['reopenSpace','Reopen Space','Which column can you clear again after the deal?'],
  ['finishSuit','Finish a Suit','Which pieces of this suit can you join to finish it?']
].map(([id,caption,prompt])=>[id,Object.freeze({strategyType:id,caption,prompt})])));
export const CLEAR_SPACE_PROFILE='clear-space-first';
const openCount=s=>s.columns.reduce((n,a)=>n+Number(!a.length),0);
const completedCount=s=>s.completed??s.completedRuns?.length;
const startCard=(s,m)=>s.columns[m.from][startOf(m)];
const actionKey=m=>steps(m).map(x=>x.type==='deal'?'D':x.from+':'+startOf(x)+':'+x.to).join('/');
const hasSuitInSight=(s,suit)=>{
  let ranks=0;
  for(const a of s.columns)for(const c of a)if(up(c)&&c.suit===suit)ranks|=1<<(c.rank-1);
  return ranks===8191;
};
// Only look at the exposed tableau for landing options. A buried card, a
// second copy, or a stock card isn't a legal alternative right now.
export function needsLanding(s,m){
  if(m.type!=='move'||!s.columns[m.to].length)return false;
  for(let i=0;i<s.columns.length;i++){
    const a=s.columns[i],k=runStart(a);
    if(i===m.from||i===m.to||k!==0||!a.length)continue;
    if(a[0].rank+1!==s.columns[m.to].at(-1).rank)continue;
    if(!s.columns.some((b,j)=>j!==i&&j!==m.to&&b.length&&b.at(-1).rank===a[0].rank+1))return true;
  }
  return false;
}
function savesSpot(s,m,whole){
  if(!s.columns[m.to].length||startOf(m)!==0)return false;
  if(whole.some(o=>o.type==='move'&&o.from===m.from&&o.to!==m.to&&s.columns[o.to].length))return false;
  return whole.some(o=>o.type==='move'&&o.to===m.to&&o.from!==m.from&&isJoin(s,o));
}
// Temporary parking is only expanded into a compound play if the borrowed
// column is returned, not just when a different empty takes its place.
function borrowMoves(engine,s,whole,empty){
  if(empty<0)return [];
  const out=[];
  for(const park of whole){
    if(park.type!=='move'||park.to!==empty||startOf(park)===0)continue;
    const base=s.columns[park.from][startOf(park)-1];
    if(!up(base))continue;
    const first=applySequence(engine,s,[park]);
    for(const join of wholeMoves(engine,first)){
      if(join.type!=='move'||join.from!==park.from||join.to===empty||!isJoin(first,join))continue;
      const after=applySequence(engine,first,[join]);
      const restore=wholeMoves(engine,after).find(x=>x.type==='move'&&x.from===empty&&
        x.to!==park.from&&isJoin(after,x));
      if(!restore)continue;
      const end=applySequence(engine,after,[restore]);
      if(end.columns[empty].length||openCount(end)<openCount(s))continue;
      out.push({type:'macro',kind:'borrow-space',steps:[park,join,restore]});
      break;
    }
  }
  return out;
}
// Compare the actual net effect of each candidate, including automatic
// completions. The fast path for single moves doesn't allocate board copies.
function describeAction(engine,s,action,whole){
  const sequence=steps(action),m=sequence[0],before=openCount(s);
  if(m.type==='deal')return {strategyType:'deal',spaceGain:0,suitedJoins:0,joinedLength:0,reveals:0,completions:0,rank:[-2]};
  const a=s.columns[m.from],b=s.columns[m.to],i=startOf(m),same=isJoin(s,m);
  let spaceGain=Number(i===0)-Number(!b.length),suitedJoins=Number(!!same);
  let joinedLength=same?suffixLength(b,true)+a.length-i:0;
  let reveals=Number(i>0&&!up(a[i-1])),completions=0,after=s;
  const split=i>runStart(a),blocked=needsLanding(s,m);
  if(sequence.length>1||joinedLength===13){
    suitedJoins=0;joinedLength=0;reveals=0;
    for(const step of sequence){
      if(step.type==='move'){
        const src=after.columns[step.from],at=startOf(step);
        if(at&&!up(src[at-1]))reveals++;
        if(isJoin(after,step)){
          suitedJoins++;
          joinedLength=Math.max(joinedLength,suffixLength(after.columns[step.to],true)+src.length-at);
        }
      }
      after=applySequence(engine,after,[step]);
    }
    spaceGain=openCount(after)-before;
    completions=completedCount(after)-completedCount(s);
  }
  const prepare=action.kind==='prepare-deal';
  // Look one legal deal ahead only for deciding how to fill a last gap.
  // Check if the same column could immediately be cleared, never just
  // assume that a clean column stays playable after the deal.
  const clean=prepare&&after.columns[m.to].length>0&&runStart(after.columns[m.to])===0&&
    after.columns.some((col,j)=>j!==m.to&&col.length&&col.at(-1).rank===after.columns[m.to][0].rank+1);
  const save=savesSpot(s,m,whole);
  const finish=joinedLength>=8&&same&&hasSuitInSight(s,startCard(s,m).suit);
  const strategyType=prepare?(clean?'reopenSpace':'prepareDeal'):
    completions?'complete':action.kind==='borrow-space'||action.kind==='rotate'?'borrowSpace':
    split?'splitRun':save?'saveSpot':spaceGain>0?'free':finish?'finishSuit':
    action.kind==='uncover-join'?'unblock':same?'build':reveals?'reveal':!b.length?'space':'reorganize';
  // One-step progress towards space: expose a whole movable column, not a
  // guess about the next hidden card. A split does not itself expose one.
  const closer=Number(i>0&&!split&&up(a[i-1])&&runStart(a.slice(0,i))===0);
  const penalty=(!same&&b.length)?suffixLength(b,true):0;
  const rank=prepare?[-1,Number(clean),-a.length+i]:[
    spaceGain,Number(suitedJoins>0),completions,Number(!blocked),closer,
    Number(finish),joinedLength,reveals,Number(save),-penalty
  ];
  return {strategyType,spaceGain,suitedJoins,joinedLength,reveals,completions,rank};
}
function compareRank(a,b){
  for(let i=0;i<a.rank.length;i++){const d=b.rank[i]-a.rank[i];if(d)return d;}
  return 0;
}
// Public inspection API: return ranked goals and their legal primitive steps
// without running a search, changing the board or exposing hidden cards.
export function listStrategicIdeas(engine,s,{tier='all',profile=CLEAR_SPACE_PROFILE}={}){
  const choices=rankedActions(engine,s,tier,profile);
  return choices.map(({action,rank,...facts})=>({...facts,...STRATEGIC_IDEAS[facts.strategyType],steps:clone(steps(action))}));
}
function rankedActions(engine,s,tier,profile){
  const raw=strategicMoves(engine,s,tier),whole=wholeMoves(engine,s);
  const clear=profile===CLEAR_SPACE_PROFILE;
  if(clear&&tier==='all'){
    const empty=s.columns.findIndex(a=>!a.length);
    raw.push(...borrowMoves(engine,s,whole,empty));
    // Splitting is only a candidate when the receiving run becomes longer
    // than the entire original suited suffix. No arbitrary reshuffles.
    for(const m of engine.legalMoves(s)){
      if(m.type!=='move'||!isJoin(s,m))continue;
      const a=s.columns[m.from],i=startOf(m),k=runStart(a);
      if(i>k&&suffixLength(s.columns[m.to],true)>i-k)raw.push(m);
    }
    // Allow a clean run to fill the last gap even when the old policy had
    // no preparation macro for it (e.g. it reveals a hidden card).
    if(openCount(s)===1&&s.stock.length&&!whole.some(m=>m.type==='deal')){
      for(const m of whole){
        if(m.type!=='move'||m.to!==empty||startOf(m)===0)continue;
        const after=applySequence(engine,s,[m]);
        if(openCount(after)===0&&wholeMoves(engine,after).some(x=>x.type==='deal'))
          raw.push({type:'macro',kind:'prepare-deal',steps:[m,{type:'deal'}]});
      }
    }
  }
  const seen=new Set(),choices=[];
  for(const action of raw){
    const key=actionKey(action);
    if(seen.has(key))continue;
    seen.add(key);
    choices.push({action,...describeAction(engine,s,action,whole)});
  }
  if(clear)choices.sort(compareRank);
  return choices;
}

// A targeted search rather than a bonus to long joins.
// Only visible ranks, whole runs and legal parking. No stock deals,
// no random moves. Stop at the first actual removal of the target suit.
// The normal suited-first search still gets its full turn. This probes
// only positions in which the target suit is already visible. There is
// no extra work quota for a pass or a probe. Limit each example to 12
// primitive moves for readability. The three best candidates
// per layer are a move-selection heuristic, not an exhaustive search.
function finishCandidates(engine,s,ctx,positionKey){
 if(!Array.isArray(s.completedRuns))return [];
 const mask=new Map();
 for(const col of s.columns)for(const c of col)if(up(c))mask.set(c.suit,(mask.get(c.suit)??0)|(1<<(c.rank-1)));
 const out=[];
 for(const [suit,bits] of mask){
  if(bits!==8191)continue;
  const key=positionKey+'|'+suit;
  if(ctx.missed.has(key))continue;
  const before=s.completedRuns.filter(x=>x===suit).length;
  const seen=new Set([key]);let front=[{s,path:[]}],found=null;
  ctx.probes++;
  for(let depth=0;depth<12&&front.length&&!found;depth++){
   const children=[];
   for(const node of front){
    if(found)break;
    if(ctx.stopped())return [];
    ctx.inner++;
    const p=node.s,empty=p.columns.findIndex(c=>!c.length);
    for(let i=0;i<10&&!found;i++){
     const col=p.columns[i],k=runStart(col);
     if(k===col.length)continue;
     const card=col[k],base=col[k-1],target=card.suit===suit,uncover=!!base&&up(base)&&base.suit===suit;
     for(let j=0;j<10;j++){
      const b=p.columns[j];
      if(i===j||!b.length&&j!==empty)continue;
      if(b.length&&b.at(-1).rank!==card.rank+1)continue;
      const join=target&&b.length&&b.at(-1).suit===suit;
      if(!join&&!uncover&&!(target&&!b.length&&k>0))continue;
      if(!b.length&&!k)continue;
      const m={type:'move',from:i,to:j,cardIndex:k};
      const q=applySequence(engine,p,[m],true);
      if(q.completedRuns.length>p.completedRuns.length&&q.completedRuns.filter(x=>x===suit).length>before){
        found={type:'macro',kind:'finish-suit',suit,steps:node.path.concat(m)};break;
      }
      const k2=ctx.keyer(q)+'|'+suit;
      if(seen.has(k2))continue;
      seen.add(k2);
      let links=0,exposed=0,max=0;
      for(const a of q.columns){
       if(a.length&&a.at(-1).suit===suit){const length=a.length-runStart(a);exposed+=length;max=Math.max(max,length);links+=length-1;}
      }
      const value=5*links+2*exposed+max+2*openCount(q)+Number(!!join)*3;
      children.push({s:q,path:node.path.concat(m),value});
     }
    }
   }
   front=children.sort((a,b)=>b.value-a.value).slice(0,3);
  }
  if(found){ctx.finished++;out.push(found)}else ctx.missed.add(key);
 }
 return out;
}

function validateRoot(s){
  if(!s||!Array.isArray(s.columns)||s.columns.length!==10||!Array.isArray(s.stock)||s.stock.length%10!==0)throw Error('Expected 10 bottom-to-top tableau columns and flat stock in deal order');
  const completed=s.completed??s.completedRuns?.length;
  if(!Number.isInteger(completed)||completed<0||completed>8)throw Error('Expected completed run count 0–8');
  const cards=[...s.columns.flat(),...s.stock];
  if(cards.length+completed*13!==104)throw Error('Expected standard 104-card Spider state');
  const suits=new Set();
  for(const c of cards){if(!Number.isInteger(c.rank)||c.rank<1||c.rank>13||typeof(c.faceUp??c.up)!=='boolean'||!['string','number'].includes(typeof c.suit))throw Error('Invalid card shape');suits.add(c.suit);}
  if(suits.size>4)throw Error('Invalid suit count');
  for(const c of s.columns)if(c.length&&!up(c.at(-1)))throw Error('State must have automatic flips and completed-run removals applied');
}
export function verifyCertificate(engine,cert,root=cert?.initialState){
  try{
    if(!cert||cert.certificateVersion!==CERTIFICATE_VERSION||!root||!Array.isArray(cert.moves))return {ok:false,reason:'invalid-certificate'};
    if(orderedDealKey(root)!==cert.initialKey||orderedDealKey(cert.initialState)!==cert.initialKey)return {ok:false,reason:'initial-state-mismatch'};
    if(cert.engineVersion!==null&&engine.version!==cert.engineVersion)return {ok:false,reason:'engine-version-mismatch'};
    if(cert.generatorVersion!==null&&engine.generatorVersion!==cert.generatorVersion)return {ok:false,reason:'generator-version-mismatch'};
    let state=clone(root);
    for(let i=0;i<cert.moves.length;i++){
      const m=cert.moves[i];
      if(!['move','deal'].includes(m.type)||engine.isWon(state))return {ok:false,reason:'invalid-move',index:i};
      try{state=engine.apply(state,clone(m));}catch{return {ok:false,reason:'illegal-move',index:i};}
      if(cert.checkpoints?.[i]!==undefined&&orderedDealKey(state)!==cert.checkpoints[i])return {ok:false,reason:'checkpoint-mismatch',index:i};
    }
    if(!engine.isWon(state)||orderedDealKey(state)!==cert.finalKey)return {ok:false,reason:'not-won'};
    return {ok:true,finalState:state,moveCount:cert.moves.length};
  }catch{return {ok:false,reason:'invalid-certificate'};}
}
// An opening is the exact prefix BEFORE the first stock deal. Count tangible
// accomplishments separately from moves. A card can be revealed at most once.
export function measureOpeningProgress(engine,certificate){
  const initial=certificate.initialState;
  let state=initial, moves=0, revealed=0, freed=0, peak=openCount(state);
  const hidden=initial.columns.reduce((n,a)=>n+a.filter(c=>!up(c)).length,0);
  const longest=s=>Math.max(0,...s.columns.map(a=>suffixLength(a,true)));
  let peakRun=longest(state);
  const links=s=>s.columns.reduce((n,a)=>n+a.reduce((k,c,i)=>{
    const prev=a[i-1];
    return k+Number(!!prev&&up(prev)&&up(c)&&prev.suit===c.suit&&prev.rank===c.rank+1);
  },0),0);
  for(const m of certificate.moves){
    if(m.type==='deal')break;
    const next=engine.apply(state,clone(m));
    for(let j=0;j<next.columns.length;j++){
      if(state.columns[j].length&&!next.columns[j].length)freed++;
    }
    peak=Math.max(peak,openCount(next));peakRun=Math.max(peakRun,longest(next));state=next;moves++;
  }
  // A completed run may itself uncover another hidden card. Count the
  // difference in hidden cards, not just flips on the source column.
  revealed=hidden-state.columns.reduce((n,a)=>n+a.filter(c=>!up(c)).length,0);
  const runsCompleted=completedCount(state)-completedCount(initial);
  const suitedLinksGained=links(state)-links(initial)+12*runsCompleted;
  // A simple, auditable measure: fraction of the opening hidden cards turned
  // over. Not a win probability or a replacement for the difficulty score.
  return {movesBeforeFirstDeal:moves,firstDealIndex:moves<certificate.moves.length?moves:null,
    hiddenAtStart:hidden,cardsRevealed:revealed,hiddenRemaining:hidden-revealed,
    revealPercent:hidden?Math.round(1000*revealed/hidden)/10:null,
    columnsFreed:freed,peakEmptyColumns:peak,emptyColumnsBeforeDeal:openCount(state),
    runsCompleted,longestSuitedRun:longest(state),peakSuitedRun:peakRun,suitedLinksGained};
}
// Worked examples are stored as short primitive move ranges, not snapshots.
function traceIdeas(engine,root,actions){
  const trace=[];let s=root,index=0;
  for(const action of actions){
    const count=steps(action).length;
    if(action.kind==='finish-suit'){
      trace.push({startIndex:index,endIndex:index+count-1,strategyType:'finishSuit',suit:action.suit});
      s=applySequence(engine,s,steps(action),true);index+=count;continue;
    }
    const facts=describeAction(engine,s,action,wholeMoves(engine,s));
    const last=trace.at(-1);
    if(last&&last.strategyType===facts.strategyType&&['build','reveal','free'].includes(facts.strategyType)){
      last.endIndex+=count;
    }else trace.push({startIndex:index,endIndex:index+count-1,strategyType:facts.strategyType});
    s=applySequence(engine,s,steps(action),true);index+=count;
  }
  return trace;
}

function makeCertificate(engine,root,moves,opts){
  const initialState=clone(root),initialKey=orderedDealKey(root);
  const path=clone(moves);let state=clone(initialState);
  // Save actual moves only, not macros; engine.apply must be checked.
  for(const m of path)state=engine.apply(state,clone(m));
  if(!engine.isWon(state))throw Error('Proof failed legal replay');
  const cert={certificateVersion:CERTIFICATE_VERSION,policyVersion:POLICY_VERSION,
    engineVersion:engine.version??null,generatorVersion:engine.generatorVersion??null,
    dealSeed:opts.dealSeed??null,initialState,initialKey,moves:path,finalKey:orderedDealKey(state)};
  if(!verifyCertificate(engine,cert).ok)throw Error('Serialized proof failed replay');
  return cert;
}
export function evaluateCandidate(engine,root,opts={}){
  validateRoot(root);
  if(typeof engine.apply!=='function'||typeof engine.legalMoves!=='function'||typeof engine.isWon!=='function')throw Error('Missing engine adapter methods');
  const maxMs=opts.maxMs??1500,maxStates=opts.maxStates??25000,maxEdges=opts.maxEdges??200000;
  for(const [key,v] of Object.entries({maxMs,maxStates,maxEdges}))if(!Number.isFinite(v)||v<=0||(key!=='maxMs'&&!Number.isInteger(v)))throw Error('Invalid budget: '+key);
  const seed=opts.seed??(Number.isInteger(opts.dealSeed)?1000+opts.dealSeed:123),rng=rngOf(seed),keyer=makeKeyer(root);
  const clock=opts.clock??now, start=clock(),wallStart=now(),profile=opts.profile??'balanced',tier=opts.tier??'all',seen=new Set(),frames=[];
  const metrics={policyVersion:POLICY_VERSION,profile,tier,seed,maxMs,maxStates,maxEdges,expanded:0,decisionEdges:0,automaticMoves:0,macroEdges:0,duplicateStates:0,bestCompleted:0};
  const finishOn=profile==='suited-first'&&tier==='all'&&opts.finishSuit!==false;
  const ctx=finishOn?{keyer,missed:new Set(),probes:0,inner:0,finished:0,stopped:()=>Boolean(budget())}:null;
  let win=null,winningActions=null,reason='restricted-policy-exhausted';
  function budget(){if(clock()-start>=maxMs)return 'time-budget';if(metrics.decisionEdges>=maxEdges)return 'edge-budget';return null;}
  function enter(state,edge,actions){
    const local=new Set();
    while(true){
      metrics.bestCompleted=Math.max(metrics.bestCompleted,state.completed??state.completedRuns?.length);
      if(engine.isWon(state)){win=frames.flatMap(f=>f.edge).concat(edge);winningActions=frames.flatMap(f=>f.actions).concat(actions);reason='winning-path';return;}
      const cutoff=budget();if(cutoff){reason=cutoff;return;}
      const k=keyer(state);
      if(local.has(k)){return;}local.add(k);
      const clear=profile===CLEAR_SPACE_PROFILE;
      const legal=clear?rankedActions(engine,state,tier,profile).map(x=>x.action):strategicMoves(engine,state,tier);
      // A suited join is not compulsory: compare it with freeing space first.
      // A successful finish is a candidate, not an irreversible move.
      // Keep the normal alternatives and their seeded order for backtracking.
      const finishing=ctx?finishCandidates(engine,state,ctx,k):[];
      const interrupted=ctx&&budget();if(interrupted){reason=interrupted;return;}
      const m=finishing.length?null:clear?(legal.length===1?legal[0]:null):automatic(state,legal,profile);
      if(m){state=applySequence(engine,state,steps(m));edge.push(...steps(m));actions.push(m);metrics.automaticMoves++;continue;}
      if(!legal.length&&!finishing.length)return;
      if(seen.has(k)){metrics.duplicateStates++;return;}
      if(seen.size>=maxStates){reason='state-budget';return;}
      seen.add(k);metrics.expanded++;
      const ordered=clear?legal:legal.map((m,i)=>({m,i,p:-Math.log(Math.max(rng(),Number.MIN_VALUE))/weight(state,m,profile)})).sort((a,b)=>a.p-b.p||a.i-b.i).map(x=>x.m);
      if(finishing.length)ordered.unshift(...finishing);
      frames.push({state,edge,actions,moves:ordered,next:0});return;
    }
  }
  enter(root,[],[]);
  while(!win&&frames.length&&reason==='restricted-policy-exhausted'){
    const cutoff=budget();if(cutoff){reason=cutoff;break;}
    const f=frames.at(-1);if(f.next===f.moves.length){frames.pop();continue;}
    const m=f.moves[f.next++];metrics.decisionEdges++;if(m.type==='macro')metrics.macroEdges++;
    enter(applySequence(engine,f.state,steps(m)),[...steps(m)],[m]);
  }
  const certificate=win===null?null:makeCertificate(engine,root,win,opts);
  if(certificate){
    certificate.openingProgress=measureOpeningProgress(engine,certificate);
    certificate.strategyTrace=traceIdeas(engine,root,winningActions);
    certificate.searchProfile=profile;
  }
  return {...metrics,finishSuit:ctx?{probes:ctx.probes,positions:ctx.inner,found:ctx.finished,
    used:winningActions?.filter(x=>x.kind==='finish-suit').length??0}:null,openingProgress:certificate?.openingProgress??null,strategyTrace:certificate?.strategyTrace??null,status:certificate?'proven-solvable':'inconclusive',reason,elapsedMs:clock()-start,wallMs:now()-wallStart,
    winningActions,winningPath:certificate?.moves??null,solutionLength:certificate?.moves.length??null,certificate};
}
// Replay on a fresh copy, never on the player's current state. Suitable for a
// move-by-move demo or "show solution" from the original deal.
export function* replayCertificate(engine,certificate){
  const check=verifyCertificate(engine,certificate);if(!check.ok)throw Error(check.reason);
  let state=clone(certificate.initialState);yield {index:0,move:null,state:clone(state)};
  for(let i=0;i<certificate.moves.length;i++){
    const move=clone(certificate.moves[i]);state=engine.apply(state,move);yield {index:i+1,move,state:clone(state)};
  }
}
