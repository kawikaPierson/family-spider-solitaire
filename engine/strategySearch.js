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
  return s=>{
    const n=s.columns.length;
    const t=s.columns.map((col,i)=>{
      let k=col.map(enc).join('')+'!';
      for(let j=i;j<s.stock.length;j+=n)k+=enc(s.stock[j]);
      return k;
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
  const starts=s.columns.map(runStart);
  return (engine.legalWholeRunMoves??engine.legalMoves)(s).filter(m=>m.type==='deal'||(m.type==='move'&&startOf(m)===starts[m.from]));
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
      const legal=strategicMoves(engine,state,tier),m=automatic(state,legal,profile);
      if(m){state=applySequence(engine,state,steps(m));edge.push(...steps(m));actions.push(m);metrics.automaticMoves++;continue;}
      if(!legal.length)return;
      if(seen.has(k)){metrics.duplicateStates++;return;}
      if(seen.size>=maxStates){reason='state-budget';return;}
      seen.add(k);metrics.expanded++;
      const ordered=legal.map((m,i)=>({m,i,p:-Math.log(Math.max(rng(),Number.MIN_VALUE))/weight(state,m,profile)})).sort((a,b)=>a.p-b.p||a.i-b.i).map(x=>x.m);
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
  return {...metrics,status:certificate?'proven-solvable':'inconclusive',reason,elapsedMs:clock()-start,wallMs:now()-wallStart,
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
