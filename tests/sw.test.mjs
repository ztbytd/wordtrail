import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {nativeBody} from '../scripts/build-native.mjs';

const ORIGIN='https://wordtrail.test';
const swSource=fs.readFileSync(new URL('../client/sw.js',import.meta.url),'utf8');
const cacheKey=input=>new URL(typeof input==='string'?input:input.url,ORIGIN).href;

class MemoryCache{
 constructor(){this.entries=new Map();}
 async put(input,response){this.entries.set(cacheKey(input),response.clone());}
 async match(input){return this.entries.get(cacheKey(input))?.clone();}
 async delete(input){return this.entries.delete(cacheKey(input));}
}
function cacheStorage(){
 const stores=new Map();return {stores,async keys(){return [...stores.keys()];},async open(name){if(!stores.has(name))stores.set(name,new MemoryCache());return stores.get(name);},async delete(name){return stores.delete(name);}};
}
function assetResponse(request){
 const path=new URL(request.url).pathname;
 const assets={
  '/':['text/html','<!doctype html><div id="wordtrail-app"><div id="app"></div></div>'],
  '/app.js':['text/javascript','window.practiceApp = true;'],
  '/style.css':['text/css','body { margin: 0; }'],
  '/vendor.js':['text/javascript','window.components = true;'],
  '/vendor.css':['text/css','.button { border: 0; }'],
  '/icon.svg':['image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
  '/manifest.webmanifest':['application/manifest+json','{"name":"Wordtrail"}']
 };
 const [type,body]=assets[path]||['text/plain','not found'];return new Response(body,{status:assets[path]?200:404,headers:{'content-type':type}});
}
function harness({version='release-one',storage=cacheStorage(),fetchImpl=assetResponse,source=swSource}={}){
 const listeners=new Map(),timers=new Map(),calls=[];
 const state={skipped:0,claimed:0,aborted:0};let timerId=0;
 const context=vm.createContext({URL,Request,Response,AbortController,encodeURIComponent,Promise,Error,
  caches:storage,
  self:{location:{origin:ORIGIN},addEventListener(type,handler){listeners.set(type,handler);},async skipWaiting(){state.skipped++;},clients:{async claim(){state.claimed++;}}},
  fetch(request,options){calls.push({request,options});options?.signal?.addEventListener('abort',()=>state.aborted++);return fetchImpl(request,options);},
  setTimeout(callback,milliseconds){const id=++timerId;timers.set(id,{callback,milliseconds});return id;},clearTimeout(id){timers.delete(id);}
 });
 vm.runInContext(source.replaceAll('__ASSET_VERSION__',version),context);
 return {version,storage,state,calls,timers,
  get cacheName(){return vm.runInContext('CACHE',context);},
  get assets(){return [...vm.runInContext('ASSETS',context)];},
  async lifecycle(type){const pending=[];listeners.get(type)({waitUntil(promise){pending.push(promise);}});await Promise.all(pending);},
  request(input,options={}){
   const pending=[];let result;
   const request=typeof input==='string'?new Request(new URL(input,ORIGIN),options):input;
   listeners.get('fetch')({request,respondWith(promise){result=Promise.resolve(promise);},waitUntil(promise){pending.push(promise);}});
   return {intercepted:!!result,response:result,async finish(){await Promise.all(pending);}};
  },
  expireNetwork(){for(const [id,timer] of [...timers]){assert.equal(timer.milliseconds,5000);timers.delete(id);timer.callback();}}
 };
}

test('only exact shell GET routes and the current asset version are intercepted',()=>{
 const h=harness();
 for(const path of ['/api/state','/api/sync','/signin-with-chatgpt?return_to=/','/signout','/missing','/app.js','/style.css?v=old','/?return_to=/']){
  const request=h.request(path);assert.equal(request.intercepted,false,path);
 }
 assert.equal(h.request('/app.js?v=release-one',{method:'POST'}).intercepted,false);
 assert.equal(h.request('https://other.test/app.js?v=release-one').intercepted,false);
 assert.equal(h.calls.length,0);
});

test('the native subpath shell remains offline-capable without touching quiz routes or caches',async()=>{
 const source=nativeBody('/sw.js',swSource,{base:'/wordtrail',previous:'__ASSET_VERSION__',version:'native-release'}),storage=cacheStorage();
 await storage.open('quiz-shell-production');let online=true;
 const h=harness({source,storage,fetchImpl:request=>{
  if(!online)throw new Error('offline');const url=new URL(request.url);url.pathname=url.pathname.slice('/wordtrail'.length);return assetResponse(new Request(url));
 }});
 assert(h.assets.every(path=>path.startsWith('/wordtrail/')));await h.lifecycle('install');await h.lifecycle('activate');
 assert(storage.stores.has('quiz-shell-production'));
 for(const path of ['/quiz/','/quiz/api/v1/health','/wordtrail/api/session','/wordtrail/api/auth/login','/'])assert.equal(h.request(path).intercepted,false,path);
 online=false;const request=h.request('/wordtrail/');assert.equal(request.intercepted,true);assert.match(await(await request.response).text(),/wordtrail-app/);await request.finish();
});

test('installation reloads and validates the entire shell before becoming ready',async()=>{
 const h=harness();await h.lifecycle('install');
 assert.equal(h.calls.length,7);assert(h.calls.every(call=>call.request.cache==='reload'));
 assert(h.calls.every(call=>call.request.credentials==='same-origin'));assert.equal(h.state.skipped,1);assert.equal(h.state.claimed,0);
 const cache=await h.storage.open(h.cacheName);for(const path of h.assets)assert(await cache.match(path),path);
 assert.equal(h.timers.size,0);
});

test('a login HTML page is rejected during install without removing the old shell',async()=>{
 const storage=cacheStorage(),old=await storage.open('wordtrail-shell-old');await old.put('/',assetResponse(new Request(ORIGIN)));
 const h=harness({storage,version:'release-two',fetchImpl:request=>new URL(request.url).pathname==='/'?new Response('<h1>登录后即可访问</h1>',{headers:{'content-type':'text/html'}}):assetResponse(request)});
 await assert.rejects(h.lifecycle('install'),/Invalid shell response/);
 assert.equal(h.state.skipped,0);assert.equal(h.state.claimed,0);assert(storage.stores.has('wordtrail-shell-old'));assert(!storage.stores.has(h.cacheName));
 assert.match(await(await old.match('/')).text(),/wordtrail-app/);
});

test('redirected, failed and wrong-content-type resources cannot produce a ready shell',async()=>{
 for(const mode of ['redirected','failed','wrong-type']){
  const h=harness({fetchImpl:request=>{
   if(new URL(request.url).pathname!=='/app.js')return assetResponse(request);
   if(mode==='failed')return new Response('unavailable',{status:503,headers:{'content-type':'text/javascript'}});
   if(mode==='wrong-type')return new Response('<h1>login</h1>',{headers:{'content-type':'text/html'}});
   const response=assetResponse(request);Object.defineProperty(response,'redirected',{value:true});return response;
  }});
  await assert.rejects(h.lifecycle('install'),/Invalid shell response/);assert.equal(h.state.skipped,0);assert(!h.storage.stores.has(h.cacheName));
 }
});

test('a partial cache-write failure removes the new release and preserves the old shell',async()=>{
 const storage=cacheStorage(),old=await storage.open('wordtrail-shell-old');await old.put('/',assetResponse(new Request(ORIGIN)));
 const h=harness({storage,version:'quota-release'}),open=storage.open.bind(storage);
 storage.open=async name=>{
  const cache=await open(name);
  if(name===h.cacheName){const put=cache.put.bind(cache);cache.put=async(input,response)=>{if(cacheKey(input).includes('/style.css'))throw new Error('quota');await put(input,response);};}
  return cache;
 };
 await assert.rejects(h.lifecycle('install'),/quota/);assert(!storage.stores.has(h.cacheName));assert(storage.stores.has('wordtrail-shell-old'));
 assert.match(await(await old.match('/')).text(),/wordtrail-app/);assert.equal(h.state.skipped,0);
});

test('only a complete ready cache may activate and remove old app caches',async()=>{
 const storage=cacheStorage();await storage.open('wordtrail-shell-old');await storage.open('other-app-cache');
 const h=harness({storage});await h.lifecycle('install');
 assert(storage.stores.has('wordtrail-shell-old'));await h.lifecycle('activate');
 assert(!storage.stores.has('wordtrail-shell-old'));assert(storage.stores.has('other-app-cache'));assert(storage.stores.has(h.cacheName));assert.equal(h.state.claimed,1);
 const damaged=harness({storage,version:'damaged-release'});await damaged.lifecycle('install');
 await(await storage.open(damaged.cacheName)).delete('/style.css?v=damaged-release');
 await assert.rejects(damaged.lifecycle('activate'),/incomplete/);assert(storage.stores.has(h.cacheName));assert.equal(damaged.state.claimed,0);
});

test('network login responses are delivered without replacing a previously valid cached shell',async()=>{
 const storage=cacheStorage(),installed=harness({storage});await installed.lifecycle('install');
 const login=harness({storage,fetchImpl:()=>new Response('<h1>请登录</h1>',{headers:{'content-type':'text/html'}})});
 const online=login.request('/');assert.match(await(await online.response).text(),/请登录/);await online.finish();
 const cached=await(await storage.open(installed.cacheName)).match('/');assert.match(await cached.text(),/wordtrail-app/);
 const offline=harness({storage,fetchImpl:()=>Promise.reject(new Error('offline'))});
 const navigation=offline.request({url:ORIGIN+'/',method:'GET',mode:'navigate'});assert.match(await(await navigation.response).text(),/wordtrail-app/);await navigation.finish();
});

test('offline assets use the matching release and never a previous version or unrelated route',async()=>{
 const storage=cacheStorage(),old=harness({storage});await old.lifecycle('install');
 const offline=harness({storage,fetchImpl:()=>Promise.reject(new Error('offline'))});
 const style=offline.request('/style.css?v=release-one');assert.equal((await style.response).status,200);await style.finish();
 const newer=harness({storage,version:'release-two',fetchImpl:()=>Promise.reject(new Error('offline'))});
 const absent=newer.request('/style.css?v=release-two');assert.equal((await absent.response).status,503);await absent.finish();
 assert.equal(newer.request('/lesson/unknown').intercepted,false);assert.equal(newer.request('/api/state').intercepted,false);
});

test('a stalled network is aborted after the deadline and releases the cached response',async()=>{
 const storage=cacheStorage(),installed=harness({storage});await installed.lifecycle('install');
 const stalled=harness({storage,fetchImpl:()=>new Promise(()=>{})});
 const request=stalled.request('/');assert.equal(stalled.timers.size,1);stalled.expireNetwork();
 assert.match(await(await request.response).text(),/wordtrail-app/);await request.finish();assert.equal(stalled.state.aborted,1);assert.equal(stalled.timers.size,0);
});

test('the download deadline also covers a root response whose body never finishes',async()=>{
 const storage=cacheStorage(),installed=harness({storage});await installed.lifecycle('install');
 // A never-resolving text reader models a connection that sends HTML headers
 // but stops before the complete document has arrived.
 const contextResponse={ok:true,redirected:false,type:'basic',headers:new Headers({'content-type':'text/html'}),clone(){return {text:()=>new Promise(()=>{})};}};
 const bodyStalled=harness({storage,fetchImpl:()=>contextResponse});
 const request=bodyStalled.request('/');await Promise.resolve();bodyStalled.expireNetwork();
 assert.match(await(await request.response).text(),/wordtrail-app/);await request.finish();assert.equal(bodyStalled.state.aborted,1);
});

test('network success remains usable if background cache persistence fails',async()=>{
 const storage=cacheStorage(),h=harness({storage});await h.lifecycle('install');
 const cache=await storage.open(h.cacheName);cache.put=async()=>{throw new Error('quota');};
 const request=h.request('/app.js?v=release-one');assert.match(await(await request.response).text(),/practiceApp/);await request.finish();
});

test('worker revalidates mutable assets and only gives the current hashed vendor long caching',async()=>{
 const source=fs.readFileSync(new URL('../server/worker.mjs',import.meta.url),'utf8').replace(/^import[^\r\n]+\r?\n/gm,'').replace('export default ','globalThis.worker = ');
 const assets={
  '/':{type:'text/html',body:'<div id="wordtrail-app"></div><script src="/vendor.js?v=build123"></script>'},
  '/sw.js':{type:'text/javascript',body:'worker'},'/app.js':{type:'text/javascript',body:'app'},
  '/style.css':{type:'text/css',body:'style'},'/vendor.js':{type:'text/javascript',body:'vendor'},'/vendor.css':{type:'text/css',body:'vendor style'},
  '/icon.svg':{type:'image/svg+xml',body:'<svg/>'},'/manifest.webmanifest':{type:'application/manifest+json',body:'{}'}
 };
 const context=vm.createContext({assets,catalog:{},api:async()=>new Response('api',{headers:{'cache-control':'no-store'}}),URL,Response,console:{error(){}}});vm.runInContext(source,context);
 for(const path of ['/','/sw.js','/app.js?v=build123','/style.css?v=build123','/vendor.js','/vendor.css?v=old','/icon.svg','/manifest.webmanifest']){
  const response=await context.worker.fetch(new Request(new URL(path,ORIGIN)),{});assert.equal(response.headers.get('cache-control'),'no-cache',path);
 }
 for(const path of ['/vendor.js?v=build123','/vendor.css?v=build123']){
  const response=await context.worker.fetch(new Request(new URL(path,ORIGIN)),{});assert.match(response.headers.get('cache-control'),/31536000,immutable/);
 }
 const head=await context.worker.fetch(new Request(ORIGIN+'/app.js',{method:'HEAD'}),{});assert.equal(await head.text(),'');assert.equal(head.headers.get('cache-control'),'no-cache');
 assert.equal((await context.worker.fetch(new Request(ORIGIN+'/api/state'),{})).headers.get('cache-control'),'no-store');
});
