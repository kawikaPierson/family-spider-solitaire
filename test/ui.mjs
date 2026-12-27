// A small DOM/event adapter exercises actual UI handlers in Node. It isn't
// a substitute for a browser's hit testing, layout, animation, or PWA support.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeSession, encodeSession, solutionFor} from '../engine/session.js';
import {createGame, applyMove, legalMoves, stateKey} from '../engine/spiderEngine.js';
const read = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const entries=JSON.parse(read('assets/starterDifficultyDeals.json')).verified;
const savedKey='spiderSolitaire.gameSession.v1';
const mem=new Map();
globalThis.localStorage = {getItem:k=>mem.get(k)??null, setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
const session=()=>decodeSession(mem.get(savedKey));
globalThis.fetch=async path=>({ok:true,text:async()=>read(path),json:async()=>JSON.parse(read('assets/starterDifficultyDeals.json'))});
const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
const elements={};
class Element extends EventTarget {
  constructor(id='',hidden=false) {
    super();
    this.id=id; this.hidden=hidden;
    this.children=[]; this.dataset={};this.attrs={};this.value='';this.checked=false;
    this.style={setProperty:(k,v)=>{this.style[k]=v;}};
    this.className=''; this.classList={
      add:(...names)=>{this.className+=' '+names.join(' ');},
      remove:name=>{this.className=this.className.split(' ').filter(s=>s!==name).join(' ');},
      toggle:(name,yes)=>yes?this.classList.add(name):this.classList.remove(name)
    };
  }
  get isConnected(){return true;}
  get firstElementChild(){return this.children[0];}
  get lastElementChild(){return this.children.at(-1);}
  set innerHTML(value){
    this.children=[];
    const cls=value.match(/class="([^"]+)"/)?.[1];
    if(cls) {const child=new Element();child.className=cls; child.src=value.match(/src="([^"]+)"/)?.[1]; this.appendChild(child);}
  }
  appendChild(child){child.parent=this;this.children.push(child);return child;}
  replaceChildren(...children){this.children=[];children.forEach(c=>this.appendChild(c));}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}
  cloneNode(){const e=new Element();e.className=this.className;e.dataset={...this.dataset};e.style={...this.style};return e;}
  setAttribute(k,v){this.attrs[k]=v;}
  removeAttribute(k){delete this.attrs[k];}
  toggleAttribute(k,v){this[k]=v;}
  focus(){document.activeElement=this;}
  click(){if(!this.disabled)this.dispatchEvent(new Event('click'));}
  setPointerCapture(){}
  releasePointerCapture(){}
  closest(selector){return this.matches(selector)?this:this.parent?.closest(selector)??null;}
  matches(selector){
    if(selector.startsWith('[style'))return this.style.visibility==='hidden';
    if(!selector.startsWith('.'))return false;
    const m=selector.match(/^\.([\w-]+)(?:\[data-([\w-]+)="([^"]*)"\])?/);
    if(!m || !this.className.split(' ').includes(m[1]))return false;
    return !m[2]||this.dataset[m[2].replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]===m[3];
  }
  querySelectorAll(selector){return this.children.flatMap(c=>[...(c.matches(selector)?[c]:[]),...c.querySelectorAll(selector)]);}
  querySelector(selector){
    if(this.id==='solutionPlayPauseButton')return this[selector]??=new Element();
    return this.querySelectorAll(selector)[0]??null;
  }
  getBoundingClientRect(){
    if(this.id==='board')return rect(0,100,390,590);
    if(this.className.includes('column'))return rect(6+(Number(this.dataset.column)%5)*76,100+Math.floor(Number(this.dataset.column)/5)*300,72,280);
    // The real ghost is position:fixed and follows the pointer via inline left/top (see
    // buildDragGhost/onBoardPointerMove) - reflecting that here is what lets a simulated drag's
    // actual drop point reach dropTarget(), instead of every drag silently landing nowhere.
    if(this.className.includes('dragGhost'))return rect(parseFloat(this.style.left)||0,parseFloat(this.style.top)||0,parseFloat(this.style.width)||72,101);
    if(this.className.includes('card')&&this.parent?.className?.includes('dragGhost'))return this.parent.getBoundingClientRect();
    if(this.className.includes('card')&&this.parent){const r=this.parent.getBoundingClientRect();return rect(r.left,r.top+Number(this.dataset.cardIndex)*16,72,101);}
    if(this.id==='stock')return rect(45,50,68,46);
    return rect(0,705,80,75);
  }
}
for(const tag of read('index.html').matchAll(/<[^>]+ id="([^"]+)"[^>]*>/g)) elements[tag[1]]=new Element(tag[1],tag[0].includes(' hidden'));
const byId=id=>elements[id];
const board=byId('board');
byId('suitCountSelect').value='1';
byId('difficultySlider').value='50';
globalThis.document=Object.assign(new EventTarget(),{
  getElementById:byId,createElement:()=>new Element(),documentElement:new Element(),body:new Element(),
  visibilityState:'visible',hidden:false,activeElement:null,baseURI:'https://example.test/game/',
  // Last match in DOM order is whichever card is visually on top at that point - same
  // convention as the overlapping stack itself (a later card in a column covers the one
  // before it).
  elementFromPoint:(x,y)=>board.querySelectorAll('.card').findLast(c=>{
    const r=c.getBoundingClientRect();
    return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
  })??null
});
let portrait=true, reduced=true;
globalThis.window=Object.assign(new EventTarget(),{matchMedia:q=>({matches:q.includes('portrait')?portrait:q.includes('reduced-motion')&&reduced}),navigator:globalThis.navigator});
globalThis.innerWidth=390;globalThis.innerHeight=800;
globalThis.getComputedStyle=()=>({getPropertyValue:()=> '#c9a35a',rowGap:'16px',columnGap:'4px',paddingTop:'4px',paddingLeft:'6px',paddingRight:'6px'});
globalThis.requestAnimationFrame=cb=>setTimeout(cb,0);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function pointer(target,type,x,y){
  const event=Object.assign(new Event(type),{pointerId:1,clientX:x,clientY:y,button:0,pointerType:'touch',isPrimary:true});
  if(target!==board)Object.defineProperty(event,'target',{value:target});
  board.dispatchEvent(event);
}
const entry=entries[2][0];
const root=createGame(entry.certificate.initialState.seed,entry.rules);
const knownSolution=solutionFor(root,entry.certificate);
mem.set(savedKey,encodeSession({gameState:root,history:[],knownSolution:null,elapsedSeconds:0}));
await import('../ui/main.js');
test('UI startup, selective redraw, deck invalidation, orientation, stock, undo, peek, replay, restart',async t=>{
  t.after(()=>{document.visibilityState='hidden';document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(board.children.length,10);
  const button=byId('newGameButton');
  // The top-bar button is now a static "Game" label that opens a menu/dialog - it no longer
  // toggles between "New Game"/"Give Up" itself (that distinction moved into the dialog: see
  // confirmOkButton below) based on whether an attempt is in progress - undoButton.disabled
  // is what reflects that now. (This harness only captures each element's opening tag, never
  // static inner text, so there's nothing here to usefully assert about the button's own
  // fixed label - only index.html itself is the source of truth for that.)
  assert.equal(byId('showSolutionButton'),undefined);
  const choices=()=>{
    button.click();
    assert.ok(!byId('confirmDialog').hidden);
    assert.equal(byId('confirmOkButton').textContent,'New Game');
    assert.equal(byId('restartButton').hidden,session().replayIndex===undefined && !session().history.length);
    assert.equal(byId('confirmThirdButton').hidden,session().replayIndex!==undefined);
  };
  const first=board.children.map(c=>c.firstElementChild);
  const move=legalMoves(root).find(m=>m.type==='move');
  const card=board.children[move.from].children[move.cardIndex];
  const r=card.getBoundingClientRect(), dest=board.children[move.to].getBoundingClientRect();
  pointer(card,'pointerdown',r.left+15,r.top+4);
  pointer(board,'pointermove',dest.left+25,dest.top+30);
  assert.equal(card.style.visibility,'hidden');
  pointer(board,'pointercancel',dest.left+25,dest.top+30);
  assert.equal(card.style.visibility,'');
  assert.equal(stateKey(session().gameState),stateKey(root));
  assert.equal(document.body.querySelector('.dragGhost'),null);
  pointer(card,'pointerdown',r.left+15,r.top+4);
  // The ghost starts out exactly where the real card was (see buildDragGhost/beginDrag - the
  // grab offset is captured from whichever move first confirms 'drag' intent), so the first
  // move here only needs to clear dragSlop to confirm the drag - same as a real gesture's own
  // first few pixels of movement - and a SEPARATE later move is what actually carries it to
  // the destination before release.
  pointer(board,'pointermove',r.left+15+20,r.top+4);
  pointer(board,'pointermove',dest.left+25,dest.top+30);
  pointer(board,'pointerup',dest.left+25,dest.top+30);
  assert.equal(stateKey(session().gameState),stateKey(applyMove(root,move)));
  for(let i=0;i<10;i++)assert.equal(board.children[i].firstElementChild===first[i],i!==move.from&&i!==move.to);
  assert.equal(byId('undoButton').disabled,false); // an attempt is now in progress - see the comment above
  byId('undoButton').click();
  assert.equal(byId('undoButton').disabled,true); // undo cleared it back to a fresh deal
  assert.equal(stateKey(session().gameState),stateKey(root));
  byId('faceDeckSelect').value='aiSimplifiedLarge';
  byId('faceDeckSelect').dispatchEvent(new Event('change'));
  for(let i=0;i<10;i++){
    assert.notEqual(board.children[i].firstElementChild,first[i]);
    assert.match(board.children[i].lastElementChild.children[0].src,/large/i);
  }
  const deck=byId('faceDeckSelect');
  assert.equal(deck.children.length,7);
  const toggle=byId('fourColorCheckbox');
  toggle.checked=true;
  toggle.dispatchEvent(new Event('change'));
  assert.equal(deck.value,'aiSimplifiedLarge');
  assert.equal(stateKey(session().gameState),stateKey(root));
  assert.ok(board.style.gridTemplateRows);
  portrait=false;
  window.dispatchEvent(new Event('resize'));await wait(10);
  assert.equal(board.style.gridTemplateRows,'');
  const faces=board.children.map(c=>c.lastElementChild.children[0].src);
  for(let i=0;i<10;i++)assert.match(faces[i],['clubs','diamonds'].includes(root.columns[i].at(-1).suit)?/^blob:/:/large/i);
  toggle.checked=false;toggle.dispatchEvent(new Event('change'));
  assert.ok(board.children.every(c=>/large/i.test(c.lastElementChild.children[0].src)));
  portrait=true;
  reduced=false;
  assert.equal(stateKey(session().gameState),stateKey(root));
  byId('stockRow').click();
  assert.equal(session().gameState.stock.length,40);
  assert.ok(board.querySelector('[style*="visibility: hidden"]'));
  window.dispatchEvent(new Event('resize'));await wait(10);
  assert.ok(board.style.gridTemplateRows);
  assert.equal(board.querySelector('[style*="visibility: hidden"]'),null);
  assert.ok(board.children.every(c=>c.children.every(el=>!el.style.transform)));
  reduced=true;
  byId('undoButton').click();
  const suited=legalMoves(root).find(m=>m.type==='move'&&root.columns[m.to].at(-1).suit===root.columns[m.from].at(-1).suit);
  assert.ok(suited);
  {
    const el=board.children[suited.from].lastElementChild;
    const rr=el.getBoundingClientRect();
    pointer(el,'pointerdown',rr.left+8,rr.top+5);pointer(board,'pointerup',rr.left+8,rr.top+5);
    const after=session().gameState;
    const i=after.columns.findIndex(col=>col.length>1&&col.at(-2).faceUp&&col.at(-2).suit===col.at(-1).suit);
    assert.ok(i>=0);
    const covered=board.children[i].children.at(-2), pos=covered.getBoundingClientRect();
    const coveringEl=board.children[i].children.at(-1);
    coveringEl.style.marginTop='-1000px'; // force compressed, so a peek has real room to open
    pointer(covered,'pointerdown',pos.left+12,pos.top+5);await wait(350);
    assert.ok(coveringEl.className.includes('peekMakingRoom'));
    pointer(board,'pointerup',pos.left+12,pos.top+5);
    assert.equal(stateKey(session().gameState),stateKey(after));
  }
  let job;
  globalThis.Worker=class {
    postMessage(data){this.data=data;job=this;}
    terminate(){this.terminated=true;}
  };
  const attempted=stateKey(session().gameState);
  assert.equal(byId('undoButton').disabled,false); // an attempt is now in progress - see the comment above
  choices();
  byId('confirmCancelButton').click();await wait(0);
  assert.equal(stateKey(session().gameState),attempted);
  assert.ok(session().history.length);
  const solve=async()=>{
    choices();
    byId('confirmThirdButton').click();await wait(0);
    assert.equal(job.data.type,'solve');
    assert.equal(job.data.seed,root.seed);
    assert.equal(byId('confirmCancelButton').textContent,'Cancel search');
    assert.ok(byId('confirmOkButton').hidden && byId('restartButton').hidden && byId('confirmThirdButton').hidden);
  };
  await solve();
  byId('confirmCancelButton').click();await wait(0);
  assert.equal(job.terminated,true);
  assert.equal(stateKey(session().gameState),attempted);
  await solve();
  job.onmessage({data:{type:'solution',certificate:null}});
  await wait(0);
  assert.equal(stateKey(session().gameState),attempted);
  assert.match(byId('status').textContent,/No solution found/);
  await solve();
  job.onmessage({data:{type:'solution',certificate:entry.certificate}});
  await wait(0);
  assert.ok(byId('confirmDialog').hidden);
  choices();
  byId('confirmCancelButton').click();await wait(0);
  assert.equal(session().history.length,0);
  assert.equal(session().replayIndex,0);
  assert.equal(stateKey(session().gameState),stateKey(root));
  assert.ok(byId('stockRow').disabled && byId('undoButton').hidden);
  byId('stockRow').click();
  assert.equal(session().gameState.stock.length,50);
  byId('solutionForwardButton').click();
  assert.equal(session().replayIndex,1);
  assert.equal(stateKey(session().gameState),stateKey(applyMove(root,knownSolution.winningPath[0])));
  byId('solutionPlayPauseButton').click();
  byId('solutionBackButton').click();
  assert.equal(session().replayIndex,0);
  choices();
  byId('restartButton').click();await wait(5);
  assert.equal(session().replayIndex,undefined);
  assert.equal(session().history.length,0);
  assert.equal(stateKey(session().gameState),stateKey(root));
  // Untouched deal (no moves yet, not won, not replaying) still opens the same Game menu
  // (it's a static menu now, not a smart single-action button) - but has nothing to restart
  // or replay, so New Game is the only real choice in it.
  const untouchedSeed=session().gameState.seed;
  choices();
  assert.ok(byId('restartButton').hidden);
  byId('confirmOkButton').click();await wait(0);
  assert.ok(byId('confirmDialog').hidden);
  assert.equal(session().replayIndex,undefined);
  assert.equal(session().history.length,0);
  assert.notEqual(session().gameState.seed,untouchedSeed);
  // Reopen a winning save. A win is not an abandoned attempt.
  const win=knownSolution.winningPath.reduce(applyMove,root);
  mem.set(savedKey,encodeSession({gameState:win,history:[root],knownSolution,elapsedSeconds:100}));
  await import('../ui/main.js?won');
  assert.match(byId('status').textContent,/You win/);
  assert.equal(byId('undoButton').hidden,false);
});
