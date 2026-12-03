import test from 'node:test';
import assert from 'node:assert/strict';
import {createFeedbackAudio} from '../client/feedback-audio.mjs';

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture({state='running',resume,failAt='',closeReject=false}={}){
 const instances=[];let enabled=true;
 class Param{
  constructor(){this.value=0;this.events=[];}
  setValueAtTime(value,at){this.value=value;this.events.push({method:'set',value,at});}
  linearRampToValueAtTime(value,at){this.value=value;this.events.push({method:'linear',value,at});}
  exponentialRampToValueAtTime(value,at){this.value=value;this.events.push({method:'exponential',value,at});}
  cancelScheduledValues(at){this.events.push({method:'cancel',at});}
 }
 class Node{
  constructor(){this.connected=false;this.disconnected=0;}
  connect(target){this.connected=true;this.target=target;}
  disconnect(){this.connected=false;this.disconnected++;}
 }
 class Gain extends Node{constructor(){super();this.gain=new Param();}}
 class Oscillator extends Node{
  constructor(){super();this.frequency=new Param();this.starts=[];this.stops=[];this.onended=null;}
  start(at){this.starts.push(at);}
  stop(at){this.stops.push(at);}
  finish(){this.onended?.();}
 }
 class AudioContext{
  constructor(options){this.state=state;this.options=options;this.currentTime=10;this.destination={};this.oscillators=[];this.gains=[];this.resumes=0;this.closes=0;instances.push(this);}
  createGain(){if(failAt==='gain')throw Error('audio unavailable');const node=new Gain();this.gains.push(node);return node;}
  createOscillator(){if(failAt==='oscillator')throw Error('audio unavailable');const node=new Oscillator();this.oscillators.push(node);return node;}
  resume(){this.resumes++;if(resume)return resume(this);this.state='running';return Promise.resolve();}
  close(){this.closes++;this.state='closed';return closeReject?Promise.reject(Error('already closed')):Promise.resolve();}
 }
 const player=createFeedbackAudio({AudioContext,enabled:()=>enabled});
 return {player,instances,AudioContext,setEnabled:value=>{enabled=value;},get ctx(){return instances[0];}};
}

test('correct and incorrect feedback have distinct short ascending and descending melodies with soft envelopes',async()=>{
 const correct=fixture(),incorrect=fixture();
 assert.equal(await correct.player.play('correct'),true);assert.equal(await incorrect.player.play('incorrect'),true);
 const pitches=x=>x.ctx.oscillators.map(node=>node.frequency.events[0].value);
 assert(pitches(correct)[1]>pitches(correct)[0]);assert(pitches(incorrect)[1]<pitches(incorrect)[0]);
 assert.notDeepEqual(pitches(correct),pitches(incorrect));
 for(const x of [correct,incorrect]){
  assert(x.ctx.oscillators.every(node=>node.type==='sine'));
  const start=Math.min(...x.ctx.oscillators.flatMap(node=>node.starts)),end=Math.max(...x.ctx.oscillators.flatMap(node=>node.stops));
  assert(end-start>=.18&&end-start<=.3);
  assert(x.ctx.gains.flatMap(node=>node.gain.events).every(event=>event.value===undefined||event.value<=.4));
  assert(x.ctx.gains.slice(1).every(node=>node.gain.events[0].value===0&&node.gain.events.at(-1).value===0));
 }
});

test('muted, unsupported and invalid feedback never allocate audio or throw',async()=>{
 const x=fixture();x.setEnabled(false);assert.equal(await x.player.play('correct'),false);assert.equal(x.instances.length,0);
 x.setEnabled(true);assert.equal(await x.player.play('skipped'),false);assert.equal(x.instances.length,0);
 assert.equal(await createFeedbackAudio().play('incorrect'),false);
 assert.equal(await createFeedbackAudio({AudioContext:class{constructor(){throw Error('blocked');}}}).play('correct'),false);
 assert.equal(await createFeedbackAudio({AudioContext:x.AudioContext,enabled:()=>{throw Error('setting unavailable');}}).play('correct'),false);
});

test('a suspended context is created and resumed synchronously in the user gesture, then schedules only after running',async()=>{
 const wait=deferred(),x=fixture({state:'suspended',resume:ctx=>wait.promise.then(()=>{ctx.state='running';})});
 const playing=x.player.play('correct');
 assert.equal(x.instances.length,1);assert.equal(x.ctx.resumes,1);assert.equal(x.ctx.oscillators.length,0);
 wait.resolve();assert.equal(await playing,true);assert.equal(x.ctx.oscillators.length,2);
});

test('browser audio failures resolve quietly without scheduling sounds',async()=>{
 for(const resume of [()=>Promise.reject(Error('autoplay blocked')),()=>{throw Error('interrupted');}]){
  const x=fixture({state:'suspended',resume});assert.equal(await x.player.play('correct'),false);assert.equal(x.ctx.oscillators.length,0);
 }
 for(const failAt of ['gain','oscillator']){
  const x=fixture({failAt});assert.equal(await x.player.play('incorrect'),false);
  assert(x.ctx.gains.every(node=>!node.connected));assert(x.ctx.oscillators.every(node=>!node.connected));
 }
});

test('stop, destroy or disabling while resume is pending cannot produce delayed feedback',async()=>{
 for(const action of ['stop','destroy','disable']){
  const wait=deferred(),x=fixture({state:'suspended',resume:ctx=>wait.promise.then(()=>{if(ctx.state!=='closed')ctx.state='running';})});
  const playing=x.player.play('correct');
  if(action==='disable')x.setEnabled(false);else x.player[action]();
  wait.resolve();assert.equal(await playing,false);assert.equal(x.ctx.oscillators.length,0);
  if(action==='destroy'){assert.equal(x.ctx.closes,1);assert.equal(await x.player.play('correct'),false);}
 }
});

test('only the newest response can schedule when several feedback requests wait for the same resume',async()=>{
 const wait=deferred(),x=fixture({state:'suspended',resume:ctx=>wait.promise.then(()=>{ctx.state='running';})});
 const first=x.player.play('incorrect'),second=x.player.play('correct');
 assert.equal(x.ctx.resumes,2);wait.resolve();assert.equal(await first,false);assert.equal(await second,true);
 assert.equal(x.ctx.oscillators.length,2);assert(x.ctx.oscillators[1].frequency.value>x.ctx.oscillators[0].frequency.value);
});

test('rapid replacement bounds live nodes, releases old tones and reuses the context',async()=>{
 const x=fixture();await x.player.play('correct');const first=x.ctx.oscillators.slice();
 await x.player.play('incorrect');assert(first.every(node=>node.stops.length===2));
 await x.player.play('correct');assert.equal(x.instances.length,1);
 assert(first.every(node=>!node.connected&&node.onended===null));
 assert(x.ctx.oscillators.filter(node=>node.connected).length<=4);
 for(const node of x.ctx.oscillators)node.finish();
 assert(x.ctx.oscillators.every(node=>!node.connected));assert(x.ctx.gains.every(node=>!node.connected));
});

test('normal completion releases every node, stop fades promptly, and destroy is idempotent even when close rejects',async()=>{
 const x=fixture({closeReject:true});await x.player.play('correct');
 for(const node of x.ctx.oscillators)node.finish();assert(x.ctx.gains.every(node=>!node.connected));
 await x.player.play('incorrect');x.player.stop();
 const master=x.ctx.gains[3];assert(master.gain.events.some(event=>event.method==='linear'&&event.value===0&&event.at<=x.ctx.currentTime+.01));
 x.player.destroy();x.player.destroy();await Promise.resolve();
 assert.equal(x.ctx.closes,1);assert(x.ctx.gains.every(node=>!node.connected));assert(x.ctx.oscillators.every(node=>!node.connected));
 assert.equal(await x.player.play('correct'),false);
});
