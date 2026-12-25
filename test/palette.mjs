import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FACE_DECKS, cardArtPath} from '../assets/cardArt/faceDeckRegistry.js';
import {applySuitInk, selectPalette, recolorSvg} from '../ui/suitPalette.js';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const luminance = hex => [1,3,5].reduce((total, pos, i) => {
  const v = parseInt(hex.slice(pos,pos+2),16)/255;
  return total + [0.2126,0.7152,0.0722][i]*(v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
},0);
function contrast(a,b) {
  const [lo,hi] = [luminance(a),luminance(b)].sort((x,y)=>x-y);
  return (hi+0.05)/(lo+0.05);
}

test('Four colors uses the original art for every rank and deck; only suit ink changes', () => {
  let count = 0, min = Infinity;
  for (const deck of FACE_DECKS) {
    const dark=deck.theme==='dark';
    for (const suit of ['clubs','diamonds','hearts','spades']) for (let rank=1;rank<=13;rank++) {
      const face=read(cardArtPath(deck.id,rank,suit));
      const colored=recolorSvg(face,suit,dark);
      // classicFaces is the one illustrated public-domain deck (gradients, bevels, plain
      // #000000 fill shared by shading as well as ink) rather than a flat-fill AI deck -
      // recolorSvg's paint-attribute swap can't target its ink without also recoloring
      // unrelated shading, so it safely no-ops here, same as a non-SVG face would.
      if (suit==='hearts' || (suit==='spades' && !dark) || deck.id==='classicFaces') {
        assert.equal(colored,face);
      } else {
        const [oldInk,ink] = suit==='clubs' ? (dark?['#ece7d8','#72baff']:['#25272b','#0756ac']) :
          suit==='diamonds' ? (dark?['#f18c91','#ffbe44']:['#df303c','#a16000']) : ['#ece7d8','#101216'];
        assert.ok(colored.includes('fill="'+ink+'"'),deck.id+' '+rank+' '+suit);
        const restored=colored.replace(/<style>[^<]+<\/style>/,'').replaceAll(ink,oldInk);
        assert.equal(restored,face);
        if (suit==='spades') assert.ok(colored.includes('stroke:#f4f1e8'));
        else min=Math.min(min,contrast(ink,dark?'#29333d':'#fdfcf7'));
      }
      count++;
    }
  }
  assert.equal(count,364);
  assert.ok(min>=4.5);
  console.log('Minimum blue/amber contrast:',min.toFixed(2));
});

test('PNG, embedded images, failed requests and late palette changes never replace the original art', async () => {
  const original = '<svg><image href="data:image/png;base64,AA1234=="/><path fill="#df303c"/></svg>';
  assert.equal(recolorSvg(original,'diamonds',false),original.replace('#df303c','#a16000'));
  const png={src:'KC.png',isConnected:true};
  const svg={src:'KD.svg',isConnected:true};
  const get=globalThis.fetch;
  let calls=0;
  try {
    selectPalette('classic',true);
    globalThis.fetch=async()=>{calls++;return {ok:false};};
    applySuitInk(png,png.src,'clubs',false);
    assert.equal(calls,0);
    applySuitInk(svg,svg.src,'diamonds',false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(svg.src,'KD.svg');
    globalThis.fetch=async()=>{calls++;return {ok:true,text:async()=>original};};
    applySuitInk(svg,svg.src,'diamonds',false);
    applySuitInk({...svg},svg.src,'diamonds',false);
    assert.equal(calls,2);
    selectPalette('classic',false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(svg.src,'KD.svg');
    assert.equal(png.src,'KC.png');
  } finally {globalThis.fetch=get;selectPalette('classic',false);}
});
