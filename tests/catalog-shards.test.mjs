// T11 acceptance: the first screen loads only the current book's shards, cached
// shards keep the app usable offline, and editing one word changes one shard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {catalog} from '../scripts/validate-content.mjs';
import {shardCatalog,shardHash,SHARD_FILE} from '../scripts/catalog-shards.mjs';
import {bookShards,shardOfWord,wordShard,wordShards,lazyBook,mergeCatalog,SHARED_SHARD,shardsFor} from '../shared/catalog.mjs';
import {createCatalogLoader} from '../client/catalog.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {makeQueue,lessonsFor} from '../shared/core.mjs';
import {nativeBody} from '../scripts/build-native.mjs';

const c=catalog(),{index,files}=shardCatalog(c);
const shardURL=id=>'/'+index.shards[id].path;
const startingShards=id=>lazyBook(index,id)?wordShards(index,c.books.find(book=>book.id===id).units[0].words):bookShards(index,id);
const startingWords=book=>lazyBook(index,book.id)?book.units[0].words:book.units.flatMap(unit=>unit.words);
const firstWord=book=>book.units[0].words.find(id=>shardOfWord(c.books,id)===book.id)??book.units[0].words[0];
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
 const own=firstWord(c.books[0]);
 const edited=structuredClone(c);edited.words[own].contexts[0].translation+='。';
 assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(edited)),[wordShard(index,own)]);
 const shared=Object.keys(c.words).find(id=>shardOfWord(c.books,id)===SHARED_SHARD);
 if(shared){const both=structuredClone(c);both.words[shared].meaning+='（修订）';assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(both)),[wordShard(index,shared)]);}
 assert.deepEqual(changedShards(shardCatalog(c),shardCatalog(structuredClone(c))),[]);
});

test('the first screen requests the current starting block, with legacy small-book compatibility',async()=>{
 const requested=[];
 const loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return json(files[url.slice(1)]);}});
 await loader.boot(memoryStorage());
 assert.deepEqual(requested.sort(),startingShards(c.books[0].id).map(shardURL).sort());
 for(const id of startingWords(c.books[0]))assert(loader.C.words[id],id);
 // Meaning questions still label every distractor without the other books.
 for(const l of lessonsFor(c.books[0]).filter(l=>l.words.every(id=>loader.C.words[id])))for(const q of makeQueue(loader.C,{bookId:c.books[0].id,lessonId:l.id,unitIndex:l.unitIndex,seed:'t11'}))if(q.skill==='meaning')assert.doesNotThrow(()=>meaningChoices(loader.C,q));
});

test('a learner on another book loads that book first, then the books in their records',async()=>{
 const [first,second]=c.books,requested=[],at=Date.now()-60000;
 const word=firstWord(first);
 const storage=memoryStorage({'wordtrail:events:guest':JSON.stringify({schema:1,events:[
  {id:'s1',type:'settings',at,book:first.id,goal:10,onboarded:true},
  {id:'r1:a0',type:'attempt',at:at+1,runId:'r1',index:0,qid:word+'|meaning|0',answer:word},
  {id:'s2',type:'settings',at:at+2,book:second.id,goal:10,onboarded:true}]})});
 const loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return json(files[url.slice(1)]);}});
 const boot=loader.boot(storage);
 await Promise.resolve();await Promise.resolve();
 const starting=startingShards(second.id).map(shardURL);assert(requested.length>0);assert(requested.every(path=>starting.includes(path)));assert(requested.length<=6,'download scheduling remains bounded');
 await boot;
 for(const path of starting)assert(requested.includes(path));
 assert(requested.includes(shardURL(wordShard(index,word))));assert(loader.C.words[word]);
 const later=requested.length;await loader.loadWords([word]);assert.equal(requested.length,later,'loaded shards are not downloaded again');
});

// Service worker: hashed shards are cached by URL, never downloaded twice, and
// served from the cache while offline.
const swSource=fs.readFileSync(new URL('../client/sw.js',import.meta.url),'utf8');
const ORIGIN='https://wordtrail.test',key=input=>new URL(typeof input==='string'?input:input.url,ORIGIN).href;
class MemoryCache{constructor(){this.entries=new Map();}async put(i,r){this.entries.set(key(i),r.clone());}async match(i){return this.entries.get(key(i))?.clone();}async delete(i){return this.entries.delete(key(i));}async keys(){return [...this.entries.keys()].map(url=>new Request(url));}}
function cacheStorage(){const stores=new Map();return {stores,async keys(){return [...stores.keys()];},async open(n){if(!stores.has(n))stores.set(n,new MemoryCache());return stores.get(n);},async delete(n){return stores.delete(n);},async has(n){return stores.has(n);}};}
function site(catalogFiles,version='release-one',base=''){
 const page='<!doctype html><div id="wordtrail-app"><div id="app"></div></div><script>window.WORDTRAIL_CATALOG_INDEX='+catalogFiles['catalog/index.json']+';</script>'+['vendor.css','style.css'].map(path=>'<link rel="stylesheet" href="'+base+'/'+path+'?v='+version+'">').join('')+['vendor.js','app.js'].map(path=>'<script src="'+base+'/'+path+'?v='+version+'"></script>').join('');
 const assets={'/':['text/html',page],'/app.js':['text/javascript','1'],'/style.css':['text/css','b{}'],'/vendor.js':['text/javascript','2'],'/vendor.css':['text/css','a{}'],'/icon.svg':['image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg"></svg>'],'/manifest.webmanifest':['application/manifest+json','{}']};
 return path=>{path=path.slice(base.length);if(path.startsWith('/catalog/')){const body=catalogFiles[path.slice(1)];return body?json(body):new Response('',{status:404});}const [type,body]=assets[path]||[];return body?new Response(body,{headers:{'content-type':type}}):new Response('',{status:404});};
}
function worker({version,storage,serve,online,base='',clients=[{url:ORIGIN+base+'/'}]}){
 const listeners=new Map(),calls=[],state={skipped:0,claimed:0};
 const context=vm.createContext({URL,Request,Response,AbortController,encodeURIComponent,Promise,Error,JSON,caches:storage,
  self:{location:{origin:ORIGIN},addEventListener(t,h){listeners.set(t,h);},async skipWaiting(){state.skipped++;},clients:{async claim(){state.claimed++;},async matchAll(){if(clients instanceof Error)throw clients;return clients;}}},
  fetch:async request=>{const path=new URL(typeof request==='string'?request:request.url,ORIGIN).pathname;calls.push(path);if(!online())throw new TypeError('offline');return serve(path);},
  setTimeout:()=>0,clearTimeout(){}});
 const source=base?nativeBody('/sw.js',swSource,{base,previous:'__ASSET_VERSION__',version}):swSource.replaceAll('__ASSET_VERSION__',version);
 vm.runInContext(source,context);
 return {calls,state,cacheName:vm.runInContext('CACHE',context),
  async lifecycle(type){const p=[];listeners.get(type)({waitUntil(x){p.push(x);}});await Promise.all(p);},
  async get(path){const p=[];let result;listeners.get('fetch')({request:new Request(new URL(path,ORIGIN)),respondWith(r){result=Promise.resolve(r);},waitUntil(x){p.push(x);}});assert(result,path+' 未被拦截');const response=await result;await Promise.all(p);return response;}};
}

test('cached shards are never downloaded again and keep working offline',async()=>{
 let online=true;const storage=cacheStorage();
 const sw=worker({version:'release-one',storage,serve:site(files),online:()=>online});
 await sw.lifecycle('install');await sw.lifecycle('activate');
 const currentId=bookShards(index,c.books[0].id)[0],current=shardURL(currentId);
 assert.equal((await sw.get(current)).status,200);
 assert.equal((await (await sw.get(current)).json()).id,currentId);
 assert.equal(sw.calls.filter(p=>p===current).length,1,'a cached shard is served without a download');
 // The first screen fetched every shard of the current book (own + shared).
 for(const id of bookShards(index,c.books[0].id))assert.equal((await sw.get(shardURL(id))).status,200);
 online=false;
 const offline=await sw.get(current);assert.equal(offline.status,200);
 const data=await offline.json();assert.equal(data.id,currentId);assert(Object.keys(data.words).length>0);
 const other=Object.keys(index.shards).find(id=>!bookShards(index,c.books[0].id).includes(id));
 if(other)assert.equal((await sw.get(shardURL(other))).status,503);
 // The offline client boots from the cached shards.
 const loader=createCatalogLoader({index,fetch:url=>sw.get(url)});
 await loader.boot(memoryStorage());
 for(const id of startingWords(c.books[0]))assert(loader.C.words[id],id);
});

test('a new release downloads only the shards whose words changed',async()=>{
 const storage=cacheStorage(),first=sw=>sw;
 const one=first(worker({version:'release-one',storage,serve:site(files),online:()=>true}));
 await one.lifecycle('install');await one.lifecycle('activate');
 for(const id of bookShards(index,c.books[0].id))await one.get(shardURL(id));
 const edited=structuredClone(c),word=firstWord(c.books[0]);
 edited.words[word].meaning+='（修订）';
 const next=shardCatalog(edited),two=worker({version:'release-two',storage,serve:site(next.files,'release-two'),online:()=>true});
 await two.lifecycle('install');
 assert.deepEqual(two.calls.filter(p=>p.startsWith('/catalog/')),['/'+next.index.shards[wordShard(next.index,word)].path]);
 await two.lifecycle('activate');
 const content=await storage.open('wordtrail-catalog'),paths=()=>[...content.entries.keys()].map(url=>new URL(url).pathname).sort();
 assert.deepEqual(paths(),[...new Set([...bookShards(index,c.books[0].id).map(shardURL),...bookShards(next.index,c.books[0].id).map(id=>'/'+next.index.shards[id].path)])].sort());
 const three=worker({version:'release-three',storage,serve:site(next.files,'release-three'),online:()=>true,clients:[]});
 await three.lifecycle('install');await three.lifecycle('activate');
 assert.deepEqual(paths(),bookShards(next.index,c.books[0].id).map(id=>'/'+next.index.shards[id].path).sort());
 assert(!storage.stores.has(one.cacheName));assert(!storage.stores.has(two.cacheName));
});

test('a changed shard 503 aborts the release and preserves the old shell and current book offline',async()=>{
 for(const base of ['', '/wordtrail']){
  const storage=cacheStorage();let online=true;
  const old=worker({version:'release-one',storage,base,serve:site(files,'release-one',base),online:()=>online});
  await old.lifecycle('install');await old.lifecycle('activate');
  for(const id of bookShards(index,c.books[0].id))await old.get(base+shardURL(id));
  const word=firstWord(c.books[0]),edited=structuredClone(c);
  edited.words[word].meaning+='（修订）';const next=shardCatalog(edited),changed=base+'/'+next.index.shards[wordShard(next.index,word)].path;
  const serve=site(next.files,'release-two',base);
  const failed=worker({version:'release-two',storage,base,online:()=>online,serve:path=>path===changed?new Response('unavailable',{status:503,headers:{'content-type':'application/json'}}):serve(path)});
  await assert.rejects(failed.lifecycle('install'),/Invalid catalog response/);
  assert.equal(failed.state.skipped,0);assert(!storage.stores.has(failed.cacheName));assert(storage.stores.has(old.cacheName));
  online=false;
  const html=await(await old.get(base+'/')).text();assert.match(html,/v=release-one/);assert.doesNotMatch(html,/v=release-two/);
  const loader=createCatalogLoader({index,basePath:base,fetch:url=>old.get(url)});await loader.boot(memoryStorage());
  assert.equal(loader.C.words[word].meaning,c.words[word].meaning);
  // A later successful upgrade also leaves a still-open old page's hash usable.
  online=true;const upgraded=worker({version:'release-two',storage,base,serve,online:()=>online});
  await upgraded.lifecycle('install');await upgraded.lifecycle('activate');online=false;
  const oldPage=createCatalogLoader({index,basePath:base,fetch:url=>upgraded.get(url)});await oldPage.boot(memoryStorage());
  assert.equal(oldPage.C.words[word].meaning,c.words[word].meaning);
  const newPage=createCatalogLoader({index:next.index,basePath:base,fetch:url=>upgraded.get(url)});await newPage.boot(memoryStorage());
  assert.equal(newPage.C.words[word].meaning,edited.words[word].meaning);
 }
});

test('activation rejects a committed release if a required cached book shard is missing',async()=>{
 const storage=cacheStorage(),old=worker({version:'release-one',storage,serve:site(files),online:()=>true});
 await old.lifecycle('install');for(const id of bookShards(index,c.books[0].id))await old.get(shardURL(id));
 const edited=structuredClone(c),word=firstWord(c.books[0]);edited.words[word].meaning+='（修订）';
 const next=shardCatalog(edited),two=worker({version:'release-two',storage,serve:site(next.files,'release-two'),online:()=>true});
 await two.lifecycle('install');await(await storage.open('wordtrail-catalog')).delete('/'+next.index.shards[wordShard(next.index,word)].path);
 await assert.rejects(two.lifecycle('activate'),/incomplete/);assert.equal(two.state.claimed,0);assert(storage.stores.has(old.cacheName));
});

test('small owner-set buckets exclude words shared only by other books and keep edits local',()=>{
 const books=['a','b','c'].map(id=>({id,units:[{words:[]}]})),words={};
 const add=(id,owners)=>{words[id]={id,word:id,meaning:'词义',contexts:[],distractors:[]};for(const owner of owners)books.find(book=>book.id===owner).units[0].words.push(id);};
 for(let i=0;i<900;i++)add('a'+i,['a']);
 for(let i=0;i<500;i++)add('bc'+i,['b','c']);
 for(let i=0;i<300;i++)add('ab'+i,['a','b']);
 const fixture={version:1,books,words,aliases:{},contentVersion:'fixture'},one=shardCatalog(fixture);
 const aWords=Object.assign({},...bookShards(one.index,'a').map(id=>JSON.parse(one.files[one.index.shards[id].path]).words));
 assert.equal(Object.keys(aWords).length,1200);assert(!Object.keys(aWords).some(id=>id.startsWith('bc')));
 assert(Object.values(one.index.shards).every(shard=>shard.count<=200));
 const changed=structuredClone(fixture);changed.words.a40.meaning='修改释义';const two=shardCatalog(changed);
 assert.deepEqual(changedShards(one,two),[wordShard(one.index,'a40')]);
 const inserted=structuredClone(fixture);inserted.words.added={...words.a0,id:'added',word:'added'};inserted.books[0].units[0].words.push('added');const three=shardCatalog(inserted);
 assert.deepEqual(changedShards(one,three),[wordShard(three.index,'added')]);
 for(const id of Object.keys(words))assert.equal(wordShard(one.index,id),wordShard(three.index,id));
});

test('detail requests deduplicate concurrent loads and draft records retain all queue words and aliases',async()=>{
 const requested=[],loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return json(files[url.slice(1)]);}}),word=c.books[0].units[0].words[0];
 const [a,b]=await Promise.all([loader.loadWord(word),loader.loadWord(word)]);assert.equal(a,b);assert.equal(requested.length,1);assert.equal(a.id,word);
 const aliasIndex={...index,aliases:{...index.aliases,'old-word':word}};
 const required=shardsFor(aliasIndex,{records:[{bookId:c.books[1].id,run:{queue:[word+'|meaning|0','old-word|spelling|1']}}],legacy:{bookId:c.books[0].id,queue:[word+'|context|0']}});
 assert(required.includes(wordShard(index,word)));if(!lazyBook(index,c.books[0].id))for(const shard of bookShards(index,c.books[0].id))assert(required.includes(shard));
 const aliased=createCatalogLoader({index:aliasIndex,fetch:async url=>json(files[url.slice(1)])});assert.equal((await aliased.loadWord('old-word')).id,word);
});

test('opening one sense loads all senses of its entry even when different books put them in different shards',async()=>{
 const fixture={version:1,contentVersion:'senses',aliases:{},books:[{id:'a',units:[{words:['bank']}]},{id:'b',units:[{words:['bank~2']}]}],words:{bank:{id:'bank',word:'bank',meaning:'银行',contexts:[],distractors:[]},'bank~2':{id:'bank~2',entryId:'bank',word:'bank',meaning:'河岸',contexts:[],distractors:[]}}};
 const built=shardCatalog(fixture),requested=[],loader=createCatalogLoader({index:built.index,fetch:async path=>{requested.push(path);return json(built.files[path.slice(1)]);}});
 assert.equal((await loader.loadWord('bank~2')).meaning,'河岸');assert.equal(loader.C.words.bank.meaning,'银行');assert.equal(requested.length,2);
});

function legacyFiles(){
 const grouped={},legacy={...index,shards:{},bookShards:{}};delete legacy.shardLayout;delete legacy.search;
 for(const [id,word] of Object.entries(c.words)){const owner=shardOfWord(c.books,id);(grouped[owner]??={})[id]=word;}
 const result={};
 for(const [id,words] of Object.entries(grouped)){const body=JSON.stringify({id,words}),hash=shardHash(body),path='catalog/'+id+'.'+hash+'.json';result[path]=body;legacy.shards[id]={path,hash};}
 for(const book of c.books)legacy.bookShards[book.id]=[...new Set(book.units.flatMap(unit=>unit.words).map(id=>shardOfWord(c.books,id)))];
 result['catalog/index.json']=JSON.stringify(legacy);return {index:legacy,files:result};
}

test('legacy whole-book caches migrate transactionally to small buckets and survive a bucket 503',async()=>{
 for(const base of ['', '/wordtrail']){
  const storage=cacheStorage(),legacy=legacyFiles();let online=true;
  const old=worker({version:'legacy-release',storage,base,serve:site(legacy.files,'legacy-release',base),online:()=>online});
  await old.lifecycle('install');await old.lifecycle('activate');
  for(const id of bookShards(legacy.index,c.books[0].id))await old.get(base+'/'+legacy.index.shards[id].path);
  const blocked=base+'/'+index.shards[bookShards(index,c.books[0].id)[0]].path,serve=site(files,'release-two',base);
  const failed=worker({version:'release-two',storage,base,serve:path=>path===blocked?new Response('unavailable',{status:503,headers:{'content-type':'application/json'}}):serve(path),online:()=>online});
  await assert.rejects(failed.lifecycle('install'),/Invalid catalog response/);assert.equal(failed.state.skipped,0);assert(storage.stores.has(old.cacheName));
  online=false;const oldLoader=createCatalogLoader({index:legacy.index,basePath:base,fetch:url=>old.get(url)});await oldLoader.boot(memoryStorage());
  for(const id of c.books[0].units.flatMap(unit=>unit.words))assert(oldLoader.C.words[id]);
  online=true;const next=worker({version:'release-two',storage,base,serve,online:()=>online});await next.lifecycle('install');await next.lifecycle('activate');online=false;
  const newLoader=createCatalogLoader({index,basePath:base,fetch:url=>next.get(url)});await newLoader.boot(memoryStorage());
  for(const id of startingWords(c.books[0]))assert(newLoader.C.words[id]);
  for(const id of bookShards(legacy.index,c.books[0].id))assert.equal((await next.get(base+'/'+legacy.index.shards[id].path)).status,200);
 }
});

test('the lightweight search index works offline without downloading word details',async()=>{
 let online=true;const storage=cacheStorage(),sw=worker({version:'release-one',storage,serve:site(files),online:()=>online});await sw.lifecycle('install');await sw.lifecycle('activate');
 const loader=createCatalogLoader({index,fetch:url=>sw.get(url)}),word=c.words[c.books[0].units[0].words[0]],results=await loader.search(word.word,{bookId:c.books[0].id});
 assert(results.some(result=>result.id===word.id));assert.equal(Object.keys(loader.C.words).length,0);assert.deepEqual(sw.calls.filter(path=>path.startsWith('/catalog/')),['/'+index.search.path]);
 online=false;const offline=createCatalogLoader({index,fetch:url=>sw.get(url)});assert((await offline.search(word.meaning)).some(result=>result.id===word.id));
 await assert.rejects(offline.loadWord(word.id),/词库下载失败/);assert.equal(Object.keys(offline.C.words).length,0);
});

test('large unit-block migration validates all held content before commit and preserves the old app on a 503',async()=>{
 const originalBooks=c.books.filter(book=>['cet4','cet6'].includes(book.id)).map(book=>({...book,units:book.units.slice(0,book.id==='cet4'?27:2)})),originalIds=new Set(originalBooks.flatMap(book=>book.units.flatMap(unit=>unit.words))),historical=shardCatalog({...c,books:originalBooks,words:Object.fromEntries([...originalIds].map(id=>[id,c.words[id]]))});assert.equal(historical.index.shardLayout.algorithm,'owner-fnv1a-v1');
 const expanded=structuredClone(c),book=expanded.books[0];
 for(let unit=0;unit<180;unit++){
  const words=[];for(let n=0;n<20;n++){const id='expanded'+unit+'x'+n;words.push(id);expanded.words[id]={...structuredClone(c.words[book.units[0].words[0]]),id,entryId:id,word:id};}
  book.units.push({id:'expanded'+unit,name:'扩展单元'+unit,words});
 }
 const next=shardCatalog(expanded);assert.equal(next.index.shardLayout.algorithm,'owner-unit-v2');
 for(const base of ['', '/wordtrail']){
  let online=true;const storage=cacheStorage(),old=worker({version:'unit-old',storage,serve:site(historical.files,'unit-old',base),base,online:()=>online});
  await old.lifecycle('install');await old.lifecycle('activate');for(const id of bookShards(historical.index,c.books[0].id))await old.get(base+'/'+historical.index.shards[id].path);
  const first=next.index.books[0].units[0].words[0],fail=base+'/'+next.index.shards[wordShard(next.index,first)].path;
  const serve=site(next.files,'unit-failed',base),broken=worker({version:'unit-failed',storage,base,online:()=>online,serve:path=>path===fail?new Response('Unavailable',{status:503}):serve(path)});
  await assert.rejects(broken.lifecycle('install'));assert.equal(broken.state.skipped,0);assert(storage.stores.has(old.cacheName));
  online=false;const previous=createCatalogLoader({index:historical.index,basePath:base,fetch:url=>old.get(url)});await previous.boot(memoryStorage());assert(previous.C.words[first]);
  online=true;const success=worker({version:'unit-success',storage,base,serve:site(next.files,'unit-success',base),online:()=>online,clients:[]});await success.lifecycle('install');await success.lifecycle('activate');
  online=false;const current=createCatalogLoader({index:next.index,basePath:base,fetch:url=>success.get(url)});await current.boot(memoryStorage());for(const id of next.index.books[0].units[0].words)assert(current.C.words[id]);
 }
});
