const VERSION='__ASSET_VERSION__';
const PREFIX='wordtrail-shell-';
const CACHE=PREFIX+VERSION;
const ORIGIN=self.location.origin;
const READY=new URL('/__wordtrail_shell_ready__?v='+encodeURIComponent(VERSION),ORIGIN).href;
const ASSETS=['/','/app.js?v='+VERSION,'/style.css?v='+VERSION,'/vendor.js?v='+VERSION,'/vendor.css?v='+VERSION,'/icon.svg','/manifest.webmanifest'];
const CONTENT_TYPES={
 '/':['text/html'],
 '/app.js':['text/javascript','application/javascript'],
 '/style.css':['text/css'],
 '/vendor.js':['text/javascript','application/javascript'],
 '/vendor.css':['text/css'],
 '/icon.svg':['image/svg+xml'],
 '/manifest.webmanifest':['application/manifest+json','application/json']
};

// Catalog shards (T11). Their file names carry the content hash, so a cached
// shard never changes: it is served from cache without a download. The cache
// is kept across shell releases, so a release downloads only changed shards.
const CONTENT_CACHE='wordtrail-catalog';
const SHARD_PREFIX='/catalog/';
const SHARD_NAME=/^([A-Za-z0-9_-]+)\.[a-f0-9]{16}\.json$/;
const SHARD_PATHS=/catalog\/([A-Za-z0-9_-]+)\.[a-f0-9]{16}\.json/g;

function shellSpec(request){
 if(request.method!=='GET')return null;
 const url=new URL(request.url);
 if(url.origin!==ORIGIN)return null;
 const key=url.pathname+url.search;
 return ASSETS.includes(key)?{key,path:url.pathname,url:new URL(key,ORIGIN).href}:null;
}

function shardSpec(request){
 if(request.method!=='GET')return null;
 const url=new URL(request.url);
 if(url.origin!==ORIGIN||url.search||!url.pathname.startsWith(SHARD_PREFIX))return null;
 const match=SHARD_NAME.exec(url.pathname.slice(SHARD_PREFIX.length));
 return match?{id:match[1],url:new URL(url.pathname,ORIGIN).href}:null;
}

async function validShell(response,spec){
 if(!response?.ok||response.redirected||['opaque','opaqueredirect'].includes(response.type))return false;
 const type=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(!CONTENT_TYPES[spec.path]?.includes(type))return false;
 // Read the complete body before accepting it. A response that sends headers
 // but stalls midway is covered by the same download deadline.
 if(spec.path==='/')return /\bid\s*=\s*["']wordtrail-app["']/i.test(await response.clone().text());
 await response.clone().arrayBuffer();return true;
}

async function validShard(response,spec){
 if(!response?.ok||response.redirected||['opaque','opaqueredirect'].includes(response.type))return false;
 const type=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(type!=='application/json')return false;
 try{const data=JSON.parse(await response.clone().text());return data?.id===spec.id&&!!data.words&&typeof data.words==='object';}catch{return false;}
}

async function download(request,validate,label){
 const controller=new AbortController();let timer;
 try{
  return await Promise.race([
   (async()=>{const response=await fetch(request,{signal:controller.signal});return {response,valid:await validate(response)};})(),
   new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error(label+' download timed out'));},5000);})
  ]);
 }finally{clearTimeout(timer);}
}

const downloadShell=(request,spec)=>download(request,response=>validShell(response,spec),'Shell');

async function completeCache(cache){
 const marker=await cache.match(READY);
 if(!marker||await marker.text()!==VERSION)return false;
 for(const key of ASSETS){
  const spec=shellSpec(new Request(new URL(key,ORIGIN)));
  if(!await validShell(await cache.match(spec.url),spec))return false;
 }
 return true;
}

// Shard URLs the release's page lists in its embedded catalog index.
function pageShards(html){
 return [...html.matchAll(SHARD_PATHS)].map(match=>({id:match[1],url:new URL(SHARD_PREFIX+match[0].slice('catalog/'.length),ORIGIN).href}));
}
const cacheKeyURL=entry=>new URL(typeof entry==='string'?entry:entry.url,ORIGIN).href;

// A new release brings new hashes only for shards whose words changed. Of the
// books this device already has, only those shards are downloaded; unchanged
// shards keep their cached copy. Best effort: a failure never blocks the shell.
async function updateShards(html){
 try{
  const content=await caches.open(CONTENT_CACHE);
  const cached=new Set((await content.keys()).map(cacheKeyURL));
  const held=new Set([...cached].map(url=>SHARD_NAME.exec(new URL(url).pathname.slice(SHARD_PREFIX.length))?.[1]).filter(Boolean));
  await Promise.allSettled(pageShards(html).filter(spec=>held.has(spec.id)&&!cached.has(spec.url)).map(async spec=>{
   const request=new Request(spec.url,{credentials:'same-origin'});
   const {response,valid}=await download(request,response=>validShard(response,spec),'Catalog');
   if(valid)await content.put(spec.url,response);
  }));
 }catch{}
}

// Once a release is active, shards its page no longer lists are removed.
async function pruneShards(cache){
 try{
  const page=await cache.match(new URL(ASSETS[0],ORIGIN).href);if(!page)return;
  const keep=new Set(pageShards(await page.text()).map(spec=>spec.url)),content=await caches.open(CONTENT_CACHE);
  for(const entry of await content.keys())if(!keep.has(cacheKeyURL(entry)))await content.delete(entry);
 }catch{}
}

async function installShell(){
 const existed=(await caches.keys()).includes(CACHE);
 try{
  // Fetch and validate the whole release before changing its persistent cache.
  const downloads=await Promise.all(ASSETS.map(async key=>{
   const request=new Request(new URL(key,ORIGIN),{cache:'reload',credentials:'same-origin'}),spec=shellSpec(request);
   const result=await downloadShell(request,spec);
   if(!result.valid)throw new Error('Invalid shell response: '+spec.path);
   return {spec,response:result.response};
  }));
  const cache=await caches.open(CACHE);
  for(const {spec,response} of downloads)await cache.put(spec.url,response);
  await cache.put(READY,new Response(VERSION,{headers:{'content-type':'text/plain'}}));
  const page=downloads.find(item=>item.spec.path==='/');
  if(page)await updateShards(await(await cache.match(page.spec.url)).text());
  await self.skipWaiting();
 }catch(error){
  // A failed update must leave a previously usable release in place.
  if(!existed)await caches.delete(CACHE);
  throw error;
 }
}

async function activateShell(){
 const cache=await caches.open(CACHE);
 if(!await completeCache(cache))throw new Error('Offline shell is incomplete');
 await self.clients.claim();
 const keys=await caches.keys();
 await Promise.all(keys.filter(key=>key.startsWith(PREFIX)&&key!==CACHE).map(key=>caches.delete(key)));
 await pruneShards(cache);
}

async function networkFirst(request,spec,updates){
 try{
  const {response,valid}=await downloadShell(request,spec);
  if(valid)updates.push(caches.open(CACHE).then(cache=>cache.put(spec.url,response.clone())));
  return response;
 }catch{
  try{
   const cached=await(await caches.open(CACHE)).match(spec.url);
   if(await validShell(cached,spec))return cached;
  }catch{}
  return new Response('当前离线，页面尚未缓存。联网后再试。',{status:503,headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'}});
 }
}

// Cache first: a hashed shard URL always names the same content.
async function cacheFirst(request,spec,updates){
 try{
  const cached=await(await caches.open(CONTENT_CACHE)).match(spec.url);
  if(await validShard(cached,spec))return cached;
 }catch{}
 try{
  const {response,valid}=await download(request,response=>validShard(response,spec),'Catalog');
  if(valid)updates.push(caches.open(CONTENT_CACHE).then(cache=>cache.put(spec.url,response.clone())));
  return response;
 }catch{
  return new Response(JSON.stringify({error:'当前离线，词库尚未缓存。联网后再试。'}),{status:503,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
 }
}

self.addEventListener('install',event=>event.waitUntil(installShell()));
self.addEventListener('activate',event=>event.waitUntil(activateShell()));
self.addEventListener('fetch',event=>{
 const shard=shardSpec(event.request),spec=shard?null:shellSpec(event.request);
 // API, authentication, other routes and other asset versions stay with the
 // browser/network. In particular, an API failure can never become HTML.
 if(!shard&&!spec)return;
 const updates=[],response=shard?cacheFirst(event.request,shard,updates):networkFirst(event.request,spec,updates);
 event.respondWith(response);
 event.waitUntil(response.then(()=>Promise.allSettled(updates)));
});
