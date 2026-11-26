// T11 acceptance: the first screen loads only the current book's shards, cached
// shards keep the app usable offline, and editing one word changes one shard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {catalog} from '../scripts/validate-content.mjs';
import {shardCatalog,SHARD_FILE} from '../scripts/catalog-shards.mjs';
import {bookShards,shardOfWord,mergeCatalog,SHARED_SHARD} from '../shared/catalog.mjs';
import {createCatalogLoader} from '../client/catalog.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {makeQueue,lessonsFor} from '../shared/core.mjs';

const c=catalog(),{index,files}=shardCatalog(c);
const shardURL=id=>'/'+index.shards[id].path;
const changedShards=(a,b)=>Object.keys({...a.index.shards,...b.index.shards}).filter(id=>a.index.shards[id]?.hash!==b.index.shards[id]?.hash).sort();
function memoryStorage(values={}){
 const map=new Map(Object.entries(values));
 return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};
}
const json=body=>new Response(body,{headers:{'content-type':'application/json; charset=utf-8'}});

test('every word is in exactly one hashed shard and the shards rebuild the full catalog',()=>{
 const seen=new Map();
 for(const [id,shard] of Object.entries(index.shards)){
  assert.match(shard.path,SHARD_FILE);assert.equal(files[shard.path].length>0,true);
  const data=JSON.parse(files[shard.path]);assert.equal(data.id,id);
  for(const word of Object.keys(data.words)){assert(!seen.has(word),word+' 出现在多个分片');seen.set(word,id);}
 }
 assert.equal(seen.size,Object.keys(c.words).length);
 const merged=mergeCatalog(JSON.parse(files['catalog/index.json']),Object.values(index.shards).map(s=>JSON.parse(files[s.path])));
 assert.deepEqual(merged,{version:c.version,notice:c.notice,books:c.books,words:c.words,aliases:c.aliases,contentVersion:c.contentVersion});
 for(const key of ['version','notice','books','aliases','contentVersion','shards'])assert(Object.hasOwn(JSON.parse(files['catalog/index.json']),key),key);
});

test('changing one word changes only the hash of the shard that holds it',()=>{
 const own=c.books[0].units[0].words.find(id=>shardOfWord(c.books,id)===c.books[0].id);
 const edited=structuredClone(c);edited.words[own].contexts[0].translation+='。';
 assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(edited)),[c.books[0].id]);
 const shared=Object.keys(c.words).find(id=>shardOfWord(c.books,id)===SHARED_SHARD);
 if(shared){const both=structuredClone(c);both.words[shared].meaning+='（修订）';assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(both)),[SHARED_SHARD]);}
 assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(structuredClone(c))),[]);
});

test('the first screen requests only the current book shards',async()=>{
 const requested=[];
 const loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return json(files[url.slice(1)]);}});
 await loader.boot(memoryStorage());
 assert.deepEqual(requested.sort(),bookShards(index,c.books[0].id).map(shardURL).sort());
 for(const id of c.books[0].units.flatMap(u=>u.words))assert(loader.C.words[id],id);
 // Meaning questions still label every distractor without the other books.
 for(const l of lessonsFor(c.books[0]))for(const q of makeQueue(loader.C,{bookId:c.books[0].id,lessonId:l.id,unitIndex:l.unitIndex,seed:'t11'}))if(q.skill==='meaning')assert.doesNotThrow(()=>meaningChoices(loader.C,q));
});

test('a learner on another book loads that book first, then the books in their records',async()=>{
 const [first,second]=c.books,requested=[],at=Date.now()-60000;
 const word=first.units[0].words.find(id=>shardOfWord(c.books,id)===first.id);
 const storage=memoryStorage({'wordtrail:events:guest':JSON.stringify({schema:1,events:[
  {id:'s1',type:'settings',at,book:first.id,goal:10,onboarded:true},
  {id:'r1:a0',type:'attempt',at:at+1,runId:'r1',index:0,qid:word+'|meaning|0',answer:word},
  {id:'s2',type:'settings',at:at+2,book:second.id,goal:10,onboarded:true}]})});
 const loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return json(files[url.slice(1)]);}});
 const boot=loader.boot(storage);
 await Promise.resolve();await Promise.resolve();
 assert.deepEqual([...requested].sort(),bookShards(index,second.id).map(shardURL).sort());
 await boot;
 assert(requested.includes(shardURL(first.id)));assert(loader.C.words[word]);
 const later=requested.length;await loader.loadBook(first.id);assert.equal(requested.length,later,'loaded shards are not downloaded again');
});

// Service worker: hashed shards are cached by URL, never downloaded twice, and
// served from the cache while offline.
const swSource=fs.readFileSync(new URL('../client/sw.js',import.meta.url),'utf8');
const ORIGIN='https://wordtrail.test',key=input=>new URL(typeof input==='string'?input:input.url,ORIGIN).href;
class MemoryCache{constructor(){this.entries=new Map();}async put(i,r){this.entries.set(key(i),r.clone());}async match(i){return this.entries.get(key(i))?.clone();}async delete(i){return this.entries.delete(key(i));}async keys(){return [...this.entries.keys()].map(url=>new Request(url));}}
function cacheStorage(){const stores=new Map();return {stores,async keys(){return [...stores.keys()];},async open(n){if(!stores.has(n))stores.set(n,new MemoryCache());return stores.get(n);},async delete(n){return stores.delete(n);},async has(n){return stores.has(n);}};}
function site(catalogFiles){
 const page='<!doctype html><div id="wordtrail-app"><div id="app"></div></div><script>window.WORDTRAIL_CATALOG_INDEX='+catalogFiles['catalog/index.json']+';</script>';
 const assets={'/':['text/html',page],'/app.js':['text/javascript','1'],'/style.css':['text/css','b{}'],'/vendor.js':['text/javascript','2'],'/vendor.css':['text/css','a{}'],'/icon.svg':['image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg"></svg>'],'/manifest.webmanifest':['application/manifest+json','{}']};
 return path=>{if(path.startsWith('/catalog/')){const body=catalogFiles[path.slice(1)];return body?json(body):new Response('',{status:404});}const [type,body]=assets[path]||[];return body?new Response(body,{headers:{'content-type':type}}):new Response('',{status:404});};
}
function worker({version,storage,serve,online}){
 const listeners=new Map(),calls=[];
 const context=vm.createContext({URL,Request,Response,AbortController,encodeURIComponent,Promise,Error,JSON,caches:storage,
  self:{location:{origin:ORIGIN},addEventListener(t,h){listeners.set(t,h);},async skipWaiting(){},clients:{async claim(){}}},
  fetch:async request=>{const path=new URL(typeof request==='string'?request:request.url,ORIGIN).pathname;calls.push(path);if(!online())throw new TypeError('offline');return serve(path);},
  setTimeout:()=>0,clearTimeout(){}});
 vm.runInContext(swSource.replaceAll('__ASSET_VERSION__',version),context);
 return {calls,
  async lifecycle(type){const p=[];listeners.get(type)({waitUntil(x){p.push(x);}});await Promise.all(p);},
  async get(path){const p=[];let result;listeners.get('fetch')({request:new Request(new URL(path,ORIGIN)),respondWith(r){result=Promise.resolve(r);},waitUntil(x){p.push(x);}});assert(result,path+' 未被拦截');const response=await result;await Promise.all(p);return response;}};
}

test('cached shards are never downloaded again and keep working offline',async()=>{
 let online=true;const storage=cacheStorage();
 const sw=worker({version:'release-one',storage,serve:site(files),online:()=>online});
 await sw.lifecycle('install');await sw.lifecycle('activate');
 const current=shardURL(c.books[0].id);
 assert.equal((await sw.get(current)).status,200);
 assert.equal((await (await sw.get(current)).json()).id,c.books[0].id);
 assert.equal(sw.calls.filter(p=>p===current).length,1,'a cached shard is served without a download');
 // The first screen fetched every shard of the current book (own + shared).
 for(const id of bookShards(index,c.books[0].id))assert.equal((await sw.get(shardURL(id))).status,200);
 online=false;
 const offline=await sw.get(current);assert.equal(offline.status,200);
 const data=await offline.json();assert.equal(data.id,c.books[0].id);assert(Object.keys(data.words).length>0);
 const other=c.books.find(b=>!bookShards(index,c.books[0].id).includes(b.id));
 if(other)assert.equal((await sw.get(shardURL(other.id))).status,503);
 // The offline client boots from the cached shards.
 const loader=createCatalogLoader({index,fetch:url=>sw.get(url)});
 await loader.boot(memoryStorage());
 for(const id of c.books[0].units.flatMap(u=>u.words))assert(loader.C.words[id],id);
});

test('a new release downloads only the shards whose words changed',async()=>{
 const storage=cacheStorage(),first=sw=>sw;
 const one=first(worker({version:'release-one',storage,serve:site(files),online:()=>true}));
 await one.lifecycle('install');await one.lifecycle('activate');
 for(const id of bookShards(index,c.books[0].id))await one.get(shardURL(id));
 const edited=structuredClone(c),word=c.books[0].units[0].words.find(id=>shardOfWord(c.books,id)===c.books[0].id);
 edited.words[word].meaning+='（修订）';
 const next=shardCatalog(edited),two=worker({version:'release-two',storage,serve:site(next.files),online:()=>true});
 await two.lifecycle('install');
 assert.deepEqual(two.calls.filter(p=>p.startsWith('/catalog/')),['/'+next.index.shards[c.books[0].id].path]);
 await two.lifecycle('activate');
 const kept=[...(await storage.open('wordtrail-catalog')).entries.keys()].map(url=>new URL(url).pathname).sort();
 assert.deepEqual(kept,bookShards(next.index,c.books[0].id).map(id=>'/'+next.index.shards[id].path).sort());
});
