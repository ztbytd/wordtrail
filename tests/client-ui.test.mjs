import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {catalog} from '../scripts/validate-content.mjs';
import {lessonsFor} from '../shared/core.mjs';
import {draftRecordForRun} from '../shared/drafts.mjs';

const c=catalog(),lesson=lessonsFor(c.books[0])[0];

// Exercise the real client routing and playback callbacks without replacing the
// production navigation, audio, persistence, or learning modules.
async function client(t){
 let source=fs.readFileSync(new URL('../client/app.mjs',import.meta.url),'utf8');
 const bindings={};
 for(const match of source.matchAll(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?$/gm)){
  const module=await import(new URL(match[2],new URL('../client/app.mjs',import.meta.url)));
  for(const specifier of match[1].split(',')){const [name,local=name]=specifier.trim().split(/\s+as\s+/);bindings[local]=module[name];}
 }
 source=source.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?\n?/gm,'');
 const values=new Map(),listeners=new Map(),documentListeners=new Map(),timers=new Map(),frames=[],events=[],focuses=[],utterances=[],connection={online:false};
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
 let app,timerId=0,position=1,cancelled=0;
 const entries=[null,null];
 const add=(map,type,fn)=>{if(!map.has(type))map.set(type,new Set());map.get(type).add(fn);};
 const emit=(map,type,event={})=>{for(const fn of [...map.get(type)||[]])fn(event);};
 const history={
  get state(){return entries[position];},get length(){return entries.length;},
  replaceState(state){entries[position]=structuredClone(state);},
  pushState(state){entries.splice(position+1);entries.push(structuredClone(state));position++;},
  back(){if(position>0){position--;events.push({state:entries[position]});}},
  forward(){if(position<entries.length-1){position++;events.push({state:entries[position]});}}
 };
 const synth={getVoices:()=>[{lang:'en-US'}],speak:utterance=>utterances.push(utterance),cancel(){cancelled++;}};
 const document={hidden:false,activeElement:null,
  addEventListener:(type,fn)=>add(documentListeners,type,fn),removeEventListener:(type,fn)=>documentListeners.get(type)?.delete(fn),
  querySelector(selector){
   if(selector==='.practice-prompt-zone'&&app?.s.view==='exercise')return {focus(){focuses.push({view:app.s.view,popup:app.s.popup,index:app.s.run?.index});}};
   if(selector==='.practice-submit'&&app?.s.view==='exercise')return {focus(){focuses.push({view:app.s.view,popup:app.s.popup,submit:true});}};
   return null;
  },querySelectorAll:()=>[],getElementById:()=>null};
 const ui={reactive:value=>value,computed:get=>({get value(){return get();}}),h:(type,props,children)=>({type,props,children}),onMounted:()=>{},nextTick:fn=>Promise.resolve().then(fn),createApp:()=>({mount(){}})};
 for(const name of ['Button','Popup','Search','Progress','Tabbar','TabbarItem','ConfigProvider','Icon','Field'])ui[name]=name;
 const window={WORDTRAIL_CONTENT:c,WTUi:ui,history,speechSynthesis:synth,SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},
  addEventListener:(type,fn)=>add(listeners,type,fn),removeEventListener:(type,fn)=>listeners.get(type)?.delete(fn),scrollTo(){}};
 const context={...bindings,console,URL,URLSearchParams,Headers,Request,Response,AbortController,Date,Intl,Set,Map,JSON,Math,Object,Number,String,Array,Promise,structuredClone,crypto:{randomUUID},localStorage:storage,window,document,navigator:{get onLine(){return connection.online;}},fetch:async path=>{assert.equal(path,'/api/session');return new Response(JSON.stringify({signedIn:false,userId:null}),{headers:{'content-type':'application/json'}});},
  setTimeout(fn,delay=0,...args){const id=++timerId;timers.set(id,{fn,delay,args});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId,clearInterval(){},requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){}};
 vm.createContext(context);
 vm.runInContext(source+'\nglobalThis.__testApp={s,initialize,reconnect,go,openPopup,closePopup,startDirect,createRun,resume,exitRun,endRun,submit,advance,intro,exercise,say,speech,acceptRemoteDrafts,persistLocal,routeContext};',context,{filename:'client/app.mjs'});
 app=context.__testApp;
 t.after(()=>{app.speech.destroy();timers.clear();frames.length=0;});
 await app.initialize();app.startDirect();
 function flushHistory(){while(events.length)emit(listeners,'popstate',events.shift());}
 function flushFrames(){while(frames.length)frames.shift()();}
 function children(node){return typeof node?.children==='function'?node.children():node?.children;}
 function button(nodes,label){
  for(const node of Array.isArray(nodes)?nodes:[nodes]){
   if(node?.type==='Button'&&children(node)===label)return node;
   const found=node&&typeof node==='object'?button(children(node),label):null;if(found)return found;
  }
  return null;
 }
 function start(){app.createRun({lessonId:lesson.id,unitIndex:lesson.unitIndex});assert.equal(app.s.view,'intro');button(app.intro(),'开始练习').props.onClick();assert.equal(app.s.view,'exercise');flushFrames();}
 function answer(){const q=app.s.run.queue[app.s.run.index];app.s.answer=q.answer;app.s.played=true;app.submit();app.advance();}
 return {app,start,answer,history,entries,flushHistory,flushFrames,focuses,utterances,connection,get cancelled(){return cancelled;},
  hide(){document.hidden=true;emit(documentListeners,'visibilitychange');}};
}

test('starting a lesson replaces preview history and Back never returns to an inactive preview',async t=>{
 const x=await client(t);x.start();
 assert.equal(x.app.s.run.preview,false);x.history.back();x.flushHistory();
 assert.equal(x.app.s.view,'home');
 x.history.forward();x.flushHistory();assert.equal(x.app.s.view,'exercise');
});

test('an old preview history entry is normalized after the lesson has begun',async t=>{
 const x=await client(t);x.start();
 x.history.pushState({wordtrail:true,view:'intro',popup:'',context:x.app.routeContext()});
 x.app.go('home');x.history.back();x.flushHistory();
 assert.equal(x.app.s.view,'exercise');assert.equal(x.app.s.run.preview,false);
});

test('navigation and page hiding cancel sound and late callbacks cannot mark a question played',async t=>{
 const x=await client(t);x.start();
 x.app.say('example',.85,true);const first=x.utterances.at(-1).onend,cancelled=x.cancelled;
 x.app.go('home');assert(x.cancelled>cancelled);first();assert.equal(x.app.s.played,false);
 x.app.resume();x.app.say('example',.85,true);const second=x.utterances.at(-1).onend;
 x.hide();second();assert.equal(x.app.s.played,false);assert.equal(x.app.s.playing,false);
});

test('a queued question focus cannot move behind a newly opened popup',async t=>{
 const x=await client(t);x.start();x.focuses.length=0;
 x.app.go('exercise');x.app.openPopup('hint');x.flushFrames();
 assert.equal(x.app.s.popup,'hint');assert.equal(x.focuses.length,0);
});

test('question advancement cancels old audio before accepting listening for the new question',async t=>{
 const x=await client(t);x.start();x.app.say('example',.85,true);
 const ended=x.utterances.at(-1).onend;x.answer();ended();
 assert.equal(x.app.s.run.index,1);assert.equal(x.app.s.played,false);assert.equal(x.app.s.run.played,undefined);
});

test('ending a lesson retains its answers and old exercise history cannot revive it',async t=>{
 const x=await client(t);x.start();x.answer();const runId=x.app.s.run.id;
 x.app.openPopup('exit');x.app.endRun();assert.equal(x.app.s.view,'home');assert.equal(x.app.s.run,null);
 assert(x.app.s.events.some(event=>event.type==='attempt'&&event.runId===runId));
 assert(!x.app.s.events.some(event=>event.type==='run_complete'&&event.runId===runId));
 x.history.back();x.flushHistory();assert.equal(x.app.s.view,'home');assert.equal(x.app.s.run,null);assert.equal(x.app.s.popup,'');
});

test('old exercise history cannot attach to a different active run in the same book',async t=>{
 const x=await client(t);x.start();const oldId=x.app.s.run.id;
 x.app.openPopup('exit');x.app.endRun();x.start();const currentId=x.app.s.run.id;
 assert.notEqual(currentId,oldId);x.history.back();x.flushHistory();x.history.back();x.flushHistory();
 assert.equal(x.history.state.view,'exercise');assert.equal(x.history.state.context.runId,oldId);
 assert.equal(x.app.s.view,'home');assert.equal(x.app.s.run.id,currentId);assert.equal(x.app.s.popup,'');
});

test('remote question advancement closes an old hint without focusing behind its popup',async t=>{
 const x=await client(t);x.start();x.app.openPopup('hint');x.focuses.length=0;
 const run=x.app.s.run,next={...run,index:run.index+1,preview:false,input:'',hinted:false,played:false};
 x.app.acceptRemoteDrafts([draftRecordForRun(next,'active',Date.now()+100)]);x.flushFrames();
 assert.equal(x.app.s.run.index,1);assert.equal(x.app.s.popup,'');
 assert(x.focuses.every(item=>!item.popup));
});

test('old summary history cannot display the results of a later completed run',async t=>{
 const x=await client(t);x.start();while(x.app.s.run)x.answer();const oldId=x.app.s.summary.run.id;
 x.app.go('home');x.start();while(x.app.s.run)x.answer();const currentId=x.app.s.summary.run.id;
 assert.notEqual(currentId,oldId);x.app.go('home');
 x.history.back();x.flushHistory();assert.equal(x.app.s.view,'summary');
 x.history.back();x.flushHistory();x.history.back();x.flushHistory();
 assert.equal(x.history.state.view,'summary');assert.equal(x.app.s.view,'home');
});

test('an unchanged session reconnect preserves active pronunciation and the question start time',async t=>{
 const x=await client(t);x.start();const run=x.app.s.run,startedAt=Date.now()-90000;
 x.app.s.questionStart=startedAt;x.app.say('example');const cancelled=x.cancelled,utterance=x.utterances.at(-1);
 assert.equal(x.app.s.playing,true);x.connection.online=true;await x.app.reconnect();
 assert.equal(x.app.s.run,run);assert.equal(x.app.s.questionStart,startedAt);
 assert.equal(x.app.s.playing,true);assert.equal(x.cancelled,cancelled);assert.equal(typeof utterance.onend,'function');
 utterance.onend();assert.equal(x.app.s.playing,false);
});
