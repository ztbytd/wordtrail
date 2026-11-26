import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from '../scripts/validate-content.mjs';
import {lessonsFor} from '../shared/core.mjs';
import {rememberSession} from '../client/network.mjs';
import {saveDeviceState} from '../client/storage.mjs';
import {catalogFiles,catalogResponder} from './catalog-fixture.mjs';

const c=catalog(),origin='https://wordtrail.test',shards=catalogFiles(c),serveCatalog=catalogResponder(shards.files);
const lesson=lessonsFor(c.books[0])[0];
const settings=(id,book='cet4',goal=10)=>({id,type:'settings',at:Date.now()-10000,book,goal,onboarded:true});

function memoryStorage(){
 const values=new Map();
 return {getItem:key=>values.get(String(key))??null,setItem:(key,value)=>values.set(String(key),String(value)),removeItem:key=>values.delete(String(key))};
}

function realServer(){
 const db=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(fs.readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 function statement(sql,args=[]){return {bind(...values){return statement(sql,values);},all(){return Promise.resolve({results:db.prepare(sql).all(...args)});},run(){return db.prepare(sql).run(...args);}};}
 const env={DB:{prepare:sql=>statement(sql),batch(statements){
  db.exec('BEGIN');try{const rows=statements.map(item=>item.run());db.exec('COMMIT');return Promise.resolve(rows);}catch(error){db.exec('ROLLBACK');return Promise.reject(error);}
 }}};
 async function request(path,user,body){
  const headers={origin,'oai-authenticated-user-id':user,'x-wordtrail-user':user};
  if(body!==undefined)headers['content-type']='application/json';
  return api(new Request(origin+path,{method:body===undefined?'GET':'POST',headers,...body===undefined?{}:{body:JSON.stringify(body)}}),env,c);
 }
 return {env,async seed(user,events=[],drafts=[]){const response=await request('/api/sync',user,{events,drafts});assert.equal(response.status,200);return response.json();},async state(user){const response=await request('/api/state',user);assert.equal(response.status,200);return response.json();},close(){db.close();}};
}

// Execute the actual client with its actual imported modules. Only browser/Vue
// surfaces and transport are substituted; requests still enter the real API.
async function client(server,{storage=memoryStorage(),user='alice',online=true,hangSession=false}={}){
 let source=fs.readFileSync(new URL('../client/app.mjs',import.meta.url),'utf8');
 const bindings={},imports=[...source.matchAll(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?$/gm)];
 for(const match of imports){
  const module=await import(new URL(match[2],new URL('../client/app.mjs',import.meta.url)));
  for(const specifier of match[1].split(',')){const [name,local=name]=specifier.trim().split(/\s+as\s+/);bindings[local]=module[name];}
 }
 source=source.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?\n?/gm,'');
 const connection={user,online,hangSession},requests=[],catalogRequests=[],listeners=new Map(),timers=new Map(),hanging=new Set();
 let timerId=0,inFlight=0,closed=false;
 const transport=async(path,options={})=>{
  // Catalog shards behave as if the service worker already cached them.
  const shard=serveCatalog(path);if(shard){catalogRequests.push(new URL(path,origin).pathname);return shard;}
  if(closed)throw new TypeError('transport closed');
  if(!connection.online)throw new TypeError('offline');
  inFlight++;
  try{
   const url=new URL(path,origin);
   if(connection.hangSession&&url.pathname==='/api/session')await new Promise((resolve,reject)=>hanging.add(reject));
   const headers=new Headers(options.headers);headers.set('origin',origin);
   if(connection.user)headers.set('oai-authenticated-user-id',connection.user);
   const response=await api(new Request(url,{...options,headers}),server.env,c);
   requests.push({path:url.pathname,expected:headers.get('x-wordtrail-user'),actual:connection.user,status:response.status,body:options.body?JSON.parse(options.body):null});
   return response;
  }finally{inFlight--;}
 };
 const history={state:null,replaceState(value){this.state=value;},pushState(value){this.state=value;},back(){}};
 const addEventListener=(type,handler)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(handler);};
 const removeEventListener=(type,handler)=>listeners.get(type)?.delete(handler);
 const document={hidden:false,activeElement:null,addEventListener,removeEventListener,querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null};
 const ui={reactive:value=>value,computed:get=>({get value(){return get();}}),h:()=>null,onMounted:()=>{},createApp:()=>({mount(){}})};
 const location={href:origin+'/',pathname:'/',search:'',hash:'',reload(){}};
 const window={WORDTRAIL_CATALOG_INDEX:shards.index,WTUi:ui,addEventListener,removeEventListener,scrollTo(){},history,location,document};
 const context={...bindings,console,URL,URLSearchParams,Headers,Request,Response,AbortController,Date,Intl,Set,Map,JSON,Math,Object,Number,String,Array,Promise,structuredClone,crypto:{randomUUID},localStorage:storage,fetch:transport,history,location,document,window,navigator:{get onLine(){return connection.online;}},
  setTimeout(fn,delay=0,...args){const id=++timerId;timers.set(id,{fn,delay,args});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>++timerId,clearInterval(){},requestAnimationFrame:fn=>{fn();return 0;},cancelAnimationFrame(){}};
 vm.createContext(context);
 vm.runInContext(source+'\nglobalThis.__testApp={s,contentReady,catalogLoader,initialize,sync,reconnect,persistLocal,addEvent,createRun,resume,endRun:typeof endRun==="function"?endRun:undefined,submit,advance};',context,{filename:'client/app.mjs'});
 const app=context.__testApp;await app.contentReady;
 async function settle(){
  let stable=0;
  for(let i=0;i<100;i++){
   for(const [id,timer] of [...timers])if(timer.delay<=1000){timers.delete(id);timer.fn(...timer.args);}
   await nextTurn();
   if(inFlight===0&&![...timers.values()].some(timer=>timer.delay<=1000)){if(++stable===2)return;}else stable=0;
  }
  throw new Error('Client background work did not settle');
 }
 return {app,storage,connection,requests,catalogRequests,settle,async boot(){await app.initialize();await app.reconnect();await settle();await app.sync();await settle();},async close(){closed=true;timers.clear();for(const reject of hanging)reject(new Error('test finished'));hanging.clear();await nextTurn();}};
}

function fixture(t){
 const server=realServer(),clients=[];
 t.after(async()=>{for(const item of clients)await item.close();server.close();});
 return {server,async client(options){const result=await client(server,options);clients.push(result);return result;}};
}

function startLesson(device){
 device.app.createRun({kind:'lesson',lessonId:lesson.id,unitIndex:lesson.unitIndex});
 assert(device.app.s.run);device.app.s.run.preview=false;device.app.persistLocal();
}

function answerAndAdvance(device,{wrong=false}={}){
 const {app}=device,q=app.s.run.queue[app.s.run.index];
 app.s.answer=wrong?'incorrect_answer':q.answer;app.s.played=true;
 app.submit();app.advance();
}

test('a stale signed-in tab cannot upload into the account that replaced its session',async t=>{
 const x=fixture(t);await x.server.seed('alice',[settings('alice_initial')]);await x.server.seed('bob',[settings('bob_initial','cet6',15)]);
 const device=await x.client();await device.boot();
 device.connection.online=false;device.app.addEvent(settings('alice_pending','cet4',5));
 device.connection.user='bob';device.connection.online=true;
 await device.app.sync();await device.app.reconnect();await device.settle();await device.app.sync();await device.settle();
 assert(device.requests.some(request=>request.path==='/api/sync'&&request.expected==='alice'&&request.actual==='bob'&&request.status===409));
 assert.equal(device.app.s.identity.userId,'bob');assert.equal(device.app.s.storageKey,'wordtrail:events:bob');
 assert(device.app.s.events.some(event=>event.id==='bob_initial'));
 assert(!device.app.s.events.some(event=>event.id==='alice_pending'||event.id==='alice_initial'));
 assert(!((await x.server.state('bob')).events.some(event=>event.id==='alice_pending')));
 const preserved=JSON.parse(device.storage.getItem('wordtrail:events:alice'));
 assert(preserved.events.some(event=>event.id==='alice_pending'));
 assert(!preserved.events.some(event=>event.id==='bob_initial'));
 device.connection.user='alice';await device.app.reconnect();await device.settle();await device.app.sync();await device.settle();
 assert((await x.server.state('alice')).events.some(event=>event.id==='alice_pending'));
 assert(!device.app.s.events.some(event=>event.id==='bob_initial'));
});

test('offline restart opens the last account namespace and preserves its local learning',async t=>{
 const x=fixture(t),first=await x.client();await first.boot();
 first.app.addEvent(settings('offline_settings','cet6',15));await first.settle();
 const restarted=await x.client({storage:first.storage,online:false});
 await restarted.app.initialize();await restarted.settle();
 assert.equal(restarted.app.s.ready,true);assert.equal(restarted.app.s.storageKey,'wordtrail:events:alice');
 assert.equal(restarted.app.s.identity.userId,'alice');assert.equal(restarted.app.s.identity.verified,false);
 assert.equal(restarted.app.s.view,'home');assert(restarted.app.s.events.some(event=>event.id==='offline_settings'));
 assert.equal(restarted.requests.length,0);
});

test('local content becomes ready immediately while the session request is hanging',async t=>{
 const x=fixture(t),storage=memoryStorage();rememberSession(storage,{signedIn:true,userId:'alice'});
 saveDeviceState(storage,'alice',{events:[settings('startup_saved')],ack:[],draftRecords:[]},c);
 const device=await x.client({storage,hangSession:true});
 const startup=device.app.initialize();
 assert.equal(device.app.s.ready,true);assert.equal(device.app.s.view,'home');
 assert(device.app.s.events.some(event=>event.id==='startup_saved'));
 await startup;
 assert.equal(device.app.s.identity.verified,false);
});

test('a second device automatically restores input, hints, and the correction queue',async t=>{
 const x=fixture(t),first=await x.client();await first.boot();
 first.app.addEvent(settings('draft_settings'));startLesson(first);
 answerAndAdvance(first,{wrong:true});answerAndAdvance(first);answerAndAdvance(first);
 const run=first.app.s.run;assert.equal(run.queue[run.index].skill,'spelling');assert.equal(run.queue.length,run.baseCount+1);
 run.input=run.queue[run.index].answer.slice(0,3);run.hinted=true;first.app.s.answer=run.input;first.app.s.hinted=true;first.app.persistLocal();
 await first.settle();
 const remote=await x.server.state('alice');assert.equal(remote.drafts.length,1);assert.equal(remote.drafts[0].run.input,run.input);
 const second=await x.client();await second.boot();
 assert(second.app.s.drafts.cet4);second.app.resume();
 const restored=second.app.s.run;
 assert.equal(restored.id,run.id);assert.equal(restored.index,run.index);assert.equal(restored.baseCount,run.baseCount);
 assert.deepEqual(Array.from(restored.queue,q=>q.id),Array.from(run.queue,q=>q.id));
 assert.equal(restored.queue.at(-1).id,run.queue[0].id);assert.equal(restored.input,run.input);
 assert.equal(second.app.s.answer,run.input);assert.equal(second.app.s.hinted,true);
 assert(restored.queue.every(question=>typeof question.answer==='string'&&Array.isArray(question.options)));
 assert(second.app.s.events.some(event=>event.runId===run.id&&event.index===0&&!event.correct));
});

test('ending a run keeps answered records and a stale device cannot revive its draft',async t=>{
 const x=fixture(t),first=await x.client();await first.boot();first.app.addEvent(settings('end_settings'));startLesson(first);answerAndAdvance(first,{wrong:true});await first.settle();
 const runId=first.app.s.run.id,second=await x.client();await second.boot();second.app.resume();
 assert.equal(second.app.s.run.id,runId);second.connection.online=false;second.app.s.run.input='stale';second.app.persistLocal();
 assert.equal(typeof first.app.endRun,'function');first.app.endRun();await first.settle();
 let remote=await x.server.state('alice');assert.equal(remote.drafts[0].status,'stopped');assert.equal(remote.drafts[0].run,null);
 assert(remote.events.some(event=>event.type==='attempt'&&event.runId===runId));assert(!remote.events.some(event=>event.type==='run_complete'&&event.runId===runId));
 second.connection.online=true;await second.app.sync();await second.settle();
 assert.equal(second.app.s.drafts.cet4,undefined);
 remote=await x.server.state('alice');assert.equal(remote.drafts[0].status,'stopped');
 const reopened=await x.client({storage:second.storage});await reopened.boot();assert.equal(reopened.app.s.drafts.cet4,undefined);
 assert(reopened.app.s.events.some(event=>event.type==='attempt'&&event.runId===runId));
});
