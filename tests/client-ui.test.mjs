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
async function client(t,{config,request}={}){
 let source=fs.readFileSync(new URL('../client/app.mjs',import.meta.url),'utf8');
 const bindings={};
 for(const match of source.matchAll(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?$/gm)){
  const module=await import(new URL(match[2],new URL('../client/app.mjs',import.meta.url)));
  for(const specifier of match[1].split(',')){const [name,local=name]=specifier.trim().split(/\s+as\s+/);bindings[local]=module[name];}
 }
 source=source.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?\n?/gm,'');
 const values=new Map(),listeners=new Map(),documentListeners=new Map(),timers=new Map(),frames=[],events=[],focuses=[],utterances=[],requests=[],catalogRequests=[],registrations=[],connection={online:false};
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
 const window={WORDTRAIL_CATALOG_INDEX:shards.index,WORDTRAIL_CONFIG:config,WTUi:ui,history,speechSynthesis:synth,SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},
  addEventListener:(type,fn)=>add(listeners,type,fn),removeEventListener:(type,fn)=>listeners.get(type)?.delete(fn),scrollTo(){}};
 const context={...bindings,console,URL,URLSearchParams,Headers,Request,Response,AbortController,Date,Intl,Set,Map,JSON,Math,Object,Number,String,Array,Promise,structuredClone,crypto:{randomUUID},localStorage:storage,window,document,navigator:{get onLine(){return connection.online;},serviceWorker:{register:(url,options)=>{registrations.push({url,options});return Promise.resolve();}}},fetch:async(path,options)=>{const shard=serveCatalog(path);if(shard){catalogRequests.push(path);return shard;}requests.push({path,options});if(request)return request(path,options);assert.equal(path,'/api/session');return new Response(JSON.stringify({signedIn:false,userId:null}),{headers:{'content-type':'application/json'}});},
  setTimeout(fn,delay=0,...args){const id=++timerId;timers.set(id,{fn,delay,args});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId,clearInterval(){},requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){}};
 vm.createContext(context);
 vm.runInContext(source+'\nglobalThis.__testApp={s,contentReady,catalogLoader,initialize,reconnect,sync,go,openPopup,closePopup,startDirect,createRun,resume,exitRun,endRun,submit,advance,intro,exercise,say,speech,acceptRemoteDrafts,persistLocal,routeContext,openAuth,submitAuth,logout,authForm,profile};',context,{filename:'client/app.mjs'});
 app=context.__testApp;await app.contentReady;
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
 return {app,start,answer,history,entries,flushHistory,flushFrames,focuses,utterances,connection,requests,catalogRequests,registrations,button,get cancelled(){return cancelled;},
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

const nativeConfig={basePath:'/wordtrail/',authMode:'local'};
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
