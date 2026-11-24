import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechController} from '../client/audio.mjs';

const EN={lang:'en-US',name:'English'},ZH={lang:'zh-CN',name:'Chinese'};
class Utterance{constructor(text){this.text=text;}}
function setup(t,{voiceList=[EN],synchronousEnd=false,...options}={}){
 t.mock.timers.enable({apis:['setTimeout']});
 const listeners=new Set(),states=[],played=[],utterances=[];
 let voices=voiceList,cancels=0;
 const synth={
  getVoices:()=>voices,
  cancel:()=>{cancels++;},
  speak:utterance=>{utterances.push(utterance);if(synchronousEnd)utterance.onend();},
  addEventListener:(event,listener)=>{if(event==='voiceschanged')listeners.add(listener);},
  removeEventListener:(event,listener)=>{if(event==='voiceschanged')listeners.delete(listener);}
 };
 const controller=createSpeechController({synth,Utterance,onState:state=>states.push(state),onPlayed:context=>played.push(context),...options});
 return {controller,synth,states,played,utterances,listeners,get cancels(){return cancels;},setVoices(list){voices=list;for(const listener of [...listeners])listener();}};
}

test('English playback uses the requested text/rate and only a normal listening end is accepted',t=>{
 const x=setup(t),context={runId:'r_one',index:2};
 assert(x.controller.speak(' attend ',{rate:.65,questionAudio:true,context}));
 const u=x.utterances[0];assert.equal(u.text,'attend');assert.equal(u.voice,EN);assert.equal(u.lang,'en-US');assert.equal(u.rate,.65);
 context.index=9;u.onend();
 assert.deepEqual(x.played,[{runId:'r_one',index:2}]);assert.deepEqual(x.states.at(-1),{playing:false,audioError:''});
 t.mock.timers.tick(30000);assert.equal(x.played.length,1);assert.equal(x.states.at(-1).audioError,'');
});
test('ordinary pronunciation never counts as completed listening',t=>{
 const x=setup(t);x.controller.speak('attend');x.utterances[0].onend();assert.equal(x.played.length,0);
});
test('stop cancels playback and late end/error callbacks cannot change state or evidence',t=>{
 const x=setup(t);x.controller.speak('old',{questionAudio:true,context:{runId:'old',index:0}});
 const end=x.utterances[0].onend,error=x.utterances[0].onerror,before=x.cancels;
 x.controller.stop();const count=x.states.length;
 assert(x.cancels>before);end();error({error:'canceled'});t.mock.timers.tick(30000);
 assert.equal(x.states.length,count);assert.equal(x.played.length,0);assert.deepEqual(x.states.at(-1),{playing:false,audioError:''});
});
test('rapid replacement ignores the old callbacks and reports only the new listening context',t=>{
 const x=setup(t);x.controller.speak('old',{questionAudio:true,context:{runId:'a',index:0}});
 const oldEnd=x.utterances[0].onend,oldError=x.utterances[0].onerror;
 x.controller.speak('new',{questionAudio:true,context:{runId:'b',index:1}});
 const count=x.states.length;oldEnd();oldError();assert.equal(x.states.length,count);assert.equal(x.played.length,0);
 x.utterances[1].onend();assert.deepEqual(x.played,[{runId:'b',index:1}]);
});
test('empty initial voices wait for voiceschanged and remove the wait listener after readiness',t=>{
 const x=setup(t,{voiceList:[],voiceWaitMs:1500});
 x.controller.speak('attend',{questionAudio:true,context:{runId:'a',index:0}});
 assert.equal(x.utterances.length,0);assert.equal(x.listeners.size,1);assert.equal(x.states.at(-1).playing,true);
 t.mock.timers.tick(1000);x.setVoices([ZH,EN]);
 assert.equal(x.utterances.length,1);assert.equal(x.listeners.size,0);assert.equal(x.utterances[0].voice,EN);
 t.mock.timers.tick(600);assert.equal(x.states.at(-1).audioError,'');x.utterances[0].onend();assert.equal(x.played.length,1);
});
test('a partially loaded non-English list can become ready before the voice deadline',t=>{
 const x=setup(t,{voiceList:[ZH]});x.controller.speak('attend');assert.equal(x.utterances.length,0);
 x.setVoices([ZH,{lang:'en',name:'English'}]);assert.equal(x.utterances.length,1);assert.equal(x.utterances[0].lang,'en');
});
test('voice readiness timeout fails explicitly and a later voice cannot restart the abandoned job',t=>{
 const x=setup(t,{voiceList:[],voiceWaitMs:15});x.controller.speak('attend',{questionAudio:true});
 t.mock.timers.tick(15);assert.equal(x.states.at(-1).playing,false);assert.match(x.states.at(-1).audioError,/语音暂未就绪/);
 assert.equal(x.listeners.size,0);const count=x.states.length;x.setVoices([EN]);assert.equal(x.states.length,count);assert.equal(x.utterances.length,0);assert.equal(x.played.length,0);
});
test('a device without an English voice never accepts listening evidence',t=>{
 const x=setup(t,{voiceList:[ZH],voiceWaitMs:10});x.controller.speak('attend',{questionAudio:true});t.mock.timers.tick(10);
 assert.match(x.states.at(-1).audioError,/没有可用的英语语音/);assert.match(x.states.at(-1).audioError,/跳过听力/);assert.equal(x.played.length,0);
});
test('stopping while waiting removes listeners and pending timeouts',t=>{
 const x=setup(t,{voiceList:[],voiceWaitMs:10});x.controller.speak('attend');x.controller.stop();const count=x.states.length;
 t.mock.timers.tick(100);x.setVoices([EN]);assert.equal(x.states.length,count);assert.equal(x.listeners.size,0);assert.equal(x.utterances.length,0);
});
test('playback timeout cancels sound and ignores a late successful end',t=>{
 const x=setup(t,{playbackTimeoutMs:20});x.controller.speak('attend',{questionAudio:true});const end=x.utterances[0].onend,before=x.cancels;
 t.mock.timers.tick(20);assert(x.cancels>before);assert.match(x.states.at(-1).audioError,/朗读超时/);
 const count=x.states.length;end();assert.equal(x.played.length,0);assert.equal(x.states.length,count);
});
test('engine errors and synchronous speak failures leave a retryable non-playing state',t=>{
 const x=setup(t);x.controller.speak('attend',{questionAudio:true});x.utterances[0].onerror({error:'network'});
 assert.equal(x.states.at(-1).playing,false);assert.match(x.states.at(-1).audioError,/朗读未完成/);assert.equal(x.played.length,0);
 x.synth.speak=()=>{throw Error('engine failure');};assert.equal(x.controller.speak('attend'),false);assert.equal(x.states.at(-1).playing,false);
});
test('missing APIs, an unreadable voice list, and blank content fail without throwing',t=>{
 const states=[];const controller=createSpeechController({onState:patch=>states.push(patch)});
 assert.equal(controller.speak('attend',{questionAudio:true}),false);assert.match(states.at(-1).audioError,/无法朗读/);
 const x=setup(t);assert.equal(x.controller.speak('   ',{questionAudio:true}),false);assert.equal(x.utterances.length,0);
 x.synth.getVoices=()=>{throw Error('unavailable');};assert.equal(x.controller.speak('attend'),false);assert.equal(x.played.length,0);
});
test('the onvoiceschanged fallback preserves and restores a pre-existing handler',t=>{
 const x=setup(t,{voiceList:[]});delete x.synth.addEventListener;delete x.synth.removeEventListener;
 let called=0;const previous=()=>called++;x.synth.onvoiceschanged=previous;
 x.controller.speak('attend');const listener=x.synth.onvoiceschanged;
 x.setVoices([EN]);listener({type:'voiceschanged'});
 assert.equal(called,1);assert.equal(x.utterances.length,1);assert.equal(x.synth.onvoiceschanged,previous);
 x.controller.stop();listener();assert.equal(x.utterances.length,1);
});
test('destroy cancels current work and makes late callbacks and future speak calls inert',t=>{
 const x=setup(t);x.controller.speak('attend',{questionAudio:true});const end=x.utterances[0].onend;
 x.controller.destroy();const count=x.states.length;end();t.mock.timers.tick(30000);
 assert.equal(x.states.length,count);assert.equal(x.played.length,0);assert.equal(x.controller.speak('again'),false);assert.equal(x.utterances.length,1);
});
test('a synchronous successful engine end still cleans its timeout',t=>{
 const x=setup(t,{synchronousEnd:true});assert(x.controller.speak('attend',{questionAudio:true,context:{runId:'a',index:0}}));
 assert.equal(x.played.length,1);const count=x.states.length;t.mock.timers.tick(30000);assert.equal(x.states.length,count);
});
test('a stop from the initial state callback cannot leave a voice listener behind',t=>{
 const x=setup(t,{voiceList:[]});let controller;
 controller=createSpeechController({synth:x.synth,Utterance,onState:patch=>{if(patch.playing)controller.stop();}});
 assert.equal(controller.speak('attend'),false);assert.equal(x.listeners.size,0);t.mock.timers.tick(30000);assert.equal(x.utterances.length,0);
});
test('destroy remains final even when its final state callback requests another playback',t=>{
 const x=setup(t);let controller,requestAgain=false,result;
 controller=createSpeechController({synth:x.synth,Utterance,onState:patch=>{if(requestAgain&&!patch.playing)result=controller.speak('again');}});
 controller.speak('attend');requestAgain=true;controller.destroy();
 assert.equal(result,false);assert.equal(x.utterances.length,1);t.mock.timers.tick(30000);assert.equal(x.utterances.length,1);
});
