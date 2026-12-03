import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {catalog} from '../scripts/validate-content.mjs';
import {lessonsFor} from '../shared/core.mjs';
import {draftRecordForRun} from '../shared/drafts.mjs';
import {catalogFiles,catalogResponder} from './catalog-fixture.mjs';

const c=catalog(),lesson=lessonsFor(c.books[0])[0],shards=catalogFiles(c),serveCatalog=catalogResponder(shards.files);

// Exercise the real client routing and playback callbacks without replacing the
// production navigation, audio, persistence, or learning modules.
async function client(t,{config,request,location,storage:providedStorage,catalogData=shards,audioContext}={}){
 let source=fs.readFileSync(new URL('../client/app.mjs',import.meta.url),'utf8');
 const bindings={};
 for(const match of source.matchAll(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?$/gm)){
  const module=await import(new URL(match[2],new URL('../client/app.mjs',import.meta.url)));
  for(const specifier of match[1].split(',')){const [name,local=name]=specifier.trim().split(/\s+as\s+/);bindings[local]=module[name];}
 }
 source=source.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?\n?/gm,'');
 const values=new Map(),listeners=new Map(),documentListeners=new Map(),timers=new Map(),frames=[],events=[],focuses=[],utterances=[],requests=[],catalogRequests=[],registrations=[],connection={online:false};
 const storage=providedStorage||{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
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
 const testVoice={lang:'en-US'};
 const synth={getVoices:()=>[testVoice],speak:utterance=>utterances.push(utterance),cancel(){cancelled++;}};
 const document={hidden:false,activeElement:null,
  addEventListener:(type,fn)=>add(documentListeners,type,fn),removeEventListener:(type,fn)=>documentListeners.get(type)?.delete(fn),
  querySelector(selector){
   if(selector==='.practice-prompt-zone'&&app?.s.view==='exercise')return {focus(){focuses.push({view:app.s.view,popup:app.s.popup,index:app.s.run?.index});}};
   if(selector==='.practice-submit'&&app?.s.view==='exercise')return {focus(){focuses.push({view:app.s.view,popup:app.s.popup,submit:true});}};
   return null;
  },querySelectorAll:()=>[],getElementById:()=>null};
 const ui={reactive:value=>value,computed:get=>({get value(){return get();}}),h:(type,props,children)=>({type,props,children}),onMounted:()=>{},nextTick:fn=>Promise.resolve().then(fn),createApp:()=>({mount(){}})};
 for(const name of ['Button','Popup','Search','Progress','Tabbar','TabbarItem','ConfigProvider','Icon','Field','Calendar','Stepper'])ui[name]=name;
 const window={location,WORDTRAIL_CATALOG_INDEX:catalogData.index,WORDTRAIL_CONFIG:config,WTUi:ui,history,AudioContext:audioContext,speechSynthesis:synth,SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},
  addEventListener:(type,fn)=>add(listeners,type,fn),removeEventListener:(type,fn)=>listeners.get(type)?.delete(fn),scrollTo(){}};
 const catalogResponse=catalogResponder(catalogData.files);
 const context={...bindings,console,URL,URLSearchParams,Headers,Request,Response,AbortController,Date,Intl,Set,Map,JSON,Math,Object,Number,String,Array,Promise,structuredClone,crypto:{randomUUID},localStorage:storage,window,document,navigator:{get onLine(){return connection.online;},serviceWorker:{register:(url,options)=>{registrations.push({url,options});return Promise.resolve();}}},fetch:async(path,options)=>{const shard=catalogResponse(path);if(shard){catalogRequests.push(path);return shard;}requests.push({path,options});if(request)return request(path,options);assert.equal(path,'/api/session');return new Response(JSON.stringify({signedIn:false,userId:null}),{headers:{'content-type':'application/json'}});},
  setTimeout(fn,delay=0,...args){const id=++timerId;timers.set(id,{fn,delay,args});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId,clearInterval(){},requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){}};
 vm.createContext(context);
 vm.runInContext(source+'\nglobalThis.__testApp={s,contentReady,catalogLoader,initialize,reconnect,sync,go,openPopup,closePopup,startDirect,createRun,resume,exitRun,endRun,submit,advance,intro,exercise,summary,onboarding,say,speech,answerAudio,acceptRemoteDrafts,persistLocal,routeContext,openAuth,submitAuth,logout,authForm,profile,changeAuthMode,changePassword,openPasswordForm,openDevices,revokeDevice,resendVerification,deviceList,passwordForm,searchDictionary,openDictionary,openDictionaryWord,dictionary};',context,{filename:'client/app.mjs'});
 app=context.__testApp;await app.contentReady;
 t.after(()=>{app.speech.destroy();app.answerAudio.destroy();timers.clear();frames.length=0;});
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
 return {app,storage,start,answer,history,entries,flushHistory,flushFrames,focuses,utterances,connection,requests,catalogRequests,registrations,button,get cancelled(){return cancelled;},
  hide(){document.hidden=true;emit(documentListeners,'visibilitychange');}};
}

test('starting a lesson replaces preview history and Back never returns to an inactive preview',async t=>{
 const x=await client(t);x.start();
 assert.equal(x.app.s.run.preview,false);x.history.back();x.flushHistory();
 assert.equal(x.app.s.view,'home');
 x.history.forward();x.flushHistory();assert.equal(x.app.s.view,'exercise');
});

test('a large catalog defers a distant lesson until its block arrives and starts it only once',async t=>{
 const expanded=structuredClone(c),book=expanded.books[0];for(let unit=0;unit<60;unit++){const words=[];for(let n=0;n<20;n++){const id='lazy'+unit+'x'+n;words.push(id);expanded.words[id]={...structuredClone(c.words[book.units[0].words[0]]),id,entryId:id,word:id};}book.units.push({id:'lazy'+unit,name:'扩展单元'+unit,words});}
 const x=await client(t,{catalogData:catalogFiles(expanded)}),before=x.catalogRequests.length,later=lessonsFor(book).find(l=>l.id===book.id+'.lazy20.0');assert.equal(x.app.catalogLoader.C.words[later.words[0]],undefined);assert(before<10);
 const pending=x.app.createRun({lessonId:later.id,unitIndex:later.unitIndex});assert.equal(x.app.s.run,null);void x.app.createRun({lessonId:later.id,unitIndex:later.unitIndex});await pending;
 assert.equal(x.app.s.view,'intro');assert.deepEqual([...new Set(x.app.s.run.queue.map(q=>q.wordId))],later.words);assert.equal(x.catalogRequests.length,before+1);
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

test('near spelling survives a real exit, resume and page restart and still requires an independent retry',async t=>{
 const first=await client(t);first.start();
 while(first.app.s.run.queue[first.app.s.run.index].id!=='course|spelling|0')first.answer();
 const runId=first.app.s.run.id,index=first.app.s.run.index;
 const type=(device,value)=>vnodes(device.app.exercise()).find(node=>node.type==='Field'&&node.props.id==='spelling-answer').props['onUpdate:modelValue'](value);
 const check=device=>device.button(device.app.exercise(),'检查答案').props.onClick();
 type(first,'coursz');check(first);
 assert.equal(first.app.s.checked,false);assert.equal(first.app.s.nearMiss,'coursz');assert.equal(first.app.s.run.nearMiss,'coursz');
 assert.equal(first.app.s.run.hinted,true);assert(!first.app.s.events.some(e=>e.id===runId+':a'+index));
 type(first,'coursx');first.app.openPopup('exit');first.app.exitRun();first.app.resume();
 assert.equal(first.app.s.nearMiss,'coursz');assert.equal(first.app.s.answer,'coursx');
 const refreshed=await client(t,{storage:first.storage});refreshed.app.resume();
 assert.equal(refreshed.app.s.run.id,runId);assert.equal(refreshed.app.s.run.index,index);assert.equal(refreshed.app.s.nearMiss,'coursz');
 assert.equal(refreshed.app.s.answer,'coursx');assert.equal(refreshed.app.s.hinted,true);
 assert(vnodes(refreshed.app.exercise()).some(node=>node.props?.class==='near-miss-note'));
 type(refreshed,'course');check(refreshed);
 const attempt=refreshed.app.s.events.find(e=>e.id===runId+':a'+index);
 assert.equal(attempt.answer,'course');assert.equal(attempt.nearMiss,'coursz');assert.equal(attempt.correct,false);assert.equal(attempt.hinted,true);
 refreshed.button(refreshed.app.exercise(),'继续').props.onClick();
 assert.equal(refreshed.app.s.nearMiss,'');assert.equal(refreshed.app.s.run.nearMiss,undefined);assert.equal(refreshed.app.s.run.queue.at(-1).id,'course|spelling|0');
 while(refreshed.app.s.run&&refreshed.app.s.run.index<refreshed.app.s.run.baseCount)refreshed.answer();
 assert.equal(refreshed.app.s.run.queue[refreshed.app.s.run.index].id,'course|spelling|0');assert.equal(refreshed.app.s.hinted,false);
 refreshed.answer();assert.equal(refreshed.app.s.run,null);assert.equal(refreshed.app.s.summary.stats.correct,9);assert.equal(refreshed.app.s.summary.stats.corrected,1);
});

test('a remote near miss at the same question refreshes its feedback even when other answer state matches',async t=>{
 const x=await client(t);x.start();while(x.app.s.run.queue[x.app.s.run.index].id!=='course|spelling|0')x.answer();
 const run=x.app.s.run;run.input='coursz';x.app.s.answer='coursz';x.app.persistLocal();
 x.app.acceptRemoteDrafts([draftRecordForRun({...run,nearMiss:'coursz'},'active',Date.now()+100)]);
 assert.equal(x.app.s.run.index,3);assert.equal(x.app.s.nearMiss,'coursz');assert.equal(x.app.s.checked,false);
 assert(vnodes(x.app.exercise()).some(node=>node.props?.class==='near-miss-note'));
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

const nativeConfig={basePath:'/wordtrail/',authMode:'local'};

function feedbackContext(){
 const instances=[];
 const param=()=>({setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){},cancelScheduledValues(){}});
 class AudioContext{
  constructor(){this.state='running';this.currentTime=0;this.destination={};this.notes=[];instances.push(this);}
  createGain(){return {gain:param(),connect(){},disconnect(){}};}
  createOscillator(){const note={frequency:{setValueAtTime(value){note.pitch=value;}},connect(){},disconnect(){},start(){},stop(){},onended:null};this.notes.push(note);return note;}
  close(){this.state='closed';return Promise.resolve();}
 }
 return {AudioContext,instances};
}

test('submitted correct and incorrect answers play different tones once, while skipped listening stays quiet',async t=>{
 const audio=feedbackContext(),x=await client(t,{audioContext:audio.AudioContext});x.start();assert.equal(audio.instances.length,0);
 const wrong=vnodes(x.app.exercise()).find(n=>n.type==='Button'&&Array.isArray(n.props.class)&&n.props.class.includes('w2-answer app-button')&&n.props['aria-label']!==x.app.s.run.queue[0].meaning);
 assert(wrong);wrong.props.onClick();x.app.submit();
 const ctx=audio.instances[0];assert.equal(ctx.notes.length,2);assert(ctx.notes[1].pitch<ctx.notes[0].pitch);
 x.app.submit();assert.equal(ctx.notes.length,2);
 x.app.advance();x.answer();assert(ctx.notes[3].pitch>ctx.notes[2].pitch);
 while(x.app.s.run.queue[x.app.s.run.index].skill!=='listening')x.answer();
 const before=ctx.notes.length;x.app.submit(true);assert.equal(ctx.notes.length,before);assert.equal(x.app.s.checked,true);
});

test('normal and slow practice buttons use distinct rates with the same English voice',async t=>{
 const x=await client(t);x.start();const word=x.app.s.run.queue[0].word;
 const click=label=>vnodes(x.app.exercise()).find(n=>n.type==='Button'&&n.props['aria-label']===label).props.onClick();
 click('朗读'+word);const normal=x.utterances.at(-1);assert.equal(normal.rate,1);
 click('慢速朗读'+word);const slow=x.utterances.at(-1);assert.equal(slow.rate,.55);assert.equal(slow.voice,normal.voice);
 click('朗读'+word);assert.equal(x.utterances.at(-1).rate,1);
});

test('a near spelling gets the error tone and a successful correction gets the success tone without rewriting the first error',async t=>{
 const audio=feedbackContext(),x=await client(t,{audioContext:audio.AudioContext});x.start();
 while(x.app.s.run.queue[x.app.s.run.index].id!=='course|spelling|0')x.answer();
 const before=audio.instances[0].notes.length,eventCount=x.app.s.events.length;
 x.app.s.answer='coure';x.app.submit();
 assert.equal(x.app.s.checked,false);assert.equal(x.app.s.events.length,eventCount);
 const notes=audio.instances[0].notes;assert(notes[before+1].pitch<notes[before].pitch);
 x.app.s.answer='course';x.app.submit();assert.equal(x.app.s.checked,true);
 assert(notes[before+3].pitch>notes[before+2].pitch);
 const last=x.app.s.events.find(e=>e.id===x.app.s.run.id+':a'+x.app.s.run.index);
 assert.equal(last.correct,false);assert.equal(last.nearMiss,'coure');
});

function authServer(){
 let identity={signedIn:false,userId:null},events=[],drafts=[];
 return {async request(path,options){
  assert(path.startsWith('/wordtrail/api/'));
  const route=path.slice('/wordtrail'.length),body=options.body?JSON.parse(options.body):null;
  if(route==='/api/auth/login'||route==='/api/auth/register'){
   assert.deepEqual(Object.keys(body).sort(),['email','password']);
   identity={signedIn:true,userId:'local_account',email:body.email};return Response.json(identity);
  }
  if(route==='/api/auth/logout'){identity={signedIn:false,userId:null};return Response.json(identity);}
  if(route==='/api/session')return Response.json(identity);
  assert.equal(options.headers['x-wordtrail-user'],identity.userId);
  if(route==='/api/sync'){
   events=[...new Map([...events,...body.events].map(event=>[event.id,event])).values()];
   drafts=[...new Map([...drafts,...body.drafts].map(record=>[record.bookId,record])).values()];
   return Response.json({userId:identity.userId,accepted:body.events.map(event=>event.id),drafts});
  }
  if(route==='/api/state')return Response.json({userId:identity.userId,events,drafts,nextCursor:null});
  throw new Error('Unexpected request: '+path);
 }};
}
function vnodes(nodes){
 const result=[];
 for(const node of Array.isArray(nodes)?nodes:[nodes])if(node&&typeof node==='object'){
  result.push(node);result.push(...vnodes(typeof node.children==='function'?node.children():node.children));
 }
 return result;
}

test('native configuration scopes the worker and renders real email/password autocomplete fields',async t=>{
 const x=await client(t,{config:nativeConfig});
 assert.equal(x.registrations[0].url,'/wordtrail/sw.js');assert.equal(x.registrations[0].options.scope,'/wordtrail/');
 x.app.openAuth();assert.equal(x.app.s.popup,'auth');
 const fields=vnodes(x.app.authForm()).filter(node=>node.type==='Field');
 assert.equal(fields[0].props.type,'email');assert.equal(fields[0].props.autocomplete,'username');
 assert.equal(fields[1].props.type,'password');assert.equal(fields[1].props.autocomplete,'current-password');
 x.app.s.authMode='register';const registration=vnodes(x.app.authForm()).filter(node=>node.type==='Field');
 assert.equal(registration.length,3);assert(registration.slice(1).every(node=>node.props.autocomplete==='new-password'));
});

test('a guest can finish a lesson before the one-time save reminder and cancelling login preserves the completed work',async t=>{
 const x=await client(t,{config:nativeConfig});x.start();while(x.app.s.run)x.answer();
 assert.equal(x.app.s.view,'summary');assert.equal(x.app.s.popup,'');assert.equal(x.app.s.guestProgressReminder,true);
 const before=JSON.stringify(x.app.s.events);
 x.button(x.app.summary(),'登录保存进度').props.onClick();assert.equal(x.app.s.popup,'auth');
 x.app.closePopup();x.flushHistory();assert.equal(x.app.s.view,'summary');assert.equal(x.app.s.popup,'');
 assert.equal(JSON.stringify(x.app.s.events),before);assert.equal(x.app.s.guestProgressReminder,false);
 x.app.go('home');x.start();while(x.app.s.run)x.answer();assert.equal(x.app.s.guestProgressReminder,false);
 const refreshed=await client(t,{config:nativeConfig,storage:x.storage});refreshed.start();while(refreshed.app.s.run)refreshed.answer();
 assert.equal(refreshed.app.s.guestProgressReminder,false);assert.equal(refreshed.app.s.popup,'');
});

test('registration validates confirmation before requesting and retains every input',async t=>{
 const x=await client(t,{config:nativeConfig});x.app.openAuth('register');
 Object.assign(x.app.s,{authEmail:'person@example.test',authPassword:'correct horse 123',authConfirm:'different'});
 await x.app.submitAuth();assert.equal(x.requests.length,0);assert.match(x.app.s.authError,/不一致/);
 assert.equal(x.app.s.authPassword,'correct horse 123');assert.equal(x.app.s.authConfirm,'different');
});

test('a failed login preserves its inputs and duplicate submits cannot send twice',async t=>{
 let finish;
 const x=await client(t,{config:nativeConfig,request:()=>new Promise(resolve=>{finish=resolve;})});
 x.app.openAuth();Object.assign(x.app.s,{authEmail:'person@example.test',authPassword:'wrong password'});
 const pending=x.app.submitAuth();assert.equal(x.app.s.authBusy,true);await x.app.submitAuth();assert.equal(x.requests.length,1);
 assert(vnodes(x.app.authForm()).filter(node=>node.type==='Field').every(node=>node.props.readonly));
 finish(Response.json({error:'邮箱或密码不正确。',code:'INVALID_CREDENTIALS'},{status:401}));await pending;
 assert.equal(x.app.s.authBusy,false);assert.equal(x.app.s.authEmail,'person@example.test');assert.equal(x.app.s.authPassword,'wrong password');
 assert.equal(x.app.s.authError,'邮箱或密码不正确。');assert.equal(x.app.s.popup,'auth');assert.equal(x.app.s.identity.signedIn,false);
});

test('native registration reconnects into the new account and logout returns to guest storage',async t=>{
 const server=authServer(),x=await client(t,{config:nativeConfig,request:server.request});x.connection.online=true;
 x.app.openAuth('register');Object.assign(x.app.s,{authEmail:' person@example.test ',authPassword:'correct horse 123',authConfirm:'correct horse 123'});
 await x.app.submitAuth();await x.app.sync();
 assert.equal(x.requests[0].path,'/wordtrail/api/auth/register');assert.equal(x.requests[1].path,'/wordtrail/api/session');
 assert.equal(x.app.s.identity.userId,'local_account');assert.equal(x.app.s.identity.verified,true);assert.equal(x.app.s.storageKey,'wordtrail:events:local_account');
 assert.equal(x.app.s.popup,'');assert.equal(x.app.s.authPassword,'');assert.equal(x.app.s.authConfirm,'');assert.equal(x.app.s.syncError,'');
 x.app.s.events.push({id:'private_settings',type:'settings',at:Date.now(),book:'cet4',goal:15,onboarded:true});x.app.persistLocal();await x.app.sync();
 await x.app.logout();assert.equal(x.app.s.identity.signedIn,false);assert.equal(x.app.s.storageKey,'wordtrail:events:guest');
 assert(!x.app.s.events.some(event=>event.id==='private_settings'));assert.equal(x.app.s.accountError,'');
 assert(x.requests.some(request=>request.path==='/wordtrail/api/auth/logout'&&request.options.method==='POST'));
});

test('native login uses its login endpoint and a failed logout keeps the account available',async t=>{
 const server=authServer(),x=await client(t,{config:nativeConfig,request:(path,options)=>path.endsWith('/logout')?Response.json({error:'暂时无法退出。'},{status:503}):server.request(path,options)});x.connection.online=true;
 x.app.openAuth();Object.assign(x.app.s,{authEmail:'person@example.test',authPassword:'correct horse 123'});
 await x.app.submitAuth();await x.app.sync();assert.equal(x.requests[0].path,'/wordtrail/api/auth/login');
 await x.app.logout();assert.equal(x.app.s.identity.signedIn,true);assert.equal(x.app.s.storageKey,'wordtrail:events:local_account');assert.equal(x.app.s.accountError,'暂时无法退出。');
});

test('a session response started before login cannot restore the old guest after login succeeds',async t=>{
 const server=authServer();let first=true,release;
 const x=await client(t,{config:nativeConfig,request:(path,options)=>{
  if(path.endsWith('/session')&&first){first=false;return new Promise(resolve=>{release=resolve;});}
  return server.request(path,options);
 }});x.connection.online=true;
 const oldSession=x.app.reconnect();x.app.openAuth();Object.assign(x.app.s,{authEmail:'person@example.test',authPassword:'correct horse 123'});
 const login=x.app.submitAuth();await nextTurn();assert.equal(x.app.s.authBusy,true);
 release(Response.json({signedIn:false,userId:null}));await oldSession;await login;await x.app.sync();
 assert.equal(x.requests.filter(request=>request.path.endsWith('/session')).length,2);
 assert.equal(x.app.s.identity.userId,'local_account');assert.equal(x.app.s.authError,'');assert.equal(x.app.s.popup,'');
});

test('Sites keeps its ChatGPT login link and never opens the local account form',async t=>{
 const x=await client(t);x.app.openAuth();assert.equal(x.app.s.popup,'');
 const link=vnodes(x.app.profile()).find(node=>node.type==='a'&&node.props.href.includes('signin-with-chatgpt'));
 assert(link);assert.equal(link.props.href,'/signin-with-chatgpt?return_to=/');
 assert.equal(x.registrations[0].url,'/sw.js');assert.equal(x.registrations[0].options.scope,'/');
});

// T20 account flows on the client.
test('forgot password posts only the email and shows the same notice either way',async t=>{
 const x=await client(t,{config:nativeConfig,request:()=>Response.json({ok:true})});
 x.app.openAuth();x.app.changeAuthMode('forgot');assert.equal(vnodes(x.app.authForm()).filter(node=>node.type==='Field').length,1);
 x.app.s.authEmail=' person@example.test ';await x.app.submitAuth();
 assert.equal(x.requests[0].path,'/wordtrail/api/auth/forgot');assert.deepEqual(JSON.parse(x.requests[0].options.body),{email:'person@example.test'});
 assert.match(x.app.s.authNotice,/如果这个邮箱已注册/);assert.equal(x.app.s.authError,'');
});

test('a reset link opens the new-password form and signs in with the new password',async t=>{
 const token='A'.repeat(43),server=authServer();
 const x=await client(t,{config:nativeConfig,location:{hash:'#reset='+token,pathname:'/wordtrail/',search:''},request:(path,options)=>{
  if(path==='/wordtrail/api/auth/reset'){
   const body=JSON.parse(options.body);assert.deepEqual(body,{token,password:'new password 123'});
   return server.request('/wordtrail/api/auth/login',{...options,body:JSON.stringify({email:'person@example.test',password:body.password})});
  }
  return server.request(path,options);
 }});
 assert.equal(x.app.s.authMode,'reset');assert.equal(x.app.s.resetToken,token);
 x.connection.online=true;x.app.openPopup('auth');assert.equal(x.app.s.popup,'auth');
 Object.assign(x.app.s,{authPassword:'short',authConfirm:'short'});await x.app.submitAuth();
 assert.match(x.app.s.authError,/8 位/);assert.equal(x.requests.length,0);
 Object.assign(x.app.s,{authPassword:'new password 123',authConfirm:'new password 123'});await x.app.submitAuth();
 assert.equal(x.app.s.identity.userId,'local_account');assert.equal(x.app.s.resetToken,'');assert.equal(x.app.s.authPassword,'');
 assert.equal(x.app.s.authMode,'login');assert.equal(x.app.s.popup,'');
});

test('a malformed reset link never reaches the server',async t=>{
 const x=await client(t,{config:nativeConfig,location:{hash:'#reset=not-a-token',pathname:'/wordtrail/',search:''},request:()=>{throw new Error('no request expected');}});
 assert.equal(x.app.s.resetToken,'');x.app.openPopup('auth');
 Object.assign(x.app.s,{authPassword:'new password 123',authConfirm:'new password 123'});await x.app.submitAuth();
 assert.match(x.app.s.authError,/链接无效/);assert.equal(x.requests.length,0);
});

test('a verification link is confirmed and the profile then shows the verified state',async t=>{
 const token='B'.repeat(43);let verified=false;
 const x=await client(t,{config:nativeConfig,location:{hash:'#verify='+token,pathname:'/wordtrail/',search:''},request:async(path,options)=>{
  if(path==='/wordtrail/api/auth/verify'){assert.deepEqual(JSON.parse(options.body),{token});verified=true;return Response.json({verified:true});}
  if(path==='/wordtrail/api/session')return Response.json({signedIn:true,userId:'local_account',email:'person@example.test',emailVerified:verified});
  if(path==='/wordtrail/api/state')return Response.json({userId:'local_account',events:[],drafts:[],nextCursor:null});
  if(path==='/wordtrail/api/sync'){const body=JSON.parse(options.body);return Response.json({userId:'local_account',accepted:body.events.map(event=>event.id),drafts:body.drafts});}
  throw new Error('Unexpected request: '+path);
 }});
 for(let i=0;i<10&&!verified;i++)await nextTurn();
 for(let i=0;i<10&&x.app.s.notice!=='邮箱已验证。';i++)await nextTurn();
 assert.equal(verified,true);assert.equal(x.app.s.notice,'邮箱已验证。');
 x.connection.online=true;await x.app.reconnect();
 assert.equal(x.app.s.identity.emailVerified,true);
 const texts=vnodes(x.app.profile()).map(node=>node?.children);
 assert(texts.includes('邮箱已验证'));assert(!texts.includes('发送验证邮件'));
});

test('signed-in local accounts can resend verification, change password and sign out another device',async t=>{
 const server=authServer(),calls=[];
 const sessions=[{id:'here',device:'Windows · Chrome',createdAt:1,lastSeenAt:Date.now(),current:true},{id:'phone',device:'iPhone · Safari',createdAt:1,lastSeenAt:Date.now()-2*3600000,current:false}];
 const x=await client(t,{config:nativeConfig,request:(path,options)=>{
  const route=path.slice('/wordtrail'.length),body=options.body?JSON.parse(options.body):null;
  if(route.startsWith('/api/account/'))calls.push({route,body});
  if(route==='/api/account/verify-email')return Response.json({sent:true,verified:false});
  if(route==='/api/account/password')return Response.json({ok:true,signedOut:1});
  if(route==='/api/account/sessions')return Response.json({sessions});
  if(route==='/api/account/sessions/revoke'){sessions.splice(sessions.findIndex(row=>row.id===body.id),1);return Response.json({ok:true,current:false});}
  return server.request(path,options);
 }});
 x.connection.online=true;
 assert(!vnodes(x.app.profile()).some(node=>node?.children==='账户安全'||node?.children==='邮箱未验证'));
 x.app.openAuth();Object.assign(x.app.s,{authEmail:'person@example.test',authPassword:'correct horse 123'});await x.app.submitAuth();
 assert(vnodes(x.app.profile()).some(node=>node?.children==='邮箱未验证'));
 await x.app.resendVerification();assert.equal(calls[0].route,'/api/account/verify-email');assert.match(x.app.s.notice,/验证邮件已发送/);
 x.app.openPasswordForm();assert.equal(x.app.s.popup,'password');assert.equal(vnodes(x.app.passwordForm()).filter(node=>node.type==='Field').length,3);
 Object.assign(x.app.s,{passwordCurrent:'correct horse 123',passwordNext:'correct horse 123',passwordConfirm:'correct horse 123'});await x.app.changePassword();
 assert.match(x.app.s.passwordError,/不能与当前密码相同/);assert.equal(calls.length,1);
 Object.assign(x.app.s,{passwordNext:'new horse 4567',passwordConfirm:'new horse 4567'});await x.app.changePassword();
 assert.deepEqual(calls[1],{route:'/api/account/password',body:{current:'correct horse 123',password:'new horse 4567'}});
 assert.equal(x.app.s.popup,'');assert.equal(x.app.s.passwordCurrent,'');assert.match(x.app.s.notice,/其他 1 台设备/);
 await x.app.openDevices();assert.equal(x.app.s.popup,'devices');assert.equal(x.app.s.devices.length,2);
 assert.equal(vnodes(x.app.deviceList()).filter(node=>node?.type==='li').length,2);
 await x.app.revokeDevice('phone');assert.deepEqual(calls.at(-1),{route:'/api/account/sessions/revoke',body:{id:'phone'}});
 assert.deepEqual(x.app.s.devices.map(device=>device.id),['here']);assert.equal(x.app.s.identity.signedIn,true);
});

test('password and device sheets cannot open for guests',async t=>{
 const x=await client(t,{config:nativeConfig});
 x.app.openPasswordForm();assert.equal(x.app.s.popup,'');
 x.app.openPopup('devices');assert.equal(x.app.s.popup,'');
});

test('dictionary UI searches the selected scope and opens a loaded result without affecting progress',async t=>{
 const x=await client(t),before=JSON.stringify(x.app.s.events);
 x.app.openDictionary();assert.equal(x.app.s.view,'dictionary');
 await x.app.searchDictionary('attend');assert(x.app.s.dictionaryResults.some(e=>e.id==='attend'));
 assert(x.catalogRequests.some(path=>path.includes('search.')));
 await x.app.openDictionaryWord('attend');assert.equal(x.app.s.popup,'word');assert.equal(x.app.s.wordId,'attend');
 assert.equal(JSON.stringify(x.app.s.events),before);
 await x.app.searchDictionary('');assert.equal(x.app.s.dictionaryResults.length,0);assert.equal(x.app.s.dictionaryMore,false);
});

test('a stale dictionary request cannot replace the newest query results',async t=>{
 const x=await client(t),pending=[];
 x.app.catalogLoader.search=query=>new Promise(resolve=>pending.push({query,resolve}));
 const first=x.app.searchDictionary('old'),second=x.app.searchDictionary('new');
 pending[1].resolve([{id:'new',word:'new',meaning:'新的'}]);await second;
 pending[0].resolve([{id:'old',word:'old',meaning:'旧的'}]);await first;
 assert.equal(x.app.s.dictionaryResults[0].id,'new');assert.equal(x.app.s.dictionaryLoading,false);
});

test('sense selections resume explicitly while stored drafts and events keep legacy readable answers',async t=>{
 const x=await client(t);x.start();const q=x.app.s.run.queue[x.app.s.run.index];
 assert.notEqual(q.skill,'spelling');
 x.app.s.answer=q.answerValue;x.app.s.run.input=q.answer;x.app.s.run.inputSenseId=q.answerId;x.app.persistLocal();
 x.app.exitRun();x.app.resume();assert.equal(x.app.s.answer,q.answerValue);assert.equal(x.app.s.run.input,q.answer);assert.equal(x.app.s.run.inputSenseId,q.answerId);
 x.app.s.played=true;x.app.submit();const e=x.app.s.events.find(e=>e.type==='attempt'&&e.runId===x.app.s.run.id);
 assert.equal(e.correct,true);assert.equal(e.answer,q.answer);assert.equal(e.answerSenseId,q.answerId);
 assert.equal(e.answer.trim().toLowerCase(),q.answer.trim().toLowerCase());
});
